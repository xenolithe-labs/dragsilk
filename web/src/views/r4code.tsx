// Round 4: the Code section of a bug (the design boards) and of an initiative, an item or a work item
// (r4-3-code-initiative.html). Everything shown is computed on the server from git when the page reads it; the only writes are
// the ones a person makes: link a file, remove a link, "I re-checked this file", and the expected area (an intention).
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { hashOf } from '../hash.ts';
import { cleanText } from '../r4feat.ts';
import { MoreText } from './r4more.tsx';
import { loadBugCode, loadRecordCode, sha7, shortDate, type BugCode, type CodeCommit, type CodeLink, type RecordCode } from '../r4.ts';
import { Dlg } from '../r3ui.tsx';
import { useModel } from '../r3ctx.tsx';
import { usePhone } from '../phone.tsx';
import { useStore } from '../store.tsx';
import { plural } from '../ui.tsx';

const NOPKG = 'not in a package';
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayW = (iso: string | null): string => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? `${d.getDate()} ${MON[d.getMonth()]}` : '';
};

type Glyph = 'pass' | 'bang' | 'tilde' | 'info';
const GLYPH_WORD: Record<Glyph, string> = { pass: 'No change', bang: 'Needs a look', tilde: 'Changed', info: 'For information' };
const G = ({ k }: { k: Glyph }) => <i className={`g g-${k}`} aria-hidden="true" />;

/** One link read as the page says it: the kind, the glyph, the sentence, the commits and whether it asks for a re-check. */
interface Info {
  glyph: Glyph;
  head: string;
  cs: CodeCommit[];
  other: CodeCommit[];
  prompt: boolean;
  kind: string;
}
function infoOf(l: CodeLink, fixed: boolean): Info {
  const seen = new Set<string>();
  const cs = [...l.commits, ...l.fileCommits].filter((c) => (seen.has(c.sha) ? false : (seen.add(c.sha), true)));
  const other = cs.filter((c) => c.row !== 'the-fix');
  const n = plural(cs.length, 'commit');
  const hasLines = !!(l.lines || l.symbol);
  let kind = 'current';
  let glyph: Glyph = 'pass';
  let head = 'No commit has touched this file since the bug was logged.';
  if (l.recheckedAt && l.state === 'current') head = `You re-checked it ${shortDate(l.recheckedAt)}: no commit since.`;
  switch (l.state) {
    case 'deleted':
      kind = 'gone';
      glyph = 'bang';
      head = 'The file is gone: it is not in the repository any more.';
      break;
    case 'lines-removed':
      kind = 'linesgone';
      glyph = 'bang';
      head = `These lines were removed: the range is not in the file at the tip. ${n} touched the file since.`;
      break;
    case 'lines-changed':
      kind = 'lines';
      glyph = 'bang';
      head = `These lines changed. ${n} touched the file since.`;
      break;
    case 'changed-elsewhere':
      kind = hasLines ? 'elsewhere' : 'changed';
      glyph = 'tilde';
      head = hasLines ? `The file changed elsewhere, not these lines. ${n} touched it since.` : `The file changed: ${n} since the bug was logged. The bug names no lines, so the tracker cannot say whether they changed.`;
      break;
    case 'moved':
      kind = 'moved';
      glyph = 'info';
      head = `The file moved to ${l.nowAt ?? 'another path'}; git follows the rename. ${cs.length ? `${n} touched it since.` : 'No commit touched it since.'}`;
      break;
    case 'unchecked':
      kind = 'unchecked';
      glyph = 'info';
      head = 'Not checked yet.';
      break;
    default:
      break;
  }
  if (fixed && cs.length && !other.length) {
    kind = 'current';
    glyph = 'info';
    head = 'Only the fix commit touched it since.';
  } else if (fixed && cs.length && glyph === 'pass') glyph = 'info';
  else if (fixed && glyph !== 'pass' && kind !== 'unchecked') glyph = 'info';
  const prompt = !fixed && (['lines', 'linesgone', 'elsewhere', 'changed', 'gone'].includes(kind) || (kind === 'moved' && other.length > 0));
  return { glyph, head, cs, other, prompt, kind };
}

const judgedLink = (l: CodeLink): boolean => !!l.recheckedAt || l.source === 'owner' || l.source === 'agent';
const srcWords = (l: CodeLink, fixSha: string | null): string => {
  if (l.source === 'owner') return 'typed by you';
  if (l.source === 'agent') return 'linked by an agent';
  if (l.source === 'fix') return `changed by the fix${fixSha ? ` ${sha7(fixSha)}` : ''}`;
  return 'named in the bug text';
};

function Commits({ bugId, l, info, branch }: { bugId: string; l: CodeLink; info: Info; branch: string }) {
  if (!info.cs.length) return null;
  const early = info.cs.filter((c) => c.row === 'already-on-branch');
  const late = info.cs.filter((c) => c.row !== 'already-on-branch');
  const li = (c: CodeCommit) => (
    <li key={c.sha}>
      <span className="mono">{sha7(c.sha)}</span> <span className="muted">{shortDate(c.at)}</span> {c.subject}
      {c.row === 'the-fix' && (
        <>
          {' '}
          <b className="fixtag">the fix</b>
        </>
      )}
    </li>
  );
  const part = (list: CodeCommit[], head: string) =>
    list.length > 0 && (
      <>
        <p className="clh">{head}</p>
        <ul className="cl">
          {list.slice(0, 40).map(li)}
          {list.length > 40 && <li className="muted">and {list.length - 40} more</li>}
        </ul>
      </>
    );
  return (
    <details className="d4" data-k={`${bugId}|${l.path}|${l.lines ?? l.symbol ?? ''}`}>
      <summary>{info.cs.length === 1 ? 'Show the commit' : `Show the ${info.cs.length} commits`}</summary>
      {early.length > 0 ? (
        <>
          {part(late, `Landed after the bug was logged (${late.length})`)}
          {part(early, `Already on ${branch}, not in the tree where the bug was seen (${early.length})`)}
        </>
      ) : (
        <ul className="cl">
          {info.cs.slice(0, 40).map(li)}
          {info.cs.length > 40 && <li className="muted">and {info.cs.length - 40} more</li>}
        </ul>
      )}
    </details>
  );
}

function FileRow({ bugId, l, fixed, fixSha, hasFix, branch, ro, onRecheck, onRemove, busy }: { bugId: string; l: CodeLink; fixed: boolean; fixSha: string | null; hasFix: boolean; branch: string; ro: boolean; onRecheck: (l: CodeLink) => void; onRemove: (l: CodeLink) => void; busy: boolean }) {
  const info = infoOf(l, fixed);
  const confirmedList = l.confidence === 'confirmed' && l.source === 'fix';
  const showNew = !!l.nowAt && l.state === 'moved' && judgedLink(l);
  const shown = showNew ? l.nowAt! : l.path;
  const lw = l.lines ? (
    <span className="chip">
      {/-/.test(l.lines) && !/^(\d+)-\1$/.test(l.lines) ? 'lines' : 'line'} {l.lines.replace(/^(\d+)-\1$/, '$1')}
    </span>
  ) : l.symbol ? (
    <span className="chip">function {l.symbol}</span>
  ) : null;
  const auto = l.source === 'bug-text' || l.source === 'fix';
  const cls = info.glyph === 'bang' ? 'warn' : info.glyph === 'tilde' ? 'tilde' : info.glyph === 'pass' ? 'ok' : 'info';
  return (
    <li className="file">
      <div>
        <span className="mono path">{shown}</span> {lw}
        {l.kind && l.kind !== 'code' && <span className="chip">{l.kind}</span>}
      </div>
      <div className="fsrc">
        Where it came from: {srcWords(l, fixSha)}
        {auto && (
          <>
            {' · '}
            <span>found automatically</span>
          </>
        )}
      </div>
      {!confirmedList && (
        <>
          <div className={`fst ${cls}`}>
            <G k={info.glyph} />
            <span className="t">
              <b className="sr">{GLYPH_WORD[info.glyph]}: </b>
              {info.head}
            </span>
          </div>
          {showNew && (
            <div className="fnote muted">
              was <span className="mono">{l.path}</span> when the {l.recheckedAt ? 're-check' : 'link'} was made; the tracker follows the rename.
            </div>
          )}
          {!showNew && l.nowAt && l.state !== 'deleted' && (
            <div className="fnote muted">
              moved to <span className="mono">{l.nowAt}</span>
            </div>
          )}
          {l.fixChangedIt && (
            <div className="fnote">
              <G k="info" /> <b>The fix changed this file.</b>
              {l.inConfirmed && <span className="muted"> It is listed under Confirmed too.</span>}
            </div>
          )}
          {!l.fixChangedIt && hasFix && l.confidence !== 'confirmed' && <div className="fnote muted">The fix did not change this file.</div>}
          <Commits bugId={bugId} l={l} info={info} branch={branch} />
        </>
      )}
      {!ro && (
        <div className="fact">
          {info.prompt && (
            <button type="button" className="btn small" disabled={busy} aria-label={`I re-checked this file: ${l.path}${l.lines ? `, lines ${l.lines}` : l.symbol ? `, function ${l.symbol}` : ''}`} onClick={() => onRecheck(l)}>
              I re-checked this file
            </button>
          )}
          {!confirmedList && (
            <button type="button" className="btn small quiet" disabled={busy} aria-label={`Remove the link: ${l.path}${l.lines ? `, lines ${l.lines}` : l.symbol ? `, function ${l.symbol}` : ''}`} onClick={() => onRemove(l)}>
              Remove the link
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function Pkg({ name, features, children }: { name: string; features?: number | null; children: ReactNode }) {
  return (
    <div className="pkg">
      <div className="pkh">
        <b>{name}</b> {name === NOPKG ? <span className="muted">root files and folders such as docs/ or e2e-real/: the tracker makes no group of a folder name</span> : <span className="muted">package</span>}
        {name !== NOPKG && typeof features === 'number' && <span className="pkf">{plural(features, 'feature')}</span>}
      </div>
      <ul className="files">{children}</ul>
    </div>
  );
}

/** On the phone a long list is a fold that starts open (every long pane folds there); on a wide window it is a plain heading. */
function Fold({ title, phone, children }: { title: string; phone: boolean; children: ReactNode }) {
  if (phone)
    return (
      <details className="d4 fold" open>
        <summary>
          <b>{title}</b>
        </summary>
        {children}
      </details>
    );
  return (
    <>
      <h3 className="sub-h">{title}</h3>
      {children}
    </>
  );
}

/* ───────────────────────── the Code section of a bug ───────────────────────── */

export function BugCodeSection({ bug, readonly }: { bug: { id: string; title: string; status: string }; readonly?: boolean }) {
  const { write, busy, version, outage, ro: storeRo } = useStore();
  const phone = usePhone();
  const [code, setCode] = useState<BugCode | null>(null);
  const [err, setErr] = useState('');
  const [linking, setLinking] = useState(false);
  const [form, setForm] = useState<LinkForm>({ path: '', lines: '', err: '' });
  const [msg, setMsg] = useState('');
  const gen = useRef(0);
  const fixed = bug.status !== 'open';
  const load = useCallback(async () => {
    const g = ++gen.current;
    try {
      const c = await loadBugCode(bug.id);
      if (g === gen.current) {
        setCode(c);
        setErr('');
      }
    } catch (e) {
      if (g === gen.current) setErr(e instanceof Error ? e.message : 'The code check could not be read.');
    }
  }, [bug.id]);
  useEffect(() => {
    setCode(null);
  }, [bug.id]);
  useEffect(() => {
    void load();
  }, [load, version]);
  // While the server is still working it out, ask again a few times (never a tight loop).
  const tries = useRef(0);
  useEffect(() => {
    if (!code?.checking) {
      tries.current = 0;
      return;
    }
    if (tries.current >= 12) return;
    const t = setTimeout(() => {
      tries.current++;
      void load();
    }, 2500);
    return () => clearTimeout(t);
  }, [code, load]);

  const ro = !!readonly || !!outage || storeRo;
  const run = async (name: 'recheckBugFile' | 'unlinkBugFile', l: CodeLink, lead: string, text: string) => {
    setMsg('');
    const r = await write(name, { id: bug.id, repo: l.repo || null, path: l.path, lines: l.lines || null, symbol: l.symbol || null }, () => ({ lead, text, hist: true }));
    if (!r.ok) setMsg(r.message);
    else await load();
  };
  const links = code?.links ?? [];
  const branch = code?.comparison?.name ?? 'the comparison branch';
  const tip7 = code?.comparison?.tip ? sha7(code.comparison.tip) : '';
  const fixCommit = links.flatMap((l) => [...l.commits, ...l.fileCommits]).find((c) => c.row === 'the-fix') ?? null;
  const hasFix = !!fixCommit;
  const infos = links.map((l) => [l, infoOf(l, fixed)] as const);
  const prompts = infos.filter(([, i]) => i.prompt);
  const count = (k: string[]) => infos.filter(([, i]) => k.includes(i.kind) && i.prompt).length;
  const nLines = count(['lines', 'linesgone']);
  const nEls = count(['elsewhere', 'changed']);
  const nGone = count(['gone']);
  const nMoved = count(['moved']);
  const seenSha = new Set<string>();
  for (const [, i] of prompts) for (const c of i.other) seenSha.add(c.sha);
  const parts = [nLines && `${plural(nLines, 'file')} where the named lines changed`, nEls && `${plural(nEls, 'file')} changed elsewhere`, nGone && `${plural(nGone, 'file')} gone`, nMoved && `${plural(nMoved, 'file')} moved`].filter(Boolean) as string[];

  const sus = infos.filter(([l]) => l.confidence !== 'confirmed');
  const conf = infos.filter(([l]) => l.confidence === 'confirmed');
  const quiet = sus.filter(([, i]) => i.kind === 'current' && !i.prompt);
  const loud = sus.filter(([, i]) => !(i.kind === 'current' && !i.prompt));
  const group = (list: (readonly [CodeLink, Info])[]): ReactNode => {
    const m = new Map<string, (readonly [CodeLink, Info])[]>();
    for (const x of list) {
      const k = x[0].package ?? NOPKG;
      m.set(k, [...(m.get(k) ?? []), x]);
    }
    return [...m.entries()]
      .sort((a, b) => Number(a[0] === NOPKG) - Number(b[0] === NOPKG))
      .map(([k, rows]) => (
        <Pkg key={k} name={k} features={rows[0]![0].packageFeatures ?? null}>
          {rows.map(([l], i) => (
            <FileRow
              key={`${l.path}|${l.lines ?? l.symbol ?? ''}|${i}`}
              bugId={bug.id}
              l={l}
              fixed={fixed}
              fixSha={fixCommit?.sha ?? null}
              hasFix={hasFix}
              branch={branch}
              ro={ro}
              busy={busy > 0}
              onRecheck={(x) => void run('recheckBugFile', x, 'Re-checked.', ` ${x.path} is compared with ${tip7 || 'the branch tip'} from now on. The bug is not closed and its severity did not change.`)}
              onRemove={(x) => void run('unlinkBugFile', x, 'Link removed.', ` ${x.path} is no longer linked to this bug.`)}
            />
          ))}
        </Pkg>
      ));
  };

  const head = (
    <div className="r4-ph">
      <h2 id="code-h">Code</h2>
      {!ro && (
        <button type="button" className="btn small" onClick={() => { setForm({ path: '', lines: '', err: '' }); setLinking(true); }}>
          Link a file…
        </button>
      )}
    </div>
  );
  let banner: ReactNode = null;
  if (code && !fixed && prompts.length)
    banner = (
      <div className="callout warn recheck" role="status">
        <p>
          <b>Code changed since this was logged: re-check.</b> {parts.join(', ')} ({plural(seenSha.size, 'commit')}). This only asks you to look again. It does not close the bug and does not change its severity.
        </p>
      </div>
    );
  else if (code && !fixed && links.length)
    banner = (
      <div className="callout ok">
        <p>
          <b>No re-check needed.</b> No commit has touched {links.length === 1 ? 'the file' : 'these files'} since the bug was logged, however many other commits landed.
        </p>
      </div>
    );
  else if (code && fixed && fixCommit)
    banner = (
      <div className="callout">
        <p>
          <b>Fixed by commit {sha7(fixCommit.sha)}</b> ({dayW(fixCommit.at)}), {fixCommit.subject}. {code.fixOnBranch ? `${code.fixOnBranch.replace(/\.?$/, '.')} ` : ''}The commits below are listed for information: the fix commit is marked &quot;the fix&quot;.
        </p>
      </div>
    );

  if (!code)
    return (
      <section className="r4 r4-sec" aria-labelledby="code-h" data-r4="code">
        {head}
        {err ? (
          <p className="empty" role="alert">
            The code of this bug could not be read: {err}
          </p>
        ) : (
          <p className="empty" role="status">
            Checking…
          </p>
        )}
        {linking && <LinkFileDialog bug={bug} known={[]} onClose={() => setLinking(false)} onDone={load} form={form} setForm={setForm} />}
      </section>
    );
  const old = code.bulkImport;
  return (
    <section className="r4 r4-sec" aria-labelledby="code-h" data-r4="code">
      {head}
      {code.firstSeenHead && (
        <p className="lead2">
          {old ? (
            <>
              Logged in the bulk import of {dayW(code.firstSeenAt)}; the bug may be older. <span className="muted">(Commit <span className="mono">{sha7(code.firstSeenHead)}</span>.)</span>
            </>
          ) : (
            <>
              First seen by the tracker at commit <span className="mono">{sha7(code.firstSeenHead)}</span> on {dayW(code.firstSeenAt)}.
            </>
          )}{' '}
          {code.comparison && (
            <>
              Everything below is compared with {branch}
              {tip7 && (
                <>
                  {' '}
                  at <span className="mono">{tip7}</span>
                </>
              )}
              .
            </>
          )}
        </p>
      )}
      {code.checking && (
        <p className="hint" role="status">
          Checking…
        </p>
      )}
      {msg && (
        <p className="callout warn" role="alert">
          {msg}
        </p>
      )}
      {banner}
      {links.length === 0 ? (
        <p className="empty">
          {(code.note ?? 'The tracker has no code links for this bug yet.').replace(/\.?$/, '.')} Nothing here is a statement that the bug has no code. A person can link a file.
        </p>
      ) : (
        <>
          <Fold title={`Suspected: the code files the bug text names (${sus.length})`} phone={phone}>
            {sus.length === 0 && <p className="empty">The text names no code file.</p>}
            {group(loud)}
            {quiet.length > 0 && (
              <details className="d4 quiet" data-k={`quiet|${bug.id}`}>
                <summary>{plural(quiet.length, 'file')} with no change since the bug was logged</summary>
                {group(quiet)}
              </details>
            )}
            {code.alsoNamed.length > 0 && (
              <p className="alson">
                <b>Also named in the text</b> (documents and specs, not code):{' '}
                {code.alsoNamed.map((p, i) => (
                  <span key={p}>
                    {i > 0 && ', '}
                    <span className="mono">{p}</span>
                  </span>
                ))}
              </p>
            )}
          </Fold>
          <Fold title={`Confirmed: the files the fix changed (${conf.length})`} phone={phone}>
            {conf.length > 0 ? group(conf) : <p className="empty">The bug is not fixed, so no fix commit has changed any file yet. When it is, the files the fix changed appear here, apart from the ones the text names.</p>}
          </Fold>
        </>
      )}
      <details className="d4" data-k="help|code">
        <summary>About this section</summary>
        <ul className="helpl">
          <li>Files come from the bug text (a path in backticks that exists in the repository at the commit where the bug was logged) and from the fix commit. A line says &quot;typed by you&quot; when a person typed it; the others were found automatically. Documents the text names are listed apart, so &quot;suspected&quot; means code.</li>
          <li>&quot;Changed&quot; asks git which commits touched each file after the bug was logged, following renames. It does not count other commits. A glyph says what kind: a green check only for no change, an amber ! when the lines the bug names changed, an outline ~ when the file changed elsewhere, and a neutral i for information (a fixed bug, a move).</li>
          <li>
            <b>Expect some false prompts.</b> A change near the lines, or one that has nothing to do with the bug, still asks for a re-check. Re-checking never closes a bug and never changes its severity.
          </li>
          <li>The fix commit&apos;s files are shown apart from the suspected ones; a bug can be fixed with the suspected file unchanged, and a suspected file the fix changed says so.</li>
          <li>
            The comparison branch is <span className="mono">{branch}</span> (the branch of the release that holds the bug, when it holds one; never a released branch).
          </li>
        </ul>
      </details>
      {linking && <LinkFileDialog bug={bug} known={links.map((l) => `${l.path}|${l.lines ?? ''}|${l.symbol ?? ''}`)} onClose={() => setLinking(false)} onDone={load} tip={tip7} form={form} setForm={setForm} />}
    </section>
  );
}

type LinkForm = { path: string; lines: string; err: string };
function LinkFileDialog({ bug, known, onClose, onDone, tip, form, setForm }: { bug: { id: string; title: string }; known: string[]; onClose: () => void; onDone: () => Promise<void>; tip?: string; form: LinkForm; setForm: (f: LinkForm) => void }) {
  const { write } = useStore();
  // the typed text and the refusal live in the section (it keeps them if a refresh draws the dialog again)
  const { path, lines, err } = form;
  const setPath = (v: string) => setForm({ ...form, path: v, err: '' });
  const setLines = (v: string) => setForm({ ...form, lines: v, err: '' });
  const setErr = (v: string) => setForm({ ...form, err: v });
  const [work, setWork] = useState(false);
  const submit = async () => {
    if (work) return;
    const p = path.trim();
    if (!p) return setErr('Give the path of a file in the repository.');
    if (/^\/|\.\.|\\|^\.git\//.test(p)) return setErr('A path is written from the top of the repository: no leading /, no .., no backslash.');
    const ln = lines.trim();
    const isRange = /^\d+(-\d+)?$/.test(ln);
    if (known.includes(`${p}|${isRange ? ln : ''}|${ln && !isRange ? ln : ''}`)) return setErr('This file is linked already.');
    setWork(true);
    const r = await write('linkBugFile', { id: bug.id, path: p, lines: isRange ? ln : null, symbol: ln && !isRange ? ln : null, confirmed: false }, () => ({
      lead: 'Linked:',
      text: ` ${p}. It is marked "typed by you". Commits are counted from ${tip || 'the branch tip'}.`,
      hist: true,
    }));
    setWork(false);
    if (!r.ok) return setErr(r.message);
    await onDone();
    onClose();
  };
  return (
    <Dlg
      title="Link a file to the bug"
      cls="x-wide"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn quiet" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={work} onClick={() => void submit()}>
            Link the file
          </button>
        </>
      }
    >
      <div className="r4-dlg" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p className="sub">{bug.title}</p>
        <p className="muted">Use this for what the bug text does not name. A link you type is marked &quot;typed by you&quot;.</p>
        <div>
          <label className="lab" htmlFor="lpath">
            File path in the repository
          </label>
          <input id="lpath" className="field mono" value={path} onChange={(e) => setPath(e.target.value)} placeholder="packages/ui/src/components/Tooltip/Tooltip.tsx" autoComplete="off" />
        </div>
        <div>
          <label className="lab" htmlFor="llines">
            Lines or function (optional)
          </label>
          <input id="llines" className="field" value={lines} onChange={(e) => setLines(e.target.value)} placeholder="116-134, or a function name" autoComplete="off" />
        </div>
        {err && (
          <p className="r4err" role="alert">
            {err}
          </p>
        )}
      </div>
    </Dlg>
  );
}

/* ───────────────────────── the Code section of an initiative, an item or a work item ───────────────────────── */

const inList = (name: string | null, folder: string | null, list: string[]): boolean => list.some((o) => o === name || o === folder || (folder && o.endsWith('/') && folder.startsWith(o)) || (name && o.endsWith('/') && name.startsWith(o)));

export function RecordCodeSection({ id, kind, readonly }: { id: string; kind: 'initiative' | 'item' | 'work'; readonly: boolean }) {
  const { version, outage } = useStore();
  const model = useModel();
  const phone = usePhone();
  const [code, setCode] = useState<RecordCode | null>(null);
  const [err, setErr] = useState('');
  const [area, setArea] = useState(false);
  const gen = useRef(0);
  const load = useCallback(async () => {
    const g = ++gen.current;
    try {
      const c = await loadRecordCode(id);
      if (g === gen.current) {
        setCode(c);
        setErr('');
      }
    } catch (e) {
      if (g === gen.current) setErr(e instanceof Error ? e.message : 'The code could not be read.');
    }
  }, [id]);
  useEffect(() => {
    setCode(null);
  }, [id]);
  useEffect(() => {
    void load();
  }, [load, version]);
  const ro = readonly || !!outage || kind === 'work';
  const what = kind === 'initiative' ? 'this initiative' : kind === 'item' ? 'this item' : 'this work item';
  if (!code)
    return (
      <section className="r4 r4-sec icode" aria-labelledby="icode-h" data-r4="icode">
        <div className="r4-ph">
          <h2 id="icode-h">Code</h2>
        </div>
        <p className="empty" role={err ? 'alert' : 'status'}>
          {err ? `The code of ${what} could not be read: ${err}` : 'Checking…'}
        </p>
      </section>
    );
  const expected = code.expectedArea.map((a) => a.name);
  const outside = code.outsideExpected;
  const named = code.packages.filter((p) => p.name);
  const loose = code.packages.filter((p) => !p.name);
  // D1: the server judges every row with ONE rule (`inside`), and `outsideExpected` is the list of the rows that are not inside: the page
  // draws what it is told and never works out "inside" a second way.
  type Kid = { folder: string; files: number; commits: number; inside: boolean | null };
  type Row = { key: string; name: string; files: number; commits: number; features?: number; featureRefs: { id: string; description: string }[]; inside: boolean | null; kids?: Kid[]; mono: boolean };
  const rows: Row[] = named
    .map((p) => ({ key: p.name!, name: p.name!, files: p.files, commits: p.commits, ...(p.features !== undefined ? { features: p.features } : {}), featureRefs: p.featureRefs ?? [], inside: expected.length ? (p.inside ?? null) : null, mono: true }))
    .sort((a, b) => b.files - a.files);
  if (loose.length) {
    const kids: Kid[] = loose
      .flatMap((p) => (p.folders && p.folders.length ? p.folders.map((f) => ({ folder: f.folder, files: f.files, commits: 0, inside: expected.length ? f.inside : null })) : [{ folder: p.folder ?? '(top of the repository)', files: p.files, commits: p.commits, inside: expected.length ? (p.inside ?? null) : null }]))
      .sort((a, b) => b.files - a.files);
    const ins = loose.map((p) => p.inside ?? null);
    rows.push({ key: NOPKG, name: NOPKG, files: loose.reduce((n, p) => n + p.files, 0), commits: loose.reduce((n, p) => n + p.commits, 0), featureRefs: [], inside: expected.length && ins.every((x) => x !== null) ? ins.every((x) => x === true) : null, kids, mono: false });
  }
  const tag = (inside: boolean | null) => (inside === true ? <span className="chip on">in the expected area</span> : inside === false ? <span className="chip warnc">outside the expected area</span> : null);
  const cut = phone && rows.length > 5 ? 5 : rows.length;
  const head = (x: Row) => (
    <>
      <span className={`${x.mono ? 'mono ' : ''}pkn`}>{x.name}</span>
      <span className="pkc">
        {plural(x.files, 'file')} · {plural(x.commits, 'commit')}
        {x.features !== undefined && ` · ${plural(x.features, 'feature')}`}
      </span>
      {tag(x.inside)}
    </>
  );
  const rowLi = (x: Row) => (
    <li key={x.key} className="pkrow">
      {x.featureRefs.length > 0 ? (
        // D4: a package that owns features opens to name them (each cut description has its own "more")
        <details className="pkd" data-pkg={x.name}>
          <summary className="pks">{head(x)}</summary>
          <ul className="pkf">
            {x.featureRefs.map((f) => (
              <li key={f.id}>
                <a href={hashOf('features', f.id)} className="mono">
                  {f.id}
                </a>{' '}
                <MoreText className="muted" text={cleanText(f.description)} max={120} what={`the description of ${f.id}`} />
              </li>
            ))}
          </ul>
        </details>
      ) : (
        head(x)
      )}
      {x.kids && (
        <ul className="kids" style={{ flexBasis: '100%', margin: '2px 0 4px 16px', fontSize: 'var(--fs-s)', listStyle: 'none', padding: 0 }}>
          {x.kids.map((k) => (
            <li key={k.folder} style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', padding: '2px 0' }}>
              <span className="mono">{k.folder}</span> <span className="muted">{plural(k.files, 'file')}</span> {tag(k.inside)}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
  const outsideNames = outside.slice(0, 4).map((n) => {
    const r = rows.find((x) => x.name === n) ?? rows.find((x) => x.kids?.some((k) => k.folder === n));
    const k = r?.kids?.find((q) => q.folder === n);
    const f = k?.files ?? r?.files;
    return f ? `${n} (${plural(f, 'file')})` : n;
  });
  const items = kind === 'initiative' ? model.itemsOf(id) : [];
  return (
    <section className="r4 r4-sec icode" aria-labelledby="icode-h" data-r4="icode">
      <div className="r4-ph">
        <h2 id="icode-h">Code</h2>
      </div>
      <p className="lead2">
        {code.commits ? `${plural(code.commits, 'commit')} touched ${plural(code.files, 'file')} in ${plural(named.length, 'package')}${loose.length ? `, and ${plural(loose.reduce((n, p) => n + p.files, 0), 'file')} in no package` : ''}.` : `No commit has been found for the work of ${what} yet.`}
        {code.fromBranch ? (
          <>
            {' '}
            The link comes from the branches of its work: no commit carries a <span className="mono">Work:</span> line yet, because the commit rule has not started in this repository. So this is thin, and it grows without anyone typing.
          </>
        ) : null}
      </p>
      {code.fromBranch && <span className="chip">from the branch</span>}
      {code.note && <p className="hint">{code.note}</p>}
      {kind !== 'work' && (
        <p className="intent">
          {expected.length ? (
            <>
              <b>Meant to touch:</b> {expected.map((e, i) => (<span key={e}>{i > 0 && ', '}<span className="mono">{e}</span></span>))}{' '}
              <span className="muted">(an intention a person set, not a measurement)</span>
              {!ro && (
                <button type="button" className="btn small quiet" onClick={() => setArea(true)}>
                  Change…<span className="sr"> the expected area</span>
                </button>
              )}
            </>
          ) : (
            <>
              <span className="muted">No expected area is set.</span>
              {!ro && (
                <button type="button" className="btn small" onClick={() => setArea(true)}>
                  Set one…
                </button>
              )}
            </>
          )}
        </p>
      )}
      {expected.length > 0 && code.packages.length > 0 && (outside.length ? (
        <div className="callout warn" role="status">
          <p>
            <b>Touched code outside its expected area:</b> {outsideNames.join(', ')}
            {outside.length > 4 ? ` and ${outside.length - 4} more` : ''}. That is a prompt to look, not a verdict: tests and shared components are often outside on purpose.
          </p>
        </div>
      ) : (
        <div className="callout ok">
          <p>All the code touched is inside the expected area.</p>
        </div>
      ))}
      {rows.length > 0 ? (
        <>
          <ul className="pklist">{rows.slice(0, cut).map(rowLi)}</ul>
          {cut < rows.length && (
            <details className="d4">
              <summary>Show the other {rows.length - cut} packages</summary>
              <ul className="pklist">{rows.slice(cut).map(rowLi)}</ul>
            </details>
          )}
        </>
      ) : (
        <p className="empty">Nothing to show: the work of {what} has no commits in git that the tracker can find.</p>
      )}
      <details className="d4" data-k="help|icode">
        <summary>About this section</summary>
        <ul className="helpl">
          <li>Packages and files come from the commits of the work&apos;s branches. Nobody links them.</li>
          <li>&quot;Meant to touch&quot; is a person&apos;s intention; &quot;touched&quot; is what git shows. Neither is stored as the other.</li>
          <li>Commits made before the commit rule started are listed here only when they name a work item or a bug, or when they are on the work&apos;s branch.</li>
        </ul>
      </details>
      {area && <AreaDialog id={id} kind={kind} code={code} expected={expected} itemIds={items.filter((i) => i.status === 'planned' || i.status === 'in-progress').map((i) => i.id)} onClose={() => setArea(false)} onDone={load} />}
    </section>
  );
}

function AreaDialog({ id, kind, code, expected, itemIds, onClose, onDone }: { id: string; kind: string; code: RecordCode; expected: string[]; itemIds: string[]; onClose: () => void; onDone: () => Promise<void> }) {
  const { write } = useStore();
  const opts = [...new Set([...code.packages.map((p) => p.name ?? p.folder).filter((x): x is string => !!x), ...expected])];
  const [sel, setSel] = useState<string[]>(expected);
  const [more, setMore] = useState('');
  const [err, setErr] = useState('');
  const [work, setWork] = useState(false);
  const targets = kind === 'initiative' ? itemIds : [id];
  const submit = async () => {
    if (work) return;
    const want = new Set(sel);
    const extra = more.trim();
    if (extra) want.add(extra);
    const add = [...want].filter((a) => !expected.includes(a));
    const drop = expected.filter((a) => !want.has(a));
    if (!add.length && !drop.length) return onClose();
    if (!targets.length) return setErr('This initiative has no planned or running item to hold an expected area.');
    setWork(true);
    setErr('');
    const jobs: [string, string, string][] = [
      ...drop.flatMap((a) => targets.map((t) => ['removeExpectedArea', t, a] as [string, string, string])),
      ...add.map((a) => ['setExpectedArea', targets[0]!, a] as [string, string, string]),
    ];
    for (let k = 0; k < jobs.length; k++) {
      const [name, target, area] = jobs[k]!;
      const last = k === jobs.length - 1;
      const r = await write(name, { id: target, area }, last ? () => ({ lead: 'Expected area saved:', text: ` ${[...want].join(', ') || 'none'}. It is an intention. It was set on ${targets[0]}.`, hist: true }) : undefined);
      if (!r.ok) {
        setWork(false);
        setErr(`${r.message}${k > 0 ? ' The earlier changes were saved.' : ''}`);
        await onDone();
        return;
      }
    }
    setWork(false);
    await onDone();
    onClose();
  };
  return (
    <Dlg
      title="Expected area"
      cls="x-wide"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn quiet" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={work} onClick={() => void submit()}>
            Save the expected area
          </button>
        </>
      }
    >
      <div className="r4-dlg" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p className="sub">Where this {kind === 'initiative' ? "initiative's items are" : 'item is'} meant to touch code. It is an intention, set by a person. It changes nothing else.</p>
        <fieldset className="dests">
          <legend className="sr">Packages and folders</legend>
          {opts.map((o) => (
            <label key={o} className={`chk${sel.includes(o) ? ' on' : ''}`}>
              <input type="checkbox" checked={sel.includes(o)} onChange={() => setSel((s) => (s.includes(o) ? s.filter((x) => x !== o) : [...s, o]))} />
              <span className="mono">{o}</span>
            </label>
          ))}
          {opts.length === 0 && <p className="muted" style={{ padding: 12 }}>No package has been touched yet. Type one below.</p>}
        </fieldset>
        <div>
          <label className="lab" htmlFor="anew">
            Another package or folder (a folder ends with /)
          </label>
          <input id="anew" className="field" value={more} onChange={(e) => setMore(e.target.value)} placeholder="for example @my-org/results or src/" autoComplete="off" />
        </div>
        {err && (
          <p className="r4err" role="alert">
            {err}
          </p>
        )}
      </div>
    </Dlg>
  );
}
