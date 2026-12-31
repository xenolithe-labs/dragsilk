// Round 4: the one comments block (a record page, the Decisions page, an initiative, a release), "Also about...", the Comments page
// and the comment counts. Boards: r4-4-comments (a), r4-8-decision-comments (a). Every list is read with `commentList(about:)`, so a
// comment shows on the record it was written on and on every record it is also about.
import { useRel } from '../relname.ts';
import { MoreText } from './r4more.tsx';
import { useEffect, useId, useMemo, useReducer, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { hashOf, stableHash, useRoute } from '../hash.ts';
import { useModel } from '../r3ctx.tsx';
import { Dlg } from '../r3ui.tsx';
import { loadComments, type CommentRow } from '../r4.ts';
import { useRecordBody, useStore } from '../store.tsx';
import { PendingChip } from '../ui.tsx';
import { Kbd } from '../ui.tsx';
import { useDraft, usePhone, useWritable } from '../phone.tsx';
import { focusEl } from '../util.ts';
import type { Comment } from '../graph.ts';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "26 Dec 04:40" in local time. */
export function when(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getDate()} ${MON[d.getMonth()]} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
/** Cut at a word end, never in the middle of a word. */
const short = (t: string, n: number): string => {
  if (t.length <= n) return t;
  const cut = t.slice(0, n - 1);
  const at = cut.lastIndexOf(' ');
  return `${(at > n * 0.5 && t[n - 1] !== ' ' ? cut.slice(0, at) : cut).trimEnd()}…`;
};
const isOwner = (by: string): boolean => by === 'owner' || by.startsWith('owner');

/** How a record is named in a sentence or a link: a release by "Release 0.8.0", a bug by its title, the rest by id and title. */
export function recWords(kind: string, id: string, title: string | null | undefined, n = 64): string {
  const k = kind.toLowerCase();
  if (k === 'release' || k === 'shelf') return `Release ${id}`;
  const t = (title ?? '').trim();
  if (k === 'bug') return t ? short(t, n) : id;
  return t ? short(`${id} ${t}`, n) : id;
}

export const rowFromComment = (id: string, c: Comment, k: number): CommentRow => ({ id: c.id || `${id}#${k}`, text: c.text, at: c.at, by: c.by, origin: id, originKind: '', originTitle: null, also: c.also ?? [] });

const fetchAbout = (id: string) => loadComments({ about: id, limit: 200 });

/* ───────────────────────── "Also about..." ───────────────────────── */

export interface Hit {
  id: string;
  kind: string;
  title: string;
  /** What to show as the id (a bug's full id). */
  note?: string;
}

/** Every record a comment can be about, searched by id or by the words of the title. */
/** Letters and digits only, lower case: "P 112", "p-112" and "render-engine" find the same rows (walk: the picker ignores punctuation). */
export const flat = (t: string): string => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
export function useRecordSearch(q: string, exclude: Set<string>): Hit[] {
  const m = useModel();
  const { state } = useStore();
  return useMemo(() => {
    const words = q.toLowerCase().split(/[\s,]+/).map(flat).filter(Boolean);
    if (!words.length) return [];
    const all: Hit[] = [
      ...m.inis.map((p) => ({ id: p.id, kind: 'Initiative', title: p.title })),
      ...m.releases.map((r) => ({ id: r.id, kind: r.kind === 'shelf' ? 'Shelf' : 'Release', title: r.title ?? '' })),
      ...m.allItems.map((i) => ({ id: i.id, kind: 'Item', title: i.title })),
      ...(state?.bugs ?? []).map((b) => ({ id: b.id, kind: 'Bug', title: b.title })),
      ...(state?.work ?? []).map((w) => ({ id: w.id, kind: 'Work', title: w.title })),
      ...(state?.decisions ?? []).map((d) => ({ id: d.id, kind: 'Decision', title: d.title })),
    ];
    const seen = new Set<string>();
    return all
      .filter((r) => {
        if (exclude.has(r.id) || seen.has(r.id)) return false;
        const hay = flat(`${r.id} ${r.title}`);
        if (!words.every((w) => hay.includes(w))) return false;
        seen.add(r.id);
        return true;
      })
      .slice(0, 30);
  }, [q, m, state, exclude]);
}

function AlsoDialog({ c, onClose, onDone }: { c: CommentRow; onClose: () => void; onDone: (id: string) => void }) {
  const { write } = useStore();
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const exclude = useMemo(() => new Set([c.origin, ...c.also.map((a) => a.id)]), [c]);
  const res = useRecordSearch(q, exclude);
  const here = c.originKind.toLowerCase() === 'release' ? `Release ${c.origin}` : short(c.originTitle || c.origin, 60);
  const add = async (r: Hit) => {
    if (busy) return;
    setBusy(true);
    setErr('');
    const label = r.kind === 'Release' || r.kind === 'Shelf' ? `release ${r.id}` : recWords(r.kind, r.id, r.title, 60);
    const r2 = await write('commentAlso', { id: c.id, target: r.id }, () => ({
      lead: 'Done.',
      text: ` The comment now also shows on ${label}. It stays on ${here}, where it was written.`,
      hist: true,
    }));
    setBusy(false);
    if (!r2.ok) return setErr(r2.message);
    onDone(c.id);
    onClose();
  };
  const key = (e: KeyboardEvent) => {
    if (!res.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setHi((h) => Math.max(0, Math.min(res.length - 1, h + (e.key === 'ArrowDown' ? 1 : -1))));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const r = res[Math.min(hi, res.length - 1)];
      if (r) void add(r);
    }
  };
  // keys typed in the dialog never reach the page's own shortcuts (a, 1, J, K...): a comment flow must not answer or judge anything
  return createPortal(
    <div style={{ display: 'contents' }} onKeyDown={(e) => e.stopPropagation()}>
    <Dlg title="Also about…" cls="x-wide" onClose={onClose} focus="#c4alq" footer={<button type="button" className="btn quiet" onClick={onClose}>Close</button>}>
      <p className="sub"><MoreText text={c.text} max={140} what="the comment" /></p>
      <p className="c4hint">
        The comment stays where it was written (<a href={stableHash(c.origin)} onClick={onClose}>{here}</a>). Pick a row and it also shows on that record.
      </p>
      <div className="fld">
        <label className="lab" htmlFor="c4alq">
          Find a record by id or title
        </label>
        <input id="c4alq" className="field" value={q} onChange={(e) => { setQ(e.target.value); setHi(0); }} onKeyDown={key} placeholder="for example I-001, 1.0.0, a word of the title" autoComplete="off" aria-controls="c4res" />
      </div>
      {err && (
        <p className="err" role="alert">
          {err}
        </p>
      )}
      {q.trim() ? (
        <ul className="c4res" id="c4res" aria-label="Matching records">
          {res.map((r, k) => (
            <li key={`${r.kind}${r.id}`} className={k === Math.min(hi, res.length - 1) ? 'hi' : ''}>
              <button type="button" className="c4resrow" aria-label={`Add ${r.id}, ${r.title || r.kind}`} disabled={busy} onClick={() => void add(r)} onMouseEnter={() => setHi(k)}>
                <span className="chip">{r.kind}</span>
                <span className="c4rt">
                  {short(r.title || r.id, 90)}
                  <br />
                  <span className="mono muted">{r.id}</span>
                </span>
                <span className="c4add" aria-hidden="true">
                  Add
                </span>
              </button>
            </li>
          ))}
          {!res.length && <li className="muted c4none">Nothing matches.</li>}
        </ul>
      ) : (
        <p className="c4hint">Type an id such as I-001 or W1, a release such as 1.0.0, or words of a title.</p>
      )}
    </Dlg>
    </div>,
    document.body,
  );
}

/* ───────────────────────── one comment ───────────────────────── */

const alsoWords = (source: string): string => (source === 'text' ? 'named in the text' : 'added by you');

function CommentView({ c, here, mode, flash, readOnly, pending, onAlso, onRemove }: { c: CommentRow; here: string; mode: 'block' | 'list'; flash: boolean; readOnly: boolean; pending: boolean; onAlso: (c: CommentRow, opener: HTMLElement) => void; onRemove: (c: CommentRow, target: string, title: string) => void }) {
  const mine = isOwner(c.by);
  const away = c.origin !== here && mode === 'block';
  const originLabel = recWords(c.originKind, c.origin, c.originTitle, 90);
  return (
    <article className={`c4c${mine ? ' me' : ' agent'}${flash ? ' c4flash' : ''}`} id={`${c.id}-${here || 'all'}`} aria-label={`Comment ${c.id} by ${mine ? 'you' : c.by}`}>
      <div className="c4h">
        <b>{mine ? 'You' : c.by}</b> <span className="muted">{when(c.at)}</span> <span className="mono muted">{c.id}</span>
        {pending && <PendingChip />}
        {away && (
          <span className="c4wrote">
            {' '}
            · Written on <a href={stableHash(c.origin)}>{originLabel}</a>
          </span>
        )}
      </div>
      <p className="c4t">{c.text}</p>
      <div className="c4f">
        {mode === 'list' && (
          <span className="c4wr">
            <span className="muted">Written on</span> <a href={stableHash(c.origin)}>{originLabel}</a>
          </span>
        )}
        {mode === 'list' && c.also.length > 0 && (
          <span className="c4al">
            <span className="muted">Also about:</span>{' '}
            {c.also.map((a, k) => (
              <span key={a.id}>
                {k > 0 && ', '}
                <a href={stableHash(a.id)}>{recWords(a.kind, a.id, a.title, 60)}</a> <span className="muted">({alsoWords(a.source)})</span>
              </span>
            ))}
          </span>
        )}
        {mode === 'block' && c.also.length > 0 && (
          <span className="c4al">
            <span className="muted">Also about:</span>
            {c.also.map((a) => {
              const label = recWords(a.kind, a.id, a.title, 60);
              return (
                <span key={a.id} className="c4chip">
                  <span className="c4ct">
                    {a.id === here ? <span className="c4k">this record</span> : <a href={stableHash(a.id)}>{label}</a>} <span className="muted">{alsoWords(a.source)}</span>
                  </span>
                  {!readOnly && (
                    <button type="button" className="btn small quiet" onClick={() => onRemove(c, a.id, label)}>
                      Remove<span className="sr"> the link from {c.id} to {label}</span>
                    </button>
                  )}
                </span>
              );
            })}
          </span>
        )}
        {!readOnly && (
          <button type="button" className="btn small c4also" onClick={(e) => onAlso(c, e.currentTarget)}>
            Also about…<span className="sr"> add a record to {c.id}</span>
          </button>
        )}
      </div>
    </article>
  );
}

/** Also-about dialog and remove, shared by the block and the Comments page. */
function useAlso() {
  const { write, setStatus } = useStore();
  const [dlg, setDlg] = useState<{ c: CommentRow; opener: HTMLElement } | null>(null);
  const [flash, setFlash] = useState('');
  useEffect(() => {
    if (!flash) return;
    const t = window.setTimeout(() => setFlash(''), 8000);
    return () => window.clearTimeout(t);
  }, [flash]);
  const remove = async (c: CommentRow, target: string, label: string) => {
    const r = await write('commentAlsoRemove', { id: c.id, target }, () => ({ lead: 'Removed.', text: ` The comment no longer shows on ${label}. The comment itself was not touched.`, hist: true }));
    if (!r.ok) setStatus({ kind: 'bad', lead: 'Not removed:', text: r.message, seq: Date.now() });
    else setFlash(c.id);
  };
  const dialog = dlg ? (
    <AlsoDialog
      c={dlg.c}
      onClose={() => {
        const o = dlg.opener;
        setDlg(null);
        window.setTimeout(() => document.body.contains(o) && focusEl(o, false), 30);
      }}
      onDone={setFlash}
    />
  ) : null;
  return { open: (c: CommentRow, opener: HTMLElement) => setDlg({ c, opener }), remove, flash, dialog };
}

/* ───────────────────────── the composer ───────────────────────── */

function Composer({ id, label, placeholder, decision, onSent, extraNote }: { id: string; label: string; placeholder: string; decision: boolean; onSent: (n: number) => void; extraNote?: ReactNode }) {
  const { edit, busy, setStatus } = useStore();
  const { blocked } = useWritable();
  const [text, setText, clear] = useDraft(`cm:${id}`);
  const [also, setAlso, clearAlso] = useDraft(`cmalso:${id}`);
  const uid = useId();
  const phone = usePhone();
  const boxRef = useRef<HTMLDivElement>(null);
  // D3 (re-walk F3, J18): on a phone, reaching the box brings the whole composer, its Send button too, into the part of the screen above the
  // pinned answer bar (the page scrolls only as far as that takes). Done again once the keyboard has moved the visible area.
  const reveal = () => {
    if (!phone) return;
    const go = () => boxRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    go();
    window.setTimeout(go, 350);
  };
  const send = async () => {
    const t = text.trim();
    if (!t || blocked || busy > 0) return;
    const ids = [...new Set(also.split(/[\s,]+/).filter(Boolean))];
    const r = await edit({ action: 'comment', id, text: t, ...(ids.length ? { also: ids } : {}) });
    if (!r) return;
    clear();
    clearAlso();
    onSent(r.change.n);
    // name the links the tracker made from the text, as the board does
    try {
      const top = (await loadComments({ about: id, limit: 5 })).find((c) => c.text === t);
      const links = top?.also ?? [];
      setStatus({
        kind: 'ok',
        lead: 'Comment sent',
        text: ` on ${recWordsFor(id, top)}.${links.length ? ` It is also about ${links.map((a) => a.id).join(', ')}${links.some((a) => a.source === 'text') ? ' (named in the text)' : ''}; Remove takes a link away.` : ''} A comment itself is not undone.`,
        hist: true,
        seq: Date.now(),
      });
    } catch {
      /* the band the store set stays */
    }
  };
  return (
    <div className="c4box" ref={boxRef}>
      <label className="lab" htmlFor={`${uid}t`}>
        {label}
      </label>
      <textarea
        id={`${uid}t`}
        className="field"
        rows={3}
        placeholder={placeholder}
        value={text}
        disabled={blocked}
        onFocus={reveal}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            void send();
          }
        }}
      />
      <div className="c4also-f">
        <label className="lab" htmlFor={`${uid}a`}>
          Also about (optional: an id such as I-001, or a release such as 1.0.0)
        </label>
        <input id={`${uid}a`} className="field" value={also} disabled={blocked} onFocus={reveal} onChange={(e) => setAlso(e.target.value)} onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); void send(); } }} placeholder="optional" autoComplete="off" />
      </div>
      <div className="c4go">
        <span className="muted c4note">
          {decision && (
            <>
              <b>A comment asks or adds; it does not answer.</b> The decision stays open until you answer it above. The agent reads the comment and replies here.{' '}
            </>
          )}
          A record id or a release in the text becomes an &quot;also about&quot; link on its own. You can remove it.
          {extraNote}
          <span className="c4keys">
            {' '}
            <Kbd k="Ctrl" /> <Kbd k="Enter" /> sends.
          </span>
        </span>
        <button type="button" className="btn primary" disabled={!text.trim() || busy > 0 || blocked} onClick={() => void send()}>
          {decision ? 'Send comment (does not answer)' : 'Send comment'}
        </button>
      </div>
    </div>
  );
}

function recWordsFor(id: string, top: CommentRow | undefined): string {
  if (/^\d+\.\d+\.\d+$|^backlog$|^later$|^after-/.test(id)) return `release ${id}`;
  return top ? recWords(top.originKind, top.origin, top.originTitle, 50) : id;
}

/* ───────────────────────── the block ───────────────────────── */

export interface CommentsBlockProps {
  /** The record the comments are on: a work slug, I-, P-, BUG-, W or a release id. */
  id: string;
  kind: 'item' | 'bug' | 'work' | 'decision' | 'initiative' | 'release';
  /** A short name of the record, for the box label ("bug The edge names of..."). */
  name?: string;
  /** The comments the page already holds, shown when the list cannot be read (a snapshot). */
  fallback?: Comment[];
  /** An archived record keeps its comments. */
  readonly?: boolean;
  /** False on the phone where a docked bar writes the comment. */
  box?: boolean;
  /** Replaces the box on a phone: a link to a page of its own. */
  boxLink?: ReactNode;
  /** The id of the heading (the "Comments" jump of a record page uses s-c). */
  anchor?: string;
  /** The id of the section itself (Work scrolls to d-cm). */
  sectionId?: string;
}

export function CommentsBlock({ id, kind, name, fallback, readonly, box = true, boxLink, anchor = 's-c', sectionId }: CommentsBlockProps) {
  const { state: s, ro, busy } = useStore();
  const route = useRoute();
  const dec = kind === 'decision';
  const { data, error } = useRecordBody(id, fetchAbout);
  const also = useAlso();
  const ref = useRef<HTMLElement>(null);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const rows = useMemo<CommentRow[]>(() => {
    const list = data ?? (error && fallback ? fallback.map((c, k) => rowFromComment(id, c, k)) : []);
    return [...list].sort((a, b) => (dec ? a.at.localeCompare(b.at) : b.at.localeCompare(a.at)));
  }, [data, error, fallback, id, dec]);
  const want = route.q['comments'] === '1';
  const shown = useRef(false);
  useEffect(() => {
    if (!want || shown.current || !data || !ref.current) return;
    shown.current = true;
    ref.current.scrollIntoView({ block: 'start' });
  }, [want, data]);
  useEffect(() => {
    shown.current = false;
  }, [id]);
  const rel = useRel();
  const heading = dec ? 'Questions and comments' : 'Comments';
  const word = kind === 'release' ? `release ${rel(id)}` : kind === 'decision' ? `decision ${id}` : `${kind} ${name ? short(name, 60) : id}`;
  const label = dec ? `Ask or add something on decision ${id}` : `Comment on ${word}`;
  const pend = (c: CommentRow) => s?.pending.some((p) => p.action === 'comment' && p.to === c.text) ?? false;
  const unread = error && !fallback;
  return (
    <section className={`sec c4${dec ? ' c4dec' : ''}`} aria-labelledby={anchor} id={sectionId ?? `comments-${id}`} ref={ref}>
      <div className="sec-h">
        <h2 className="ph" id={anchor} tabIndex={-1}>
          {heading}
        </h2>
        <span className="n">{rows.length}</span>
      </div>
      {unread && (
        <p className="muted" role="status">
          The comments could not be read: {error.message}
        </p>
      )}
      {!unread && rows.length === 0 && <p className="empty c4empty">{data || error ? (dec ? 'No question or comment yet.' : 'No comments yet.') : 'Reading the comments…'}</p>}
      {rows.map((c) => (
        <CommentView key={c.id} c={c} here={id} mode="block" flash={also.flash === c.id} readOnly={ro || busy < 0} pending={pend(c)} onAlso={also.open} onRemove={(cc, t, l) => void also.remove(cc, t, l)} />
      ))}
      {!ro && box && <Composer id={id} label={label} placeholder={dec ? 'A question or a fact for your lead agent. The decision stays open.' : 'Your comment for your lead agent'} decision={dec} onSent={() => bump()} extraNote={readonly ? ' Comments stay open on archived records.' : undefined} />}
      {boxLink && (ro || !box) && boxLink}
      {also.dialog}
    </section>
  );
}

/* ───────────────────────── counts (decision cards, Roadmap rows) ───────────────────────── */

const counts: { version: number; map: Map<string, number> } = { version: -1, map: new Map() };
const listeners = new Set<() => void>();
let countsSeq = 0;
async function loadCounts(version: number): Promise<void> {
  const mine = ++countsSeq;
  counts.version = version;
  const map = new Map<string, number>();
  let before: string | null = null;
  for (let i = 0; i < 20; i++) {
    const page: CommentRow[] = await loadComments({ limit: 500, before });
    for (const c of page) for (const r of new Set([c.origin, ...c.also.map((a) => a.id)])) map.set(r, (map.get(r) ?? 0) + 1);
    if (page.length < 500) break;
    before = page[page.length - 1]!.at;
  }
  if (mine !== countsSeq) return; // a newer read is on its way: this answer is the older one
  counts.map = map;
  listeners.forEach((f) => f());
}
/** How many comments each record has (written on it or also about it), read once per read of the state. */
export function useCommentCounts(): ReadonlyMap<string, number> {
  const { version, ro } = useStore();
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    listeners.add(tick);
    if (!ro && counts.version !== version)
      void loadCounts(version).catch(() => {
        if (counts.version === version) counts.version = -1; // not read: the next mount asks again
      });
    return () => void listeners.delete(tick);
  }, [version, ro]);
  return counts.map;
}

/** "2 comments" as a link to the comments of a record (the box is on the record's page, not on the row); `plain` inside a link: text only. */
export function CommentCount({ id, href, plain, paren, tabIndex, className = '' }: { id: string; href?: string; plain?: boolean; paren?: boolean; tabIndex?: number; className?: string }) {
  const n = useCommentCounts().get(id) ?? 0;
  if (!n) return null;
  if (paren)
    return (
      <a className={`c4p ${className}`} href={href ?? `${stableHash(id)}?comments=1`}>
        Comments ({n})<span className="sr"> on {id}</span>
      </a>
    );
  const inner = (
    <>
      <span aria-hidden="true" className="c4ico" />
      {n} {n === 1 ? 'comment' : 'comments'}
      {!plain && <span className="sr"> on {id}</span>}
    </>
  );
  if (plain) return <span className={`c4n ${className}`}>{inner}</span>;
  const base = stableHash(id);
  const to = href ?? `${base}${base.includes('?') ? '&' : '?'}comments=1`;
  return (
    <a className={`c4n ${className}`} href={to} tabIndex={tabIndex} draggable={false} onClick={(e) => e.stopPropagation()}>
      {inner}
    </a>
  );
}

/* ───────────────────────── the Comments page ───────────────────────── */

const PAGE = 50;
const idLike = /^(BUG-\S+|[IPE]-\d{3,}|W\d+|\d+\.\d+\.\d+)$/;

export function CommentsPage() {
  const route = useRoute();
  const { version, state: s } = useStore();
  const phone = usePhone();
  const about = route.q['about'] ?? '';
  const [q, setQ] = useState(about);
  const [rows, setRows] = useState<CommentRow[] | null>(null);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState('');
  const [busyMore, setBusyMore] = useState(false);
  const have = useRef(0);
  const filterId = idLike.test(q.trim()) ? q.trim() : null;
  const also = useAlso();
  useEffect(() => {
    let dead = false;
    loadComments({ limit: Math.max(PAGE, have.current), about: filterId }).then(
      (r) => {
        if (dead) return;
        setRows(r);
        have.current = r.length;
        setMore(r.length >= Math.max(PAGE, 0));
        setErr('');
      },
      (e: unknown) => !dead && setErr(e instanceof Error ? e.message : 'The comments could not be read.'),
    );
    return () => {
      dead = true;
    };
  }, [version, filterId]);
  useEffect(() => {
    have.current = 0;
  }, [filterId]);
  const showMore = async () => {
    if (!rows?.length) return;
    setBusyMore(true);
    try {
      const next = await loadComments({ limit: PAGE, before: rows[rows.length - 1]!.at, about: filterId });
      setRows((r) => [...(r ?? []), ...next.filter((n) => !(r ?? []).some((x) => x.id === n.id))]);
      have.current += next.length;
      setMore(next.length >= PAGE);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'The comments could not be read.');
    } finally {
      setBusyMore(false);
    }
  };
  const t = q.trim().toLowerCase();
  const list = useMemo(() => {
    if (!rows) return [];
    if (!t || filterId) return rows;
    const words = t.split(/\s+/);
    return rows.filter((c) => {
      const hay = [c.text, c.id, c.origin, c.originTitle ?? '', ...c.also.flatMap((a) => [a.id, a.title ?? ''])].join(' ').toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [rows, t, filterId]);
  const pend = (c: CommentRow) => s?.pending.some((p) => p.action === 'comment' && p.to === c.text) ?? false;
  return (
    <div className="page c4page">
      <div className="x-ph">
        <h1 className="vh1">Comments</h1>
        <p className="lead">Every comment, newest first: what it says, who wrote it, when, where it was written and what else it is about.</p>
      </div>
      <div className="c4find">
        <label htmlFor="c4q" className="sub">
          Find
        </label>
        <input id="c4q" className="field" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Words, an id, or a release such as 1.0.0" autoComplete="off" />
        <span className="sub" role="status">
          {rows ? (t ? `${list.length} of ${rows.length}${more ? ' newest' : ''}` : `${rows.length} comments${more ? ' shown' : ''}`) : ''}
        </span>
      </div>
      {err && (
        <p className="err" role="alert">
          {err}
        </p>
      )}
      {rows === null && !err && <p className="muted">Reading the comments…</p>}
      {rows && list.length > 0 && (
        <ul className="x-box c4list" aria-label="Comments, newest first">
          {list.map((c) => (
            <li key={c.id}>
              <CommentView c={c} here="" mode="list" flash={also.flash === c.id} readOnly={false} pending={pend(c)} onAlso={also.open} onRemove={() => undefined} />
            </li>
          ))}
        </ul>
      )}
      {rows && list.length === 0 && (
        <div className="x-box" style={{ padding: 16 }}>
          <p className="empty" style={{ padding: 0 }}>
            {rows.length ? 'No comment matches.' : 'No comments yet.'}
          </p>
        </div>
      )}
      {rows && more && (
        <p>
          <button type="button" className="btn" disabled={busyMore} onClick={() => void showMore()}>
            {busyMore ? 'Reading…' : 'Show more'}
            <span className="sr"> comments, older than the oldest shown</span>
          </button>
        </p>
      )}
      {also.dialog}
      {!phone && (
        <p className="hint">
          <a href={hashOf('history')}>History</a> lists every change you made, with the comments among them.
        </p>
      )}
    </div>
  );
}
