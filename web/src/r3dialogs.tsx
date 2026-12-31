// The Round 3 dialogs: Move (with its preview and per-item ticks), Mark released, New and Edit release, Release order,
// Reopen, New initiative, Add an item, Add to an initiative, Edit initiative, Attach a bug, Jump to a record.
// The words are the design boards'; the behaviour is the prototype's.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { STAGES } from '../../src/lib/types.ts';
import type { WorkRow } from '../../src/lib/types.ts';
import { stageWord } from './derive.ts';
import { useModel, useR3, type Dialog, type Model } from './r3ctx.tsx';
import { Dlg, Sev, St } from './r3ui.tsx';
import { STATUS_WORD, REL_STATUS_WORD, holdSeverity, hhmm, plural, placeIn, placeWord, unfinished, type HistoryRow, type ItemLine } from './r3.ts';
import { hashOf, stableHash } from './hash.ts';
import { KIND_WORD, NOTHING_ELSE, matchWords, useFound } from './r4search.ts';
import { useStore, type Status } from './store.tsx';
import { backlogOf, releaseLabel, releaseName, releaseProject } from './relname.ts';
import { SummaryField } from './r5summary.tsx';
import { summaryRefusal } from './r5text.ts';

const stageIdx = (s: string): number => (STAGES as readonly string[]).indexOf(s);
const MERGED = stageIdx('merged');
const stateWord = (w: Pick<WorkRow, 'state' | 'waiting_on'>): string => (w.state === 'done' ? 'done' : w.state === 'waiting' ? (w.waiting_on === 'owner' ? 'waiting on you' : 'waiting') : w.state);
/** One line per work, the same words on the page, in the preview and in the feed: "pane-host · Brief · blocked". */
export const wline = (w: WorkRow): string => `${w.id} · ${stageWord(w.stage)} · ${stateWord(w)}`;
const lateWork = (m: Model, id: string): WorkRow[] => m.worksOf(id).filter((w) => stageIdx(w.stage) >= MERGED && w.state !== 'dropped');
const rid = (r: string): string => `to-${r}`;
const sel = (id: string): string => `#${CSS.escape(id)}`;
const roadmapHref = (item: string): string => hashOf('roadmap', '', { item, n: String(Date.now()) });

/** A submit in flight: the primary button shows the working word and is off until the answer (the dialog closes on success). */
const useBusy = (): [boolean, (f: () => Promise<unknown>) => Promise<void>] => {
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<unknown>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await f();
    } finally {
      setBusy(false);
    }
  };
  return [busy, run];
};

const useDone = () => {
  const { close } = useR3();
  return close;
};

export function DialogHost() {
  const { dialog, close } = useR3();
  const m = useModel();
  if (!dialog || !m.ready) return null;
  const d: Dialog = dialog;
  const onClose = () => close();
  switch (d.type) {
    case 'move':
      return <MoveDialog key={`m${d.pid ?? ''}${d.ids?.join() ?? ''}${d.back?.id ?? ''}`} d={d} onClose={onClose} />;
    case 'release':
      return <ReleaseDialog d={d} onClose={onClose} />;
    case 'relorder':
      return <RelOrderDialog onClose={onClose} />;
    case 'close':
      return <CloseDialog d={d} onClose={onClose} />;
    case 'reopen':
      return <ReopenDialog d={d} onClose={onClose} />;
    case 'newini':
      return <NewIniDialog d={d} onClose={onClose} />;
    case 'additem':
      return <AddItemDialog d={d} onClose={onClose} />;
    case 'addto':
      return <AddToDialog d={d} onClose={onClose} />;
    case 'editini':
      return <EditIniDialog d={d} onClose={onClose} />;
    case 'attach':
      return <AttachDialog d={d} onClose={onClose} />;
    case 'jump':
      return <JumpDialog onClose={onClose} />;
  }
}

/* ───────────────────────── Move ───────────────────────── */

function MoveDialog({ d, onClose }: { d: Extract<Dialog, { type: 'move' }>; onClose: () => void }) {
  const [busy, run] = useBusy();
  const m = useModel();
  const { write, setStatus } = useStore();
  const { clear } = useR3();
  const done = useDone();
  const pid = d.pid;
  const ini = m.ini(pid);
  const back = d.back;
  const ids = useMemo(() => {
    if (pid) return m.itemsOf(pid).map((i) => i.id);
    if (back) return back.moves.filter((x) => m.item(x.item)?.release === x.toRelease).map((x) => x.item);
    return d.ids ?? [];
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // what the dialog saw when it opened: a move is refused when an item is no longer where it was (the server's "Changed since you opened this")
  const expect = useRef(ids.map((id) => ({ id, release: m.item(id)?.release ?? '' })));
  const all: ItemLine[] = ids.map((id) => m.item(id)).filter((i): i is ItemLine => !!i);
  const [to, setTo] = useState<string | null>(back ? (back.moves[0]?.fromRelease ?? null) : null);
  const [skip, setSkip] = useState<Set<string>>(() => (pid && d.from ? new Set(all.filter((i) => unfinished(i.status) && i.release !== d.from).map((i) => i.id)) : new Set()));
  const [relx, setRelx] = useState(false);
  const [err, setErr] = useState('');

  const un = pid ? all.filter((i) => unfinished(i.status)) : all;
  const here = new Map<string, number>();
  for (const i of un) here.set(i.release ?? '', (here.get(i.release ?? '') ?? 0) + 1);
  const order = [...m.open, ...m.shelves, ...m.released].map((r) => r.id);
  const usual = pid ? [...here.keys()].sort((a, b) => (here.get(b) ?? 0) - (here.get(a) ?? 0) || order.indexOf(a) - order.indexOf(b))[0] : undefined;
  const kindOf = (r: string | null | undefined) => m.rel(r ?? '')?.kind;

  const cand = pid ? un.filter((i) => !to || i.release !== to) : all;
  const moves = to ? (pid ? cand.filter((i) => !skip.has(i.id)) : all.filter((i) => i.release !== to)) : [];
  const unticked = to && pid ? cand.filter((i) => skip.has(i.id)) : [];
  const stayDone = to && pid ? all.filter((i) => !unfinished(i.status) && i.release !== to) : [];
  const already = to ? all.filter((i) => i.release === to) : [];
  const works = moves.flatMap((i) => m.worksOf(i.id));
  const apart = pid && usual ? cand.filter((i) => i.release !== usual && (here.get(usual) ?? 0) > (here.get(i.release ?? '') ?? 0)) : [];
  const n = moves.length;
  const subject = ini ? ini.title : all.length === 1 ? `${all[0]!.id} ${all[0]!.title}` : `${all.length} items`;
  const nowText = pid ? `Now: ${[...here].map(([r, c]) => `${c} in ${r}`).join(', ')}.` : `Now in ${[...new Set(all.map((i) => i.release))].join(', ')}.`;
  const why = !to
    ? 'Pick a release first.'
    : !n
      ? unticked.length
        ? 'Nothing ticked moves to this release.'
        : 'Nothing to move to this release.'
      : [
          `${plural(n, 'item')} ${n === 1 ? 'moves' : 'move'}`,
          unticked.length ? `${unticked.length} unticked ${unticked.length === 1 ? 'stays' : 'stay'} where ${unticked.length === 1 ? 'it is' : 'they are'}` : '',
          stayDone.length ? `${plural(stayDone.length, 'done item')} ${stayDone.length === 1 ? 'stays' : 'stay'} where ${stayDone.length === 1 ? 'it' : 'they'} shipped` : '',
          already.length ? `${already.length} already there` : '',
        ]
          .filter(Boolean)
          .join(' · ');

  const submit = async () => {
    if (!to || !n) return;
    setErr('');
    // "Move back…": the item goes back before the entry that followed it in the old release
    let before: string | null = null;
    if (back) {
      const fp = back.moves.find((x) => x.fromPosition != null)?.fromPosition ?? null;
      if (fp != null) before = m.entriesOf(to).find((e) => e.position > fp && !moves.some((i) => e.items.some((x) => x.id === i.id)))?.id ?? null;
    }
    const first = moves[0]!.id;
    const stayed: string[] = [];
    if (pid) {
      if (stayDone.length) stayed.push(`${stayDone.length} done ${stayDone.length === 1 ? 'item stays' : 'items stay'} where ${stayDone.length === 1 ? 'it' : 'they'} shipped (${stayDone.map((i) => `${i.id} in ${i.release}`).join(', ')})`);
      if (already.length) stayed.push(`${already.length} ${already.length === 1 ? 'was' : 'were'} already in ${to}`);
      if (unticked.length) stayed.push(`${unticked.length} unticked ${unticked.length === 1 ? 'item stays' : 'items stay'} where ${unticked.length === 1 ? 'it is' : 'they are'} (${unticked.map((i) => `${i.id} in ${i.release}`).join(', ')})`);
    }
    const what = ini ? `${plural(n, 'item')} of ${ini.title}` : n === 1 ? `${moves[0]!.id} ${moves[0]!.title}` : plural(n, 'item');
    const stays = !pid && n === 1 && moves[0]!.initiative ? ` It stays in ${m.ini(moves[0]!.initiative)?.title ?? 'its initiative'}.` : '';
    const text = `${back ? `Moved back ${what}` : `Moved ${what}`} to ${to}.${stayed.length ? ` ${stayed.join('; ')}.` : ''}${stays}${works.length ? ` Their work follows: ${[...new Set(works.map((w) => w.id))].join(', ')}.` : ''} Nothing else moved.`;
    const r = await write('moveItems', { ids: moves.map((i) => i.id), release: to, expect: expect.current.filter((e) => moves.some((i) => i.id === e.id)), before }, (): Status => ({
      text,
      hist: true,
      flash: moves.map((i) => i.id),
      go: { label: 'Show them', href: roadmapHref(first) },
    }));
    if (!r.ok) {
      setErr(r.message);
      return;
    }
    if (!pid) clear();
    done(first);
  };

  const row = (r: { id: string; title: string | null }) => {
    const h = here.get(r.id);
    return (
      <label key={r.id} className={`x-tg${to === r.id ? ' x-on' : ''}`}>
        <input type="radio" name="to" id={rid(r.id)} value={r.id} checked={to === r.id} onChange={() => setTo(r.id)} />
        <span className="x-rn">{releaseLabel(r.id)}</span>
        <span className="x-rt">
          {r.title}
          {h ? (
            <>
              {' · '}
              <b>here now</b>
              {pid ? ` (${h})` : ''}
            </>
          ) : null}
        </span>
        <span className="muted" style={{ fontSize: 12 }}>
          {plural(m.itemsIn(r.id).length, 'item')}
        </span>
      </label>
    );
  };
  const li = (i: ItemLine, note: string) => (
    <li key={i.id}>
      <span className="mono">{i.id}</span>
      <span>{i.title}</span>
      <span className="x-ar nb">{note}</span>
    </li>
  );
  const groups = [...m.open, ...m.shelves].map((r) => ({ r, its: cand.filter((i) => i.release === r.id) })).filter((g) => g.its.length);
  const tickBlock = pid ? (
    <>
      {apart.length > 0 && (
        <div className="callout x-warn" id="apartnote">
          {apart.map((i) => (
            <p key={i.id}>
              <b>
                {i.id} is {placeIn(i.release ?? '', kindOf(i.release))} now
              </b>
              , apart from the rest ({placeIn(usual ?? '', kindOf(usual))}). {skip.has(i.id) ? 'It is unticked, so it stays there.' : 'It moves too unless you untick it.'}
            </p>
          ))}
        </div>
      )}
      <h3>{to ? `Moves to ${to} (${moves.length})` : `Its unfinished items (${cand.length}): the ticked ones move`}</h3>
      {cand.length ? (
        <>
          <p className="hint" style={{ margin: '0 0 4px' }}>
            {to && moves.length === 0 ? 'Tick an item to bring it.' : 'Untick an item to leave it where it is.'}
          </p>
          {groups.map((g) => (
            <div key={g.r.id}>
              <div className="tkh">Now {placeIn(g.r.id, g.r.kind)}</div>
              <ul className="ticks">
                {g.its.map((i) => (
                  <li key={i.id}>
                    <label className={`tk${skip.has(i.id) ? ' x-off' : ''}`}>
                      <input
                        type="checkbox"
                        className="cb"
                        checked={!skip.has(i.id)}
                        onChange={() => setSkip((s) => { const x = new Set(s); if (x.has(i.id)) x.delete(i.id); else x.add(i.id); return x; })}
                      />
                      <span className="mono">{i.id}</span>
                      <span className="tt">{i.title}</span>
                      <span className="x-ar nb">{skip.has(i.id) ? `stays in ${i.release}` : to ? `${i.release} → ${to}` : `in ${i.release}`}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </>
      ) : (
        <ul>
          <li className="muted">Every unfinished item of this initiative is already in {to}.</li>
        </ul>
      )}
    </>
  ) : null;
  const preview = (
    <div className="x-pv" aria-live="polite">
      {pid ? (
        <>
          {tickBlock}
          {stayDone.length > 0 && (
            <>
              <h3>Stays where it shipped ({stayDone.length})</h3>
              <ul>{stayDone.map((i) => li(i, `${STATUS_WORD[i.status]}, stays in ${i.release}`))}</ul>
            </>
          )}
          {to && already.length > 0 && (
            <>
              <h3>
                Already in {to} ({already.length})
              </h3>
              <ul>{already.map((i) => li(i, 'stays'))}</ul>
            </>
          )}
        </>
      ) : to ? (
        <>
          <h3>{moves.length ? `Moves to ${to} (${moves.length})` : 'Nothing moves'}</h3>
          <ul>{moves.map((i) => li(i, `${i.release} → ${to}`))}{!moves.length && <li className="muted">Already in {to}.</li>}</ul>
          {already.length > 0 && moves.length > 0 && (
            <>
              <h3>
                Already in {to} ({already.length})
              </h3>
              <ul>{already.map((i) => li(i, 'stays'))}</ul>
            </>
          )}
        </>
      ) : null}
      {works.length > 0 && (
        <>
          <h3>Work that follows its item ({works.length})</h3>
          <ul className="wlines">
            {works.map((w) => (
              <li key={w.id}>
                <span className="wl">{wline(w)}</span>
                <span className="x-ar muted nb">builds {w.item}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {!to && <p className="hint">Pick a release to see what moves and what stays.</p>}
      <p className="hint">
        {pid
          ? "Ticked items move to the end of the release, in the initiative's order. Bugs and decisions are not moved; they follow their items."
          : to
            ? `${moves.length === 1 ? 'The item goes' : 'The items go'} to the end of the release and ${moves.length === 1 ? 'keeps its initiative' : 'keep their initiatives'}. Bugs and decisions are not moved; they follow their items.`
            : ''}
      </p>
    </div>
  );
  const released = m.released;
  return (
    <Dlg
      title={`${back ? 'Move back' : 'Move'} ${subject}`}
      cls={pid ? 'x-wide x-ini' : 'x-wide'}
      onClose={onClose}
      focus={sel(rid(back && to ? to : ([...m.open, ...m.shelves].find((r) => !here.has(r.id)) ?? [...m.open, ...m.shelves][0])?.id ?? ''))}
      footer={
        <>
          <span className="x-why" role="status">
            {why}
          </span>
          <button type="button" className="btn quiet" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={!n || busy} onClick={() => void run(submit)}>
            {busy ? 'Moving…' : n ? `Move ${plural(n, 'item')} to ${to}` : 'Move'}
          </button>
        </>
      }
    >
      {back && (
        <p className="callout">
          {back.summary.replace(/^owner /, 'You ')}, at {hhmm(back.at)}. The agent read it at {back.acknowledgedAt ? hhmm(back.acknowledgedAt) : 'an earlier time'}, so it is not undone: this is a new move that the agent sees. The old move stays in History.
        </p>
      )}
      <p className="sub">{nowText}</p>
      {err && (
        <p className="err" role="alert">
          {err}
        </p>
      )}
      <div className="x-mvgrid mvgrid">
        <div>
          <span className="lab" id="tol">
            Move to
          </span>
          <fieldset className="x-targets targets" style={{ border: '1px solid var(--border)', padding: 0, margin: 0 }}>
            <legend className="sr">Release to move to</legend>
            {m.open.map(row)}
            <div className="x-tgh tgh">Shelves</div>
            {m.shelves.map(row)}
          </fieldset>
          {released.length > 0 && (
            <>
              <button type="button" className="relline" aria-expanded={relx} aria-controls="relx" onClick={() => setRelx(!relx)}>
                <span className="x-rn">Released ({released.length}): why they are not offered</span>
                <span>take no new work · {released.map((r) => r.id).join(', ')}</span>
              </button>
              <p id="relx" className="hint relx" role="status">
                {relx ? `${released.map((r) => r.id).join(', ')} ${released.length === 1 ? 'is' : 'are'} released. A released release takes no new work, so nothing can be moved into it. Pick an open release or a shelf above.` : ''}
              </p>
            </>
          )}
        </div>
        <div>
          <span className="lab">What happens</span>
          {preview}
        </div>
      </div>
    </Dlg>
  );
}

/* ───────────────────────── releases ───────────────────────── */

const VERSION_RE = /^\d+\.\d+(\.\d+)?(-[a-z0-9]+)?$/;

function ReleaseDialog({ d, onClose }: { d: Extract<Dialog, { type: 'release' }>; onClose: () => void }) {
  const [busy, run] = useBusy();
  const m = useModel();
  const { write } = useStore();
  const done = useDone();
  const isNew = d.mode === 'new';
  const r = isNew ? undefined : m.rel(d.rid ?? '');
  const [id, setId] = useState('');
  const [title, setTitle] = useState(r?.title ?? '');
  const [note, setNote] = useState(r?.note ?? '');
  const [summary, setSummary] = useState('');
  const [serr, setSerr] = useState('');
  const [status, setStatus] = useState(r?.status === 'in-progress' ? 'in-progress' : 'planned');
  const [after, setAfter] = useState(() => m.open[m.open.length - 1]?.id ?? '');
  const [err, setErr] = useState('');
  const v = VERSION_RE.test(id.trim()) ? id.trim() : null;
  const nextOf = m.open[m.open.findIndex((x) => x.id === after) + 1]?.id;
  const idErr = (): string => {
    const t = id.trim();
    if (!t) return 'Give the release an id, for example 0.8.1.';
    if (!VERSION_RE.test(t)) return 'Use a version number, for example 0.8.1.';
    const dup = m.releases.find((x) => x.id.toLowerCase() === t.toLowerCase() || (releaseProject(x.id) === releaseProject(after) && releaseName(x.id).toLowerCase() === t.toLowerCase()));
    return dup ? `There is already a release called ${dup.id}${dup.status === 'released' ? ' (released)' : ''}. Pick another id.` : '';
  };
  const save = async () => {
    if (isNew) {
      const e = idErr();
      if (e) {
        setErr(e);
        document.getElementById('rid')?.focus();
        return;
      }
      const sp = summaryRefusal(summary, id.trim() || 'x');
      if (sp) {
        setSerr(sp);
        document.getElementById('rsummary')?.focus();
        return;
      }
      // the release is in the project of the release it follows
      const fullId = releaseProject(after) ? `${releaseProject(after)}@${id.trim()}` : id.trim();
      const rr = await write('addRelease', { id: fullId, summary: summary.trim(), title: title.trim() || null, note: note.trim() || null, after, status: 'planned' }, (dn) => ({
        lead: `Release ${id.trim()} made`,
        text: `, between ${after} and ${nextOf ?? 'the shelves'}. It is offered everywhere you move work.${dn.message ? ` ${dn.message}` : ''}`,
        hist: true,
        go: { label: `Show ${id.trim()}`, href: hashOf('roadmap', '', { rel: id.trim(), n: String(Date.now()) }) },
      }));
      if (!rr.ok) return /summary/i.test(rr.message) ? setSerr(rr.message) : setErr(rr.message);
    } else {
      if (!r) return;
      const parts = [title.trim() !== (r.title ?? '') ? `title "${r.title ?? ''}" → "${title.trim()}"` : '', note.trim() !== (r.note ?? '') ? 'note changed' : '', r.kind === 'release' && status !== r.status ? `status ${REL_STATUS_WORD[r.status]!.toLowerCase()} → ${REL_STATUS_WORD[status]!.toLowerCase()}` : ''].filter(Boolean);
      const rr = await write('editRelease', { id: r.id, title: title.trim(), note: note.trim(), status: r.kind === 'release' && status !== r.status ? status : null }, () => ({ lead: `Release ${r.id} saved:`, text: ` ${parts.join(', ') || 'no change'}.`, hist: true }));
      if (!rr.ok) return setErr(rr.message);
    }
    done();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT' && (e.target as HTMLInputElement).type === 'text') {
      e.preventDefault();
      void save();
    }
  };
  return (
    <Dlg
      title={isNew ? 'New release' : `Edit ${d.rid}`}
      onClose={onClose}
      focus={isNew ? '#rid' : '#rtitle'}
      footer={
        <>
          <button type="button" className="btn quiet" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void run(save)}>
            {busy ? 'Saving…' : isNew ? 'Create release' : 'Save'}
          </button>
        </>
      }
    >
      <div onKeyDown={onKey} style={{ display: 'contents' }}>
        {isNew ? (
          <div className="fld">
            <label className="lab" htmlFor="rid">
              Id
            </label>
            <input id="rid" className="field" value={id} onChange={(e) => { setId(e.target.value); setErr(''); }} aria-invalid={err && !r ? 'true' : undefined} aria-describedby={err ? 'riderr' : 'ridhint'} placeholder="for example 0.8.1" autoComplete="off" />
            {err ? (
              <p className="err" id="riderr" role="alert">
                {err}
              </p>
            ) : (
              <p className="hint" id="ridhint">
                A version number, such as 0.8.1. It cannot be changed later: checkouts, branches and History name the release by it.
              </p>
            )}
          </div>
        ) : (
          <div className="fld">
            <span className="lab" id="ridl">
              Id
            </span>
            <p className="x-roid roid" aria-labelledby="ridl">
              <span className="mono">
                <b>{d.rid}</b>
              </span>
            </p>
            <p className="hint">The id stays as it is: checkouts, branches and History name the release by it. Change the title instead.</p>
            {err && (
              <p className="err" role="alert">
                {err}
              </p>
            )}
          </div>
        )}
        {!isNew && r?.kind === 'release' && (
          <fieldset className="fld statusf">
            <legend className="lab">Status</legend>
            <div className="seg2">
              {(['planned', 'in-progress'] as const).map((k) => (
                <label key={k} className={`x-tg${status === k ? ' x-on' : ''}`}>
                  <input type="radio" name="rstatus" checked={status === k} onChange={() => setStatus(k)} />
                  <span>{REL_STATUS_WORD[k]}</span>
                </label>
              ))}
            </div>
            <p className="hint">In progress: work on it has started. Released is not set here: use Mark released… on its header.</p>
          </fieldset>
        )}
        <div className="fld">
          <label className="lab" htmlFor="rtitle">
            Title
          </label>
          <input id="rtitle" className="field" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What is in it, in a few words" />
        </div>
        {isNew && (
          <SummaryField id="rsummary" value={summary} onChange={(v) => { setSummary(v); setSerr(''); }} error={serr} help="One line: what this release is for, more than its id" />
        )}
        <div className="fld">
          <label className="lab" htmlFor="rnote">
            Note (optional)
          </label>
          <textarea id="rnote" className="field" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        {isNew ? (
          <>
            <div className="fld">
              <label className="lab" htmlFor="rafter">
                Place it after
              </label>
              <select id="rafter" className="field" value={after} onChange={(e) => setAfter(e.target.value)}>
                {m.open.map((x) => (
                  <option key={x.id} value={x.id}>
                    {releaseLabel(x.id)} · {x.title}
                  </option>
                ))}
              </select>
              <p className="hint">It goes before {nextOf ? releaseLabel(nextOf) : 'the shelves'}. You can change the order later with Release order.</p>
            </div>
            <p className="callout" id="nocheckout">
              {v ? (
                <>
                  Bugs can hold {v} once its integrate branch (integrate/{v}) is checked out and listed in the tracker&apos;s settings.
                </>
              ) : (
                <>
                  Bugs can hold a new release once its integrate branch is checked out and listed in the tracker&apos;s settings.
                </>
              )}
            </p>
          </>
        ) : r?.kind === 'shelf' ? (
          <p className="hint">A shelf holds items that are not in a release. It cannot be marked released.</p>
        ) : null}
      </div>
    </Dlg>
  );
}

function RelOrderDialog({ onClose }: { onClose: () => void }) {
  const m = useModel();
  const { write } = useStore();
  const [err, setErr] = useState('');
  const a = m.open;
  const move = async (id: string, dir: number) => {
    const k = a.findIndex((r) => r.id === id);
    const nb = a[k + dir];
    if (!nb) return;
    // Earlier: before the one above it. Later: before the one after the next (null: after the last release, before the shelves).
    const before = dir < 0 ? nb.id : (a[k + 2]?.id ?? null);
    const r = await write('releaseOrderMove', { id, before }, () => ({ lead: `${id} is now ${k + dir + 1} of ${a.length}`, text: ' in the release order.', hist: true }));
    if (!r.ok) setErr(r.message);
    else {
      setErr('');
      window.setTimeout(() => document.querySelector<HTMLElement>(`[data-relrow="${CSS.escape(id)}"]`)?.focus(), 80);
    }
  };
  const key = (e: KeyboardEvent<HTMLElement>, id: string) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    if (e.altKey) void move(id, e.key === 'ArrowUp' ? -1 : 1);
    else {
      const rows = [...document.querySelectorAll<HTMLElement>('[data-relrow]')];
      rows[rows.indexOf(e.currentTarget) + (e.key === 'ArrowUp' ? -1 : 1)]?.focus();
    }
  };
  return (
    <Dlg title="Release order" onClose={onClose} focus="[data-relrow]" footer={<button type="button" className="btn primary" onClick={onClose}>Finish</button>}>
      <p className="sub">The order releases ship in. Shelves stay after the releases; released ones are not listed. Each move is saved at once.</p>
      {err && (
        <p className="err" role="alert">
          {err}
        </p>
      )}
      <div className="x-box box rows-list">
        {a.map((r, k) => (
          <div key={r.id} className="x-row" data-relrow={r.id} tabIndex={k === 0 ? 0 : -1} aria-label={`${releaseLabel(r.id)}, ${k + 1} of ${a.length}`} onKeyDown={(e) => key(e, r.id)}>
            <span className="num muted">{k + 1}.</span>
            <span className="mono" style={{ minWidth: 100 }}>
              <b>{releaseLabel(r.id)}</b>
            </span>
            <span className="x-t">{r.title}</span>
            <button type="button" className="btn small quiet" disabled={k === 0} onClick={() => void move(r.id, -1)}>
              <span aria-hidden="true">&#8593; </span>Earlier<span className="sr"> {r.id}</span>
            </button>
            <button type="button" className="btn small quiet" disabled={k === a.length - 1} onClick={() => void move(r.id, 1)}>
              <span aria-hidden="true">&#8595; </span>Later<span className="sr"> {r.id}</span>
            </button>
          </div>
        ))}
      </div>
      <p className="hint keyshow">
        Keys: <kbd>&#8593;</kbd> <kbd>&#8595;</kbd> choose · <kbd>Alt</kbd>+<kbd>&#8593;</kbd>/<kbd>&#8595;</kbd> move it
      </p>
    </Dlg>
  );
}

function CloseDialog({ d, onClose }: { d: Extract<Dialog, { type: 'close' }>; onClose: () => void }) {
  const [busy, run] = useBusy();
  const m = useModel();
  const { write, state } = useStore();
  const done = useDone();
  const r = m.rel(d.rid);
  const id = d.rid;
  const items = useMemo(() => m.itemsIn(id), []); // eslint-disable-line react-hooks/exhaustive-deps
  const expect = useRef(items.map((i) => ({ id: i.id, release: id })));
  const [dest, setDest] = useState<'next' | 'backlog' | 'pick'>('next');
  const [pick, setPick] = useState<Record<string, string>>({});
  const [flip, setFlip] = useState<Record<string, boolean>>({});
  const [err, setErr] = useState('');
  if (!r) return null;
  const doneItems = items.filter((i) => i.status === 'done');
  const un = items.filter((i) => unfinished(i.status));
  const propShip = un.filter((i) => lateWork(m, i.id).length > 0 || !i.initiative);
  const ships = (i: ItemLine): boolean => (flip[i.id] ? !propShip.includes(i) : propShip.includes(i));
  const shipping = un.filter(ships);
  const moving = un.filter((i) => !ships(i));
  const nx = m.open[m.open.findIndex((x) => x.id === id) + 1] ?? m.releases.find((x) => x.id === backlogOf(id)) ?? m.shelves[0];
  const destOf = (i: ItemLine): string => (dest === 'next' ? (nx?.id ?? backlogOf(id)) : dest === 'backlog' ? backlogOf(id) : (pick[i.id] ?? nx?.id ?? backlogOf(id)));
  const refused = moving.filter((i) => lateWork(m, i.id).length > 0);
  const holds = (state?.bugs ?? []).filter((b) => b.status === 'open' && b.holds_releases?.includes(id));
  const running = un.flatMap((i) => m.worksOf(i.id).filter((w) => w.state !== 'done' && w.state !== 'dropped').map((w) => ({ w, i, ships: ships(i) })));
  const why = (i: ItemLine): string => {
    const lw = lateWork(m, i.id).sort((a, b) => stageIdx(b.stage) - stageIdx(a.stage))[0];
    return lw ? `work at ${stageWord(lw.stage)}: in the ${id} branch` : 'in no initiative: a step of the release itself';
  };
  const row = (i: ItemLine) => {
    const sh = ships(i);
    const flipped = !!flip[i.id];
    const right = sh ? (flipped ? 'ticked by you: ships, marked done' : 'ships, marked done') : dest === 'pick' ? (flipped ? 'unticked by you' : '') : `${flipped ? 'unticked by you: ' : ''}${id} → ${destOf(i)}`;
    return (
      <li key={i.id} className={refused.includes(i) ? 'refused' : ''}>
        <label className={`tk${sh ? '' : ' x-off'}`}>
          <input type="checkbox" className="cb" data-ship={i.id} checked={sh} aria-describedby={propShip.includes(i) ? `cwhy-${i.id}` : undefined} aria-label={`${i.id} ships with ${id}`} onChange={() => setFlip((f) => ({ ...f, [i.id]: !f[i.id] }))} />
          <span className="mono">{i.id}</span>
          <span className="tt">
            {i.title}
            {propShip.includes(i) && (
              <span className="cwhy" id={`cwhy-${i.id}`}>
                {why(i)}
              </span>
            )}
          </span>
          <span className="x-ar nb">{right}</span>
        </label>
        {!sh && dest === 'pick' && (
          <>
            <label className="sr" htmlFor={`pk-${i.id}`}>
              Where {i.id} goes
            </label>
            <select id={`pk-${i.id}`} className="field pk" value={destOf(i)} onChange={(e) => setPick((p) => ({ ...p, [i.id]: e.target.value }))}>
              {[...m.open.filter((x) => x.id !== id), ...m.shelves].map((x) => (
                <option key={x.id} value={x.id}>
                  {releaseLabel(x.id)}
                </option>
              ))}
            </select>
          </>
        )}
      </li>
    );
  };
  const byIni = (list: ItemLine[]) => {
    const gs = [...new Set(list.map((i) => i.initiative ?? ''))];
    return gs.map((g) => (
      <div key={g || 'none'}>
        <div className="tkh">{g ? (m.ini(g)?.title ?? g) : 'In no initiative'}</div>
        <ul className="ticks">{list.filter((i) => (i.initiative ?? '') === g).map(row)}</ul>
      </div>
    ));
  };
  const foot = refused.length
    ? `${refused.map((i) => i.id).join(', ')} cannot move: tick ${refused.length === 1 ? 'it' : 'them'} again.`
    : [`${plural(shipping.length, 'item ships', 'items ship')} and ${shipping.length === 1 ? 'is' : 'are'} marked done`, moving.length ? `${plural(moving.length, 'item moves', 'items move')} to ${dest === 'backlog' ? 'the backlog' : dest === 'pick' ? 'the releases you choose' : (nx?.id ?? 'the backlog')}` : 'nothing moves', holds.length ? `${plural(holds.length, 'bug holds', 'bugs hold')} ${id}` : ''].filter(Boolean).join(' · ');
  const submit = async () => {
    if (refused.length) return;
    setErr('');
    const mv = moving.map((i) => ({ id: i.id, release: destOf(i) }));
    const r2 = await write('closeRelease', { id, ship: shipping.map((i) => i.id), moves: mv, expect: expect.current, anyway: holds.length > 0 }, () => ({
      lead: `${id} is released.`,
      text: `${plural(shipping.length, 'item')} marked done${mv.length ? `; ${mv.length} moved: ${mv.slice(0, 3).map((x) => `${x.id} → ${x.release}`).join(', ')}${mv.length > 3 ? ', …' : ''}` : '; nothing moved'}. The agent is told to set its merged work to released.`,
      kind: 'ok',
      hist: true,
      go: { label: `Show ${id}`, href: hashOf('roadmap', '', { released: id, n: String(Date.now()) }) },
    }));
    if (!r2.ok) return setErr(r2.message);
    done();
  };
  return (
    <Dlg
      title={`Close ${id} and mark it released`}
      cls="xwide"
      onClose={onClose}
      footer={
        <>
          <span className="x-why" role="status">
            {foot}
          </span>
          <button type="button" className="btn quiet" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={refused.length > 0 || busy} onClick={() => void run(submit)}>
            {busy ? 'Saving…' : `${holds.length ? `Mark ${id} released anyway` : `Mark ${id} released`}${moving.length ? ` and move ${moving.length}` : ''}`}
          </button>
        </>
      }
    >
      <p className="sub">
        {r.title}. {un.length ? `${plural(un.length, 'item is', 'items are')} not done.` : 'Every item is done.'}
      </p>
      {err && (
        <p className="err" role="alert">
          {err}
        </p>
      )}
      <div className="mvgrid closegrid">
        <div className="x-pv">
          <p className="hint" style={{ margin: 0 }}>
            Ticked items ship with {id} and are marked done. Proposed: items whose work is merged or later (their code is in the {id} branch) and items in no initiative (the release&apos;s own steps). Untick one to move it instead.
          </p>
          <h3 className="x-h">Ships with {id}, marked done ({shipping.length})</h3>
          {shipping.length ? byIni(shipping) : <p className="hint">Nothing ships: every unfinished item moves.</p>}
          <h3 className="x-h">Moves to {dest === 'backlog' ? 'the backlog shelf' : dest === 'pick' ? 'the release you choose' : (nx?.id ?? 'the backlog shelf')} ({moving.length})</h3>
          {moving.length > 0 && (
            <fieldset className="dests">
              <legend className="sr">Where do the items that move go?</legend>
              {([['next', `The next release, ${releaseName(nx?.id ?? '')}`], ['backlog', 'Backlog'], ['pick', 'Choose for each item']] as const).map(([k, l]) => (
                <label key={k} className={`x-tg${dest === k ? ' x-on' : ''}`}>
                  <input type="radio" name="dest" checked={dest === k} aria-label={`Move the unfinished items: ${l}`} onChange={() => setDest(k)} />
                  <span>{l}</span>
                </label>
              ))}
            </fieldset>
          )}
          {moving.length ? byIni(moving) : <p className="hint">Nothing moves: every unfinished item ships with {id}. Untick an item above to move it.</p>}
          {moving.length > 0 && <p className="hint">Items that move go to the end of the release, in their initiatives&apos; order. Their work follows them.</p>}
        </div>
        <div className="cside">
          {refused.length > 0 && (
            <div className="callout x-bad" role="alert">
              {refused.map((i) => (
                <p key={i.id}>
                  <b>{i.id} cannot move:</b> its work {lateWork(m, i.id).map(wline).join(', ')} is merged or later, so its code is in the {id} branch and ships with {id}. Tick it again: it ships and is marked done.
                </p>
              ))}
            </div>
          )}
          {holds.length ? (
            <div className="callout x-warn">
              <p>
                <b>
                  {id} is not ready to release: {plural(holds.length, 'bug holds', 'bugs hold')} it
                </b>
              </p>
              <ul className="hbugs">
                {holds.map((b) => (
                  <li key={b.id}>
                    <Sev k={holdSeverity(state, b, id)} /> <a href={hashOf('bugs', b.id)} onClick={onClose}>{b.title}</a>
                  </li>
                ))}
              </ul>
              <p>
                Open bugs at severity blocker or unknown hold a release. &quot;Mark released anyway&quot; is your word that {id} ships with them; they stay open and no longer hold {id}.
              </p>
            </div>
          ) : (
            <p className="callout x-ok">No bug holds {id}.</p>
          )}
          {running.length > 0 && (
            <div className="callout">
              <p>
                <b>Work still running ({running.length})</b>
              </p>
              <ul className="wlines">
                {running.map(({ w, i, ships: sh }) => (
                  <li key={w.id}>
                    <span className="wl">{wline(w)}</span>
                    <span className="muted">{sh ? `ships with ${id} (${i.id})` : `follows ${i.id} to ${destOf(i)}`}</span>
                  </li>
                ))}
              </ul>
              <p>A warning, not a refusal. Marking {id} released tells the agent to set work at merged and later for {id} to released.</p>
            </div>
          )}
          <p className="hint" style={{ margin: 0 }}>
            {plural(doneItems.length, 'done item stays', 'done items stay')} in {id}. Afterwards {id} is folded under Released and is no longer offered as a place to move work to.
          </p>
        </div>
      </div>
    </Dlg>
  );
}

function ReopenDialog({ d, onClose }: { d: Extract<Dialog, { type: 'reopen' }>; onClose: () => void }) {
  const [busy, run] = useBusy();
  const m = useModel();
  const { write } = useStore();
  const done = useDone();
  const [status, setStatus] = useState<'in-progress' | 'planned'>('in-progress');
  const [err, setErr] = useState('');
  const submit = async () => {
    const r = await write('editRelease', { id: d.rid, status }, () => ({
      lead: `${d.rid} is open again`,
      text: ', first in the release order and offered as a place to move work to. The agent sees it in its feed.',
      hist: true,
      go: { label: `Show ${d.rid}`, href: hashOf('roadmap', '', { rel: d.rid, n: String(Date.now()) }) },
    }));
    if (!r.ok) return setErr(r.message);
    done();
  };
  return (
    <Dlg
      title={`Reopen ${d.rid}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn quiet" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void run(submit)}>
            {busy ? 'Saving…' : `Reopen ${d.rid}`}
          </button>
        </>
      }
    >
      <p className="sub">
        {d.rid} was marked released{d.at ? ` on ${d.at}` : ''}. The agent has read that, so it is not undone: reopening is a new change that the agent sees.
      </p>
      {err && (
        <p className="err" role="alert">
          {err}
        </p>
      )}
      <fieldset className="fld">
        <legend className="lab">Status after reopening</legend>
        {(['in-progress', 'planned'] as const).map((k) => (
          <label key={k} className={`x-tg${status === k ? ' x-on' : ''}`} style={{ border: '1px solid var(--border)', borderRadius: 6, marginTop: 4 }}>
            <input type="radio" name="ostatus" checked={status === k} onChange={() => setStatus(k)} />
            <span>{REL_STATUS_WORD[k]}</span>
          </label>
        ))}
      </fieldset>
      <p className="hint">
        It goes back first in the release order, before {m.open[0]?.id ?? 'the shelves'}, and is offered again as a place to move work to. Change its place with Release order…. Its items stay where they are.
      </p>
    </Dlg>
  );
}

/* ───────────────────────── initiatives ───────────────────────── */

function Results({ q, exclude, hi, into, act }: { q: string; exclude: string[]; hi: number; into: string | null | undefined; act: (id: string) => void }) {
  const m = useModel();
  const t = q.trim().toLowerCase();
  if (!t) return <p className="hint">Type an id such as I-040, or words of a title.</p>;
  const res = m.allItems.filter((i) => !exclude.includes(i.id) && (i.id.toLowerCase().includes(t) || i.title.toLowerCase().includes(t))).slice(0, 8);
  const h = Math.min(hi, res.length - 1);
  const elsewhere = (i: ItemLine) => into !== undefined && !!i.initiative && i.initiative !== into;
  return (
    <>
      <ul className="res" id="results" aria-label="Matching items">
        {res.map((i, k) => (
          <li key={i.id} className={k === h ? 'hi' : ''} data-res={i.id} aria-current={k === h ? 'true' : undefined}>
            <span className="mono">{i.id}</span>
            <span className="x-t">
              {i.title}
              <br />
              {elsewhere(i) ? (
                <>
                  <b className="inother">In {m.ini(i.initiative)?.title}</b> · <span className="muted">{i.release}</span>
                </>
              ) : (
                <span className="muted">
                  {i.release} · {m.ini(i.initiative)?.title ?? 'In no initiative'}
                </span>
              )}
            </span>
            <button type="button" className="btn small" onClick={() => act(i.id)}>
              {elsewhere(i) ? `Move here from ${m.ini(i.initiative)?.title}…` : 'Add'}
              {!elsewhere(i) && <span className="sr"> {i.id}</span>}
            </button>
          </li>
        ))}
        {!res.length && <li className="muted">No item matches.</li>}
      </ul>
      {res.length > 0 && (
        <p className="hint">
          Enter {elsewhere(res[h]!) ? 'asks before it moves' : 'adds'} the highlighted item ({res[h]!.id}); ↑ ↓ change it.
        </p>
      )}
    </>
  );
}

function LeaveWarn({ ids, into }: { ids: string[]; into: string | null }) {
  const m = useModel();
  const w = ids.map((id) => m.item(id)).filter((i): i is ItemLine => !!i && !!i.initiative && i.initiative !== into);
  if (!w.length) return null;
  return (
    <div className="callout x-warn" role="alert">
      {w.map((i) => {
        const left = m.itemsOf(i.initiative!).length - 1;
        return (
          <p key={i.id}>
            <b>
              {i.id} {i.title}
            </b>{' '}
            is in <b>{m.ini(i.initiative)?.title}</b> now. Adding it here takes it out of {m.ini(i.initiative)?.title}
            {left > 0 ? ` (which keeps its other ${plural(left, 'item')})` : ', which is then empty'}.
          </p>
        );
      })}
    </div>
  );
}

function NewIniDialog({ d, onClose }: { d: Extract<Dialog, { type: 'newini' }>; onClose: () => void }) {
  const [busy, run] = useBusy();
  const m = useModel();
  const { write } = useStore();
  const { clear, close } = useR3();
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('');
  const [items, setItems] = useState<string[]>(d.items);
  const [ok, setOk] = useState<string[]>([]);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  const [last, setLast] = useState('');
  const [isum, setIsum] = useState('');
  const [serr, setSerr] = useState('');
  const [err, setErr] = useState('');
  const pre = items.filter((id) => m.item(id)?.initiative && !ok.includes(id));
  const pickItem = (id: string) => {
    setItems((l) => (l.includes(id) ? l : [...l, id]));
    setLast(id);
    setQ('');
    setHi(0);
    window.setTimeout(() => { document.getElementById('nq')?.focus(); document.querySelector(`[data-picked="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' }); }, 20);
  };
  const act = (id: string) => (m.item(id)?.initiative ? (setPending(id), window.setTimeout(() => document.querySelector<HTMLElement>('.pendrow .primary')?.focus(), 20)) : pickItem(id));
  const res = () => m.allItems.filter((i) => !items.includes(i.id) && (i.id.toLowerCase().includes(q.trim().toLowerCase()) || i.title.toLowerCase().includes(q.trim().toLowerCase()))).slice(0, 8);
  const qKey = (e: KeyboardEvent) => {
    const r = res();
    if (!q.trim()) {
      if (e.key === 'Enter') e.preventDefault();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setHi((h) => Math.max(0, Math.min(r.length - 1, h + (e.key === 'ArrowDown' ? 1 : -1))));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const x = r[Math.min(hi, r.length - 1)];
      if (x) act(x.id);
    }
  };
  const create = async () => {
    const t = title.trim();
    if (!t) {
      setErr('Give the initiative a name.');
      document.getElementById('ntitle')?.focus();
      return;
    }
    if (m.inis.some((p) => p.title.toLowerCase() === t.toLowerCase())) {
      setErr(`There is already an initiative called ${t}.`);
      document.getElementById('ntitle')?.focus();
      return;
    }
    const left = items.map((id) => m.item(id)).filter((i): i is ItemLine => !!i?.initiative);
    const sp = summaryRefusal(isum, t);
    if (sp) {
      setSerr(sp);
      document.getElementById('nsummary')?.focus();
      return;
    }
    const r = await write('newInitiative', { title: t, summary: isum.trim(), goal: goal.trim() || null, items }, () => ({
      lead: `Initiative ${t} made with ${plural(items.length, 'item')}.`,
      text: left.length ? ` ${left.map((i) => `${i.id} left ${m.ini(i.initiative)?.title ?? ''}`).join('; ')}.` : '',
      hist: true,
      keep: true,
      flash: items,
    }));
    if (!r.ok) return /summary/i.test(r.message) ? setSerr(r.message) : setErr(r.message);
    clear();
    close();
    if (r.done.id) location.hash = `#/initiative/${r.done.id}`;
  };
  return (
    <Dlg
      title="New initiative"
      cls="x-wide"
      onClose={onClose}
      focus="#ntitle"
      footer={
        <>
          <button type="button" className="btn quiet" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void run(create)}>
            {busy ? 'Saving…' : 'Create initiative'}
          </button>
        </>
      }
    >
      <div className="fld">
        <label className="lab" htmlFor="ntitle">
          Name
        </label>
        <input id="ntitle" className="field" value={title} aria-invalid={err ? 'true' : undefined} aria-describedby={err ? 'nerr' : undefined} onChange={(e) => { setTitle(e.target.value); setErr(''); }} placeholder="A few words" />
        {err && (
          <p className="err" id="nerr" role="alert">
            {err}
          </p>
        )}
      </div>
      <SummaryField id="nsummary" value={isum} onChange={(v) => { setIsum(v); setSerr(''); }} error={serr} />
      <div className="fld">
        <label className="lab" htmlFor="ngoal">
          Goal, in one sentence
        </label>
        <textarea id="ngoal" className="field" value={goal} onChange={(e) => setGoal(e.target.value)} />
      </div>
      <LeaveWarn ids={pre} into={null} />
      <div>
        <span className="lab">Items ({items.length})</span>
        {items.length ? (
          <ul className="res" id="picked">
            {items.map((id) => {
              const i = m.item(id);
              return (
                <li key={id} data-picked={id} className={last === id ? 'x-flash' : ''}>
                  <span className="mono">{id}</span>
                  <span className="x-t">
                    {i?.title}
                    <br />
                    <span className="muted">
                      {i?.release} · {i?.initiative ? `leaves ${m.ini(i.initiative)?.title}` : 'in no initiative'}
                    </span>
                  </span>
                  <button type="button" className="btn small quiet" onClick={() => setItems((l) => l.filter((x) => x !== id))}>
                    Leave out<span className="sr"> {id}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="hint">No items yet. An initiative may start empty.</p>
        )}
      </div>
      <div className="fld">
        <label className="lab" htmlFor="nq">
          Add an item
        </label>
        <input id="nq" className="field" value={q} onChange={(e) => { setQ(e.target.value); setHi(0); setPending(null); }} onKeyDown={qKey} placeholder="Id or words of the title" autoComplete="off" aria-describedby="results" />
        {pending ? (
          <>
            <LeaveWarn ids={[pending]} into={null} />
            <p className="pendrow">
              <button type="button" className="btn primary" onClick={() => { setOk((o) => [...o, pending]); pickItem(pending); setPending(null); }}>
                Move {pending} into {title.trim() || 'the new initiative'}
              </button>{' '}
              <button type="button" className="btn quiet" onClick={() => { setPending(null); document.getElementById('nq')?.focus(); }}>
                Cancel
              </button>
            </p>
          </>
        ) : (
          <Results q={q} exclude={items} hi={hi} into={null} act={act} />
        )}
      </div>
    </Dlg>
  );
}

function AddItemDialog({ d, onClose }: { d: Extract<Dialog, { type: 'additem' }>; onClose: () => void }) {
  const [busy, run] = useBusy();
  const m = useModel();
  const { write } = useStore();
  const p = m.ini(d.pid);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  const [okText, setOkText] = useState('');
  const [err, setErr] = useState('');
  if (!p) return null;
  const mine = m.itemsOf(d.pid).map((i) => i.id);
  const add = async (id: string) => {
    const steps = mine.length + 1;
    const r = await write('setItemInitiative', { id, initiative: d.pid, before: null }, () => ({ lead: `${id} is now in ${p.title}.`, text: '', hist: true }));
    if (!r.ok) return setErr(r.message);
    setErr('');
    setOkText(`${id} is now step ${steps} of ${steps} in ${p.title}.`);
    setPending(null);
    setQ('');
    setHi(0);
    window.setTimeout(() => document.getElementById('aq')?.focus(), 30);
  };
  const act = (id: string) => (m.item(id)?.initiative && m.item(id)?.initiative !== d.pid ? (setPending(id), window.setTimeout(() => document.querySelector<HTMLElement>('.pendrow .primary')?.focus(), 20)) : void add(id));
  const res = () => m.allItems.filter((i) => !mine.includes(i.id) && (i.id.toLowerCase().includes(q.trim().toLowerCase()) || i.title.toLowerCase().includes(q.trim().toLowerCase()))).slice(0, 8);
  const qKey = (e: KeyboardEvent) => {
    if (!q.trim()) return;
    const r = res();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setHi((h) => Math.max(0, Math.min(r.length - 1, h + (e.key === 'ArrowDown' ? 1 : -1))));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const x = r[Math.min(hi, r.length - 1)];
      if (x) act(x.id);
    }
  };
  return (
    <Dlg title={`Add an item to ${p.title}`} cls="x-wide" onClose={onClose} focus="#aq" footer={<button type="button" className="btn quiet" onClick={onClose}>Close</button>}>
      <div className="fld">
        <label className="lab" htmlFor="aq">
          Find an item
        </label>
        <input id="aq" className="field" value={q} onChange={(e) => { setQ(e.target.value); setHi(0); setPending(null); setOkText(''); }} onKeyDown={qKey} placeholder="Id or words of the title" autoComplete="off" aria-describedby="results" />
      </div>
      {err && (
        <p className="err" role="alert">
          {err}
        </p>
      )}
      {pending ? (
        <>
          <LeaveWarn ids={[pending]} into={d.pid} />
          <p className="pendrow">
            <button type="button" className="btn primary" disabled={busy} onClick={() => void run(() => add(pending))}>
              {busy ? 'Moving…' : `Move ${pending} into ${p.title}`}
            </button>{' '}
            <button type="button" className="btn quiet" onClick={() => { setPending(null); document.getElementById('aq')?.focus(); }}>
              Cancel
            </button>
          </p>
        </>
      ) : (
        <Results q={q} exclude={mine} hi={hi} into={d.pid} act={act} />
      )}
      {okText && (
        <p className="callout x-ok" role="status">
          {okText}
        </p>
      )}
    </Dlg>
  );
}

function AddToDialog({ d, onClose }: { d: Extract<Dialog, { type: 'addto' }>; onClose: () => void }) {
  const [busy, run] = useBusy();
  const m = useModel();
  const { write } = useStore();
  const { clear } = useR3();
  const done = useDone();
  const [pid, setPid] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const p = m.ini(pid);
  const submit = async () => {
    if (!p) return;
    const left = d.ids.map((id) => m.item(id)).filter((i): i is ItemLine => !!i?.initiative && i.initiative !== p.id);
    for (const id of d.ids) {
      if (m.item(id)?.initiative === p.id) continue;
      const r = await write('setItemInitiative', { id, initiative: p.id, before: null }, () => ({
        lead: `${d.ids.length === 1 ? d.ids[0] : plural(d.ids.length, 'item')} ${d.ids.length === 1 ? 'is' : 'are'} now in ${p.title}.`,
        text: left.length ? ` ${left.map((i) => `${i.id} left ${m.ini(i.initiative)?.title}`).join('; ')}.` : '',
        hist: true,
        flash: d.ids,
      }));
      if (!r.ok) return setErr(r.message);
    }
    clear();
    done();
  };
  return (
    <Dlg
      title={`Add ${d.ids.length === 1 ? d.ids[0] : plural(d.ids.length, 'item')} to an initiative`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn quiet" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={!p || busy} onClick={() => void run(submit)}>
            {busy ? 'Saving…' : p ? `Add to ${p.title}` : 'Add'}
          </button>
        </>
      }
    >
      {err && (
        <p className="err" role="alert">
          {err}
        </p>
      )}
      <fieldset className="x-targets targets" style={{ border: '1px solid var(--border)', padding: 0, margin: 0 }}>
        <legend className="sr">Initiative</legend>
        {m.inis.map((x) => (
          <label key={x.id} className={`x-tg${pid === x.id ? ' x-on' : ''}`}>
            <input type="radio" name="ini" checked={pid === x.id} onChange={() => setPid(x.id)} />
            <span className="x-t" style={{ flex: 1 }}>
              {x.title}
            </span>
            <span className="muted" style={{ fontSize: 12 }}>
              {plural(x.counts.total, 'item')}
            </span>
          </label>
        ))}
      </fieldset>
      {pid && <LeaveWarn ids={d.ids} into={pid} />}
    </Dlg>
  );
}

function EditIniDialog({ d, onClose }: { d: Extract<Dialog, { type: 'editini' }>; onClose: () => void }) {
  const [busy, run] = useBusy();
  const m = useModel();
  const { write } = useStore();
  const done = useDone();
  const p = m.ini(d.pid);
  const [title, setTitle] = useState(p?.title ?? '');
  const [goal, setGoal] = useState(p?.goal ?? '');
  const [err, setErr] = useState('');
  if (!p) return null;
  const save = async () => {
    const t = title.trim();
    if (!t) return setErr('Give the initiative a name.');
    const r = await write('editInitiative', { id: p.id, title: t, goal: goal.trim() }, () => ({ lead: `${t} saved.`, text: '', hist: true }));
    if (!r.ok) return setErr(r.message);
    done();
  };
  return (
    <Dlg
      title={`Edit ${p.title}`}
      onClose={onClose}
      focus="#etitle"
      footer={
        <>
          <button type="button" className="btn quiet" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void run(save)}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      <div className="fld">
        <label className="lab" htmlFor="etitle">
          Name
        </label>
        <input id="etitle" className="field" value={title} aria-invalid={err ? 'true' : undefined} onChange={(e) => { setTitle(e.target.value); setErr(''); }} />
        {err && (
          <p className="err" role="alert">
            {err}
          </p>
        )}
      </div>
      <div className="fld">
        <label className="lab" htmlFor="egoal">
          Goal, in one sentence
        </label>
        <textarea id="egoal" className="field" value={goal} onChange={(e) => setGoal(e.target.value)} />
      </div>
    </Dlg>
  );
}

function AttachDialog({ d, onClose }: { d: Extract<Dialog, { type: 'attach' }>; onClose: () => void }) {
  const m = useModel();
  const { edit, state } = useStore();
  const done = useDone();
  const b = state?.bugs.find((x) => x.id === d.bid);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const act = async (id: string) => {
    const old = (state?.items ?? []).filter((i) => i.bugs.includes(d.bid) && i.id !== id);
    const r = await edit({ action: 'item.link', id, target: d.bid });
    if (!r) return;
    for (const o of old) await edit({ action: 'item.unlink', id: o.id, target: d.bid });
    done();
  };
  const res = () => m.allItems.filter((i) => i.id.toLowerCase().includes(q.trim().toLowerCase()) || i.title.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 8);
  const qKey = (e: KeyboardEvent) => {
    if (!q.trim()) return;
    const r = res();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setHi((h) => Math.max(0, Math.min(r.length - 1, h + (e.key === 'ArrowDown' ? 1 : -1))));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const x = r[Math.min(hi, r.length - 1)];
      if (x) void act(x.id);
    }
  };
  return (
    <Dlg title="Attach the bug to an item" cls="x-wide" onClose={onClose} focus="#atq" footer={<button type="button" className="btn quiet" onClick={onClose}>Cancel</button>}>
      <p className="sub">{b?.title}</p>
      <div className="fld">
        <label className="lab" htmlFor="atq">
          Find an item
        </label>
        <input id="atq" className="field" value={q} onChange={(e) => { setQ(e.target.value); setHi(0); }} onKeyDown={qKey} placeholder="Id or words of the title" autoComplete="off" />
      </div>
      <Results q={q} exclude={[]} hi={hi} into={undefined} act={(id) => void act(id)} />
    </Dlg>
  );
}

function JumpDialog({ onClose }: { onClose: () => void }) {
  const m = useModel();
  const { state } = useStore();
  const [q, setQ] = useState('');
  const t = q.trim().toLowerCase();
  const hit = (...s: (string | null | undefined)[]) => matchWords(t, ...s);
  const { rows: found, settled } = useFound(q);
  const local = t
    ? [
        ...m.inis.filter((p) => hit(p.title, p.id)).map((p) => ({ h: `#/initiative/${p.id}`, k: 'Initiative', id: p.id, t: p.title })),
        ...m.releases.filter((r) => hit(r.id, r.title)).map((r) => ({ h: '#/roadmap', k: r.kind === 'shelf' ? 'Shelf' : 'Release', id: r.id, t: r.title ?? '' })),
        ...m.allItems.filter((i) => hit(i.id, i.title)).map((i) => ({ h: `#/item/${i.id}`, k: 'Item', id: i.id, t: i.title })),
        ...(state?.bugs ?? []).filter((b) => hit(b.id, b.title)).map((b) => ({ h: hashOf('bugs', b.id), k: 'Bug', id: b.id, t: b.title })),
        ...(state?.work ?? []).filter((w) => hit(w.id, w.title)).map((w) => ({ h: hashOf('work', w.id), k: 'Work', id: w.id, t: w.title })),
        ...(state?.decisions ?? []).filter((x) => hit(x.id, x.title)).map((x) => ({ h: hashOf('decisions', x.id), k: 'Decision', id: x.id, t: x.title })),
      ]
    : [];
  // G2: what the server also finds: archived records (marked) and feature ids
  const have = new Set(local.map((r) => r.id));
  const res: { h: string; k: string; id: string; t: string; archived?: boolean }[] = [
    ...local,
    ...found.filter((f) => !have.has(f.id)).map((f) => ({ h: stableHash(f.id), k: KIND_WORD[f.kind] ?? f.kind, id: f.id, t: f.title, archived: f.archived })),
  ].slice(0, 14);
  // F1: Enter opens the result when there is exactly one. If the server's part of the answer (archived records, feature ids) is not in yet, the
  // Enter waits for it, so a fast typist is not told nothing; with several results Enter leaves the choice to the person.
  const [enter, setEnter] = useState(false);
  useEffect(() => {
    if (!enter || !settled) return;
    setEnter(false);
    if (res.length === 1) {
      location.hash = res[0]!.h;
      onClose();
    }
  }, [enter, settled, res, onClose]);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || !t || e.nativeEvent.isComposing) return;
    e.preventDefault();
    setEnter(true);
  };
  return (
    <Dlg title="Jump to a record" cls="x-wide" onClose={onClose} focus="#jq" footer={<button type="button" className="btn quiet" onClick={onClose}>Close</button>}>
      <div className="fld">
        <label className="lab" htmlFor="jq">
          Id or words of a title
        </label>
        <input id="jq" className="field" value={q} onChange={(e) => { setQ(e.target.value); setEnter(false); }} placeholder="for example arrowheads, I-047, Dragsilk" autoComplete="off" onKeyDown={onKey} />
      </div>
      {t && (
        <ul className="res">
          {res.map((r) => (
            <li key={`${r.k}${r.id}`}>
              <span className="chip">{r.k}</span>
              <span className="x-t">
                <a href={r.h} onClick={onClose}>
                  {r.t}
                </a>
                <br />
                <span className="mono muted">{r.id}</span>
                {r.archived && (
                  <>
                    {' '}
                    <span className="chip">archived</span>
                  </>
                )}
              </span>
            </li>
          ))}
          {!res.length && <li className="muted" role="status">{settled ? `Nothing matches. ${NOTHING_ELSE}` : 'Looking…'}</li>}
        </ul>
      )}
    </Dlg>
  );
}

export { placeWord, type HistoryRow };
