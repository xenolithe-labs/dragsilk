import { DecisionContext } from './r5context.tsx';
import { CommentsBlock, CommentCount, useCommentCounts } from './r4comments.tsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CopyLink } from './RecordPage.tsx';
import { inDecisionRegion } from '../dcfocus.ts';
import type { DecisionRow, Evidence, StateResponse } from '../../../src/lib/types.ts';
import { Attachments, LargeView, Tile, focusTile, shownIds, useMissing, useWidth, type AttachApi } from '../attach.tsx';
import { fileUrl } from '../api.ts';
import { recChangeWords } from '../../../src/lib/decision-rec.ts';
import { decisionAgentTurn, isPending, pendingFor, stageWord } from '../derive.ts';
import { go, goReplace, hashOf, stableHash, useRoute, withQuery, type Route } from '../hash.ts';
import { useUndo } from '../Shell.tsx';
import { RelScope, releaseName, soleProject } from '../relname.ts';
import { useStore } from '../store.tsx';
import { AskLine, Empty, Kbd, Linkify, Md, Notice, PendingNote, ReleaseChip, StatusChip, TW, TurnChip } from '../ui.tsx';
import { ArchiveTail } from './Archive.tsx';
import { AddToItem } from './AddToItem.tsx';
import { Dock, NO_REACH, useRetryWith, usePhone, useWritable } from '../phone.tsx';
import { GrowBox } from './PhoneJudge.tsx';

const num = (id: string): number => Number(id.replace(/\D/g, ''));
const typing = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};
/** A3: the comments are below the fold behind the sticky answer bar; "Comments (N)" beside "Copy link" takes the reader to them. */
function CommentsJump({ id }: { id: string }) {
  const n = useCommentCounts().get(id) ?? 0;
  return (
    <button
      className="lnk"
      type="button"
      data-keep
      onClick={() => {
        const h = document.getElementById('dc-cm');
        h?.scrollIntoView({ block: 'start' });
        h?.focus({ preventScroll: true });
      }}
    >
      Comments ({n})
    </button>
  );
}
/** G14 (W186): the single-key shortcuts (A, 1-9, C, J, K) act only while focus is in the decision list or the open decision; a key pressed with focus on the body, the top bar or another region does nothing (web/src/dcfocus.ts). */
const inDecisions = inDecisionRegion;
const byAt = (a: Evidence, b: Evidence): number => a.at.localeCompare(b.at) || a.id.localeCompare(b.id);

/** The pictures of one option of a decision, and the ones about the whole question (not under an option). */
function picturesOf(s: StateResponse, id: string, key: string): Evidence[] {
  return s.evidence.filter((e) => e.options?.some((o) => o.decision === id && o.option === key)).sort(byAt);
}
function wholeOf(s: StateResponse, id: string): Evidence[] {
  return s.evidence.filter((e) => e.links.includes(id) && !e.options?.some((o) => o.decision === id)).sort(byAt);
}
const isPic = (e: Evidence): boolean => e.kind === 'picture';

function Row({ d, current, s }: { d: DecisionRow; current: boolean; s: StateResponse }) {
  const open = d.status === 'open';
  const opt = d.options.find((o) => o.key === d.answer);
  const pics = [...s.evidence.filter((e) => e.links.includes(d.id) && isPic(e))].sort(byAt).slice(0, 2);
  return (
    <a className="dc-i" href={hashOf('decisions', d.id)} aria-current={current ? true : undefined}>
      <span className="w">{d.id}</span>
      <span>
        <span className="t">{d.title}</span>
        <span className="s">
          {open ? <TurnChip turn={d.turn} /> : <StatusChip k="done" label={d.answer ? `Answered ${d.answer}${opt ? `: ${opt.text.slice(0, 40)}${opt.text.length > 40 ? '...' : ''}` : ''}` : `Answered in your own words${d.answer_note ? `: ${d.answer_note.slice(0, 50)}${d.answer_note.length > 50 ? '...' : ''}` : ''}`} />}
          <ReleaseChip release={d.release} />
          {open ? d.recommendation ? <span>recommends <b>{d.recommendation}</b></span> : <span>no options in the record</span> : <span>{d.d ? d.d : 'Not logged in the decision log yet'}</span>}
          <CommentCount id={d.id} plain />
        </span>
        {pics.length > 0 && (
          <span className="dth" aria-label={`${pics.length === 1 ? 'A picture' : 'Pictures'} with this question`}>
            {pics.map((e) => (
              <img key={e.id} src={fileUrl(e.file)} alt="" loading="lazy" onError={(ev) => (ev.currentTarget.style.display = 'none')} />
            ))}
          </span>
        )}
      </span>
    </a>
  );
}

/** "Recommendation changed from a to b on 29 Dec: <reason>", beside the options: a recommendation that moved while the owner was reading is said, never silent. */
function RecChanges({ row }: { row: DecisionRow }) {
  const log = row.rec_changes ?? [];
  if (log.length === 0) return null;
  return (
    <ul className="rec-changes muted" aria-label="Changes of the recommendation">
      {log.map((c) => (
        <li key={c.at}>{recChangeWords(c)}</li>
      ))}
    </ul>
  );
}

/** The option's card: the choice, and its pictures under it. A click on a picture opens it large and does not choose the option. */
function OptionCard({ o, row, pick, onPick, index, pics, host, onAdd, route, onFocusIn }: { o: DecisionRow['options'][number]; row: DecisionRow; pick: string; onPick: (k: string) => void; index: number; pics: Evidence[]; host: string; onAdd: (k: string) => void; route: Route; onFocusIn: (k: string) => void }) {
  const { ro } = useStore();
  const missing = useMissing(pics);
  const on = pick === o.key;
  return (
    <div className={`dopt${on ? ' on' : ''}`} data-option={o.key} onFocus={() => onFocusIn(o.key)}>
      <label className="dopt-h">
        <input type="radio" name={`opt-${host}`} value={o.key} checked={on} onChange={() => onPick(o.key)} />
        <span>
          <span className="k okey">{o.key}</span> &nbsp;{o.text}
        </span>
        <span className="dopt-r">
          {o.key === row.recommendation && <span className="rec">Recommended</span>}
          {index < 9 && <Kbd k={String(index + 1)} />}
        </span>
      </label>
      <div className="dopt-stage" data-stage-slot={`dq-${o.key}`} />
      {pics.length > 0 ? (
        <div className="dopt-p">
          {pics.map((e, i) => (
            <a
              key={e.id}
              className="pt"
              href={withQuery(route, { large: e.id })}
              data-ev={e.id}
              aria-label={`Picture ${i + 1} of ${pics.length} for ${o.key}: ${e.title}`}
            >
              {missing.has(e.id) || !isPic(e) ? <span className="cmp-none">{isPic(e) ? 'File missing on this computer' : e.kind}</span> : <img className="pimg" src={fileUrl(e.file)} alt="" loading="lazy" />}
              <span className="cap">{e.title}</span>
              <span className="mt">
                {e.kind} · {e.added_by === 'owner' ? 'you' : 'an agent'}
              </span>
            </a>
          ))}
          {!ro && (
            <button className="btn small addp" type="button" onClick={() => onAdd(o.key)}>
              Add a picture to {o.key}
            </button>
          )}
        </div>
      ) : (
        <div className="dopt-n">
          No pictures for {o.key}.{' '}
          {!ro && (
            <button className="btn small addp" type="button" onClick={() => onAdd(o.key)}>
              Add a picture to {o.key}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function Compare({ row, s, route, pick, onPick, narrow, phone, onChoose, shownKeys, setShown, view, setView }: { row: DecisionRow; s: StateResponse; route: Route; pick: string; onPick: (k: string) => void; narrow: boolean; phone: boolean; onChoose: (k: string) => void; shownKeys: string[]; setShown: (k: string[]) => void; view: { opt: string; idx: number }; setView: (v: { opt: string; idx: number }) => void }) {
  const opts = row.options;
  const all = useMemo(() => Object.fromEntries(opts.map((o) => [o.key, picturesOf(s, row.id, o.key)])), [s, row.id, opts]);
  const missing = useMissing(Object.values(all).flat());
  const back = <button className="btn" type="button" data-compare-back onClick={() => (location.hash = withQuery(route, { compare: '', show: '' }))}>&#8592; Back to the question <Kbd k="Esc" /></button>;
  const shown = opts.filter((o) => shownKeys.includes(o.key));
  const pic = (e: Evidence, i: number, n: number, k: string) => (
    <a key={e.id} className="cmp-c" href={withQuery(route, { large: e.id })} data-ev={e.id} aria-label={`Picture ${i + 1} of ${n} for ${k}: ${e.title}`}>
      {missing.has(e.id) || !isPic(e) ? <span className="cmp-none">{isPic(e) ? 'File missing on this computer' : `${e.kind}: ${e.title}`}</span> : <img className="pimg" src={fileUrl(e.file)} alt="" loading="lazy" />}
      <span className="cap">{e.title}</span>
      <span className="mt">
        picture {i + 1} of {n} for {k}
      </span>
    </a>
  );
  if (narrow) {
    // 480 px: one picture and a switch. The picture number is kept when the option changes; an option with no such picture says so.
    const maxN = Math.max(1, ...opts.map((o) => (all[o.key] ?? []).length));
    const cur = opts.find((o) => o.key === view.opt) ?? opts[0]!;
    const list = all[cur.key] ?? [];
    const e = list[view.idx];
    if (phone) {
      const n = list.length;
      const noOther = maxN > 1 && !e ? `${cur.key} has no picture ${view.idx + 1}` : '';
      return (
        <>
          <div className="sc">
            <div className="flip pflip">
              <div className="seg pseg" role="radiogroup" aria-label="Option shown">
                {opts.map((o) => (
                  <label key={o.key} className={o.key === cur.key ? 'on' : ''}>
                    <input type="radio" name="flip-opt" checked={o.key === cur.key} onChange={() => setView({ opt: o.key, idx: view.idx })} />
                    <b>{o.key}</b>
                    <span className="ot">{o.text}</span>
                  </label>
                ))}
              </div>
              {e ? pic(e, view.idx, n, cur.key) : <div className="cmp-none">{cur.key} has no picture {view.idx + 1}. Use Previous to see its other pictures.</div>}
              {e && isPic(e) && (
                <a className="btn" href={withQuery(route, { large: e.id })}>
                  Enlarge this picture (pinch to zoom)
                </a>
              )}
              <div className="flip-s">
                <button className="btn" type="button" disabled={view.idx <= 0} onClick={() => setView({ opt: cur.key, idx: view.idx - 1 })}>
                  Previous
                </button>
                <span>
                  Picture {view.idx + 1} of {maxN} for {cur.key}
                  {noOther && <small>{noOther}</small>}
                </span>
                <button className="btn" type="button" disabled={view.idx >= maxN - 1} onClick={() => setView({ opt: cur.key, idx: view.idx + 1 })}>
                  Next
                </button>
              </div>
            </div>
          </div>
          <Dock reserve={false}>
            <div className="dbar pcmp-foot">
              <p className="choice">
                Your choice: <b>{pick || 'my own answer'}</b>. Viewing <b>{cur.key}</b>.
              </p>
              {pick === cur.key ? (
                <button className="btn primary" type="button" onClick={() => onChoose(cur.key)}>
                  Back to the question
                </button>
              ) : (
                <button className="btn primary" type="button" onClick={() => onChoose(cur.key)}>
                  Choose {cur.key}
                </button>
              )}
            </div>
          </Dock>
        </>
      );
    }
    return (
      <>
        <nav className="cmpbar" aria-label="Compare">
          {back}
        </nav>
        <div className="sc">
          <div className="flip">
            <div className="seg" role="radiogroup" aria-label="Option shown">
              {opts.map((o) => (
                <label key={o.key} className={o.key === cur.key ? 'on' : ''}>
                  <input type="radio" name="flip-opt" checked={o.key === cur.key} onChange={() => setView({ opt: o.key, idx: view.idx })} />
                  <b>{o.key}</b>
                  {o.key === row.recommendation && <span className="muted"> recommended</span>}
                </label>
              ))}
            </div>
            <div className="flip-s">
              <button className="btn" type="button" disabled={view.idx <= 0} onClick={() => setView({ opt: cur.key, idx: view.idx - 1 })}>
                Previous
              </button>
              <span>
                Picture <b>{view.idx + 1}</b> of {maxN}
              </span>
              <button className="btn" type="button" disabled={view.idx >= maxN - 1} onClick={() => setView({ opt: cur.key, idx: view.idx + 1 })}>
                Next
              </button>
            </div>
            {e ? pic(e, view.idx, list.length, cur.key) : <div className="cmp-none" style={{ minHeight: 200 }}>{cur.key} has no picture {view.idx + 1}. Use Previous to see its other pictures.</div>}
            <p className="muted small-t">Switching between {opts.map((o) => o.key).join(' and ')} keeps the picture number, so the same place is easy to compare.</p>
            <label className={`cmp-oh${pick === cur.key ? ' on' : ''}`} style={{ minHeight: 44 }}>
              <input type="radio" name="flip-pick" checked={pick === cur.key} onChange={() => onPick(cur.key)} />
              <span>
                <span className="k okey">{cur.key}</span> &nbsp;{cur.text}
              </span>
              {cur.key === row.recommendation ? <span className="rec">Recommended</span> : <span />}
            </label>
          </div>
        </div>
      </>
    );
  }
  return (
    <>
      <nav className="cmpbar" aria-label="Compare">
        {back}
        <h2 className="h2" style={{ margin: 0 }}>
          Comparing options of {row.id}
        </h2>
        <span className="sp" />
        <fieldset style={{ border: 0, margin: 0, padding: 0, display: 'flex', gap: 'var(--sp-2)', alignItems: 'center' }}>
          <legend className="sr">Options shown</legend>
          <span className="muted small-t" aria-hidden="true">
            Show:
          </span>
          {opts.map((o) => (
            <label key={o.key} className="ck">
              <input type="checkbox" checked={shownKeys.includes(o.key)} onChange={(e) => setShown(e.target.checked ? [...shownKeys, o.key] : shownKeys.filter((k) => k !== o.key))} /> {o.key}
            </label>
          ))}
        </fieldset>
      </nav>
      <div className="sc">
        <div className={`cmpgrid${shown.length >= 3 ? ' cols3' : ''}`} style={{ ['--n' as string]: Math.max(1, shown.length) }}>
          {shown.map((o) => {
            const list = all[o.key] ?? [];
            return (
              <div className="cmp-col" key={o.key}>
                <label className={`cmp-oh${pick === o.key ? ' on' : ''}`}>
                  <input type="radio" name="cmp-pick" value={o.key} checked={pick === o.key} onChange={() => onPick(o.key)} />
                  <span>
                    <span className="k okey">{o.key}</span> &nbsp;{o.text}
                  </span>
                  {o.key === row.recommendation ? <span className="rec">Recommended</span> : <span />}
                </label>
                {list.length === 0 ? <p className="cmp-empty">{o.key} has no pictures.</p> : list.map((e, i) => pic(e, i, list.length, o.key))}
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}

function Reader({ row, s, route }: { row: DecisionRow; s: StateResponse; route: Route }) {
  const { edit, ro, busy, setStatus } = useStore();
  const { undoOne } = useUndo();
  const width = useWidth();
  const narrow = width <= 640;
  const phone = usePhone();
  const { blocked } = useWritable();
  const [pick, setPick] = useState<string>('');
  const [note, setNote] = useState('');
  const [lastOpt, setLastOpt] = useState('');
  const [view, setView] = useState<{ opt: string; idx: number }>({ opt: row.options[0]?.key ?? '', idx: 0 });
  const [shownKeys, setShownKeys] = useState<string[]>(() => row.options.map((o) => o.key));
  const api = useRef<AttachApi | null>(null);
  const hasOpts = row.options.length > 0;
  const compare = route.q['compare'] === '1';
  const large = route.q['large'] ?? '';
  useEffect(() => {
    setPick(row.status === 'answered' ? row.answer : row.recommendation);
    setNote(row.status === 'answered' && !row.answer ? row.answer_note : '');
    setLastOpt('');
    setView({ opt: row.options[0]?.key ?? '', idx: 0 });
    setShownKeys(row.options.map((o) => o.key));
  }, [row.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const pend = pendingFor(s, row.id);
  const free = pick === '';
  const isRec = !free && pick === row.recommendation;
  const effectivePick = hasOpts ? pick : '';
  // Phone (review C2): at rest the bar is the choice line with "Add a reason" and the button; the field opens on that link, and stays open for a typed
  // reason and for "my own answer" (there the words are the answer).
  const [reasonOpen, setReasonOpen] = useState(false);
  const reasonShown = reasonOpen || note !== '' || effectivePick === '';
  const reasonFocus = useRef(false);
  useEffect(() => {
    if (reasonShown && reasonFocus.current) {
      reasonFocus.current = false;
      document.getElementById('an')?.focus();
    }
  }, [reasonShown]);
  useEffect(() => setReasonOpen(false), [row.id]);
  const whole = wholeOf(s, row.id);
  const perOpt = row.options.map((o) => picturesOf(s, row.id, o.key));
  const everyPic = [...whole, ...perOpt.flat()].filter((e, i, a) => a.findIndex((x) => x.id === e.id) === i);

  const accept = async () => {
    if (!row.recommendation) return;
    const r = note.trim() ? await edit({ action: 'decision.answer', id: row.id, answer: row.recommendation, note: note.trim() }) : await edit({ action: 'decision.accept', id: row.id });
    if (r) setNote('');
  };
  const answer = async () => {
    if (effectivePick === '' && !note.trim()) return;
    const r = await edit({ action: 'decision.answer', id: row.id, answer: effectivePick, note: note.trim() });
    if (r) setNote('');
  };
  const changing = row.status === 'answered' && pend.length > 0;
  const sameAnswer = changing && pick === row.answer && (pick !== '' ? !note.trim() : note.trim() === row.answer_note.trim());
  const primary = async () => (isRec ? accept() : answer());
  const answered = row.status === 'answered' && pend.length > 0;
  /** Phone: the answer is sent by the docked button; the band names the answer and Undo takes it back. */
  const sendPhone = async () => {
    if (blocked || busy > 0 || (effectivePick === '' && !note.trim())) return;
    const r = isRec && !note.trim() ? await edit({ action: 'decision.accept', id: row.id }) : await edit({ action: 'decision.answer', id: row.id, answer: effectivePick, note: note.trim() });
    if (!r) return;
    setNote('');
    (document.activeElement as HTMLElement | null)?.blur();
    setStatus({ lead: `You answered ${effectivePick || 'in your own words'}`, text: `on ${row.id}. Not yet picked up.`, ...(r.change.n > 0 ? { undo: { n: r.change.n, back: withQuery(route, { compare: '', large: '' }) } } : {}) });
  };
  useRetryWith(sendPhone);

  useEffect(() => {
    if (ro || large) return;
    const on = (e: KeyboardEvent) => {
      // Ctrl+Enter in the comment box sends the comment; a comment never answers (round 4)
      if ((e.target as HTMLElement | null)?.closest?.('.c4')) return;
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        if (!(busy > 0 || (effectivePick === '' && !note.trim()) || sameAnswer)) void primary();
        return;
      }
      if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (e.key === 'Escape' && compare) {
        e.preventDefault();
        location.hash = withQuery(route, { compare: '' });
        return;
      }
      if (!inDecisions(e.target)) return; // G14: the single keys below act only with focus in the list or the decision
      if (/^[1-9]$/.test(k)) {
        const o = row.options[Number(k) - 1];
        if (o) {
          e.preventDefault();
          setPick(o.key);
        }
      } else if (k === 'a' && row.recommendation) void accept();
      else if (k === 'c' && hasOpts) {
        e.preventDefault();
        location.hash = withQuery(route, { compare: compare ? '' : '1' });
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  });

  const held = row.status !== 'open' ? [] : row.about
    .map((id) => s.work.find((w) => w.id === id))
    .filter((w): w is NonNullable<typeof w> => !!w && w.state === 'waiting' && w.waiting_on === 'owner');
  const heldLines = held.map((w) => (
    <span key={w.id} className="muted">
      The work item {w.id} is held at {stageWord(w.stage)} until you answer.
    </span>
  ));
  /** Phone (review M1): the strip of the linked item, "Add to a roadmap item" and "Copy link" are one quiet row under the options. */
  const quietRow = phone ? (
    <div className="dc-quiet">
      {!ro && <AddToItem recordId={row.id} />}
      <CopyLink id={row.id} />
    </div>
  ) : null;
  const answeredOpt = row.options.find((o) => o.key === row.answer);
  const closeLarge = () => {
    const id = large;
    location.replace(withQuery(route, { large: '' }));
    focusTile(id);
  };

  if (large)
    return (
      <div className="cmp-wrap">
        <div className="sc">
          <LargeView route={route} list={everyPic} current={large} hostId={row.id} hostLabel={row.id} backLabel={compare ? `the comparison of ${row.id}` : `${row.id}`} readonly={row.archived} onClose={closeLarge} />
        </div>
      </div>
    );

  const viewing = narrow && compare ? view.opt : '';
  const followsView = narrow && compare && viewing !== '' && viewing !== pick;
  const label = changing ? 'Change the answer' : effectivePick === '' ? 'Send my answer' : isRec ? `Accept ${pick} (the recommendation)` : `Answer ${pick}`;
  const answerBar = ro ? null : (
    <div className="ansbar">
      <div style={{ flex: 1, minWidth: narrow ? 0 : 260, flexBasis: narrow ? '100%' : undefined, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <label className={narrow ? 'sr' : 'lbl'} htmlFor="an">
          {effectivePick === '' ? 'Your answer' : 'Your reason (optional)'}
        </label>
        <textarea
          id="an"
          className="field"
          style={{ minHeight: 44 }}
          placeholder={effectivePick === '' ? 'Required: write your answer' : narrow ? 'Your reason (optional)' : 'Optional'}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
      <div className="btns" style={narrow ? { width: '100%' } : { paddingTop: 20 }}>
        {followsView ? (
          <>
            <span className="muted small-t" style={{ flex: 1 }}>
              Your choice: <b>{pick || 'my own answer'}</b>. Viewing <b>{viewing}</b>
            </span>
            <button className="btn primary" type="button" style={{ minHeight: 44 }} onClick={() => setPick(viewing)}>
              Choose {viewing}
            </button>
          </>
        ) : (
          <>
            <button className="btn primary" type="button" style={narrow ? { flex: 1, minHeight: 44 } : undefined} disabled={busy > 0 || (effectivePick === '' && !note.trim()) || sameAnswer} onClick={() => void primary()}>
              {label} {!narrow && <Kbd k={isRec ? 'A' : 'Ctrl+Enter'} />}
            </button>
            {row.recommendation && !isRec && !narrow && (
              <button className="btn" type="button" disabled={busy > 0} onClick={() => void accept()}>
                Accept {row.recommendation} (the recommendation) <Kbd k="A" />
              </button>
            )}
          </>
        )}
      </div>
      {!narrow && (
        <div className="muted keys-line">
          <Kbd k="1" /> <Kbd k="2" /> choose an option · <Kbd k="C" /> compare · <Kbd k="J" /> <Kbd k="K" /> next decision · <Kbd k="Ctrl" /> <Kbd k="Enter" /> sends · nothing is sent until you press the button
        </div>
      )}
    </div>
  );

  const chosenOpt = row.options.find((o) => o.key === pick);
  const nextOpen = s.decisions
    .filter((d) => d.status === 'open' && !d.archived && d.id !== row.id)
    .sort((a, b) => Number(a.id.replace(/\D/g, '')) - Number(b.id.replace(/\D/g, '')))
    .find((d) => Number(d.id.replace(/\D/g, '')) > Number(row.id.replace(/\D/g, ''))) ?? s.decisions.find((d) => d.status === 'open' && !d.archived && d.id !== row.id);
  const phoneOff = blocked || busy > 0 || (effectivePick === '' && !note.trim());
  const phoneDock =
    phone && !ro && !(compare && hasOpts) ? (
      <Dock>
        {answered ? (
          <div className="dbar">
            <a className="btn primary" href={nextOpen ? hashOf('decisions', nextOpen.id) : hashOf('decisions')}>
              {nextOpen ? `Next decision: ${nextOpen.id} →` : 'Back to the list'}
            </a>
          </div>
        ) : (
          <form
            className="dbar"
            aria-label="Your answer"
            onSubmit={(e) => {
              e.preventDefault();
              void sendPhone();
            }}
          >
            <div className="choice-row">
              <p className="choice">
                Your choice: <b>{pick || 'my own answer'}</b>
                {chosenOpt ? <span> {chosenOpt.text}</span> : null}
              </p>
              {!reasonShown && !blocked && (
                <button
                  type="button"
                  className="lnk reason-link"
                  onClick={() => {
                    reasonFocus.current = true;
                    setReasonOpen(true);
                  }}
                >
                  Add a reason
                </button>
              )}
            </div>
            {reasonShown && <GrowBox id="an" label={effectivePick === '' ? 'Your answer' : 'Your reason (optional)'} placeholder={effectivePick === '' ? 'Required: write your answer' : 'Your reason (optional)'} value={note} onChange={setNote} disabled={blocked} />}
            <button className="btn primary" type="submit" disabled={phoneOff}>
              {label}
            </button>
            {(blocked || (effectivePick === '' && !note.trim())) && <p className="why">{blocked ? NO_REACH : 'Write your answer first'}</p>}
          </form>
        )}
      </Dock>
    ) : null;

  return (
    <div className="cmp-wrap">
      {compare && hasOpts ? (
        <Compare row={row} s={s} route={route} pick={pick} onPick={setPick} narrow={narrow} phone={phone} onChoose={(k) => { setPick(k); location.hash = withQuery(route, { compare: '', show: '' }); }} shownKeys={shownKeys} setShown={setShownKeys} view={view} setView={setView} />
      ) : (
        <div className="sc">
          <div className="dc-r" role="region" aria-label={`Decision ${row.id}`}>
            <div className="dc-back">
              <a className="btn quiet" href={hashOf('decisions')}>
                &#8592; Back to the list
              </a>
            </div>
            <div>
              <div className="ph">
                {row.id} · {row.release ? `release ${releaseName(row.release)}` : <span className="noup">no release</span>}
                {row.about.length > 0 && (
                  <>
                    {' · about '}
                    {row.about.map((a, i) => (
                      <span key={a}>
                        {i > 0 && ', '}
                        <Linkify text={a} />
                      </span>
                    ))}
                  </>
                )}
              </div>
              <h1 className="h1 dc-title">{row.title}</h1>
              <div className="dc-state">
                {row.status === 'open' ? <TurnChip turn={row.turn} /> : <StatusChip k="done" label={row.answer ? 'Answered' : 'Answered in your own words'} />}
                {!phone && heldLines}
                {/* a phone keeps the status row to "Waiting on you" and "Comments (n)"; the link to a roadmap item and "Copy link" sit under the options (review M1) */}
                {!phone && !ro && <AddToItem recordId={row.id} />}
                {!phone && <CopyLink id={row.id} />}
                <CommentsJump id={row.id} />
              </div>
              {phone && held.length > 0 && <div className="dc-held">{heldLines}</div>}
            </div>
            {row.status === 'answered' && (
              <div className="answered-box">
                {row.answer ? (
                  <>
                    <b>Answer: {row.answer}{answeredOpt ? ` · ${answeredOpt.text}` : ''}</b>
                    {row.answer_note && <span> · {row.answer_note}</span>}
                  </>
                ) : (
                  <>
                    <b>Your answer, in your own words:</b>
                    <span>{row.answer_note}</span>
                  </>
                )}
                {pend.length > 0 && (
                  <div>
                    <PendingNote changes={pend} text="answer not yet picked up" onUndo={() => void undoOne(pend[pend.length - 1]!.n)} />
                  </div>
                )}
                {row.d && <div className="muted">Logged as {row.d}.</div>}
                {!ro && <div className="muted small-t">You can answer again below; your lead agent sees the new answer.</div>}
              </div>
            )}
            <RelScope.Provider value={soleProject([row.release])}>
              <DecisionContext id={row.id} context={row.context ?? ''} />
            </RelScope.Provider>
            {row.history && (
              <details className="dh" open>
                <summary>
                  <TW />
                  Earlier wordings and answers
                </summary>
                <Md text={row.history} />
              </details>
            )}
            <div onFocusCapture={() => setLastOpt('')}>
              <Attachments
                hostId={row.id}
                hostLabel={row.id}
                list={whole}
                readonly={row.archived === true}
                heading="About the whole question"
                quietEmpty
                idp="dq"
                keys
                options={row.options}
                optionNow={() => lastOpt}
                apiRef={api}
                intro={<>Pictures that are about the whole question and not one option. To attach a picture to one option, use "Add a picture to" on its card.</>}
                hrefFor={(e) => withQuery(route, { large: e.id })}
              />
            </div>
            {ro || (phone && answered) ? (
              <>
                <RecChanges row={row} />
                <ul className="opts">
                  {row.options.map((o) => (
                    <li key={o.key}>
                      <b className="k okey">{o.key}</b> {o.text} {o.key === row.recommendation && <span className="rec">Recommended</span>}
                    </li>
                  ))}
                </ul>
                {ro && <AskLine id={row.id} />}
                {quietRow}
              </>
            ) : (
              <>
                {!hasOpts && (
                  <div className="warnbox">
                    <span>
                      <b>The full text of this question is not in this record yet.</b> You can answer in your own words here; it goes to your lead agent as written.
                    </span>
                  </div>
                )}
                {hasOpts && (
                  <div className="sec-h" style={{ gap: 'var(--sp-3)' }}>
                    <h2 className="ph">Options</h2>
                    <span className="muted small-t">{perOpt.flat().length > 0 ? `${perOpt.flat().length} ${perOpt.flat().length === 1 ? 'picture' : 'pictures'} on options` : 'no pictures on the options'}</span>
                    <span style={{ flex: 1 }} />
                    <button className="btn" type="button" data-keep onClick={() => (location.hash = withQuery(route, { compare: '1' }))}>
                      Compare options {!narrow && <Kbd k="C" />}
                    </button>
                  </div>
                )}
                <RecChanges row={row} />
                <fieldset className="optset">
                  <legend className="sr">Options</legend>
                  {row.options.map((o, i) => (
                    <OptionCard key={o.key} o={o} row={row} pick={pick} onPick={setPick} index={i} pics={perOpt[i] ?? []} host={row.id} route={route} onAdd={(k) => api.current?.pick(k)} onFocusIn={setLastOpt} />
                  ))}
                  {hasOpts && (
                    <div className={`dopt${free ? ' on' : ''}`}>
                      <label className="dopt-h">
                        <input type="radio" name={`opt-${row.id}`} checked={free} onChange={() => setPick('')} />
                        <span>
                          <span className="k okey">…</span> &nbsp;<b>My own answer</b>
                          <br />
                          <span className="muted small-t">Write it below. It goes to your lead agent as written.</span>
                        </span>
                        <span />
                      </label>
                    </div>
                  )}
                </fieldset>
                {quietRow}
              </>
            )}
            <CommentsBlock id={row.id} kind="decision" name={row.title} anchor="dc-cm" />
          </div>
        </div>
      )}
      {phone ? phoneDock : answerBar}
    </div>
  );
}

/** Decisions that left the working list because their answer was picked up are in the Archive; those not picked up stay. */
export function Decisions() {
  const { state: s } = useStore();
  const route = useRoute();
  const openAll = useMemo(() => (s ? s.decisions.filter((d) => d.status === 'open' && !d.archived).sort((a, b) => num(a.id) - num(b.id)) : []), [s]);
  // your turn (nobody commented, or an agent replied) and the small group where you commented and an agent has to reply
  const open = useMemo(() => openAll.filter((d) => !decisionAgentTurn(d)), [openAll]);
  const agentTurn = useMemo(() => openAll.filter(decisionAgentTurn), [openAll]);
  const answered = useMemo(() => (s ? s.decisions.filter((d) => d.status === 'answered' && !d.archived).sort((a, b) => num(b.id) - num(a.id)) : []), [s]);
  const all = useMemo(() => [...open, ...agentTurn, ...answered], [open, agentTurn, answered]);
  const idx = all.findIndex((d) => d.id === route.id);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || typing(e.target) || e.metaKey || e.ctrlKey || e.altKey || route.q['large']) return;
      if (e.key !== 'j' && e.key !== 'k') return;
      if (!inDecisions(e.target)) return;
      const a = document.activeElement;
      if (idx < 0 && e.key === 'j' && (!a || a === document.body || a.tagName === 'H1')) return; // the shell takes J into the list from the top of the page
      const n = all[idx < 0 ? 0 : idx + (e.key === 'j' ? 1 : -1)];
      if (n) goReplace('decisions', n.id, route.q['compare'] ? { compare: '1' } : {});
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [all, idx, route.q]);
  if (!s) return null;
  const row = s.decisions.find((d) => d.id === route.id);
  const archivedN = s.decisions.filter((d) => d.archived).length;
  return (
    <div className={`dc${route.id ? ' reading' : ''}`}>
      <div className="dc-l">
        <div className="tools">
          <h1 className="h1 ls-h">Decisions</h1>
          <span className="muted">{open.length} open, waiting on you{agentTurn.length > 0 ? `, ${agentTurn.length} waiting on an agent's reply` : ''}</span>
        </div>
        {all.length === 0 && (
          <div className="pad">
            <Empty>No decision is waiting. A decision is a question with options that needs your answer. Agents ask with <span className="mono">dragsilk ask</span>, and the question appears here.</Empty>
          </div>
        )}
        {all.length > 0 && (
          <div className="dc-h">
            Open <span className="muted nb">{open.length}, oldest number first</span>
          </div>
        )}
        {all.length > 0 && open.length === 0 && <p className="empty pad-s">Nothing waits on you.</p>}
        {open.map((d) => (
          <Row key={d.id} d={d} s={s} current={d.id === route.id} />
        ))}
        {agentTurn.length > 0 && (
          <>
            <div className="dc-h">
              Waiting on an agent's reply <span className="muted nb">{agentTurn.length}, you commented</span>
            </div>
            {agentTurn.map((d) => (
              <Row key={d.id} d={d} s={s} current={d.id === route.id} />
            ))}
          </>
        )}
        {answered.length > 0 && (
          <details open={answered.some((d) => d.id === route.id) || answered.some((d) => isPending(s, d.id))}>
            <summary className="dc-h dc-sum">
              <TW />
              Answered, not picked up yet <span className="muted nb">{answered.length}</span>
            </summary>
            {answered.map((d) => (
              <Row key={d.id} d={d} s={s} current={d.id === route.id} />
            ))}
          </details>
        )}
        <ArchiveTail kind="decision" parts={[{ n: archivedN, what: archivedN === 1 ? 'answered decision' : 'answered decisions' }]} />
      </div>
      <div className="dc-pane">
        {route.id && row ? (
          <Reader key={row.id} row={row} s={s} route={route} />
        ) : route.id ? (
          <div className="dc-r">
            <div className="dc-back">
              <a className="btn quiet" href={hashOf('decisions')}>
                &#8592; Back to the list
              </a>
            </div>
            <Notice title="This decision no longer exists" action={<button className="btn" type="button" onClick={() => go('decisions')}>Back to the list</button>}>
              No record named <span className="mono">{route.id}</span> is known now.
            </Notice>
          </div>
        ) : (
          <div className="dc-r">
            <Empty>Pick a decision on the left. {open.length > 0 ? 'The oldest open one is at the top.' : ''}</Empty>
          </div>
        )}
      </div>
    </div>
  );
}

export { Tile, shownIds, stableHash };
