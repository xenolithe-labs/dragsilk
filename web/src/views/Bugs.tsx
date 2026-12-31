import { matchWords } from '../r4search.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BugRow, Item, Severity, StateResponse } from '../../../src/lib/types.ts';
import { getRecord, type BugRecord, type RecordResponse } from '../api.ts';
import { toJudgeCount, effSev, idLabel, isPending, judged, judgeSummary, pendingFor, refWords, toJudgeList, whereWords, firstActiveRelease, checkoutOf } from '../derive.ts';
import { fmtLocal, focusEl, focusHeading } from '../util.ts';
import { named } from '../words.ts';
import { SortableList, useRowDrag } from '../dnd.tsx';
import { go, goReplace, hashOf, useRoute } from '../hash.ts';
import { useUndo } from '../Shell.tsx';
import { useQueueOut } from '../actions.ts';
import { useRecordBody, useStore } from '../store.tsx';
import { AskLine, Empty, Glyph, Kbd, Md, Notice, PendingChip, PendingNote, SevChip, TW, plural } from '../ui.tsx';
import { CopyLink } from './RecordPage.tsx';
import { Attachments, LargeView, evidenceOf, focusTile } from '../attach.tsx';
import { withQuery } from '../hash.ts';
import { SEV_WORD } from '../derive.ts';
import { ArchiveTail } from './Archive.tsx';
import { CoverLine, HoldsWords, WhoDeals } from './r3bug.tsx';
import { AddItemForm } from './Roadmap.tsx';
import { useRel } from '../relname.ts';
import { Dock, useBugNav, usePhone } from '../phone.tsx';
import { AllJudged, PhoneComment, PhoneJudge } from './PhoneJudge.tsx';
import { CommentsBlock } from './r4comments.tsx';
import { PicturesSection, picsOfRecord } from './r4pictures.tsx';
import { BugCodeSection } from './r4code.tsx';
import { FeaturesLine } from './r4features.tsx';
import { ResearchSection } from './r4research.tsx';
import { CardThumb, CardMarker } from './r4card.tsx';
import { PhoneReorder } from './PhoneReorder.tsx';
import { isBacklog } from '../relname.ts';

type Tab = 'judge' | 'all' | 'backlog';
type Entry = { kind: 'bug'; id: string; bug: BugRow } | { kind: 'item'; id: string; item: Item };
const RANK: Record<string, number> = { blocker: 0, unknown: 1, major: 2, minor: 3 };
const JUDGE: { sev: Severity; key: string }[] = [
  { sev: 'blocker', key: '1' },
  { sev: 'major', key: '2' },
  { sev: 'minor', key: '3' },
];
const foundWords = (f: string): string => {
  const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(f);
  if (!m) return f;
  return `${Number(m[3])} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1]}`;
};
const typing = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

function Refs({ b, full }: { b: BugRow; full?: boolean }) {
  const phone = usePhone();
  if (!full) {
    return (
      <span className="refs">
        <i className={`rg ${b.only_in.length ? 'rg-none' : 'rg-open'}`} aria-hidden="true" />
        {whereWords(b)}
      </span>
    );
  }
  if (b.only_in.length) {
    return (
      <span className="refs">
        <span className="rf only">
          <i className="rg rg-none" aria-hidden="true" />
          only on branch <span className="mono">{[...new Set(b.only_in.map((w) => b.only_in_branch[w] ?? w))].join(', ')}</span>
        </span>
        <span className="muted"> (no reference checkout has it yet)</span>
      </span>
    );
  }
  return (
    <span className="refs wrapok">
      {refWords(b).map((r, i) => (
        <span key={r.name}>
          {i > 0 && <span className="sepdot"> · </span>}
          <span className="rf">
            <i className={`rg ${r.word === 'open' ? 'rg-open' : r.word === 'fixed' ? 'rg-fixed' : 'rg-none'}`} aria-hidden="true" />
            <span className="mono">{phone ? r.name.replace(/^integrate\//, '') : r.name}</span>: {r.word}
            {r.severity && r.word === 'open' ? ` (${r.severity})` : ''}
          </span>
        </span>
      ))}
    </span>
  );
}

function QueueRow({ s, id, n, order }: { s: StateResponse; id: string; n: number; order: string[] }) {
  const { edit, ro, busy } = useStore();
  const out = useQueueOut();
  const e = s.order.queue_entries.find((x) => x.id === id)!;
  const bug = e.kind === 'bug' ? s.bugs.find((b) => b.id === id) : undefined;
  const drag = useRowDrag(id, e.title || id);
  const mine = pendingFor(s, id).some((c) => c.action.startsWith('queue'));
  const started = s.work.find((w) => w.from === id);
  const i = order.indexOf(id);
  const mv = (next: string[]) => edit({ action: 'queue.move', id, before: next[next.indexOf(id) + 1] ?? null });
  const swap = (a: number, b: number) => {
    const c = [...order];
    [c[a], c[b]] = [c[b]!, c[a]!];
    return c;
  };
  const title = e.missing ? `${id} (no longer exists)` : e.title || id;
  return (
    <li ref={drag.setNodeRef} style={drag.style} className={`q-i${mine ? ' qp' : ''}`}>
      {drag.grip}
      <span className="n">{n}</span>
      <span>{e.kind === 'item' ? <span className="itype">Item</span> : <SevChip sev={bug ? effSev(bug) : 'unknown'} />}</span>
      <span className="t" title={title}>
        {e.missing ? (
          <span className="tt">{title}</span>
        ) : (
          <a className="tt" href={e.kind === 'bug' ? hashOf('bugs', id, { tab: 'all' }) : hashOf('roadmap', '', { item: id })}>
            {title}
          </a>
        )}
        {started && (
          <small>
            Work started: <a href={hashOf('work', started.id)}>{started.id}</a>
          </small>
        )}
        {mine && <PendingChip text="pulled in by you, not picked up" />}
      </span>
      {!ro && (
        <span className="q-a">
          <button className="btn quiet ib small" type="button" disabled={i <= 0 || busy > 0} aria-label={`Move up: ${title}`} title="Move up" onClick={() => void mv(swap(i, i - 1))}>
            &#8593;
          </button>
          <button className="btn quiet ib small" type="button" disabled={i >= order.length - 1 || busy > 0} aria-label={`Move down: ${title}`} title="Move down" onClick={() => void mv(swap(i, i + 1))}>
            &#8595;
          </button>
          <button className="btn quiet small" type="button" disabled={i <= 0 || busy > 0} aria-label={`To top: ${title}`} onClick={() => void mv([id, ...order.filter((x) => x !== id)])}>
            Top
          </button>
          <button className="btn quiet small" type="button" disabled={busy > 0} aria-label={`Out of the queue: ${title}`} onClick={() => void out(id)}>
            Out of the queue
          </button>
        </span>
      )}
    </li>
  );
}

function Queue({ s, folded }: { s: StateResponse; folded: boolean }) {
  const { edit, ro } = useStore();
  const phone = usePhone();
  const route = useRoute();
  const [user, setUser] = useState<boolean | null>(null);
  const q = s.order.queue;
  const open = user ?? !folded;
  const first = s.order.queue_entries[0];
  return (
    <details className="xb-q" open={open} onToggle={(e) => setUser(e.currentTarget.open)}>
      <summary className="q-h">
        <TW />
        <h2>Queue {q.length}</h2>
        <span className="cnt">{q.length === 0 ? 'empty' : !open && first ? `next: ${first.title || first.id}` : 'top is next'}</span>
      </summary>
      <p className="muted pad-s q-line">What your lead agent starts next, top first.</p>
      {phone && !ro && q.length > 1 && (
        <p className="pad-s">
          <a className="btn" href={withQuery(route, { reorder: 'queue' })}>
            Reorder the queue
          </a>
        </p>
      )}
      {q.length === 0 ? (
        <p className="empty pad-s">Nothing is queued. Pull a bug or a backlog item into the queue and your lead agent starts work from the top.</p>
      ) : (
        <ol>
          <SortableList ids={q} onMove={(id, order) => edit({ action: 'queue.move', id, before: order[order.indexOf(id) + 1] ?? null })}>
            {(shown) => shown.map((id, i) => <QueueRow key={id} s={s} id={id} n={i + 1} order={shown} />)}
          </SortableList>
        </ol>
      )}
    </details>
  );
}

/** The release a bug holds, from the graph's HOLDS edges; with several, the first on the Roadmap (the one under the bar). */
function holdsFirst(b: BugRow): string {
  return (b as { holds_releases?: string[] }).holds_releases?.[0] ?? '';
}

/** "it still holds 0.7.1" or "it is still unjudged". */
function holdWords(b: BugRow): string {
  const h = holdsFirst(b);
  return h ? `it still holds ${h}` : 'it is still unjudged';
}

function ListRow({
  e,
  s,
  current,
  checked,
  onTick,
  tickable,
  backlog,
  order,
  q,
}: {
  e: Entry;
  q: Record<string, string>;
  s: StateResponse;
  current: boolean;
  checked: boolean;
  onTick: (shift: boolean) => void;
  tickable: boolean;
  backlog?: { order: string[] };
  order?: (id: string, next: string[]) => void;
}) {
  const rel = useRel();
  const { edit, ro, busy } = useStore();
  const phone = usePhone();
  const out = useQueueOut();
  const drag = useRowDrag(e.id, e.kind === 'bug' ? e.bug.title : e.item.title);
  const title = e.kind === 'bug' ? e.bug.title : e.item.title;
  const [whole, setWhole] = useState(false); // F3: a title longer than two lines shows the rest on "more"
  const longTitle = title.length > 110;
  const mine = isPending(s, e.id);
  const queued = s.order.queue.includes(e.id);
  const isJudged = e.kind === 'bug' && judged(e.bug);
  const cmt = e.kind === 'bug' && !!(e.bug as { owner_commented_no_severity?: boolean }).owner_commented_no_severity && !isJudged;
  const ord = backlog?.order ?? [];
  const i = ord.indexOf(e.id);
  const move = (next: string[]) => order?.(e.id, next);
  const sw = (a: number, b: number) => {
    const c = [...ord];
    [c[a], c[b]] = [c[b]!, c[a]!];
    return c;
  };
  const href = hashOf('bugs', e.id, q);
  const sameTitle = e.kind === 'bug' ? s.bugs.find((b) => b.id !== e.id && b.status === 'open' && b.title === e.bug.title) : undefined;
  return (
    <div className={`bi-wrap${backlog ? ' bk' : ''}`} role="listitem" ref={backlog ? drag.setNodeRef : undefined} style={backlog ? drag.style : undefined}>
      {backlog && drag.grip}
      {tickable && !ro && (
        <label className="xb-chk">
          <input type="checkbox" checked={checked} onChange={() => undefined} onClick={(ev) => onTick(ev.shiftKey)} aria-label={`Select: ${title}`} />
        </label>
      )}
      <a className={`bi${whole ? ' whole' : ''}${isJudged ? ' judged' : ''}${cmt ? ' cmt' : ''}${e.kind === 'bug' && e.bug.thumbnail ? ' hasth' : ''}`} href={href} aria-current={current ? true : undefined} {...(cmt ? { title: `You commented, no severity set: ${holdWords(e.bug)}` } : {})}>
        {e.kind === 'bug' && <CardThumb pic={e.bug.thumbnail ?? null} />}
        <span className="t" title={title}>
          {title}
          {sameTitle && e.kind === 'bug' && <span className="idline mono">{e.id}</span>}
        </span>
        {!phone && (e.kind === 'bug' ? <SevChip sev={effSev(e.bug)} /> : <span className="itype">Item</span>)}
        <span className="m">
          {phone && (e.kind === 'bug' ? <SevChip sev={effSev(e.bug)} /> : <span className="itype">Item</span>)}
          {cmt && (
            <span className="commented">
              <i className="cglyph" aria-hidden="true" />
              commented, no severity
            </span>
          )}
          {sameTitle && e.kind === 'bug' && (
            <span className="chip twin" title={`Another bug has the same title: ${sameTitle.id}`}>
              same title as {sameTitle.id.replace(/^BUG-/, '').slice(0, 8)}: this one found {foundWords(e.bug.found)}, {effSev(e.bug)}
            </span>
          )}
          {e.kind === 'bug' && phone ? (
            <span>{holdsFirst(e.bug) ? `holds ${holdsFirst(e.bug)}` : whereWords(e.bug)}</span>
          ) : e.kind === 'bug' ? (
            <>
              <span>{e.bug.area}</span>
              <span>{foundWords(e.bug.found)}</span>
              <CoverLine bugId={e.bug.id} />
              <Refs b={e.bug} />
            </>
          ) : (
            <>
              <span>{rel(e.item.release)}</span>
              {e.item.group && <span>{e.item.group}</span>}
              <span>{e.item.status}</span>
            </>
          )}
          {e.kind === 'bug' && <CardMarker marker={e.bug.code_marker ?? null} />}
          {queued && <span className="chip on">in the queue</span>}
          {mine && <PendingChip />}
        </span>
      </a>
      {longTitle && (
        <button type="button" className="lnk more-t" aria-expanded={whole} aria-label={`${whole ? 'Show less of' : 'Show the whole title of'}: ${title.slice(0, 40)}`} onClick={() => setWhole((w) => !w)} data-keep>
          {whole ? 'less' : 'more'}
        </button>
      )}
      {backlog && !ro && (
        <span className="bk-a">
          <button className="btn quiet ib small" type="button" disabled={i <= 0 || busy > 0} aria-label={`Move up: ${title}`} title="Move up" onClick={() => move(sw(i, i - 1))}>
            &#8593;
          </button>
          <button className="btn quiet ib small" type="button" disabled={i < 0 || i >= ord.length - 1 || busy > 0} aria-label={`Move down: ${title}`} title="Move down" onClick={() => move(sw(i, i + 1))}>
            &#8595;
          </button>
          <button className="btn quiet small" type="button" disabled={i <= 0 || busy > 0} aria-label={`To top: ${title}`} onClick={() => move([e.id, ...ord.filter((x) => x !== e.id)])}>
            Top
          </button>
          <button
            className="btn quiet small"
            type="button"
            disabled={busy > 0}
            aria-label={`${queued ? 'Out of' : 'Into'} the queue: ${title}`}
            onClick={() => void (queued ? out(e.id) : edit({ action: 'queue.add', id: e.id, position: 'bottom' }))}
          >
            {queued ? 'Out of the queue' : 'Into the queue'}
          </button>
        </span>
      )}
    </div>
  );
}

function Judge({
  bug,
  s,
  onSaved,
  onNext,
  onPrev,
  lastReason,
  setLastReason,
  rowCount,
}: {
  bug: BugRow;
  s: StateResponse;
  onSaved: () => void;
  onNext: () => void;
  onPrev: () => void;
  lastReason: string;
  setLastReason: (r: string) => void;
  rowCount: number;
}) {
  const { edit, busy } = useStore();
  const { undoLast, undoable } = useUndo();
  const [sev, setSev] = useState<Severity | null>(null);
  const [reason, setReason] = useState('');
  const reasonRef = useRef<HTMLInputElement>(null);
  const queued = s.order.queue.includes(bug.id);
  useEffect(() => {
    setSev(null);
    setReason('');
  }, [bug.id]);

  const save = useCallback(async () => {
    if (!sev) return;
    const r = await edit({ action: 'bug.severity', id: bug.id, severity: sev, reason: reason.trim() });
    if (r) {
      if (reason.trim()) setLastReason(reason.trim());
      (document.activeElement as HTMLElement | null)?.blur(); // so 1/2/3 work on the next bug at once
      onSaved();
      window.setTimeout(focusHeading, 150); // and focus rests on the next bug's heading, never on the body
    }
  }, [sev, reason, edit, bug.id, onSaved, setLastReason]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return; // a key the page already used (J into the list) is not used twice
      const k = e.key.toLowerCase();
      const j = JUDGE.find((x) => x.key === k);
      if (j) {
        e.preventDefault();
        setSev(j.sev);
        reasonRef.current?.focus();
      } else if (k === 'r') {
        e.preventDefault();
        reasonRef.current?.focus();
      } else if (k === 'j') {
        // from the top of a fresh page J goes into the list (the shell's key); inside the list it steps to the next bug
        const a = document.activeElement;
        if (a && a !== document.body && a.tagName !== 'H1') onNext();
      }
      else if (k === 'k') onPrev();
      else if (k === 's') onNext();
      else if (k === 'q') void edit({ action: 'queue.add', id: bug.id, position: 'bottom' });
      else if (k === 'enter' && sev) void save();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [onNext, onPrev, edit, bug.id, sev, save]);

  return (
    <form
      className="jf"
      aria-label="Judge this bug"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="row r-sev">
        <b>Severity</b>
        <span className="seg" role="radiogroup" aria-label="Severity">
          {JUDGE.map((j) => (
            <label key={j.sev} className={sev === j.sev ? 'on' : ''}>
              <input type="radio" name="sev" checked={sev === j.sev} onChange={() => setSev(j.sev)} />
              <SevChip sev={j.sev} /> <Kbd k={j.key} />
            </label>
          ))}
        </span>
        <span className="muted small-t only-w">Only you set severity. A reason is needed when you lower a severity that was already set.</span>
      </div>
      <div className="row r-reason">
        <label className="sr" htmlFor="reason">
          Reason, one line
        </label>
        <input
          id="reason"
          ref={reasonRef}
          className="field reason"
          placeholder="Reason, one line"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              (e.target as HTMLInputElement).blur();
            } else if (e.key === 'Enter') {
              e.preventDefault();
              if (sev) void save();
            }
          }}
        />
        {lastReason && (
          <button className="btn small same" type="button" onClick={() => setReason(lastReason)}>
            Same as last: "{lastReason.length > 36 ? `${lastReason.slice(0, 36)}...` : lastReason}"
          </button>
        )}
      </div>
      <div className="row r-acts">
        <button className="btn primary r-save" type="submit" disabled={!sev || busy > 0}>
          Save and next <span className="k nokeys"><Kbd k="Enter" /></span>
        </button>
        <button className="btn" type="button" disabled={busy > 0 || queued} onClick={() => void edit({ action: 'queue.add', id: bug.id, position: 'bottom' })}>
          {queued ? 'In the queue' : 'Into the queue'} <span className="k nokeys"><Kbd k="Q" /></span>
        </button>
        <button className="btn quiet" type="button" disabled={rowCount < 2} onClick={onNext}>
          Skip <span className="k nokeys"><Kbd k="S" /></span>
        </button>
        <span className="grow" />
        <button className="btn quiet" type="button" disabled={undoable.length === 0 || busy > 0} onClick={() => void undoLast()}>
          Undo last <span className="k nokeys"><Kbd k="Z" /></span>
        </button>
      </div>
      <div className="row keys nokeys">
        <span>
          <Kbd k="1" /> <Kbd k="2" /> <Kbd k="3" /> choose the severity and move to the reason · <Kbd k="Enter" /> saves and opens the next · <Kbd k="Esc" /> leaves the reason · <Kbd k="J" /> <Kbd k="K" /> next or previous · <Kbd k="Z" /> undo last
        </span>
      </div>
    </form>
  );
}

function BulkBar({ ids, bugs, clear }: { ids: string[]; bugs: BugRow[]; clear: () => void }) {
  const { edit, busy } = useStore();
  const [sev, setSev] = useState<Severity | null>(null);
  const [reason, setReason] = useState('');
  const save = async () => {
    if (!sev) return;
    for (const id of ids) {
      const r = await edit({ action: 'bug.severity', id, severity: sev, reason: reason.trim() });
      if (!r) return;
    }
    clear();
  };
  return (
    <form
      className="jf bulkbar"
      aria-label="Judge the selected bugs"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="row">
        <b>{ids.length} selected</b>
        <span className="seg" role="radiogroup" aria-label="Severity for all selected">
          {JUDGE.map((j) => (
            <label key={j.sev} className={sev === j.sev ? 'on' : ''}>
              <input type="radio" name="bsev" checked={sev === j.sev} onChange={() => setSev(j.sev)} />
              <SevChip sev={j.sev} />
            </label>
          ))}
        </span>
        <span className="muted small-t">One severity and one reason for all {ids.length}. {bugs.length} lines go to your lead agent, one per bug.</span>
      </div>
      <div className="row">
        <label className="sr" htmlFor="breason">
          One reason for all
        </label>
        <input id="breason" className="field reason" placeholder="One reason for all selected bugs" value={reason} onChange={(e) => setReason(e.target.value)} />
        <button className="btn primary" type="submit" disabled={!sev || busy > 0}>
          Save for {ids.length}
        </button>
        <button className="btn quiet" type="button" onClick={clear}>
          Clear the selection
        </button>
      </div>
    </form>
  );
}

function Reader({ id, s, entries, judgeBar, onBack, inList, counter }: { id: string; s: StateResponse; entries: Entry[]; judgeBar: React.ReactNode; onBack: () => void; inList: boolean; counter: string }) {
  const { edit, ro: roStore, busy } = useStore();
  const rel = useRel();
  const phone = usePhone();
  // G3: one bug page whatever the route (a list row or Jump): a bug the tab or filters hide still has every action
  const ro = roStore;
  void inList;
  const { undoOne } = useUndo();
  const route = useRoute();
  const fetcher = useCallback((i: string) => getRecord(i), []);
  const isBug = /^BUG-/.test(id);
  const { data, error } = useRecordBody<RecordResponse>(isBug ? id : null, fetcher);
  const [text, setText] = useState('');
  const row = s.bugs.find((b) => b.id === id);
  const item = s.items.find((i) => i.id === id);
  void entries;
  if ((isBug && (!row || error?.status === 404)) || (!isBug && !item))
    return (
      <div className="rd">
        <button className="btn quiet xb-back" type="button" onClick={onBack}>
          &#8592; Back to the list
        </button>
        <Notice title="This record no longer exists" action={<a className="btn" href={hashOf('bugs')}>Back to the list</a>}>
          No {isBug ? 'bug' : 'item'} named <span className="mono">{id}</span> is known now. It may have been fixed in every checkout, renamed, or removed.
        </Notice>
      </div>
    );
  const rec = data && data.kind === 'bug' ? (data as BugRecord) : null;
  const atts = evidenceOf(s, id);
  const rolePics = new Set(rec ? picsOfRecord(rec.row).filter((p) => p.role).map((p) => p.id) : []);
  const large = route.q['large'] ?? '';
  const pend = pendingFor(s, id);
  const sevPend = pend.filter((c) => c.action === 'bug.severity');
  const comments = rec?.overlay?.comments ?? [];
  const send = async () => {
    if (text.trim() && (await edit({ action: 'comment', id, text: text.trim() }))) setText('');
  };
  if (large && row)
    return (
      <div className="rd">
        <LargeView
          route={route}
          list={atts}
          current={large}
          hostId={id}
          hostLabel="this bug"
          backLabel="the bug"
          readonly={roStore}
          onClose={() => {
            location.replace(withQuery(route, { large: '' }));
            focusTile(large);
          }}
        />
      </div>
    );
  // The bug file's own text: drop the front matter; the page shows each section under a small heading.
  const md = rec ? rec.markdown.replace(/^---\n[\s\S]*?\n---\n?/, '').trim() : '';
  return (
    <>
    <div className="rd">
      <div className="rd-top">
        <button className="btn quiet xb-back" type="button" onClick={onBack}>
          &#8592; Back to the list
        </button>
        <span className="ph">{isBug ? `Bug ${idLabel({ id })}` : `Item ${id}`}</span>
        {isBug && !ro && row && row.status === 'open' && (
          <button className="btn small only-n qn" type="button" disabled={busy > 0 || s.order.queue.includes(id)} onClick={() => void edit({ action: 'queue.add', id, position: 'bottom' })}>
            {s.order.queue.includes(id) ? 'In the queue' : 'Into the queue'}
          </button>
        )}
      </div>
      {phone && isBug && (
        <p className="ph kick">
          Bug {idLabel({ id }).split('-')[0]}
          {counter ? ` · ${counter}` : ''}
        </p>
      )}
      {row ? (
        <>
          <h1 className="h1">{row.title}</h1>
          <div className="rd-meta">
            <SevChip sev={effSev(row)} />
            <span className="muted only-n">Only you set severity.</span>
            <CopyLink id={id} />
            <span className="muted">
              <HoldsWords releases={(row as { holds_releases?: string[] }).holds_releases ?? []} severity={effSev(row)} /> ·{' '}
              kind: {row.kind} · area: {row.area} · found {foundWords(row.found)} by {row.source === 'review' ? 'a review' : row.source === 'agent' ? 'an agent' : row.source || 'someone'}
            </span>
          </div>
          {(row as { owner_commented_no_severity?: boolean }).owner_commented_no_severity && !judged(row) && (
            <div className="cnote" role="status">
              <i className="cglyph" aria-hidden="true" />
              <span>
                <b>You commented, no severity set: {holdWords(row)}.</b>
                <small>
                  The severity in the header is the one the bug file gives, not a judgement of yours. A comment does not judge a bug.{' '}
                  {holdsFirst(row)
                    ? `Only a severity does, and until then it holds the ${holdsFirst(row)} release bar.`
                    : 'It holds no release; it stays in To judge until you set a severity.'}{' '}
                  Your comment is under Comments below.
                </small>
              </span>
            </div>
          )}
          {sevPend.length > 0 && row.owner && (
            <div className="rd-pend">
              <PendingNote changes={sevPend} onUndo={() => void undoOne(sevPend[sevPend.length - 1]!.n)} />
              <span>
                You set <b>{effSev(row)[0]!.toUpperCase() + effSev(row).slice(1)}</b>
                {row.owner.reason ? `: ${row.owner.reason}` : ''}. The repository still says <b>{row.severity}</b>.
              </span>
              {!ro && (
                <button className="btn small" type="button" onClick={() => document.querySelector<HTMLInputElement>('.jf input[type=radio]')?.focus()}>
                  Change
                </button>
              )}
            </div>
          )}
          {pend.filter((c) => c.action.startsWith('queue')).length > 0 && (
            <div>
              <PendingNote changes={pend.filter((c) => c.action.startsWith('queue'))} text="queue change not yet picked up" onUndo={() => void undoOne(pend.filter((c) => c.action.startsWith('queue')).slice(-1)[0]!.n)} />
            </div>
          )}
          {rec && <PicturesSection bug={row} pictures={picsOfRecord(rec.row)} evidence={atts} readonly={ro} />}
          <WhoDeals bugId={id} />
          <div>
            <div className="ph mb">Where it is</div>
            <Refs b={row} full />
            <span className="muted small-t nophone"> · the first checkout that has it decides the state shown</span>
          </div>
          {rec ? <Md text={md} /> : <p className="muted" role="status">{error ? `The bug text could not be read: ${error.message}` : 'Reading the bug text...'}</p>}
          <BugCodeSection bug={row} readonly={ro} />
          <FeaturesLine id={id} />
          <ResearchSection id={id} kind="bug" name={row.title} />
          <CommentsBlock
            id={id}
            kind="bug"
            name={row.title}
            fallback={comments.map((c) => ({ id: '', at: c.at, by: c.by, text: c.text }))}
            box={!phone}
            boxLink={
              phone && !roStore ? (
                <a className="btn" href={withQuery(route, { comment: '1' })}>
                  Write a comment
                </a>
              ) : roStore ? (
                <AskLine id={id} />
              ) : null
            }
          />
          <Attachments hostId={id} hostLabel="this bug" list={atts.filter((x) => !rolePics.has(x.id))} idp="bg" keys readonly={roStore || undefined} hrefFor={(e) => withQuery(route, { large: e.id })} intro={<>Screenshots and recordings that show the bug.</>} />
        </>
      ) : item ? (
        <>
          <h1 className="h1">{item.title}</h1>
          <div className="rd-meta">
            <span className="itype">Item</span>
            <span className="muted">
              release {rel(item.release)}
              {item.group ? ` · ${item.group}` : ''} · {item.status}
            </span>
          </div>
          {item.body ? <Md text={item.body} /> : <Empty>No text written for this item.</Empty>}
          {s.order.queue.includes(item.id) ? <p className="muted">It is in the queue.</p> : null}
          {ro ? (
            roStore ? <AskLine id={item.id} /> : null
          ) : (
            <div className="cmbox">
              <label className="sr" htmlFor="ic">
                Comment on this item
              </label>
              <textarea id="ic" className="field" placeholder="Comment for your lead agent" value={text} onChange={(e) => setText(e.target.value)} />
              <div className="row">
                <button
                  className="btn"
                  type="button"
                  disabled={busy > 0}
                  onClick={() => void edit({ action: 'queue.add', id: item.id, position: 'bottom' })}
                >
                  {s.order.queue.includes(item.id) ? 'Move to the end of the queue' : 'Into the queue'}
                </button>
                <button className="btn" type="button" disabled={!text.trim() || busy > 0} onClick={() => void send()}>
                  Send comment
                </button>
              </div>
            </div>
          )}
        </>
      ) : null}
    </div>
    {judgeBar}
    </>
  );
}

export function Bugs() {
  const rel = useRel();
  const { state: s, ro, edit } = useStore();
  const phone = usePhone();
  const queueOut = useQueueOut();
  const [allJudged, setAllJudged] = useState(false);
  const route = useRoute();
  const tab = (['judge', 'all', 'backlog'].includes(route.q['tab'] ?? '') ? route.q['tab'] : 'judge') as Tab;
  const holdsRel = route.q['holds'] ?? '';
  const uncovered = route.q['uncovered'] === '1';
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('newest');
  const [where, setWhere] = useState('any');
  const [ticked, setTicked] = useState<string[]>([]);
  const [lastTick, setLastTick] = useState<string | null>(null);
  const [lastReason, setLastReason] = useState('');
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<'all' | 'bug' | 'idea'>('all');
  const searchRef = useRef<HTMLInputElement>(null);
  const setQ = (patch: Record<string, string>) => goReplace('bugs', route.id, { ...route.q, ...patch });

  const first = s ? firstActiveRelease(s.releases) : undefined;
  const relName = holdsRel || first?.id || '';

  const entries: Entry[] = useMemo(() => {
    if (!s) return [];
    let list: Entry[];
    if (tab === 'backlog') {
      list = s.order.backlog.flatMap((id): Entry[] => {
        const b = s.bugs.find((x) => x.id === id);
        if (b) return [{ kind: 'bug', id, bug: b }];
        const it = s.items.find((x) => x.id === id);
        return it ? [{ kind: 'item', id, item: it }] : [];
      });
    } else {
      const src = tab === 'judge' ? toJudgeList(s) : s.bugs.filter((b) => b.status === 'open');
      list = src.map((b) => ({ kind: 'bug', id: b.id, bug: b }));
    }
    if (tab === 'backlog' && kind !== 'all') list = list.filter((e) => (kind === 'bug' ? e.kind === 'bug' : e.kind === 'item'));
    const q = search.trim().toLowerCase();
    if (q) list = list.filter((e) => (e.kind === 'bug' ? matchWords(q, e.bug.title, e.bug.id) : matchWords(q, e.item.title, e.item.id)));
    if (holdsRel && tab !== 'backlog') {
      const co = checkoutOf(s, holdsRel);
      list = list.filter((e) => {
        if (e.kind !== 'bug' || !co) return false;
        const r = e.bug.refs[co];
        return !!r && r.status === 'open' && (r.severity === 'blocker' || r.severity === 'unknown');
      });
    }
    if (uncovered) {
      const covered = new Set(s.items.flatMap((i) => i.bugs));
      list = list.filter((e) => e.kind === 'bug' && !covered.has(e.id));
    }
    if (where !== 'any') {
      list = list.filter((e) => {
        if (e.kind !== 'bug') return false;
        const b = e.bug;
        if (where === 'branch') return b.only_in.length > 0;
        const [mode, co = ''] = where.split(':');
        const open = (n: string) => b.refs[n]?.status === 'open';
        if (mode === 'in') return open(co);
        return open(co) && Object.keys(b.refs).every((n) => n === co || !b.refs[n]);
      });
    }
    if (tab !== 'backlog') {
      const by = (a: Entry, b: Entry) => (a.kind === 'bug' && b.kind === 'bug' ? 0 : 0);
      void by;
      const arr = [...list];
      const bugOf = (e: Entry) => (e.kind === 'bug' ? e.bug : null);
      if (sort === 'mine') {
        const pos = new Map(s.order.backlog.map((id, i) => [id, i]));
        arr.sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9));
      } else if (sort === 'severity') arr.sort((a, b) => (RANK[bugOf(a) ? effSev(bugOf(a)!) : ''] ?? 9) - (RANK[bugOf(b) ? effSev(bugOf(b)!) : ''] ?? 9));
      else if (sort === 'area') arr.sort((a, b) => (bugOf(a)?.area ?? '').localeCompare(bugOf(b)?.area ?? ''));
      list = arr;
    }
    return list;
  }, [s, tab, search, sort, where, holdsRel, kind, uncovered]);

  const ids = useMemo(() => entries.map((e) => e.id), [entries]);
  const at = ids.indexOf(route.id);
  // Only while the Bugs view is still the one on screen (a save can finish after the person has gone elsewhere).
  const openId = useCallback(
    (id: string) => {
      if (location.hash.startsWith('#/bugs')) goReplace('bugs', id, route.q);
    },
    [route.q],
  );
  const next = useCallback(() => {
    const n = ids[at + 1] ?? ids[0];
    if (n) openId(n);
  }, [ids, at, openId]);
  const prev = useCallback(() => {
    const n = ids[at - 1] ?? ids[ids.length - 1];
    if (n) openId(n);
  }, [ids, at, openId]);

  // The counter of the top bar counts the list as filtered ("3 of 15 holding 0.7.1"), never the tab's own number.
  // One rule for the words: when the list holds a bug that is not "to judge" (one you judged already, kept in the list so progress shows),
  // the counter says what the first number counts and how many of them are still to judge, so it never contradicts the tab.
  const judgedHere = tab === 'judge' ? entries.filter((e) => e.kind === 'bug' && judged(e.bug)).length : 0;
  const counter =
    at >= 0
      ? judgedHere > 0
        ? `${at + 1} of ${ids.length} ${holdsRel ? `holding ${rel(holdsRel)}` : 'in this list'}, ${ids.length - judgedHere} to judge`
        : `${at + 1} of ${ids.length}${holdsRel ? ` holding ${rel(holdsRel)}` : tab === 'judge' ? ' to judge' : tab === 'all' ? ' open' : ' in your order'}`
      : '';
  useBugNav(phone && /^BUG-/.test(route.id) && !route.q['comment'] ? { label: counter, onPrev: prev, onNext: next, canStep: ids.length > 1 } : null);
  useEffect(() => setAllJudged(false), [route.id]);
  // Undo on the last bug lands on the same address: the page is open again as soon as that bug is not judged any more
  useEffect(() => {
    if (!allJudged || !s) return;
    const b = s.bugs.find((x) => x.id === route.id);
    if (b && !judged(b)) setAllJudged(false);
  }, [allJudged, s, route.id]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (typing(e.target) && e.key !== 'Escape') return;
      if (e.key === '/' && !typing(e.target)) {
        e.preventDefault();
        searchRef.current?.focus();
      }
      if (e.key === 'Escape' && !typing(e.target) && route.id) go('bugs', '', route.q);
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [route.id, route.q]);

  // At laptop width the reading pane is never empty: the first bug to judge is already open.
  const autoOpened = useRef(false);
  useEffect(() => {
    if (autoOpened.current || route.id || !s || ids.length === 0) return;
    if ((document.querySelector('.wrap')?.clientWidth ?? 0) <= 640) return;
    autoOpened.current = true;
    const firstOpen = entries.find((e) => e.kind === 'bug' && !judged(e.bug)) ?? entries[0];
    if (firstOpen) openId(firstOpen.id);
  }, [route.id, s, ids.length, entries, openId]);

  // After "Save and next": the next bug that is not yet judged, else the next one.
  const afterSave = useCallback(() => {
    if (!s) return;
    const rest = ids.slice(at + 1).concat(ids.slice(0, Math.max(at, 0)));
    const unj = rest.find((id) => {
      const b = s.bugs.find((x) => x.id === id);
      return b && !judged(b) && id !== route.id;
    });
    const n = unj ?? rest[0];
    if (n) openId(n);
  }, [s, ids, at, route.id, openId]);

  // Phone: the next bug that is not judged yet, else the end of the list.
  const afterSavePhone = (savedId: string) => {
    if (!s) return;
    const rest = ids.slice(at + 1).concat(ids.slice(0, Math.max(at, 0)));
    const unj = rest.find((id) => {
      const b = s.bugs.find((x) => x.id === id);
      return b && !judged(b) && id !== savedId;
    });
    if (unj) openId(unj);
    else setAllJudged(true);
  };

  if (!s) return null;
  const tabs: { id: Tab; label: string; n: number }[] = [
    { id: 'judge', label: 'To judge', n: toJudgeCount(s) },
    { id: 'all', label: 'All open', n: s.bugs.filter((b) => b.status === 'open').length },
    { id: 'backlog', label: 'My order', n: s.order.backlog.length },
  ];
  const commentedN = toJudgeList(s).filter((b) => !judged(b) && (b as { owner_commented_no_severity?: boolean }).owner_commented_no_severity).length;
  const sum = judgeSummary(s, first?.id ?? '');
  const judgeList = sum.list;
  const sel = ids.includes(route.id) || s.bugs.some((b) => b.id === route.id) || s.items.some((i) => i.id === route.id) ? route.id : route.id;
  const selBug = s.bugs.find((b) => b.id === sel);
  const bulkIds = ticked.filter((id) => ids.includes(id));
  const empty = s.bugs.length === 0;
  const tick = (id: string, shift: boolean) => {
    if (shift && lastTick && ids.includes(lastTick)) {
      const [a, b] = [ids.indexOf(lastTick), ids.indexOf(id)].sort((x, y) => x - y) as [number, number];
      setTicked([...new Set([...ticked, ...ids.slice(a, b + 1)])]);
    } else setTicked(ticked.includes(id) ? ticked.filter((x) => x !== id) : [...ticked, id]);
    setLastTick(id);
  };
  const backlogMove = (id: string, order: string[]) => edit({ action: 'backlog.move', id, before: order[order.indexOf(id) + 1] ?? null, visible: order });
  const queueFolded = tab === 'judge';

  const list = (
    <div className="xb-l">
      <h1 className="sr">Bugs and backlog</h1>
      {(!phone || tab === 'backlog') && <Queue s={s} folded={queueFolded} />}
      <div className="tabs" role="tablist" aria-label="Which bugs">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} type="button" onClick={() => goReplace('bugs', route.id, { ...route.q, tab: t.id })}>
            {t.label} <span className="n">{t.n}</span>
          </button>
        ))}
      </div>
      {tab === 'judge' && (
        <div className="prog">
          <span>
            <b>{judgeList.length}</b> in this list: <b>{sum.unjudged}</b> to judge, <b>{sum.judgedByYou}</b> judged by you
          </span>
          <span className="bar" role="img" aria-label={`${sum.judgedByYou} of ${judgeList.length} judged by you`}>
            <i style={{ width: `${judgeList.length ? Math.round((sum.judgedByYou / judgeList.length) * 100) : 0}%` }} />
          </span>
          <span className="muted">
            {commentedN > 0 ? `${commentedN} commented, no severity · ` : ''}
            {first ? `${sum.hold} hold ${rel(first.id)}` : ''}
            {sum.others.map((x) => ` · ${x.n} only in ${rel(x.release)}`).join('')}
            {sum.branch ? ` · ${sum.branch} only on a branch` : ''}
          </span>
        </div>
      )}
      {tab === 'backlog' && !ro && (
        <div className="prog">
          <span>Your own order of bugs and ideas. Drag a row, or use the arrows and Top.</span>
          <span className="seg kindseg" role="radiogroup" aria-label="Show">
            {([['all', 'All'], ['bug', 'Bugs'], ['idea', 'Ideas']] as const).map(([k, l]) => (
              <label key={k} className={kind === k ? 'on' : ''}>
                <input type="radio" name="kind" checked={kind === k} onChange={() => setKind(k)} />
                {l}
              </label>
            ))}
          </span>
          {phone && s.order.backlog.length > 1 && (
            <a className="btn small" href={withQuery(route, { reorder: 'backlog' })}>
              Reorder
            </a>
          )}
          <button className="btn small" type="button" aria-expanded={adding} onClick={() => setAdding(!adding)} style={{ marginLeft: 'auto' }}>
            Add an item
          </button>
        </div>
      )}
      {tab === 'backlog' && adding && !ro && <AddItemForm releases={s.releases} release={s.releases.find((r) => isBacklog(r.id))?.id ?? 'backlog'} groups={[]} onDone={() => setAdding(false)} />}
      <div className="xb-f">
        <label className="sr" htmlFor="q2">
          Search titles
        </label>
        <input id="q2" ref={searchRef} className="field search" placeholder={phone ? 'Search titles' : 'Search titles ( / )'} value={search} onChange={(e) => setSearch(e.target.value)} />
        {tab !== 'backlog' && (
          <>
            <label className="sr" htmlFor="so2">
              Sort
            </label>
            <select id="so2" className="field" value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="newest">Newest first</option>
              <option value="mine">Your order</option>
              <option value="severity">Severity</option>
              <option value="area">Area</option>
            </select>
            <label className="sr" htmlFor="wh2">
              Where
            </label>
            <select id="wh2" className="field" value={where} onChange={(e) => setWhere(e.target.value)}>
              <option value="any">Where: any</option>
              {s.config.reference_checkouts
                .filter((c) => c.release)
                .map((c) => (
                  <option key={c.name} value={`in:${c.name}`}>
                    Open in {rel(c.release)}
                  </option>
                ))}
              {s.config.reference_checkouts
                .filter((c) => c.release)
                .map((c) => (
                  <option key={`o${c.name}`} value={`only:${c.name}`}>
                    Only in {rel(c.release)}
                  </option>
                ))}
              <option value="branch">Only on a branch</option>
            </select>
            {relName && (
              <button className="pill" type="button" aria-pressed={!!holdsRel} onClick={() => setQ({ holds: holdsRel ? '' : relName })}>
                Holds {rel(relName)}
              </button>
            )}
            <button className="pill" type="button" aria-pressed={uncovered} onClick={() => setQ({ uncovered: uncovered ? '' : '1' })}>
              Not covered by an item ({s.bugs.filter((b) => b.status === 'open' && !s.items.some((i) => i.bugs.includes(b.id))).length})
            </button>
          </>
        )}
      </div>
      {s.problems.length > 0 && (
        <details className="probs">
          <summary>
            <TW />
            {plural(s.problems.length, 'bug file')} could not be read
          </summary>
          <ul>
            {s.problems.map((p) => (
              <li key={p.file + p.error}>
                <span className="mono">{p.file}</span>: {p.error} (in {p.in.join(', ')})
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="bl" role="list" aria-label={tab === 'judge' ? 'Bugs to judge' : tab === 'all' ? 'All open bugs' : 'Backlog'}>
        {empty && s.scanning && (
          <div className="pad">
            <Notice title="Still reading the bugs from the repository">The first read takes a little while. This list fills in by itself.</Notice>
          </div>
        )}
        {empty && !s.scanning && (
          <div className="pad">
            <Empty>
              No bugs yet. A bug is one file in the bugs folder of your project's repository (<span className="mono">.dragsilk/bugs</span> unless your project profile names another), named like <span className="mono">BUG-short-words.md</span>. Add a file, then run{' '}
              <span className="mono">dragsilk sync</span>: the bug appears here. Bugs are read from the one repository your project profile names for bugs, in its main checkout and every worktree, so the bugs of a sample project disappear when you set up your own.
            </Empty>
          </div>
        )}
        {!empty && entries.length === 0 && (
          <div className="pad">
            <Empty>{tab === 'backlog' ? 'The backlog is empty.' : tab === 'judge' && !search && where === 'any' && !holdsRel ? 'Nothing is left to judge.' : 'No bug matches these filters.'}</Empty>
          </div>
        )}
        {tab === 'backlog' ? (
          <SortableList ids={ids} onMove={backlogMove}>
            {(shown) =>
              shown.map((id) => {
                const e = entries.find((x) => x.id === id);
                return e ? <ListRow key={id} q={route.q} e={e} s={s} current={id === sel} checked={false} tickable={false} onTick={() => undefined} backlog={{ order: shown }} order={(i, n) => void backlogMove(i, n)} /> : null;
              })
            }
          </SortableList>
        ) : (
          entries.map((e) => <ListRow key={e.id} q={route.q} e={e} s={s} current={e.id === sel} checked={ticked.includes(e.id)} tickable onTick={(sh) => tick(e.id, sh)} />)
        )}
        <ArchiveTail kind="bug" parts={[{ n: s.archive?.filter((r) => r.kind === 'bug').length ?? 0, what: 'fixed and will-not-fix bugs' }]} />
      </div>
    </div>
  );

  const judgeBar =
    ro || !selBug || selBug.status !== 'open' ? null : phone ? (
      allJudged ? null : (
        <Dock>
          <PhoneJudge bug={selBug} onSaved={afterSavePhone} lastReason={lastReason} setLastReason={setLastReason} q={route.q} />
        </Dock>
      )
    ) : bulkIds.length > 0 ? (
      <BulkBar ids={bulkIds} bugs={s.bugs.filter((b) => bulkIds.includes(b.id))} clear={() => setTicked([])} />
    ) : (
      <Judge bug={selBug} s={s} onSaved={afterSave} onNext={next} onPrev={prev} lastReason={lastReason} setLastReason={setLastReason} rowCount={ids.length} />
    );
  const bulkOnly = !selBug && bulkIds.length > 0 && !ro ? <BulkBar ids={bulkIds} bugs={s.bugs.filter((b) => bulkIds.includes(b.id))} clear={() => setTicked([])} /> : null;

  if (phone && route.q['comment'] && selBug) return <PhoneComment bug={selBug} />;
  if (phone && route.q['reorder'] && !ro) {
    const sc = route.q['reorder'];
    const words = (x: { kind: 'bug'; bug: BugRow } | { kind: 'item'; item: Item }) => (x.kind === 'bug' ? { title: x.bug.title, meta: `${SEV_WORD[effSev(x.bug)] ?? effSev(x.bug)} bug` } : { title: x.item.title, meta: `Item · ${rel(x.item.release)}` });
    if (sc === 'queue') {
      const rows = s.order.queue_entries.filter((e) => !e.missing).map((e) => {
        const bug = s.bugs.find((x) => x.id === e.id);
        const item = s.items.find((x) => x.id === e.id);
        const w = bug ? words({ kind: 'bug', bug }) : item ? words({ kind: 'item', item }) : { title: e.title || e.id, meta: '' };
        return { id: e.id, ...w };
      });
      return <PhoneReorder rows={rows} name="queue" back={hashOf('bugs')} onMove={(id, order) => edit({ action: 'queue.move', id, before: order[order.indexOf(id) + 1] ?? null })} out={(id) => queueOut(id)} />;
    }
    const rows = s.order.backlog.flatMap((id) => {
      const bug = s.bugs.find((x) => x.id === id);
      const item = s.items.find((x) => x.id === id);
      const w = bug ? words({ kind: 'bug', bug }) : item ? words({ kind: 'item', item }) : null;
      return w ? [{ id, ...w }] : [];
    });
    return <PhoneReorder rows={rows} name="backlog" back={hashOf('bugs')} onMove={(id, order) => backlogMove(id, order)} />;
  }
  const othersN = sum.others.reduce((n, x) => n + x.n, 0);

  return (
    <div className={`xb${route.id ? ' reading' : ''}`}>
      {list}
      <div className="xb-r">
        {route.id && phone && allJudged ? (
          <AllJudged n={ids.length} release={holdsRel} others={othersN} back={() => go('bugs', '', route.q)} />
        ) : route.id ? (
          <Reader id={route.id} s={s} entries={entries} inList={ids.includes(route.id)} judgeBar={ids.includes(route.id) ? judgeBar : null} onBack={() => go('bugs', '', route.q)} counter={counter} />
        ) : (
          <div className="rd">
            <Empty>Pick a bug on the left to read it and judge it. {s.bugs.length > 0 && 'The newest unjudged bug comes first.'}</Empty>
            {s.bugs.length > 0 && ids[0] && (
              <button className="btn" type="button" onClick={() => openId(ids[0]!)}>
                Open the first one
              </button>
            )}
          </div>
        )}
        {!route.id && bulkOnly}
      </div>
    </div>
  );
}

void Glyph;
