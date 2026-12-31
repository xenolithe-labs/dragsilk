// A record as a page of its own: `#/item/I-012` (the roadmap item page) and the read-only pages of archived records
// (`#/bug/…`, `#/work/…`, `#/decision/…`, `#/release/…`), as in the design boards.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { StateResponse } from '../../../src/lib/types.ts';
import { Attachments, LargeView, evidenceOf, focusTile } from '../attach.tsx';
import { getDetail } from '../api.ts';
import { stageNo, stageWord } from '../derive.ts';
import { isOutage, type Comment, type HistoryLine, type RecordDetail } from '../graph.ts';
import { fullLink, goBack, hashOf, stableHash, withQuery, type Route } from '../hash.ts';
import { useUndo } from '../Shell.tsx';
import { useModel, useR3 } from '../r3ctx.tsx';
import { RecordCodeSection, BugCodeSection } from './r4code.tsx';
import { FeaturesLine } from './r4features.tsx';
import { ResearchSection } from './r4research.tsx';
import { ExtractedSection } from './Extracted.tsx';
import { PicturesSection, picsOfRecord } from './r4pictures.tsx';
import { usePhone } from '../phone.tsx';
import { CommentsBlock } from './r4comments.tsx';
import { RelScope, releaseIn, soleProject, useShortText } from '../relname.ts';
import { EDIT_FIELDS, PhoneCommentBar, PhoneEditPage, type EditField } from './PhoneRecord.tsx';
import { useRecordBody, useStore } from '../store.tsx';
import { CardThumb } from './r4card.tsx';
import { copyText, fmtLocal, focusEl, scrollWithin } from '../util.ts';
import { Empty, Glyph, Kbd, Md, Notice, PendingChip, ReleaseChip, SevChip, StatusChip, Track, TurnChip, plural, workStatus, type GlyphKind } from '../ui.tsx';
import { ContextSection } from './r5context.tsx';
import { WorkDepsSection } from './deps.tsx';

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;
const ITEM_WORD: Record<string, string> = { planned: 'Planned', 'in-progress': 'In progress', done: 'Done', dropped: 'Dropped' };
const glyphOf = (st: string): GlyphKind => (st === 'done' ? 'done' : st === 'in-progress' ? 'in-progress' : st === 'dropped' ? 'dropped' : 'planned');
const typing = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function stamp(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getDate()} ${MON[d.getMonth()]}, ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Phone: a short row of jump links under the title, so History is one tap away. They scroll inside the page (the hash belongs to the router). */
function SectionJumps({ kind }: { kind: string }) {
  const jumps: [string, string][] = [
    ...(kind === 'bug' ? ([['pic-h', 'Pictures']] as [string, string][]) : []),
    ...(kind !== 'release' ? ([['it-h', 'Attachments']] as [string, string][]) : []),
    ...(kind === 'item' || kind === 'bug' || kind === 'release' ? ([['s-l', 'Linked']] as [string, string][]) : []),
    ...(kind === 'bug' ? ([['code-h', 'Code']] as [string, string][]) : []),
    ['s-c', 'Comments'],
    ...(kind !== 'release' ? ([['s-h', 'History']] as [string, string][]) : []),
  ];
  if (jumps.length < 2) return null;
  return (
    <nav className="sjump" aria-label="Jump to a section">
      {jumps.map(([id, label]) => (
        <button
          key={id}
          className="btn quiet"
          type="button"
          data-keep
          onClick={() => {
            const el = document.getElementById(id);
            if (!el) return;
            el.focus({ preventScroll: true });
            scrollWithin(el, 'start', 8);
          }}
        >
          {label}
        </button>
      ))}
    </nav>
  );
}

/* ───────────────────────── parts ───────────────────────── */

function Sec({ id, title, n, act, children }: { id: string; title: string; n?: number | string; act?: ReactNode; children: ReactNode }) {
  return (
    <section className="sec" aria-labelledby={id}>
      <div className="sec-h">
        <h2 className="ph" id={id} tabIndex={-1}>
          {title}
        </h2>
        {n !== undefined && <span className="n">{n}</span>}
        <span className="sp" />
        {act}
      </div>
      {children}
    </section>
  );
}

export function CopyLink({ id, label: labelIn }: { id: string; label?: string }) {
  const phone = usePhone();
  const label = labelIn ?? 'Copy link';
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const t = window.setTimeout(() => setDone(false), 3000);
    return () => window.clearTimeout(t);
  }, [done]);
  return (
    <>
      <button className={phone ? 'btn quiet' : 'lnk'} type="button" onClick={() => void copyText(fullLink(stableHash(id))).then(setDone)}>
        {label}
      </button>
      {done && (
        <span className="muted" role="status">
          {' '}
          Link copied
        </span>
      )}
    </>
  );
}

const ORD = (n: number): string => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`;
const asObj = (v: string | null): Record<string, unknown> | null => {
  try {
    const o = v ? JSON.parse(v) : null;
    return o && typeof o === 'object' ? (o as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** What happened, in the words of the page: where a move put a record is "from 4th to 2nd", never "place 31". */
function historyWords(h: HistoryLine, rest: string): string {
  if (h.action === 'roadmap.move') {
    const f = asObj(h.from);
    const t = asObj(h.to);
    if (f && t && typeof f['position'] === 'number' && typeof t['position'] === 'number') {
      return f['release'] !== t['release'] ? `moved it from ${String(f['release'])} to ${String(t['release'])}` : `reordered it inside ${String(t['release'])}: from ${ORD(f['position'])} to ${ORD(t['position'])}`;
    }
  }
  if (h.action === 'item.edit') {
    const t = asObj(h.to);
    const f = asObj(h.from);
    if (t) {
      const names: Record<string, string> = { title: 'the title', description: 'the description', status: 'the status', group: 'the group', release: 'the release' };
      return `changed ${Object.keys(t).map((k) => (k === 'status' && f ? `the status: ${ITEM_WORD[String(f['status'])] ?? String(f['status'])} to ${ITEM_WORD[String(t['status'])] ?? String(t['status'])}` : (names[k] ?? k))).join(', ')}`;
    }
  }
  if (h.action === 'evidence.add') return rest.replace(/^added evidence E-\d+ /, 'attached ').replace(/ to [^"]*$/, '');
  if (h.action === 'queue.move' || h.action === 'backlog.move') return h.action === 'queue.move' ? 'moved it in the queue' : 'moved it in your order';
  return rest.replace(/ to place \d+/, '').replace(/ in release /, ' in ');
}

/** Before and after of a text change, each clamped to two lines, with one "Show all" for the line when either is longer. */
function BeforeAfter({ before, after }: { before: string; after: string }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const a = useRef<HTMLSpanElement>(null);
  const b = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const over = (e: HTMLElement | null) => !!e && e.scrollHeight > e.clientHeight + 2;
    if (!open) setLong(over(a.current) || over(b.current));
  });
  return (
    <div className="hs">
      <div className="hs-from">
        <span className="hs-l">Before</span>
        <span className={`hs-t${open ? ' open' : ''}`} ref={a}>
          {before.trim() ? before : <i className="muted">nothing written</i>}
        </span>
      </div>
      <div className="hs-to">
        <span className="hs-l">After</span>
        <span className={`hs-t${open ? ' open' : ''}`} ref={b}>
          {after.trim() ? after : <i className="muted">nothing written</i>}
        </span>
      </div>
      {(long || open) && (
        <button className="lnk" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  );
}

function History({ lines, s }: { lines: HistoryLine[]; s: StateResponse }) {
  void s;
  const short = useShortText();
  if (lines.length === 0) return <Empty>Nothing has happened to this record yet.</Empty>;
  return (
    <ol className="hist">
      {lines.map((h) => {
        const mine = h.by === 'owner' || h.by.startsWith('owner');
        const rest = h.summary.replace(new RegExp(`^${h.by.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+`), '');
        const waiting = mine && h.kind === 'owner' && !h.pickedUpAt && !h.undone && h.action !== 'undo';
        return (
          <li key={h.id}>
            <span className="at">{stamp(h.at)}</span>
            <span>
              {mine ? <b>You</b> : <span className="by">{h.by}</span>} {(() => { const w = short(historyWords(h, rest)); return w.length > 260 ? `${w.slice(0, 257)}...` : w; })()}{' '}
              {h.device && <span className="muted hist-dev">(made on {h.device}) </span>}
              {waiting && <PendingChip text="not yet picked up" />}
              {(() => {
                if (h.action !== 'item.edit') return null;
                const f = asObj(h.from);
                const t = asObj(h.to);
                if (!t) return null;
                return ['title', 'description'].filter((k) => k in t && String(f?.[k] ?? '') !== String(t[k] ?? '')).map((k) => <BeforeAfter key={k} before={String(f?.[k] ?? '')} after={String(t[k] ?? '')} />);
              })()}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/* ───────────────────────── linked records, with the owner's own link and unlink ───────────────────────── */

interface Cand {
  id: string;
  title: string;
  kind: 'work' | 'bug' | 'decision';
  note: string;
}

function LinkRow({ stt, title, href, meta, right }: { stt: ReactNode; title: ReactNode; href: string; meta: ReactNode; right?: ReactNode }) {
  return (
    <li className="lk">
      <span className="lk-s">{stt}</span>
      <span className="lk-t">
        <a href={href}>{title}</a>
        <span className="m">{meta}</span>
      </span>
      <span className="lk-r">{right}</span>
    </li>
  );
}

function Linked({ item, s, locked }: { item: J; s: StateResponse; locked: boolean }) {
  const { edit, busy } = useStore();
  const phone = usePhone();
  const [editLinks, setEditLinks] = useState(false);
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  const uid = useId();
  const qRef = useRef<HTMLInputElement>(null);
  const works: J[] = item.work ?? [];
  const bugs: J[] = item.bugs ?? [];
  const decs: J[] = item.decisions ?? [];
  const total = works.length + bugs.length + decs.length;
  const linked = new Set([...works, ...bugs, ...decs].map((x) => x.id));
  const cands = useMemo<Cand[]>(() => {
    const t = q.trim().toLowerCase();
    if (!t) return [];
    const all: Cand[] = [
      ...s.work.map((w) => ({ id: w.id, title: w.title, kind: 'work' as const, note: w.item && w.item !== item.id ? `now on ${w.item}` : `${stageWord(w.stage)}` })),
      ...s.bugs.map((b) => ({ id: b.id, title: b.title, kind: 'bug' as const, note: `${b.owner?.severity ?? b.severity}` })),
      ...s.decisions.map((d) => ({ id: d.id, title: d.title, kind: 'decision' as const, note: d.status })),
    ];
    return all.filter((c) => !linked.has(c.id) && `${c.id} ${c.title}`.toLowerCase().includes(t)).slice(0, 8);
  }, [q, s, item.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const unlink = (id: string) => (phone && !editLinks ? null : (
    <button className="btn quiet small" type="button" disabled={busy > 0} aria-label={`Unlink ${id}`} onClick={() => void edit({ action: 'item.unlink', id: item.id, target: id })}>
      Unlink
    </button>
  ));
  const act = locked ? undefined : phone ? (
    <button className="btn quiet" type="button" aria-pressed={editLinks} onClick={() => setEditLinks((e) => !e)}>
      {editLinks ? 'Finish' : 'Edit links'}
    </button>
  ) : (
    <button
      className="btn small"
      type="button"
      aria-expanded={adding}
      onClick={() => {
        setAdding((a) => !a);
        window.setTimeout(() => qRef.current?.focus(), 30);
      }}
    >
      Link a bug, decision or work item
    </button>
  );
  return (
    <Sec id="s-l" title="Linked work, bugs and decisions" n={total} act={act}>
      <div className="lks">
        {adding && !locked && (
          <div className="lk-add" role="group" aria-label="Link a bug, decision or work item">
            <label className="lbl" htmlFor={`${uid}q`}>
              Search ids and titles
            </label>
            <input
              id={`${uid}q`}
              ref={qRef}
              className="field"
              value={q}
              placeholder="BUG-…, W1, a work item or a title"
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  setAdding(false);
                }
              }}
            />
            {q.trim() && cands.length === 0 && <p className="muted small-t">Nothing matches.</p>}
            {cands.length > 0 && (
              <ul className="belong-m">
                {cands.map((c) => (
                  <li key={c.id}>
                    <span className="mono">{c.id.length > 30 ? `${c.id.slice(0, 30)}…` : c.id}</span> <span className="muted">{c.kind === 'work' ? 'work item' : c.kind}</span> {c.title} <span className="muted">· {c.note}</span>
                    <button
                      className="btn small"
                      type="button"
                      disabled={busy > 0}
                      aria-label={`Add ${c.id}`}
                      onClick={async () => {
                        if (await edit({ action: 'item.link', id: item.id, target: c.id })) setQ('');
                      }}
                    >
                      Add
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {total === 0 && <p className="lk-e">Nothing linked yet.</p>}
        {phone && !locked && (
          <button
            className="btn wide"
            type="button"
            aria-expanded={adding}
            onClick={() => {
              setAdding((a) => !a);
              window.setTimeout(() => qRef.current?.focus(), 30);
            }}
          >
            Link a bug, decision or work item
          </button>
        )}
        {works.length > 0 && (
          <>
            <div className="lk-g">
              Work in flight <span className="n">{works.length}</span>
            </div>
            <ul>
              {works.map((w) => {
                const row = s.work.find((x) => x.id === w.id);
                const st = row ? workStatus(row) : { k: 'planned' as GlyphKind, label: w.state };
                return (
                  <LinkRow
                    key={w.id}
                    stt={<StatusChip k={st.k} label={st.label} />}
                    title={w.title}
                    href={hashOf('work', w.id)}
                    meta={
                      <>
                        <span>
                          work item <span className="mono">{w.id}</span>
                        </span>
                        <span>
                          {stageWord(w.stage)}, stage {stageNo(w.stage)} of 11
                        </span>
                      </>
                    }
                    right={
                      <>
                        <Track stage={w.stage} state={w.state} compact />
                        {!locked && unlink(w.id)}
                      </>
                    }
                  />
                );
              })}
            </ul>
          </>
        )}
        {bugs.length > 0 && (
          <>
            <div className="lk-g">
              Bugs <span className="n">{bugs.length}</span>
            </div>
            <ul>
              {bugs.map((b) => (
                <LinkRow key={b.id} stt={<SevChip sev={b.effectiveSeverity} />} title={<><CardThumb pic={s.bugs.find((x) => x.id === b.id)?.thumbnail ?? null} />{b.title}</>} href={hashOf('bugs', b.id)} meta={<span>{b.status === 'open' ? 'open' : b.status}</span>} right={!locked ? unlink(b.id) : undefined} />
              ))}
            </ul>
          </>
        )}
        {decs.length > 0 && (
          <>
            <div className="lk-g">
              Decisions <span className="n">{decs.length}</span>
            </div>
            <ul>
              {decs.map((d) => {
                const row = s.decisions.find((x) => x.id === d.id);
                const pics = s.evidence.filter((e) => e.options?.some((o) => o.decision === d.id)).length;
                return (
                  <LinkRow
                    key={d.id}
                    stt={d.status === 'open' ? <TurnChip turn={row?.turn} /> : <StatusChip k="done" label="Answered" />}
                    title={
                      <>
                        {d.id} {d.title}
                      </>
                    }
                    href={hashOf('decisions', d.id)}
                    meta={
                      <>
                        {row?.recommendation && d.status === 'open' && <span>recommends {row.recommendation}</span>}
                        {row?.answer && d.status !== 'open' && <span>{row.answer}</span>}
                        {pics > 0 && <span>{plural(pics, 'picture')} on options</span>}
                      </>
                    }
                    right={!locked ? unlink(d.id) : undefined}
                  />
                );
              })}
            </ul>
          </>
        )}
      </div>
    </Sec>
  );
}

/* ───────────────────────── the item page ───────────────────────── */

interface Fields {
  title: string;
  description: string;
  release: string;
  status: string;
}

function EditForm({ item, s, onDone }: { item: J; s: StateResponse; onDone: () => void }) {
  const { edit, busy } = useStore();
  const [f, setF] = useState<Fields>({ title: item.title, description: item.description ?? '', release: item.release?.[0]?.id ?? '', status: item.status });
  const [err, setErr] = useState('');
  const uid = useId();
  const changed = f.title !== item.title || f.description !== (item.description ?? '') || f.release !== (item.release?.[0]?.id ?? '') || f.status !== item.status;
  const save = async () => {
    if (!f.title.trim()) return setErr('A title is needed. The item keeps its old title until you type one.');
    setErr('');
    if (!changed) return onDone();
    const a = {
      action: 'item.edit' as const,
      id: item.id as string,
      ...(f.title !== item.title ? { title: f.title.trim() } : {}),
      ...(f.description !== (item.description ?? '') ? { body: f.description } : {}),
      ...(f.release !== (item.release?.[0]?.id ?? '') ? { release: f.release } : {}),
      ...(f.status !== item.status ? { status: f.status as 'planned' } : {}),
    };
    if (await edit(a)) onDone();
  };
  return (
    <form
      className="box side"
      aria-labelledby={`${uid}h`}
      style={{ gap: 'var(--sp-3)' }}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
          e.preventDefault();
          void save();
        }
      }}
    >
      <div className="side-h">
        <h2 className="ph" id={`${uid}h`}>
          Editing details of {item.id}
        </h2>
        {changed && (
          <span className="unsaved">
            <Glyph k="clock" />
            Not saved yet
          </span>
        )}
      </div>
      <div className="fgrid">
        <label className="lbl" htmlFor={`${uid}t`}>
          Title
        </label>
        <input id={`${uid}t`} className="field tbig" value={f.title} autoFocus {...(err ? { 'aria-invalid': true, 'aria-describedby': `${uid}e` } : {})} onChange={(e) => setF({ ...f, title: e.target.value })} />
        {err && (
          <span className="err" id={`${uid}e`}>
            <Glyph k="fail" />
            {err}
          </span>
        )}
      </div>
      <div className="fgrid">
        <label className="lbl" htmlFor={`${uid}d`}>
          Description
        </label>
        <textarea id={`${uid}d`} className="field" style={{ minHeight: 132 }} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
        <span className="muted small-t">Plain text. A blank line starts a new paragraph.</span>
      </div>
      <div className="fgrid3">
        <div className="fgrid">
          <label className="lbl" htmlFor={`${uid}r`}>
            Release
          </label>
          <select id={`${uid}r`} className="field" value={f.release} onChange={(e) => setF({ ...f, release: e.target.value })}>
            {s.releases.map((r) => (
              <option key={r.id} value={r.id}>
                {r.id}
              </option>
            ))}
          </select>
        </div>
        <div className="fgrid">
          <label className="lbl" htmlFor={`${uid}s`}>
            Status
          </label>
          <select id={`${uid}s`} className="field" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
            {Object.entries(ITEM_WORD).map(([k, w]) => (
              <option key={k} value={k}>
                {w}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="savebar">
        <button className="btn primary" type="submit" disabled={busy > 0}>
          Save changes <Kbd k="Ctrl" /> <Kbd k="Enter" />
        </button>
        <button className="btn" type="button" onClick={onDone}>
          Cancel
        </button>
        <span className="muted small-t">Esc leaves the field. Your lead agent is told when you save, and Undo stays in the top bar.</span>
      </div>
    </form>
  );
}

function Banner({ archived, byHand, status, id, kind, pending }: { archived: boolean; byHand: boolean; status: string; id: string; kind: string; pending: boolean }) {
  const { edit, busy, ro } = useStore();
  if (!archived) return null;
  const restorable = kind === 'item' || kind === 'work' || kind === 'decision';
  const why =
    kind === 'bug'
      ? `Archived: it is ${status === 'fixed' ? 'fixed' : 'marked will not fix'}.`
      : kind === 'release'
        ? 'Archived: this release is released.'
        : byHand
          ? 'Archived by you.'
          : kind === 'decision'
            ? 'Archived: its answer has been picked up.'
            : `Archived: its status is ${ITEM_WORD[status] ?? status}.`;
  return (
    <div className="arch-banner" role="status">
      <i className="ag" aria-hidden="true" />
      <span className="tx">
        <b>{why}</b>{' '}
        {kind === 'bug'
          ? 'A bug comes back when its status changes in the bug log. You can read it and add comments; everything else is read only.'
          : kind === 'release'
            ? 'A release stays folded while its status is Released. You can read it; it is read only.'
            : `It is out of the working lists. You can read it and add comments; everything else is read only. Restore puts it back in the ${kind === 'item' ? 'Roadmap' : kind === 'work' ? 'Work in flight list' : 'Decisions list'}${!byHand ? ', even though it is ' + (kind === 'decision' ? 'answered' : (ITEM_WORD[status] ?? status)) : ''}.`}{' '}
        {pending && <PendingChip text="not yet picked up" />}
      </span>
      {restorable && !ro && (
        <button className="btn" type="button" disabled={busy > 0} onClick={() => void edit({ action: 'restore', id })}>
          Restore <Kbd k="R" />
        </button>
      )}
    </div>
  );
}

function RecBar({ back, crumb, pos, onBack, onPrev, onNext }: { back: string; crumb: string; pos?: string; onBack: () => void; onPrev?: () => void; onNext?: () => void }) {
  return (
    <nav className="rp-bar" aria-label="Page navigation">
      <button className="btn" type="button" onClick={onBack} data-back>
        &#8592; {back ? `Back to ${back}` : 'Back'} <Kbd k="Esc" />
      </button>
      <span className="crumb">{crumb}</span>
      <span className="sp" />
      {pos && (
        <>
          <span className="muted pos">{pos}</span>
          <button className="btn small" type="button" disabled={!onPrev} aria-label="Previous item" onClick={onPrev}>
            &#8593;
            <span className="bt"> Previous</span> <Kbd k="K" />
          </button>
          <button className="btn small" type="button" disabled={!onNext} aria-label="Next item" onClick={onNext}>
            <span className="bt">Next </span>
            <Kbd k="J" /> &#8595;
          </button>
        </>
      )}
    </nav>
  );
}

/** The page of one record. Items are editable by the owner; archived records are read only except comments. */
export function RecordPage({ route }: { route: Route }) {
  const { state: s, version } = useStore();
  const id = route.id;
  const fetcher = useCallback((i: string) => getDetail(i), []);
  const { data, error, loading } = useRecordBody<RecordDetail>(id, fetcher);
  void version;
  if (!s) return null;
  if (!data && (loading || isOutage(error))) {
    return (
      <div className="rp">
        {isOutage(error) ? (
          <Notice title="This record cannot be read now" action={<a className="btn" href={hashOf(route.view)}>Back</a>}>
            The database is not reachable. Start it with <span className="mono">pnpm start</span> in the tracker folder; the page shows the record by itself when it is back.
          </Notice>
        ) : (
          <p className="muted pad" role="status">
            Reading the record...
          </p>
        )}
      </div>
    );
  }
  const gone = error?.status === 404 || (route.page === 'item' && !data && error);
  if (gone || (!data && error))
    return (
      <div className="rp">
        <Notice title={route.page === 'item' ? 'This item no longer exists' : 'This record no longer exists'} action={<a className="btn" href={hashOf(route.view)}>Back</a>}>
          No record named <span className="mono">{id}</span> is known now.
        </Notice>
      </div>
    );
  if (!data) return <p className="muted pad" role="status">Reading the record...</p>;
  return <Page key={id} d={data} s={s} route={route} />;
}

function Page({ d, s, route }: { d: RecordDetail; s: StateResponse; route: Route }) {
  const { edit, busy, ro, write } = useStore();
  const model = useModel();
  const r3 = useR3();
  const phone = usePhone();
  const { undoOne } = useUndo();
  const data = d.data;
  const kind = d.kind;
  const [editing, setEditing] = useState(false);
  const [wasArchived, setWasArchived] = useState(false);
  const h1 = useRef<HTMLHeadingElement>(null);
  const row = kind === 'item' ? s.items.find((i) => i.id === d.id) : undefined;
  const archivedNow =
    kind === 'item' ? !!row?.archived : kind === 'work' ? !!s.work.find((w) => w.id === d.id)?.archived : kind === 'decision' ? !!s.decisions.find((x) => x.id === d.id)?.archived : kind === 'bug' ? data.status !== 'open' : kind === 'release' ? data.status === 'released' : false;
  const byHand = typeof data.archived === 'boolean' ? data.archived === true && !(kind === 'item' && (data.status === 'done' || data.status === 'dropped')) : false;
  const locked = ro || archivedNow;
  const large = route.q['large'] ?? '';
  const list = evidenceOf(s, d.id);
  const pend = s.pending.filter((c) => c.target === d.id);
  const pendArchive = pend.filter((c) => c.action === 'archive' || c.action === 'restore');

  // where Back goes, and which tab is marked (Shell reads the same rule from markedView)
  const backName = kind === 'release' ? '' : archivedNow ? 'the Archive' : kind === 'item' ? 'the Roadmap' : kind === 'bug' ? 'Bugs' : kind === 'work' ? 'Work in flight' : kind === 'decision' ? 'Decisions' : 'the Archive';
  const backHash = kind === 'release' ? hashOf(archivedNow ? 'archive' : 'roadmap') : archivedNow ? hashOf('archive') : kind === 'item' ? hashOf('roadmap') : hashOf(kind === 'bug' ? 'bugs' : kind === 'work' ? 'work' : 'decisions');
  const back = useCallback(() => goBack(backHash), [backHash]);

  // neighbours in the same group of the roadmap
  const group = useMemo(() => {
    if (kind !== 'item' || !row) return [];
    // the rows of its release in the Roadmap's order (groups opened), as the Roadmap shows them
    return model.itemsIn(row.release).map((x) => s.items.find((i) => i.id === x.id)).filter((i): i is NonNullable<typeof i> => !!i && !i.archived);
  }, [kind, row, s, model]);
  const gi = group.findIndex((i) => i.id === d.id);
  const prev = gi > 0 ? group[gi - 1] : undefined;
  const next = gi >= 0 ? group[gi + 1] : undefined;
  // J and K replace the entry: Back goes to where the person came from, not through every item they stepped past
  const move = (i: { id: string } | undefined) => i && location.replace(stableHash(i.id));

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey || large) return;
      if (e.key === 'Escape' && !editing) {
        e.preventDefault();
        back();
      } else if (e.key === 'j' || e.key === 'J') move(next);
      else if (e.key === 'k' || e.key === 'K') move(prev);
      else if ((e.key === 'e' || e.key === 'E') && kind === 'item' && !locked && !editing) {
        e.preventDefault();
        setEditing(true);
      } else if ((e.key === 'r' || e.key === 'R') && archivedNow && !ro && (kind === 'item' || kind === 'work' || kind === 'decision')) void edit({ action: 'restore', id: d.id });
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  });
  useEffect(() => {
    if (editing) return;
    // arriving on the page puts the reader on its heading, so the next Tab is in the page
    h1.current?.focus({ preventScroll: true });
  }, [editing, d.id]);

  const closeLarge = useCallback(() => {
    const id = large;
    location.replace(withQuery(route, { large: '' }));
    focusTile(id);
  }, [large, route]);
  const hostLabel = kind === 'item' ? `item ${d.id}` : kind === 'bug' ? 'this bug' : kind === 'work' ? 'this work item' : kind === 'decision' ? d.id : d.id;
  const status = String(data.status ?? data.state ?? '');
  // inside a page that belongs to one project a release is named by its version; the id (links, calls) stays whole
  const scope = soleProject(kind === 'item' || kind === 'work' ? [data.release?.[0]?.id ?? ''] : kind === 'decision' ? [data.concerns?.[0]?.id ?? ''] : kind === 'release' ? [d.id] : kind === 'bug' ? (data.holds ?? []).map((r: J) => r.id) : []);
  const rel = (id: string): string => releaseIn(id, scope);
  const crumb =
    kind === 'item'
      ? `${archivedNow ? 'Archive · item' : `Roadmap · ${rel(data.release?.[0]?.id ?? '')}`}${data.group ? ` · ${data.group}` : ''}`
      : archivedNow
        ? `Archive · ${kind}`
        : kind;
  const pos = kind === 'item' && gi >= 0 ? `Item ${gi + 1} of ${group.length} in this release` : undefined;
  const title = String(data.title ?? data.id);

  const editField = route.q['edit'] as EditField | undefined;
  if (phone && editField && kind === 'item' && !locked && (EDIT_FIELDS as readonly string[]).includes(editField)) return <PhoneEditPage item={data} s={s} field={editField} />;
  if (large)
    return (
      <>
        <LargeView route={route} list={list} current={large} hostId={d.id} hostLabel={hostLabel} backLabel={`${kind === 'item' ? 'item ' : ''}${d.id}`} readonly={locked} onClose={closeLarge} />
      </>
    );

  return (
    <RelScope.Provider value={scope}>
      <RecBar back={backName} crumb={crumb} {...(pos ? { pos } : {})} onBack={back} {...(prev ? { onPrev: () => move(prev) } : {})} {...(next ? { onNext: () => move(next) } : {})} />
      <div className="rp">
        {archivedNow || wasArchived ? <Banner archived byHand={byHand} status={status} id={d.id} kind={kind} pending={pendArchive.length > 0} /> : null}
        <div className={`rp-g${editing ? ' edit' : ''}`}>
          {!editing && (
            <header className="rp-h">
              <div className="id">
                {kind === 'item' ? 'Item' : kind === 'work' ? 'Work item' : kind === 'bug' ? 'Bug' : kind === 'decision' ? 'Decision' : 'Release'} {kind === 'release' ? rel(d.id) : d.id}
                {kind === 'item' ? ` · release ${rel(data.release?.[0]?.id ?? '')}` : ''}
                {kind === 'release' && scope ? ` · ${scope}` : ''}
              </div>
              <h1 className="h1" tabIndex={-1} ref={h1}>
                {title}
              </h1>
              <div className="line">
                {kind === 'item' && <StatusChip k={glyphOf(data.status)} label={ITEM_WORD[data.status]} />}
                {kind === 'bug' && <SevChip sev={data.effectiveSeverity} />}
                {kind === 'work' && (() => { const st = workStatus({ state: data.state, waiting_on: data.waitingOn ?? '', waiting_on_effective: data.effectiveWaitingOn ?? undefined }); return <StatusChip k={st.k} label={st.label} />; })()}
                {kind === 'decision' && (data.status === 'open' ? <TurnChip turn={data.turn ? { id: data.id, kind: 'decision', typedWaitingOn: null, ...data.turn } : undefined} /> : <StatusChip k="done" label={data.answer ? `Answered ${data.answer}` : 'Answered in your own words'} />)}
                {kind === 'release' && <StatusChip k={data.status === 'released' ? 'done' : 'planned'} label={data.status === 'released' ? 'Released' : data.status} />}
                {archivedNow && <span className="chip">archived</span>}
                {data.created ? <span className="muted">Created {stamp(data.created)}</span> : null}
              </div>
              {(kind === 'item' || kind === 'work' || kind === 'decision' || kind === 'release' || kind === 'bug') && <ContextSection id={d.id} locked={locked} />}
              {phone && <SectionJumps kind={kind} />}
            </header>
          )}
          <aside className="rp-s" aria-label="Facts">
            <section className="box side" aria-labelledby="dt-h">
                <div className="side-h">
                  <h2 className="ph" id="dt-h">
                    Details
                  </h2>
                  {kind === 'item' && !locked && !editing && (
                    <button className="btn small" type="button" onClick={() => setEditing(true)}>
                      Edit details <Kbd k="E" />
                    </button>
                  )}
                  {kind === 'item' && !locked && (
                    <>
                      <button className={`btn small r3act${phone ? ' primary' : ''}`} type="button" onClick={() => r3.open({ type: 'move', ids: [d.id] })}>
                        Move this item to a release…
                      </button>
                      <button className="btn small quiet" type="button" disabled={busy > 0} onClick={() => void (s.order.queue.includes(d.id) ? edit({ action: 'queue.remove', id: d.id }) : edit({ action: 'queue.add', id: d.id, position: 'bottom' }))}>
                        {s.order.queue.includes(d.id) ? 'Out of the queue' : 'Into the queue'}
                      </button>
                      <button className="btn small r3act" type="button" onClick={() => r3.open({ type: 'addto', ids: [d.id] })}>
                        {model.item(d.id)?.initiative ? 'Change initiative…' : 'Add to an initiative…'}
                      </button>
                      {model.item(d.id)?.initiative && (
                        <button className="btn small quiet r3act" type="button" disabled={busy > 0} onClick={() => void write('setItemInitiative', { id: d.id, initiative: null, before: null }, () => ({ lead: `${d.id} is in no initiative now.`, text: ` It stays in ${row?.release}.`, hist: true }))}>
                          Take out of its initiative
                        </button>
                      )}
                    </>
                  )}
                  {kind === 'item' && editing && <span className="muted small-t">Editing</span>}
                  {locked && <span className="muted small-t">Read only</span>}
                </div>
                <dl className="kv2">
                  {kind === 'item' && (
                    <>
                      <dt>{model.rel(data.release?.[0]?.id ?? '')?.kind === 'shelf' ? 'Shelf' : 'Release'}</dt>
                      <dd>
                        <span><ReleaseChip release={data.release?.[0]?.id ?? ''} /></span>
                      </dd>
                      <dt>Initiative</dt>
                      <dd>
                        <span>
                          {model.item(d.id)?.initiative ? <a href={`#/initiative/${model.item(d.id)!.initiative}`}>{model.ini(model.item(d.id)!.initiative)?.title}</a> : <span className="muted">In no initiative</span>}
                        </span>
                      </dd>
                      <dt>Status</dt>
                      <dd>
                        <span><StatusChip k={glyphOf(data.status)} label={ITEM_WORD[data.status]} /></span>
                        {phone && !locked ? <a className="btn quiet edbtn" href={withQuery(route, { edit: 'status' })}>Edit<span className="sr"> status</span></a> : null}
                      </dd>
                      {phone && (
                        <>
                          <dt>Title</dt>
                          <dd>
                            <span className="ell2">{data.title}</span>
                            {phone && !locked ? <a className="btn quiet edbtn" href={withQuery(route, { edit: 'title' })}>Edit<span className="sr"> title</span></a> : null}
                          </dd>
                        </>
                      )}
                    </>
                  )}
                  {kind === 'bug' && (
                    <>
                      <dt>Severity</dt>
                      <dd>
                        <SevChip sev={data.effectiveSeverity} />
                      </dd>
                      <dt>Status</dt>
                      <dd>{data.status}{data.fixedIn ? ` in ${data.fixedIn}` : ''}</dd>
                      <dt>Area</dt>
                      <dd>{data.area || '–'}</dd>
                      <dt>Found</dt>
                      <dd>{data.found || '–'}</dd>
                    </>
                  )}
                  {kind === 'work' && (
                    <>
                      <dt>Release</dt>
                      <dd>
                        <ReleaseChip release={data.release?.[0]?.id ?? ''} />
                      </dd>
                      <dt>Stage</dt>
                      <dd>
                        {stageWord(data.stage)}, stage {stageNo(data.stage)} of 11
                      </dd>
                      <dt>State</dt>
                      <dd>{data.state}</dd>
                    </>
                  )}
                  {kind === 'decision' && (
                    <>
                      <dt>Release</dt>
                      <dd>
                        <ReleaseChip release={data.concerns?.[0]?.id ?? ''} />
                      </dd>
                      <dt>Answer</dt>
                      <dd>{data.answer ? `${data.answer}${data.options?.find((o: J) => o.key === data.answer) ? ` · ${data.options.find((o: J) => o.key === data.answer).text}` : ''}` : data.answerNote || '–'}</dd>
                    </>
                  )}
                  {kind === 'release' && (
                    <>
                      <dt>Status</dt>
                      <dd>{data.status}</dd>
                    </>
                  )}
                  {data.created ? (
                    <>
                      <dt className="x-n">Created</dt>
                      <dd className="x-n">{fmtLocal(data.created)}</dd>
                    </>
                  ) : null}
                  <dt>Link</dt>
                  <dd>
                    <span className="mono linkval" title={stableHash(d.id)}>{stableHash(d.id)}</span> <CopyLink id={d.id} />
                  </dd>
                </dl>
                {kind === 'item' && !locked && (
                  <div className="btns foot-q">
                    <button
                      className="btn quiet small"
                      type="button"
                      disabled={busy > 0}
                      onClick={async () => {
                        if (await edit({ action: 'archive', id: d.id })) setWasArchived(true);
                      }}
                    >
                      Archive this item
                    </button>
                    <span className="muted small-t x-n">Moves it out of the Roadmap lists. You can find it in the Archive and restore it.</span>
                  </div>
                )}
                {kind === 'decision' && !ro && data.status === 'answered' && !archivedNow && (
                  <div className="btns foot-q">
                    <button className="btn quiet small" type="button" disabled={busy > 0} onClick={() => void edit({ action: 'archive', id: d.id })}>
                      Archive this decision
                    </button>
                  </div>
                )}
                {kind === 'work' && !ro && !archivedNow && (data.state === 'done' || data.state === 'dropped') && (
                  <div className="btns foot-q">
                    <button className="btn quiet small" type="button" disabled={busy > 0} onClick={() => void edit({ action: 'archive', id: d.id })}>
                      Archive this work item
                    </button>
                  </div>
                )}
              </section>
          </aside>
          <div className="rp-m">
            {kind === 'bug' && <PicturesSection bug={{ id: d.id, title: String(data.title ?? ''), kind: String(data.kind ?? ''), area: String(data.area ?? ''), status: String(data.status ?? 'open') }} pictures={picsOfRecord(data)} evidence={list} />}
            {editing && kind === 'item' ? (
              <EditForm item={data} s={s} onDone={() => setEditing(false)} />
            ) : (
              <Sec id="s-d" title={kind === 'decision' ? 'Options and answer' : 'Description'} act={phone && kind === 'item' && !locked ? <a className="btn quiet" href={withQuery(route, { edit: 'description' })}>Edit<span className="sr"> description</span></a> : undefined}>
                <div className="txt">
                  {kind === 'bug' ? (
                    <Md text={String(data.text ?? '').replace(/^---\n[\s\S]*?\n---\n?/, '').trim() || 'No text.'} />
                  ) : kind === 'decision' ? (
                    <>
                      {data.options?.length > 0 && (
                        <ul className="opts">
                          {data.options.map((o: J) => (
                            <li key={o.key}>
                              <b className="k okey">{o.key}</b> {o.text} {o.key === data.answer && <span className="rec">Answer</span>}
                            </li>
                          ))}
                        </ul>
                      )}
                      {data.answerNote && <p>Your note: {data.answerNote}</p>}
                      {data.history && <Md text={`## History\n\n${data.history}`} />}
                      {!(data.options?.length > 0) && !data.answerNote && !data.history && <p className="muted">No options are written in this record.</p>}
                    </>
                  ) : kind === 'work' ? (
                    <>
                      {data.brief && <Md text={`## Brief\n\n${data.brief}`} />}
                      {data.plan && <Md text={`## Plan\n\n${data.plan}`} />}
                      {(data.checks ?? []).length > 0 && (
                        <p className="muted">
                          Checks: {(data.checks as J[]).map((c) => `${c.name} ${c.result}`).join(', ')}
                        </p>
                      )}
                      {!data.brief && !data.plan && <p className="muted">No brief is written.</p>}
                    </>
                  ) : kind === 'release' ? (
                    <p>{data.note || 'A released release. Its items, work and decisions are in the Archive.'}</p>
                  ) : data.description ? (
                    <Md text={String(data.description)} />
                  ) : (
                    <p className="muted">No description yet.</p>
                  )}
                </div>
              </Sec>
            )}
            {kind !== 'release' && (
              <div className="sec">
                <Attachments
                  hostId={d.id}
                  hostLabel={kind === 'item' ? d.id : kind === 'decision' ? d.id : hostLabel}
                  list={list}
                  readonly={locked}
                  idp="it"
                  keys
                  hrefFor={(e) => withQuery(route, { large: e.id })}
                />
              </div>
            )}
            {kind === 'bug' && <BugCodeSection bug={{ id: d.id, title: String(data.title ?? ''), status: String(data.status ?? 'open') }} />}
            {kind === 'item' && <Linked item={data} s={s} locked={locked} />}
            {kind === 'work' && <WorkDepsSection id={d.id} />}
            {(kind === 'item' || kind === 'work') && <RecordCodeSection id={d.id} kind={kind} readonly={locked} />}
            {(kind === 'bug' || kind === 'item' || kind === 'work') && <FeaturesLine id={d.id} />}
            {(kind === 'bug' || kind === 'item' || kind === 'work' || kind === 'decision') && <ResearchSection id={d.id} kind={kind === 'work' ? 'work item' : kind} name={String(data.title ?? d.id)} />}
            <ExtractedSection id={d.id} />
            {kind === 'bug' && (
              <Sec id="s-l" title="Linked records" n={(data.coveredBy?.length ?? 0) + (data.foundBy?.length ?? 0) + (data.decisions?.length ?? 0)}>
                <div className="lks">
                  {(data.coveredBy?.length ?? 0) + (data.foundBy?.length ?? 0) + (data.decisions?.length ?? 0) === 0 && <p className="lk-e">Nothing linked yet.</p>}
                  <ul>
                    {(data.coveredBy ?? []).map((i: J) => (
                      <LinkRow key={i.id} stt={<span className="chip">roadmap item</span>} title={i.title} href={stableHash(i.id)} meta={<span className="mono">{i.id}</span>} />
                    ))}
                    {(data.foundBy ?? []).map((w: J) => (
                      <LinkRow key={w.id} stt={<span className="chip">found by</span>} title={w.title} href={hashOf('work', w.id)} meta={<span className="mono">{w.id}</span>} />
                    ))}
                    {(data.decisions ?? []).map((x: J) => (
                      <LinkRow key={x.id} stt={<span className="chip">decision</span>} title={`${x.id} ${x.title}`} href={hashOf('decisions', x.id)} meta={<span>{x.status}</span>} />
                    ))}
                  </ul>
                </div>
              </Sec>
            )}
            {kind === 'release' && <CommentsBlock id={d.id} kind={kind as 'item' | 'bug' | 'work' | 'decision' | 'release'} name={String(data.title ?? '')} fallback={data.comments ?? []} readonly={archivedNow} box />}
            {kind === 'release' && (
              <Sec id="s-l" title="What it holds" n="">
                <p>
                  {plural(s.items.filter((i) => i.release === d.id).length, 'item')}, {plural(s.work.filter((w) => w.release === d.id).length, 'work item')} and {plural(s.decisions.filter((x) => x.release === d.id).length, 'decision')}.
                </p>
                <ul className="lks rel-items">
                  {s.items.filter((i) => i.release === d.id).map((i) => (
                    <li className="lk" key={i.id}>
                      <span className="lk-s">
                        <StatusChip k={glyphOf(i.status)} label={ITEM_WORD[i.status]} />
                      </span>
                      <span className="lk-t">
                        <a href={stableHash(i.id)}>{i.title}</a>
                      </span>
                      <span />
                    </li>
                  ))}
                </ul>
              </Sec>
            )}
            {kind !== 'release' && <CommentsBlock id={d.id} kind={kind as 'item' | 'bug' | 'work' | 'decision' | 'release'} name={String(data.title ?? '')} fallback={data.comments ?? []} readonly={archivedNow} box={!phone} />}
            {kind !== 'release' && (
              <Sec id="s-h" title="History" n={d.history.length}>
                <History lines={d.history} s={s} />
                {pend.length > 0 && !ro && (
                  <p className="muted small-t">
                    {pend[pend.length - 1]!.undo !== undefined && (
                      <button className="lnk" type="button" onClick={() => void undoOne(pend[pend.length - 1]!.n)}>
                        Undo your last change to this record
                      </button>
                    )}
                  </p>
                )}
              </Sec>
            )}
          </div>
        </div>
      </div>
      {phone && !ro && kind !== 'release' && <PhoneCommentBar id={d.id} />}
    </RelScope.Provider>
  );
}

export { focusEl };
