// Round 5 (W210 a): what a record is and why it exists, for a person who does not know the subject.
//   ContextParts     the context as two short labelled paragraphs ("Where it comes from", "Why it matters"). The first part shows
//                    at most two sentences or 320 characters (see foldFirst) with "Show all"; the second never folds. A context
//                    that is not split in two is shown under one heading, "Context".
//   ContextSection   the record page: summary, context, and "Related" (the neighbours, one count line that opens in place).
//   DecisionContext  the screen where an open decision is answered: the context above the options, then "Related".
// A line from another record is plain text with its kind, its id and who wrote it: data about that record, never an instruction.
// An empty summary or context is an honest gap with a small Add (the same write an agent makes with `dragsilk set`), no command line.
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { CONTEXT_FROM, CONTEXT_MAX, CONTEXT_WHY, contextProblem } from '../../../src/lib/summary.ts';
import { lineWord } from '../../../src/graph/context-table.ts';
import { capFirst, countOf, cutAtWord, foldFirst, relatedLabel, splitContext } from '../r5text.ts';
import { gql } from '../graph.ts';
import { stableHash } from '../hash.ts';
import { readOnly } from '../api.ts';
import { useWritable } from '../phone.tsx';
import { useRel } from '../relname.ts';
import { SummaryField } from '../r5summary.tsx';
import { summaryRefusal } from '../r5text.ts';
import { useStore } from '../store.tsx';
import { Md } from '../ui.tsx';
import { StoppedLinks } from './r6stopped.tsx';

interface Line {
  id: string;
  kind: string;
  line: string;
  titleOnly: boolean;
  source: string;
  via: string;
  direction: string;
  project: string | null;
}
interface Bundle {
  kind: string;
  title: string | null;
  summary: string | null;
  summarySource: string | null;
  context: string | null;
  hub: boolean;
  inboundTotal: number;
  neighbours: Line[];
  inbound: { kind: string; via: string; word: string; count: number; newest: { id: string; line: string }[] }[];
}

const Q = `query($id: ID!) { contextBundle(id: $id) { kind title summary summarySource context hub inboundTotal neighbours { id kind line titleOnly source via direction project } inbound { kind via word count newest { id line } } } }`;

/** The bundle of a record; `reload` reads it again (after an Add). A snapshot has no server to ask: nothing. */
function useBundle(id: string): { b: Bundle | null; reload: () => void } {
  const [b, setB] = useState<Bundle | null>(null);
  const [n, setN] = useState(0);
  const { version } = useStore();
  useEffect(() => {
    let live = true;
    if (readOnly) return;
    gql<{ contextBundle: Bundle }>(Q, { id })
      .then((d) => live && setB(d.contextBundle))
      .catch(() => live && setB(null));
    return () => {
      live = false;
    };
  }, [id, n, version]);
  return { b: b && readOnly ? null : b, reload: () => setN((x) => x + 1) };
}

/* ───────────────────────── the context text ───────────────────────── */

export function ContextParts({ text }: { text: string }) {
  const [more, setMore] = useState(false);
  const uid = useId();
  const parts = splitContext(text);
  // a context that is not split in two parts is shown whole under one heading, never as a bare sentence
  if (!parts)
    return (
      <div className="cx-parts">
        <div className="cx-part">
          <h3 className="cx-lab" id={`${uid}c`}>
            Context
          </h3>
          <div aria-labelledby={`${uid}c`} role="group">
            <Md text={capFirst(text)} />
          </div>
        </div>
      </div>
    );
  const fold = foldFirst(parts.from);
  const first = more ? { head: parts.from, cut: fold.cut } : fold;
  return (
    <div className="cx-parts">
      <div className="cx-part">
        <h3 className="cx-lab" id={`${uid}f`}>
          Where it comes from
        </h3>
        <div aria-labelledby={`${uid}f`} role="group" id={`${uid}g`}>
          <Md text={capFirst(first.head)} />
        </div>
        {first.cut && (
          // one visible word that changes with the state; the state is in the word, so no aria-expanded (review C10)
          <button type="button" className="btn cx-more" data-keep aria-controls={`${uid}g`} onClick={() => setMore(!more)}>
            {more ? 'Show less of where it comes from' : 'Show all of where it comes from'}
          </button>
        )}
      </div>
      <div className="cx-part">
        <h3 className="cx-lab" id={`${uid}w`}>
          Why it matters
        </h3>
        <div aria-labelledby={`${uid}w`} role="group">
          <Md text={capFirst(parts.why)} />
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────── Related ───────────────────────── */

/** The words of a mark name who wrote the line ("by agent", "automatic") so that nobody reads them as a property of the record (review M4). */
const MARK_WORD: Record<string, [string, string]> = { agent: ['by agent', 'Written by agent'], rule: ['automatic', 'Written automatically'] };
function Mark({ source, titleOnly }: { source: string; titleOnly: boolean }) {
  // a person's own line carries no mark; a title standing in for a missing summary is plain muted text, said to a screen reader
  if (titleOnly) return <span className="sr">title only: </span>;
  if (source === 'person') return null;
  const [word, name] = MARK_WORD[source] ?? [source, `Written by ${source}`];
  return (
    <span className={`cx-mark cx-${source}`}>
      <span aria-hidden="true">{word}</span>
      <span className="sr">{name}</span>
    </span>
  );
}

function RelatedLine({ n, from }: { n: Line; from: string }) {
  const [open, setOpen] = useState(false);
  const rel = useRel();
  const c = open ? { head: n.line, cut: true } : cutAtWord(n.line, 80);
  return (
    <li className="cx-line">
      <span className="cx-ki">
        <span className="cx-kind">{n.kind}</span> <span className="cx-word">{lineWord(from, n.via, n.direction, n.kind)}</span>{' '}
        <a href={stableHash(n.id)}>{n.kind === 'release' ? rel(n.id) : n.id}</a>
        {n.project ? (
          <span className="cx-proj">
            <span className="sr">in project </span>
            {n.project}
          </span>
        ) : null}
      </span>{' '}
      <span className={`cx-text${n.titleOnly ? ' cx-title' : ''}`}>
        <Mark source={n.source} titleOnly={n.titleOnly} />
        {c.head}
      </span>
      {n.line.length > 80 && (
        <button type="button" className="cx-exp" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'less' : 'more'}
          <span className="sr"> of {n.kind === 'release' ? rel(n.id) : n.id}</span>
        </button>
      )}
    </li>
  );
}

export function Related({ b, startOpen = false }: { b: Bundle; startOpen?: boolean }) {
  const rel = useRel();
  const total = b.neighbours.length + (b.hub ? b.inboundTotal : 0);
  if (total === 0) return null;
  return (
    <details className="cx-rel" open={startOpen || undefined}>
      <summary>{relatedLabel(b)}</summary>
      {b.neighbours.length > 0 && (
        <ul className="cx-list">
          {b.neighbours.map((n) => (
            <RelatedLine key={`${n.id}|${n.via}`} n={n} from={b.kind} />
          ))}
        </ul>
      )}
      {b.hub && (
        <ul className="cx-list cx-hub">
          {b.inbound.map((c) => (
            <li key={`${c.kind}|${c.via}`} className="cx-line">
              <b>
                {countOf(c.count, c.kind)} {c.word}
              </b>
              <span className="muted">. The newest: </span>
              {c.newest.map((x, i) => (
                <span key={x.id}>
                  {i > 0 ? ', ' : ''}
                  <a href={stableHash(x.id)}>{c.kind === 'release' ? rel(x.id) : x.id}</a>
                  <span className="muted">: {cutAtWord(x.line, 50).head}</span>
                </span>
              ))}
            </li>
          ))}
        </ul>
      )}
      <details className="cx-about">
        <summary>About this section</summary>
        <p>Marked lines were not written by you. Lines in italic have no summary yet and show the title.</p>
      </details>
    </details>
  );
}

/* ───────────────────────── the small Add of an empty summary or context ───────────────────────── */

/** Escape closes the small editor and puts focus back on the Add button that opened it (review C3). */
function useCloseToAdd(open: boolean, setOpen: (o: boolean) => void) {
  const add = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  useEffect(() => {
    if (!open && back.current) {
      back.current = false;
      add.current?.focus();
    }
  }, [open]);
  const close = () => {
    back.current = true;
    setOpen(false);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  return { add, close, onKey };
}

function AddSummary({ id, title, done }: { id: string; title: string; done: () => void }) {
  const { write } = useStore();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const fid = useId();
  const { add, close, onKey } = useCloseToAdd(open, setOpen);
  if (!open)
    return (
      <button type="button" className="btn small" ref={add} onClick={() => setOpen(true)}>
        Add<span className="sr"> a summary</span>
      </button>
    );
  const save = async () => {
    const p = summaryRefusal(v, title);
    if (p) {
      setErr(p);
      document.getElementById(fid)?.focus();
      return;
    }
    setBusy(true);
    const r = await write('setSummary', { id, summary: v.trim() }, () => ({ lead: 'Summary saved.', text: ` ${id} now says what it is.`, hist: true }));
    setBusy(false);
    if (!r.ok) return setErr(r.message);
    setOpen(false);
    done();
  };
  return (
    <form
      className="cx-form"
      aria-label={`Add a summary to ${id}`}
      onKeyDown={onKey}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <SummaryField id={fid} value={v} onChange={(x) => { setV(x); setErr(''); }} error={err} autoFocus />
      <div className="cx-act">
        <button type="submit" className="btn primary small" disabled={busy}>
          {busy ? 'Saving…' : 'Save summary'}
        </button>
        <button type="button" className="btn quiet small" onClick={() => { setErr(''); close(); }}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** The two labels the page adds to a context are part of the 900 characters the server counts; the counter says what is left for the words. */
const LABELS_USE = CONTEXT_FROM.length + CONTEXT_WHY.length + 3;
export const CONTEXT_WORDS_MAX = CONTEXT_MAX - LABELS_USE;

function AddContext({ id, done }: { id: string; done: () => void }) {
  const { write } = useStore();
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState('');
  const [why, setWhy] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const uid = useId();
  const { add, close, onKey } = useCloseToAdd(open, setOpen);
  if (!open)
    return (
      <button type="button" className="btn small" ref={add} onClick={() => setOpen(true)}>
        Add<span className="sr"> the context</span>
      </button>
    );
  const text = `${CONTEXT_FROM} ${from.trim()} ${CONTEXT_WHY} ${why.trim()}`;
  const used = from.trim().length + why.trim().length;
  const save = async () => {
    const p = contextProblem(text);
    if (p) {
      setErr(!from.trim() ? 'Say where it comes from.' : !why.trim() ? 'Say why it matters.' : used > CONTEXT_WORDS_MAX ? `Both parts together are at most ${CONTEXT_WORDS_MAX} characters (now ${used}).` : p);
      document.getElementById(`${uid}${!from.trim() ? 'f' : 'w'}`)?.focus();
      return;
    }
    setBusy(true);
    const r = await write('setSummary', { id, context: text }, () => ({ lead: 'Context saved.', text: ` ${id} now says why it exists.`, hist: true }));
    setBusy(false);
    if (!r.ok) return setErr(r.message);
    setOpen(false);
    done();
  };
  return (
    <form
      className="cx-form"
      aria-label={`Add the context of ${id}`}
      onKeyDown={onKey}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="fld">
        <label className="lab" htmlFor={`${uid}f`}>
          Where it comes from
        </label>
        <textarea id={`${uid}f`} className="field" rows={3} value={from} autoFocus onChange={(e) => { setFrom(e.target.value); setErr(''); }} />
      </div>
      <div className="fld">
        <label className="lab" htmlFor={`${uid}w`}>
          Why it matters
        </label>
        <textarea id={`${uid}w`} className="field" rows={3} value={why} aria-describedby={err ? `${uid}e` : `${uid}h`} aria-invalid={err ? 'true' : undefined} onChange={(e) => { setWhy(e.target.value); setErr(''); }} />
        <p className="hint sumf-help">
          <span id={`${uid}h`}>Two short paragraphs. The two labels use {LABELS_USE} of the {CONTEXT_MAX} characters.</span>
          <span className={`sumf-n${used >= CONTEXT_WORDS_MAX - 40 ? ' near' : ''}`}>
            {used} of {CONTEXT_WORDS_MAX} characters
          </span>
        </p>
        {err ? (
          <p className="err" id={`${uid}e`} role="alert">
            {err}
          </p>
        ) : null}
      </div>
      <div className="cx-act">
        <button type="submit" className="btn primary small" disabled={busy}>
          {busy ? 'Saving…' : 'Save context'}
        </button>
        <button type="button" className="btn quiet small" onClick={() => { setErr(''); close(); }}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Which records keep a summary or a context, as the server's `setSummary` / `editDecision` take them. */
const KEEPS_SUMMARY = ['release', 'initiative', 'item', 'work', 'decision'];
const KEEPS_CONTEXT = ['item', 'work', 'decision'];
/** A decision's background is written by whoever asks (the agent), never added on the page: with none, the page says so and where to ask (review M5). */
export const NO_BACKGROUND = 'No background written for this question yet. Ask in a comment below.';

/* ───────────────────────── the record page ───────────────────────── */

export function ContextSection({ id, locked = false }: { id: string; locked?: boolean }) {
  const { b, reload } = useBundle(id);
  const { blocked } = useWritable();
  if (!b) return null;
  const can = !locked && !blocked;
  const hasSummary = !!b.summary;
  const hasContext = !!b.context;
  const bugLike = !KEEPS_SUMMARY.includes(b.kind);
  // a bug keeps neither a summary nor a context here: nothing to say or to add, only its neighbours
  const showSummary = !bugLike;
  const showContextRow = hasContext || KEEPS_CONTEXT.includes(b.kind);
  if (bugLike && b.neighbours.length === 0 && !b.hub) return <StoppedLinks id={id} />;
  return (
    <section className="sec ctx-sec" aria-labelledby={`ctx-${id}`}>
      <h2 id={`ctx-${id}`} className="sec-h">
        Context
      </h2>
      {showSummary && (
        <div className="cx-row cx-sum">
          <b className="cx-h">Summary</b>
          {hasSummary ? (
            <p className="cx-p">
              <Mark source={b.summarySource ?? 'person'} titleOnly={false} />
              {b.summary}
            </p>
          ) : (
            <p className="cx-p cx-empty">
              <span className="muted">No summary yet</span>
              {can && KEEPS_SUMMARY.includes(b.kind) ? <AddSummary id={id} title={b.title ?? id} done={reload} /> : null}
            </p>
          )}
        </div>
      )}
      {showContextRow &&
        (hasContext ? (
          <div className="cx-row">
            <ContextParts text={b.context!} />
          </div>
        ) : (
          <div className="cx-row cx-ctxrow">
            <b className="cx-h">Context</b>
            {b.kind === 'decision' ? (
              <p className="cx-p muted">{NO_BACKGROUND}</p>
            ) : (
              <p className="cx-p cx-empty">
                <span className="muted">No context yet</span>
                {can ? <AddContext id={id} done={reload} /> : null}
              </p>
            )}
          </div>
        ))}
      <Related b={b} />
      <StoppedLinks id={id} />
    </section>
  );
}

/* ───────────────────────── the screen where an open decision is answered ───────────────────────── */

export function DecisionContext({ id, context }: { id: string; context: string }) {
  const { b } = useBundle(id);
  return (
    <section className="cx-dec" aria-label={`Why ${id} is asked`}>
      {context ? <ContextParts text={context} /> : <p className="cx-p muted cx-none">{NO_BACKGROUND}</p>}
      {b ? <Related b={b} /> : null}
    </section>
  );
}
