// Round 4, slice 2: research. The "Research" section of a record (feature, initiative, item, work, bug, decision), "Add research", the
// Research page grouped by subject, one research note with its README, and "Replaced by". Boards: r4-9-research (a).
// Titles, summaries and locations are plain text. A README is markdown from a repository: it is rendered with no HTML, no images,
// only http and https links (opened with rel="noopener noreferrer nofollow", the host shown beside the text), control and
// bidirectional characters removed (SECURITY-S2 I1).
import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { createPortal } from 'react-dom';
import { Dlg } from '../r3ui.tsx';
import { goReplace, hashOf, stableHash, useRoute } from '../hash.ts';
import { capital, cleanText, hostOf, loadFeatures, loadResearchAbout, loadResearchList, loadResearchPage, loadVaultRoots, LOC_WORD, plainText, safeHref, type ResearchAbout, type ResearchPage, type ResearchRow } from '../r4feat.ts';
import { highlightParts, indexRows, kindsOf, projectsOf, searchRows, snippet, whereText, wordsOf, type Filters } from '../researchfind.ts';
import { flat, useRecordSearch, type Hit } from './r4comments.tsx';
import { usePhone } from '../phone.tsx';
import { useStore } from '../store.tsx';
import { plural } from '../ui.tsx';
import { MoreText } from './r4more.tsx';
import { dayWord } from '../plain.ts';

export { dayWord };
const cut = (t: string, n: number): string => {
  if (t.length <= n) return t;
  const c = t.slice(0, n - 1);
  const at = c.lastIndexOf(' ');
  return `${(at > n * 0.5 ? c.slice(0, at) : c).trimEnd()}…`;
};

/* ───────────────────────── the README, rendered safely ───────────────────────── */

export function ReadmeView({ text, title }: { text: string; title: string }) {
  const clean = useMemo(() => cleanText(text), [text]);
  return (
    <article className="readme" aria-label={`README of ${title}`}>
      <Markdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        urlTransform={(u) => (safeHref(u) ?? '')}
        components={{
          a: ({ node: _n, href, children }) => {
            const ok = safeHref(href);
            return ok ? (
              <>
                <a href={ok} target="_blank" rel="noopener noreferrer nofollow">
                  {children}
                </a>
                <span className="muted"> ({hostOf(ok)})</span>
              </>
            ) : (
              <span>{children}</span>
            );
          },
          img: ({ node: _n, alt }) => <span className="muted">[picture not loaded{alt ? `: ${cleanText(String(alt))}` : ''}]</span>,
          // D1: a GFM table is a table; it scrolls inside its own box when it is wider than the page
          table: ({ node: _n, children }) => (
            <div className="rd-tbl" role="region" aria-label="Table in the README" tabIndex={0}>
              <table>{children}</table>
            </div>
          ),
          h1: ({ node: _n, children }) => <h2>{children}</h2>,
          h2: ({ node: _n, children }) => <h3>{children}</h3>,
          h3: ({ node: _n, children }) => <h4>{children}</h4>,
          h4: ({ node: _n, children }) => <h5>{children}</h5>,
          h5: ({ node: _n, children }) => <h5>{children}</h5>,
          h6: ({ node: _n, children }) => <h5>{children}</h5>,
        }}
      >
        {clean}
      </Markdown>
    </article>
  );
}

/* ───────────────────────── where it lives ───────────────────────── */

export function Where({ r }: { r: ResearchRow }) {
  const l = r.location;
  if (l.kind === 'web') return <span><span className="mono">{hostOf(l.url)}</span> <span className="muted">(a web address)</span></span>;
  if (l.kind === 'vault') return <span><span className="mono">{cleanText(l.text)}</span> <span className="muted">(a vault)</span></span>;
  return (
    <span>
      <span className="mono">{cleanText(l.text)}</span>
      {l.gone && <span className="chip warnc"> not at the reference any more</span>}
    </span>
  );
}
const openLink = (r: ResearchRow): ReactNode => {
  const href = r.location.kind === 'web' ? safeHref(r.location.url) : null;
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow">
      Open<span className="sr"> {r.title} in a new tab</span>
    </a>
  ) : (
    <a href={hashOf('research', r.id)}>
      Open<span className="sr"> {r.title}</span>
    </a>
  );
};

/* ───────────────────────── one row ───────────────────────── */

function RRow({ r, here, canAct, onConfirm, onDismiss, busy }: { r: ResearchRow; here: string; canAct: boolean; onConfirm: (r: ResearchRow) => void; onDismiss: (r: ResearchRow) => void; busy: boolean }) {
  const sug = r.link === 'suggested';
  const old = r.state === 'superseded';
  return (
    <li className={`rrow${sug ? ' sug' : ''}${old ? ' old' : ''}`}>
      <div className="rh">
        <a className="rtt" href={hashOf('research', r.id)}>
          {cleanText(r.title)}
        </a>{' '}
        <span className="mono muted">{r.id}</span> <span className="muted">{dayWord(r.date)}</span> <span className="chip">{LOC_WORD[r.location.kind] ?? r.location.kind}</span>
        {old && (
          <span className="chip warnc">
            replaced{r.supersededBy ? <> by <a href={hashOf('research', r.supersededBy)}>{r.supersededBy}</a></> : ''}
          </span>
        )}
      </div>
      <p className="rs">
        <MoreText text={plainText(r.summary)} max={230} what={`the summary of ${r.title}`} />
      </p>
      <p className="rw muted">
        Where it lives: <Where r={r} /> · {openLink(r)}
      </p>
      {sug && (
        <p className="rsg">
          <i className="g g-tilde" aria-hidden="true" />
          <span>
            <b>Suggested.</b> {r.source === 'readme' ? 'Its text names this record' : 'Its text names this record'}. Nobody has confirmed it.{' '}
            {canAct && (
              <>
                <button type="button" className="btn small" disabled={busy} onClick={() => onConfirm(r)}>
                  Confirm<span className="sr"> {r.title} is about this record</span>
                </button>{' '}
                <button type="button" className="btn small quiet" disabled={busy} onClick={() => onDismiss(r)}>
                  Dismiss<span className="sr"> the suggestion {r.id} for {here}</span>
                </button>
              </>
            )}
          </span>
        </p>
      )}
    </li>
  );
}

/* ───────────────────────── the section on a record ───────────────────────── */

export function ResearchSection({ id, kind, name, rows: given }: { id: string; kind: string; name?: string; rows?: ResearchRow[] }) {
  const { version, ro, write } = useStore();
  const [rows, setRows] = useState<ResearchRow[] | null>(given ?? null);
  const [err, setErr] = useState('');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (given && tick === 0) {
      setRows(given);
      return;
    }
    let dead = false;
    loadResearchAbout(id).then(
      (r) => !dead && (setRows(r), setErr('')),
      (e: unknown) => !dead && setErr(e instanceof Error ? e.message : 'The research could not be read.'),
    );
    return () => {
      dead = true;
    };
  }, [id, version, tick, given]);
  const act = async (r: ResearchRow, name_: 'researchAlso' | 'researchRemove', lead: string, text: string) => {
    setBusy(true);
    const res = await write(name_, { id: r.id, target: id }, () => ({ lead, text, hist: true }));
    setBusy(false);
    if (!res.ok) setErr(res.message);
    else setTick((t) => t + 1);
  };
  const linked = (rows ?? []).filter((r) => r.link !== 'suggested');
  const sug = (rows ?? []).filter((r) => r.link === 'suggested');
  const hid = `rs-h-${id}`;
  return (
    <section className="rsec r4" id={`research-${id}`} aria-labelledby={hid}>
      <div className="r4-ph">
        <h2 id={hid}>
          Research{rows && rows.length > 0 ? <span className="n">{rows.length}</span> : null}
        </h2>
        {!ro && (
          <button type="button" className="btn small" onClick={() => setAdding(true)}>
            Add research<span className="sr"> about this {kind}</span>
          </button>
        )}
      </div>
      {err && (
        <p className="err" role="alert">
          {err}
        </p>
      )}
      {rows === null && !err && <p className="muted" role="status">Reading the research…</p>}
      {rows && linked.length > 0 && (
        <ul className="rlist">
          {linked.map((r) => (
            <RRow key={r.id} r={r} here={id} canAct={!ro} busy={busy} onConfirm={() => undefined} onDismiss={() => undefined} />
          ))}
        </ul>
      )}
      {rows && linked.length === 0 && <p className="empty">No research is saved about this yet. Add what you or an agent learned, and where it lives.</p>}
      {rows && sug.length === 0 && (
        <p className="hint rsug-none">
          <b>Suggested:</b> none. A suggestion appears when a research text names this record; it stays a suggestion until you confirm it.
        </p>
      )}
      {sug.length > 0 && (
        <>
          <h3 className="sub-h">Suggested ({sug.length})</h3>
          <p className="hint">Found in the research texts. They stay suggestions until you confirm them.</p>
          <ul className="rlist">
            {sug.map((r) => (
              <RRow
                key={r.id}
                r={r}
                here={id}
                canAct={!ro}
                busy={busy}
                onConfirm={(x) => void act(x, 'researchAlso', 'Confirmed.', ` ${x.id} is about ${name || id}.`)}
                onDismiss={(x) => void act(x, 'researchRemove', 'Dismissed.', ` ${x.id} is no longer suggested for ${name || id}.`)}
              />
            ))}
          </ul>
        </>
      )}
      {adding && <AddResearchDialog about={id} aboutLabel={name || id} onClose={() => setAdding(false)} onDone={() => setTick((t) => t + 1)} />}
    </section>
  );
}

/* ───────────────────────── Add research ───────────────────────── */

let featureCache: { id: string; description: string }[] | null = null;
function useFeatureHits(q: string, exclude: Set<string>): Hit[] {
  const [list, setList] = useState(featureCache);
  const want = q.trim().length > 0;
  useEffect(() => {
    if (!want || featureCache) return;
    let dead = false;
    loadFeatures().then(
      (v) => {
        featureCache = v.domains.flatMap((d) => d.rows.map((x) => ({ id: x.id, description: x.description })));
        if (!dead) setList(featureCache);
      },
      () => undefined,
    );
    return () => {
      dead = true;
    };
  }, [want]);
  return useMemo(() => {
    const words = q.toLowerCase().split(/[\s,]+/).map(flat).filter(Boolean);
    if (!words.length || !list) return [];
    return list
      .filter((f) => !exclude.has(f.id) && words.every((w) => flat(`${f.id} ${f.description}`).includes(w)))
      .slice(0, 8)
      .map((f) => ({ id: f.id, kind: 'Feature', title: f.description }));
  }, [q, list, exclude]);
}

/** The "about" picker: the records the tracker knows and the registry's features, found by id or words, punctuation ignored. */
export function AboutPicker({ chosen, onAdd, label, onText }: { chosen: string[]; onAdd: (h: Hit) => void; label: string; onText?: (q: string) => void }) {
  const [q, setQ] = useState('');
  useEffect(() => onText?.(q), [q]); // eslint-disable-line react-hooks/exhaustive-deps
  const ex = useMemo(() => new Set(chosen), [chosen]);
  const recs = useRecordSearch(q, ex);
  const feats = useFeatureHits(q, ex);
  const res = [...feats, ...recs].slice(0, 12);
  return (
    <>
      <label className="lab" htmlFor="rsaq">
        {label}
      </label>
      <input id="rsaq" className="field" value={q} onChange={(e) => setQ(e.target.value)} placeholder="a feature id, an initiative, a bug" autoComplete="off" />
      {q.trim() && (
        <ul className="res" aria-label="Matching records">
          {res.map((r) => (
            <li key={`${r.kind}${r.id}`}>
              <button type="button" className="resrow" aria-label={`Add ${r.id}, ${r.title || r.kind}`} onClick={() => { onAdd(r); setQ(''); }}>
                <span className="chip">{r.kind}</span>
                <span className="t">
                  {cut(r.title || r.id, 80)}
                  <br />
                  <span className="mono muted idw">{r.id}</span>
                </span>
                <span className="addw" aria-hidden="true">
                  Add
                </span>
              </button>
            </li>
          ))}
          {!res.length && <li className="muted">Nothing matches.</li>}
        </ul>
      )}
    </>
  );
}

function AddResearchDialog({ about, aboutLabel, onClose, onDone }: { about: string; aboutLabel: string; onClose: () => void; onDone: () => void }) {
  const { write } = useStore();
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<'repo' | 'web' | 'vault'>('repo');
  const [loc, setLoc] = useState('');
  const [root, setRoot] = useState('');
  const [roots, setRoots] = useState<string[] | null>(null);
  useEffect(() => {
    let dead = false;
    loadVaultRoots().then(
      (r) => !dead && (setRoots(r), setRoot((x) => x || r[0] || '')),
      () => !dead && setRoots([]),
    );
    return () => {
      dead = true;
    };
  }, []);
  const [summary, setSummary] = useState('');
  const [also, setAlso] = useState<Hit[]>([]);
  const [typed, setTyped] = useState('');
  const [dup, setDup] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const subjects = [about, ...also.map((a) => a.id)];
  const names = [aboutLabel, ...also.map((a) => a.title || a.id)];
  const nameList = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? '');
  const submit = async () => {
    if (busy) return;
    const t = title.trim();
    const l = loc.trim();
    setDup(null);
    if (!t) return setErr('Give the note a title.');
    if (!l) return setErr(kind === 'web' ? 'Give the web address.' : kind === 'vault' ? 'Give the path inside the vault.' : 'Give the path in the repository.');
    // G5: a subject typed in "Also about" but not picked is never dropped without a word
    if (typed.trim()) return setErr(`You typed "${typed.trim()}" in "Also about" but did not pick a record. Pick a match to add it, or clear the box, then save again.`);
    if (kind === 'vault' && !root) return setErr('No vault root is set in the settings, so a vault note cannot be added here. Add one under vault_roots in the tracker settings.');
    const location = kind === 'vault' ? `vault:${root}/${l.replace(/^\/+/, '')}` : l;
    setBusy(true);
    setErr('');
    const r = await write('addResearch', { title: t, location, summary: summary.trim() || null, about: subjects }, (d) => ({
      lead: 'Research added.',
      text: ` ${d.id ?? ''} is saved about ${nameList}. The tracker keeps the location and the summary, not a copy.`,
      hist: true,
    }));
    setBusy(false);
    if (!r.ok) {
      // G6: the address (or file) is held by a note already: offer to add these subjects to that note, here
      const held = /^(R-\d+) already holds/.exec(r.message);
      if (held) setDup(held[1]!);
      return setErr(r.message.replace(/: add the subjects to it with dragsilk research .*$/, '.'));
    }
    onDone();
    onClose();
  };
  const addToExisting = async (id: string) => {
    if (busy) return;
    setBusy(true);
    setErr('');
    for (const [i, target] of subjects.entries()) {
      const last = i === subjects.length - 1;
      const r = await write('researchAlso', { id, target }, () => (last ? { lead: 'Added.', text: ` ${id} is now about ${nameList}. Nothing new was saved.`, hist: true } : null));
      if (!r.ok) {
        setBusy(false);
        return setErr(`${id} could not take ${target}: ${r.message}`);
      }
    }
    setBusy(false);
    onDone();
    onClose();
  };
  return createPortal(
    <div style={{ display: 'contents' }} onKeyDown={(e) => e.stopPropagation()}>
      <Dlg
        title="Add research"
        cls="x-wide"
        onClose={onClose}
        focus="#rstitle"
        footer={
          <>
            <button type="button" className="btn quiet" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => void submit()}>
              Add research
            </button>
          </>
        }
      >
        <div className="r4-dlg" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="fld">
            <label className="lab" htmlFor="rstitle">
              Title (one line)
            </label>
            <input id="rstitle" className="field" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} autoComplete="off" />
          </div>
          <fieldset className="dests">
            <legend className="lab">Where does it live?</legend>
            {(
              [
                ['repo', 'A file or folder in a repository'],
                ['web', 'A web address'],
                ['vault', 'A note in a vault'],
              ] as const
            ).map(([k, w]) => (
              <label key={k} className={`r4tg${kind === k ? ' on' : ''}`}>
                <input type="radio" name="rskind" checked={kind === k} onChange={() => setKind(k)} />
                <span>{w}</span>
              </label>
            ))}
          </fieldset>
          {kind === 'vault' && (
            <div className="fld">
              <label className="lab" htmlFor="rsroot">
                Vault root (a name from the settings)
              </label>
              {roots && roots.length > 0 ? (
                <select id="rsroot" className="field mono" value={root} onChange={(e) => setRoot(e.target.value)}>
                  {roots.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              ) : (
                <p id="rsroot" className="hint" role="status">
                  {roots ? 'No vault root is set in the settings (vault_roots), so a vault note cannot be added here.' : 'Reading the vault roots…'}
                </p>
              )}
            </div>
          )}
          <div className="fld">
            <label className="lab" htmlFor="rsloc">
              {kind === 'repo' ? 'Path in the repository (a file or a topic folder)' : kind === 'web' ? 'Web address (https only, no name or password in it)' : 'Path inside the vault (never an absolute or home path)'}
            </label>
            <input id="rsloc" className="field mono" value={loc} onChange={(e) => setLoc(e.target.value)} placeholder={kind === 'repo' ? 'docs/research/my-topic' : kind === 'web' ? 'https://' : 'notes/my-note.md'} autoComplete="off" />
          </div>
          <div className="fld">
            <label className="lab" htmlFor="rssum">
              Summary (what it found, in a paragraph)
            </label>
            <textarea id="rssum" className="field" rows={3} maxLength={1000} value={summary} onChange={(e) => setSummary(e.target.value)} />
          </div>
          <div className="fld">
            <span className="lab">It is about</span>
            <div className="aboutl">
              <span className="achip">
                <span>this record: <span className="mono">{about}</span></span>
              </span>
              {also.map((a, i) => (
                <span className="achip" key={a.id}>
                  <span className="mono">{a.id}</span>
                  <button
                    type="button"
                    className="btn small quiet"
                    onClick={(e) => {
                      // G10 (WCAG 2.4.3): the button that was pressed is gone: focus goes to the next chip's Remove, else the one before, else the picker
                      const box = e.currentTarget.closest('.aboutl');
                      setAlso((x) => x.filter((y) => y.id !== a.id));
                      window.setTimeout(() => {
                        const left = [...(box?.querySelectorAll<HTMLElement>('.achip button') ?? [])].filter((b) => b.isConnected);
                        (left[Math.min(i, left.length - 1)] ?? document.getElementById('rsaq'))?.focus();
                      }, 0);
                    }}
                  >
                    Remove<span className="sr"> {a.id}</span>
                  </button>
                </span>
              ))}
            </div>
            <AboutPicker chosen={[about, ...also.map((a) => a.id)]} onAdd={(h) => setAlso((x) => [...x, h])} label="Also about… (find a record)" onText={setTyped} />
          </div>
          {err && (
            <p className="err" role="alert">
              {err}
            </p>
          )}
          {dup && (
            <p>
              <button type="button" className="btn" disabled={busy} onClick={() => void addToExisting(dup)}>
                Add these subjects to {dup}
              </button>{' '}
              <a href={hashOf('research', dup)}>Open {dup}</a>
            </p>
          )}
        </div>
      </Dlg>
    </div>,
    document.body,
  );
}

/* ───────────────────────── the Research page and one note ───────────────────────── */

export function ResearchPageView() {
  const route = useRoute();
  return <div className="r3">{route.id ? <ResearchNote id={route.id} /> : <ResearchList />}</div>;
}

const KIND_ORDER = ['feature', 'domain', 'initiative', 'item', 'work', 'bug', 'decision', 'release'];

/** Text with the matched words marked. */
export function Hl({ text, q }: { text: string; q: string }) {
  return (
    <>
      {highlightParts(text, q).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <Fragment key={i}>{p.text}</Fragment>))}
    </>
  );
}

function FoundRow({ r, a, q, flatList }: { r: ResearchRow; a?: ResearchAbout | undefined; q: string; flatList: boolean }) {
  const subjects = (r.about ?? []).filter((x) => x.state !== 'dismissed');
  const place = whereText(r);
  return (
    <li className={`rrow${a?.state === 'suggested' ? ' sug' : ''}${r.state === 'superseded' ? ' old' : ''}`}>
      <div className="rh">
        <a className="rtt" href={hashOf('research', r.id)}>
          <span>
            <Hl text={cleanText(r.title)} q={q} />
          </span>
        </a>{' '}
        <span className="mono muted">
          <Hl text={r.id} q={q} />
        </span>{' '}
        <span className="muted">{dayWord(r.date)}</span> <span className="chip">{LOC_WORD[r.location.kind] ?? r.location.kind}</span>
        {a?.state === 'suggested' && <span className="chip warnc">suggested</span>}
        {r.state === 'superseded' && <span className="chip warnc">replaced{r.supersededBy ? ` by ${r.supersededBy}` : ''}</span>}
      </div>
      <p className="rs">
        {q ? <Hl text={snippet(plainText(r.summary), q)} q={q} /> : <MoreText text={plainText(r.summary)} max={200} what={`the summary of ${r.title}`} />}
      </p>
      {flatList && (
        <p className="rmeta muted">
          {subjects.length > 0 && (
            <span>
              About:{' '}
              {subjects.map((x, i) => (
                <Fragment key={x.id}>
                  {i > 0 && ', '}
                  <a href={stableHash(x.id)}>
                    <Hl text={`${x.id}: ${cut(cleanText(x.title), 50)}`} q={q} />
                  </a>
                </Fragment>
              ))}
              .{' '}
            </span>
          )}
          {place && (
            <span>
              Lives at <span className="mono">
                <Hl text={place} q={q} />
              </span>
              .
            </span>
          )}
        </p>
      )}
    </li>
  );
}

function ResearchList() {
  const { version } = useStore();
  const route = useRoute();
  const [rows, setRows] = useState<ResearchRow[] | null>(null);
  const [err, setErr] = useState('');
  const box = useRef<HTMLInputElement>(null);
  // the address carries the search: #/research?q=...&state=...; the box is its own state so typing never waits for the address
  const qa = route.q;
  const addr = { q: qa['q'] ?? '', state: qa['state'] ?? '', where: qa['where'] ?? '', kind: qa['kind'] ?? '', project: qa['project'] ?? '', sort: qa['sort'] === 'new' ? 'new' : 'best' };
  const [typed, setTyped] = useState(addr.q);
  useEffect(() => setTyped(addr.q), [addr.q]);
  const set = (patch: Partial<typeof addr>) => goReplace('research', '', { ...addr, ...patch, sort: (patch.sort ?? addr.sort) === 'new' ? 'new' : '' });
  useEffect(() => {
    let dead = false;
    loadResearchList().then(
      (r) => !dead && (setRows(r), setErr('')),
      (e: unknown) => !dead && setErr(e instanceof Error ? e.message : 'The research could not be read.'),
    );
    return () => {
      dead = true;
    };
  }, [version]);
  // "/" jumps to the box (the same key as Bugs and Archive), unless a field has the focus
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable))) {
        e.preventDefault();
        box.current?.focus();
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);
  const index = useMemo(() => indexRows(rows ?? []), [rows]);
  const projects = useMemo(() => projectsOf(rows ?? []), [rows]);
  const kinds = useMemo(() => kindsOf(rows ?? []), [rows]);
  const query = useDeferredValue(typed);
  const filters: Filters = { state: addr.state, where: addr.where, kind: addr.kind, project: addr.project };
  const searching = wordsOf(query).length > 0;
  const list = useMemo(() => searchRows(index, query, filters, addr.sort as 'best' | 'new'), [index, query, addr.state, addr.where, addr.kind, addr.project, addr.sort]); // eslint-disable-line react-hooks/exhaustive-deps
  const groups = useMemo(() => {
    if (searching) return [];
    const m = new Map<string, { kind: string; title: string; id: string; items: ResearchRow[] }>();
    for (const r of list) {
      const subs = (r.about ?? []).filter((a) => a.state !== 'dismissed' && (!filters.kind || a.kind === filters.kind));
      if (!subs.length) {
        const g = m.get('') ?? { kind: '', title: 'About nothing yet', id: '', items: [] };
        g.items.push(r);
        m.set('', g);
      }
      for (const a of subs) {
        const g = m.get(a.id) ?? { kind: a.kind, title: a.title, id: a.id, items: [] };
        g.items.push(r);
        m.set(a.id, g);
      }
    }
    return [...m.values()].sort((a, b) => (a.id === '' ? 1 : b.id === '' ? -1 : KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.id.localeCompare(b.id)));
  }, [list, searching]); // eslint-disable-line react-hooks/exhaustive-deps
  const filtered = !!(addr.state || addr.where || addr.kind || addr.project);
  const clearAll = () => {
    setTyped('');
    goReplace('research', '', {});
    box.current?.focus();
  };
  return (
    <div className="page c4page r4 r4f">
      <div className="x-ph">
        <h1 className="vh1">Research</h1>
        <p className="lead">What has been learned, and where it lives. {rows ? `${rows.length} notes. ` : ''}The tracker keeps the location and a summary, never a copy.</p>
      </div>
      <div className="c4find ffil" role="search" aria-label="Research">
        <label htmlFor="rq" className="sub">
          Find
        </label>
        <input
          id="rq"
          ref={box}
          className="field"
          type="search"
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            set({ q: e.target.value });
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && typed) {
              e.preventDefault();
              e.stopPropagation();
              setTyped('');
              set({ q: '' });
            }
          }}
          placeholder="Title, summary, id, subject, path or project"
          aria-keyshortcuts="/"
          autoComplete="off"
        />
        <label className="sr" htmlFor="rf-state">
          State
        </label>
        <select id="rf-state" className="field" value={addr.state} onChange={(e) => set({ state: e.target.value })}>
          <option value="">State: all</option>
          <option value="current">Current</option>
          <option value="superseded">Replaced</option>
        </select>
        <label className="sr" htmlFor="rf-where">
          Where it lives
        </label>
        <select id="rf-where" className="field" value={addr.where} onChange={(e) => set({ where: e.target.value })}>
          <option value="">Where it lives: all</option>
          <option value="repo">Repository</option>
          <option value="web">Web address</option>
          <option value="vault">Vault</option>
        </select>
        <label className="sr" htmlFor="rf-kind">
          About a
        </label>
        <select id="rf-kind" className="field" value={addr.kind} onChange={(e) => set({ kind: e.target.value })}>
          <option value="">About: anything</option>
          {kinds.map((k) => (
            <option key={k} value={k}>
              About a {k}
            </option>
          ))}
        </select>
        {projects.length > 0 && (
          <>
            <label className="sr" htmlFor="rf-project">
              Project
            </label>
            <select id="rf-project" className="field" value={addr.project} onChange={(e) => set({ project: e.target.value })}>
              <option value="">Project: all</option>
              {projects.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </>
        )}
        {searching && (
          <span className="seg" role="radiogroup" aria-label="Order">
            {(['best', 'new'] as const).map((k) => (
              <label key={k} className={addr.sort === k ? 'on' : ''}>
                <input type="radio" name="rsort" checked={addr.sort === k} onChange={() => set({ sort: k })} />
                {k === 'best' ? 'Best match' : 'Newest first'}
              </label>
            ))}
          </span>
        )}
        <span className="sub" role="status" aria-live="polite" aria-atomic="true" id="rcount">
          {rows ? `${list.length} of ${rows.length} notes` : ''}
        </span>
      </div>
      {err && (
        <p className="err" role="alert">
          {err}
        </p>
      )}
      {rows === null && !err && <p className="muted">Reading the research…</p>}
      {rows && rows.length === 0 && (
        <div className="x-box" style={{ padding: 16 }}>
          <p className="empty" id="rempty" style={{ padding: 0 }}>
            No research is saved yet. A research note is a link to something you or an agent learned and where it lives. Add one with{' '}
            <span className="mono">dragsilk research add --title &quot;...&quot; --location docs/...</span>.
          </p>
        </div>
      )}
      {rows && rows.length > 0 && list.length === 0 && (
        <div className="x-box" style={{ padding: 16 }}>
          <p className="empty" id="rempty" style={{ padding: 0 }}>
            {searching ? <>No research matches “{query.trim()}”. </> : <>No research matches. </>}
            Each word you type has to start a word of the title, summary, id, subject, path or project: try fewer or shorter words
            {filtered ? ', or clear the filters' : ''}.
          </p>
          <p>
            <button type="button" className="btn small" onClick={clearAll}>
              Clear the search and filters
            </button>
          </p>
        </div>
      )}
      {searching && list.length > 0 && (
        <ul className="rlist" aria-label="Research found">
          {list.map((r) => (
            <FoundRow key={r.id} r={r} q={query} flatList />
          ))}
        </ul>
      )}
      {groups.map((g) => (
        <section className="rgrp" key={g.id || 'none'} aria-labelledby={`rg-${g.id || 'none'}`}>
          <h2 className="rgh" id={`rg-${g.id || 'none'}`}>
            {g.id ? (
              <>
                <span className="chip">{capital(g.kind)}</span> <a href={stableHash(g.id)}>{cut(g.title || g.id, 90)}</a>
              </>
            ) : (
              g.title
            )}{' '}
            <span className="muted">{g.items.length}</span>
          </h2>
          <ul className="rlist">
            {g.items
              .slice()
              .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
              .map((r) => (
                <FoundRow key={r.id} r={r} a={(r.about ?? []).find((x) => x.id === g.id)} q="" flatList={false} />
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function ReplacedDialog({ r, onClose, onDone }: { r: ResearchPage; onClose: () => void; onDone: () => void }) {
  const { write } = useStore();
  const [rows, setRows] = useState<ResearchRow[]>([]);
  const [q, setQ] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    void loadResearchList().then(setRows, (e: unknown) => setErr(e instanceof Error ? e.message : 'The research could not be read.'));
  }, []);
  const list = rows.filter((x) => x.id !== r.id && x.state === 'current' && q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => `${x.title} ${x.id}`.toLowerCase().includes(w))).slice(0, 8);
  const pick = async (x: ResearchRow) => {
    const res = await write('researchSupersede', { id: r.id, by: x.id }, () => ({ lead: 'Marked replaced.', text: ` ${r.id} is replaced by ${x.id}. It stays here for what it recorded.`, hist: true }));
    if (!res.ok) return setErr(res.message);
    onDone();
    onClose();
  };
  return createPortal(
    <div style={{ display: 'contents' }} onKeyDown={(e) => e.stopPropagation()}>
      <Dlg title="Replaced by…" cls="x-wide" onClose={onClose} focus="#rrq" footer={<button type="button" className="btn quiet" onClick={onClose}>Cancel</button>}>
        <p className="sub">
          {r.title} <span className="mono muted">{r.id}</span>
        </p>
        <p className="hint">Pick the newer note that replaces it. This one stays, marked replaced.</p>
        <div className="fld">
          <label className="lab" htmlFor="rrq">
            Find a research note
          </label>
          <input id="rrq" className="field" value={q} onChange={(e) => setQ(e.target.value)} placeholder="words of the title" autoComplete="off" />
        </div>
        {err && <p className="err" role="alert">{err}</p>}
        <ul className="res" aria-label="Research notes">
          {list.map((x) => (
            <li key={x.id}>
              <button type="button" className="resrow" aria-label={`${x.id} replaces this note`} onClick={() => void pick(x)}>
                <span className="chip">{LOC_WORD[x.location.kind] ?? x.location.kind}</span>
                <span className="t">
                  {cut(cleanText(x.title), 80)}
                  <br />
                  <span className="mono muted idw">{x.id} · {dayWord(x.date)}</span>
                </span>
                <span className="addw" aria-hidden="true">
                  Pick
                </span>
              </button>
            </li>
          ))}
          {!list.length && <li className="muted">Nothing matches.</li>}
        </ul>
      </Dlg>
    </div>,
    document.body,
  );
}

function ResearchNote({ id }: { id: string }) {
  const { version, ro, write } = useStore();
  const phone = usePhone();
  const [r, setR] = useState<ResearchPage | null | undefined>(undefined);
  const [err, setErr] = useState('');
  const [tick, setTick] = useState(0);
  const [replacing, setReplacing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let dead = false;
    loadResearchPage(id).then(
      (x) => !dead && (setR(x), setErr('')),
      (e: unknown) => !dead && setErr(e instanceof Error ? e.message : 'The research could not be read.'),
    );
    return () => {
      dead = true;
    };
  }, [id, version, tick]);
  const reload = () => setTick((t) => t + 1);
  const act = async (name: 'researchAlso' | 'researchRemove' | 'researchSupersede', args: Record<string, unknown>, lead: string, text: string) => {
    const res = await write(name, args, () => ({ lead, text, hist: true }));
    if (!res.ok) setErr(res.message);
    else reload();
  };
  if (err && !r) return <div className="page r4 r4f"><p className="err" role="alert">{err}</p></div>;
  if (r === undefined) return <div className="page r4 r4f"><p className="muted" role="status">Reading the research…</p></div>;
  if (r === null)
    return (
      <div className="page r4 r4f">
        <p>No research {id}. <a href={hashOf('research')}>All research</a></p>
      </div>
    );
  const old = r.state === 'superseded';
  const l = r.location;
  const webHref = l.kind === 'web' ? safeHref(l.url) : null;
  return (
    <div className="page r4 r4f">
      <a className="back btn quiet small" href={hashOf('research')}>
        &#8592; Research
      </a>
      <div className="r4-ph" style={{ marginTop: 8 }}>
        <h1 className="vh1 ttl" style={{ flex: 1 }}>
          {cleanText(r.title)} <span className="mono muted">{r.id}</span>
        </h1>
        {!old && !ro && (
          <button type="button" className="btn small" onClick={() => setReplacing(true)}>
            Replaced by…<span className="sr"> another research note</span>
          </button>
        )}
      </div>
      {err && <p className="err" role="alert">{err}</p>}
      {old && (
        <div className="callout warn" role="status">
          <p>
            <b>Replaced{r.supersededBy ? <> by <a href={hashOf('research', r.supersededBy)}>{r.supersededBy}</a></> : ''}.</b> This one stays here for what it recorded.{' '}
            {!ro && (
              <button type="button" className="btn small quiet" onClick={() => void act('researchSupersede', { id: r.id, by: null }, 'Done.', ` ${r.id} is current again.`)}>
                Make it current again
              </button>
            )}
          </p>
        </div>
      )}
      <div className="box sum">
        <dl>
          <dt>Date</dt>
          <dd>{dayWord(r.date) || 'not dated'}</dd>
        </dl>
        <dl>
          <dt>Where it lives</dt>
          <dd><Where r={r} /></dd>
        </dl>
        <dl>
          <dt>Added by</dt>
          <dd>{r.origin === 'import' ? 'import from docs/research' : r.addedBy}</dd>
        </dl>
        <dl>
          <dt>State</dt>
          <dd>{old ? 'Replaced' : 'Current'}</dd>
        </dl>
      </div>
      <p className="sub body">{plainText(r.summary)}</p>
      <h2 className="sec-h">It is about ({r.about.length})</h2>
      <ul className="byrel">
        {r.about.map((a) => (
          <li key={a.id}>
            <a href={stableHash(a.id)}>{cut(cleanText(a.title || a.id), 80)}</a> <span className="chip">{capital(a.kind)}</span> <span className="mono muted">{a.id}</span>{' '}
            <span className="muted">{a.state === 'suggested' ? 'suggested, not confirmed' : a.source === 'person' ? 'added by a person' : 'confirmed'}</span>{' '}
            {!ro && a.state === 'suggested' && (
              <button type="button" className="btn small" onClick={() => void act('researchAlso', { id: r.id, target: a.id }, 'Confirmed.', ` ${r.id} is about ${a.id}.`)}>
                Confirm<span className="sr"> {a.id}</span>
              </button>
            )}{' '}
            {!ro && (
              <button type="button" className="btn small quiet" onClick={() => void act('researchRemove', { id: r.id, target: a.id }, a.state === 'suggested' ? 'Dismissed.' : 'Removed.', ` ${r.id} is no longer about ${a.id}.`)}>
                {a.state === 'suggested' ? 'Dismiss' : 'Remove'}
                <span className="sr"> {a.id}</span>
              </button>
            )}
          </li>
        ))}
        {!r.about.length && <li className="empty">Nothing yet.</li>}
      </ul>
      {!ro && (
        <p>
          <button type="button" className="btn small" onClick={() => setAdding(true)}>
            Also about…
          </button>
        </p>
      )}
      {r.badAbout.length > 0 && <p className="hint">The README names {plural(r.badAbout.length, 'record')} the tracker does not know: {r.badAbout.map(cleanText).join(', ')}.</p>}
      {l.kind === 'repo' && (
        <>
          <h2 className="sec-h">What it says</h2>
          <p className="hint">
            The README of <span className="mono">{cleanText(l.path ?? '')}</span>, read-only, through the tracker. The page shows no pictures and no HTML; a link is shown with its host. The tracker keeps no copy.
          </p>
          {r.readme ? <ReadmeView text={r.readme} title={r.title} /> : <p className="empty">{r.readmeNote ? cleanText(r.readmeNote) : l.gone ? 'The folder is not at the reference any more.' : 'This location has no README to show.'}</p>}
        </>
      )}
      {l.kind === 'web' && (
        <>
          <h2 className="sec-h">Where to read it</h2>
          <p className="sub">The tracker keeps the address and the summary only, not a copy of the page.</p>
          {webHref ? (
            <p>
              <a className="btn" href={webHref} target="_blank" rel="noopener noreferrer nofollow">
                Open {hostOf(webHref)} in a new tab
              </a>
            </p>
          ) : (
            <p className="err">The address is not a plain http or https address, so the page does not link it.</p>
          )}
        </>
      )}
      {l.kind === 'vault' && (
        <>
          <h2 className="sec-h">Where to read it</h2>
          <p className="sub">This note lives in a vault the page cannot open. Copy the path and open it there.</p>
          <p>
            <span className="mono pathbox">{cleanText(l.text)}</span>{' '}
            <button
              type="button"
              className="btn small"
              onClick={() => {
                void navigator.clipboard?.writeText(cleanText(l.text)).then(() => setCopied(true), () => undefined);
              }}
            >
              Copy path<span className="sr"> of {r.title}</span>
            </button>
            {copied && <span className="muted" role="status"> Copied.</span>}
          </p>
        </>
      )}
      {replacing && <ReplacedDialog r={r} onClose={() => setReplacing(false)} onDone={reload} />}
      {adding && <AlsoDialog r={r} onClose={() => setAdding(false)} onDone={reload} />}
      {phone && <span className="sr">end of the note</span>}
    </div>
  );
}

function AlsoDialog({ r, onClose, onDone }: { r: ResearchPage; onClose: () => void; onDone: () => void }) {
  const { write } = useStore();
  const [err, setErr] = useState('');
  const chosen = useMemo(() => r.about.map((a) => a.id), [r]);
  const add = async (h: Hit) => {
    const res = await write('researchAlso', { id: r.id, target: h.id }, () => ({ lead: 'Done.', text: ` ${r.id} is also about ${h.id}.`, hist: true }));
    if (!res.ok) return setErr(res.message);
    onDone();
    onClose();
  };
  return createPortal(
    <div style={{ display: 'contents' }} onKeyDown={(e) => e.stopPropagation()}>
      <Dlg title="Also about…" cls="x-wide" onClose={onClose} focus="#rsaq" footer={<button type="button" className="btn quiet" onClick={onClose}>Close</button>}>
        <p className="sub">{r.title}</p>
        {err && <p className="err" role="alert">{err}</p>}
        <AboutPicker chosen={chosen} onAdd={(h) => void add(h)} label="Find a record by id or title" />
      </Dlg>
    </div>,
    document.body,
  );
}
