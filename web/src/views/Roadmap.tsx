import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { ItemRow as Item, Release, StateResponse } from '../../../src/lib/types.ts';
import { checkCounts, firstActiveRelease, isPending, wayOf, type Way } from '../derive.ts';
import { SortableList, useRowDrag } from '../dnd.tsx';
import { useQueueOut } from '../actions.ts';
import { useUndo } from '../Shell.tsx';
import { usePhone } from '../phone.tsx';
import { focusEl, isShown, scrollWithin } from '../util.ts';
import { hashOf, stableHash, useRoute, withQuery } from '../hash.ts';
import { PhoneReorder } from './PhoneReorder.tsx';
import { ArchiveTail } from './Archive.tsx';
import { useStore } from '../store.tsx';
import { AskLine, Empty, Kbd, PendingChip, StatusChip, TW, plural, workStatus, type GlyphKind } from '../ui.tsx';
import { backlogOf, isBacklog, releaseLabel, releaseName, releaseProject } from '../relname.ts';
import { SummaryField } from '../r5summary.tsx';
import { summaryRefusal } from '../r5text.ts';

const ITEM_WORD: Record<string, string> = { planned: 'Planned', 'in-progress': 'In progress', done: 'Done', dropped: 'Dropped' };

/** Where in a release list an item must be put so that it takes `order` among the members of its group. */
function beforeFor(releaseList: string[], order: string[], id: string): string | null {
  const i = order.indexOf(id);
  const next = order[i + 1];
  if (next) return next;
  const prev = order[i - 1];
  if (!prev) return null;
  const rest = releaseList.filter((x) => x !== id);
  return rest[rest.indexOf(prev) + 1] ?? null;
}

export function AddItemForm({ releases, release: preset, onDone, label }: { releases: Release[]; release: string; groups?: string[]; onDone?: (id: string) => void; label?: string }) {
  const { edit, busy } = useStore();
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [serr, setSerr] = useState('');
  const [release, setRelease] = useState(preset);
  const uid = useId();
  useEffect(() => setRelease(preset), [preset]);
  const missing = !title.trim() ? 'Write a title first.' : !summary.trim() ? 'Write a summary first.' : '';
  const submit = async () => {
    if (missing) return;
    const sp = summaryRefusal(summary, title.trim());
    if (sp) {
      setSerr(sp);
      document.getElementById(`${uid}s`)?.focus();
      return;
    }
    const r = await edit({ action: 'item.add', title: title.trim(), release, group: '', body: '', summary: summary.trim() });
    if (r) {
      setTitle('');
      setSummary('');
      setSerr('');
      onDone?.(r.created ?? '');
    }
  };
  return (
    <form
      className="addform"
      aria-label={label ?? `Add an item to ${release}`}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="fld">
        <label className="lab" htmlFor={`${uid}t`}>
          Title
        </label>
        <input id={`${uid}t`} className="field" placeholder={`Add an item to ${release}: what should be built`} value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <SummaryField id={`${uid}s`} value={summary} onChange={(v) => { setSummary(v); setSerr(''); }} error={serr} />
      <div className="fld addform-r">
        <label className="lab" htmlFor={`${uid}r`}>
          Release
        </label>
        <select id={`${uid}r`} className="field" value={release} onChange={(e) => setRelease(e.target.value)}>
          {releases.map((r) => (
            <option key={r.id} value={r.id}>
              {releaseLabel(r.id)}
            </option>
          ))}
        </select>
      </div>
      <div className="addform-b">
        <button className="btn primary small" type="submit" disabled={!!missing || busy > 0} aria-describedby={missing ? `${uid}w` : undefined}>
          Add
        </button>
        {missing ? (
          <span className="why" id={`${uid}w`}>
            {missing}
          </span>
        ) : null}
      </div>
    </form>
  );
}

interface RowProps {
  item: Item;
  s: StateResponse;
  group: string[];
  releaseList: string[];
  menuOpen: boolean;
  setMenu: (id: string | null) => void;
  highlight: boolean;
  active: boolean;
  setActive: (id: string) => void;
  show: (id: string) => void;
}

function ItemRow({ item, s, group, releaseList, menuOpen, setMenu, highlight, active, setActive, show }: RowProps) {
  const { edit, ro, busy } = useStore();
  const phone = usePhone();
  const out = useQueueOut();
  const tab = active ? 0 : -1;
  const drag = useRowDrag(item.id, item.title, tab);
  const [target, setTarget] = useState(item.release);
  const idx = group.indexOf(item.id);
  const mine = isPending(s, item.id);
  const queued = s.order.queue.includes(item.id);
  const waitsOn = item.decisions.filter((d) => s.decisions.find((x) => x.id === d)?.status === 'open');
  const atts = item.evidence_count ?? 0;
  const first = item.body.split('\n')[0] ?? '';
  const open = () => {
    rememberReturn(item.id);
    location.hash = stableHash(item.id);
  };

  const place = async (order: string[]) => {
    const r = await edit({ action: 'roadmap.move', id: item.id, release: item.release, before: beforeFor(releaseList, order, item.id) });
    // focus follows the moved row, unless the person has already gone on into its Move panel or elsewhere
    if (r)
      window.setTimeout(() => {
        const a = document.activeElement;
        if (!a || a === document.body || a.closest(`#item-${item.id}`)) focusEl(document.getElementById(`item-${item.id}`));
      }, 60);
  };
  useEffect(() => {
    if (menuOpen) window.setTimeout(() => focusEl(document.querySelector<HTMLElement>(`#menu-${item.id} button:not([disabled])`), true), 20);
  }, [menuOpen, item.id]);
  const up = () => idx > 0 && place(swap(group, idx, idx - 1));
  const down = () => idx < group.length - 1 && place(swap(group, idx, idx + 1));
  const top = () => idx > 0 && place([item.id, ...group.filter((x) => x !== item.id)]);
  const end = () => idx < group.length - 1 && place([...group.filter((x) => x !== item.id), item.id]);
  const toRelease = async () => {
    if (target === item.release) return;
    if (await edit({ action: 'roadmap.move', id: item.id, release: target, before: null })) {
      setMenu(null);
      show(item.id);
    }
  };
  const key = (e: KeyboardEvent<HTMLLIElement>) => {
    if (ro && (e.altKey || e.key === 'm' || e.key === 'M')) return;
    if ((e.target as HTMLElement).closest('input,select,textarea')) return;
    if (ro && !(e.key === 'ArrowUp' || e.key === 'ArrowDown')) return;
    if (e.altKey && e.key === 'ArrowUp') {
      e.preventDefault();
      void up();
    } else if (e.altKey && e.key === 'ArrowDown') {
      e.preventDefault();
      void down();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const all = [...(e.currentTarget.closest('.rm-body')?.querySelectorAll<HTMLElement>('li.it') ?? [])];
      const at = all.indexOf(e.currentTarget);
      const n = all[at + (e.key === 'ArrowUp' ? -1 : 1)];
      if (n) {
        setActive(n.id.replace(/^item-/, ''));
        focusEl(n);
      }
    } else if (e.key === 'm' || e.key === 'M') {
      setMenu(menuOpen ? null : item.id);
    } else if (e.key === 'Enter' && e.target === e.currentTarget) {
      e.preventDefault();
      open();
    }
  };
  const glyph: GlyphKind = item.status === 'done' ? 'done' : item.status === 'in-progress' ? 'in-progress' : item.status === 'dropped' ? 'dropped' : 'planned';
  return (
    <>
      <li
        ref={drag.setNodeRef}
        style={drag.style}
        id={`item-${item.id}`}
        className={`it ${item.status}${menuOpen ? ' open' : ''}${highlight ? ' flash' : ''}`}
        tabIndex={tab}
        onFocus={() => setActive(item.id)}
        onKeyDown={key}
        aria-label={`${item.id} ${item.title}, ${ITEM_WORD[item.status]}`}
      >
        {drag.grip}
        <StatusChip k={glyph} label={ITEM_WORD[item.status]} />
        <div className="it-t">
          <a className="t" href={stableHash(item.id)} tabIndex={tab} onClick={() => rememberReturn(item.id)}>
            {item.title}
          </a>
          {(waitsOn.length > 0 || atts > 0 || first) && (
            <span className="b">
              {waitsOn.map((d) => (
                <span key={d} className="chip">
                  <StatusChip k="waiting" label={`${d} waits on you`} />
                </span>
              ))}
              {atts > 0 && <span className="chip">{plural(atts, 'attachment')}</span>}
              {first}
            </span>
          )}
          {phone && (
            <span className="itmeta">
              <StatusChip k={glyph} label={ITEM_WORD[item.status]} />
              <span className="idchip mono nobreak">{item.id}</span>
              <span className="muted nobreak">{item.release}</span>
            </span>
          )}
          {(mine || queued) && (
            <div className="chips">
              {mine && <PendingChip />}
              {queued && <span className="chip on">in the queue</span>}
            </div>
          )}
        </div>
        {ro ? (
          <span className="mono muted">{item.id}</span>
        ) : (
          <div className="it-a">
            <button className="btn quiet ib small" type="button" tabIndex={tab} disabled={idx <= 0 || busy > 0} aria-label={`Move up: ${item.title}`} title="Move up" onClick={() => void up()}>
              &#8593;
            </button>
            <button className="btn quiet ib small hide-n" type="button" tabIndex={tab} disabled={idx >= group.length - 1 || busy > 0} aria-label={`Move down: ${item.title}`} title="Move down" onClick={() => void down()}>
              &#8595;
            </button>
            <button
              className="btn quiet small"
              type="button"
              tabIndex={tab}
              disabled={busy > 0}
              aria-label={`${queued ? 'Out of' : 'Into'} the queue: ${item.title}`}
              onClick={() => void (queued ? out(item.id) : edit({ action: 'queue.add', id: item.id, position: 'bottom' }))}
            >
              {queued ? 'Out of the queue' : 'Into the queue'}
            </button>
            <button className="btn quiet small" type="button" tabIndex={tab} aria-expanded={menuOpen} onClick={() => setMenu(menuOpen ? null : item.id)}>
              {menuOpen ? 'Close' : 'Move…'}
              <span className="sr">: {item.title}</span>
            </button>
          </div>
        )}
      </li>
      {menuOpen && !ro && (
        <li
          className="it-menu"
          id={`menu-${item.id}`}
          role="group"
          aria-label={`Move ${item.title}`}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              setMenu(null);
              focusEl(document.getElementById(`item-${item.id}`));
            }
          }}
        >
          <button className="btn small" type="button" disabled={idx <= 0 || busy > 0} onClick={() => void top()}>
            To top of group
          </button>
          <button className="btn small" type="button" disabled={idx >= group.length - 1 || busy > 0} onClick={() => void end()}>
            To end of group
          </button>
          <label htmlFor={`mv-${item.id}`}>To release</label>
          <select id={`mv-${item.id}`} className="field" value={target} onChange={(e) => setTarget(e.target.value)}>
            {s.releases.map((r) => (
              <option key={r.id} value={r.id}>
                {releaseLabel(r.id)}
              </option>
            ))}
          </select>
          <button className="btn small primary" type="button" disabled={target === item.release || busy > 0} onClick={() => void toRelease()}>
            Move
          </button>
          <button className="btn small" type="button" disabled={busy > 0} onClick={() => void edit({ action: 'archive', id: item.id }).then((r) => r && setMenu(null))}>
            Archive this item
          </button>
          {item.status !== 'dropped' && (
            <button className="btn small quiet" type="button" disabled={busy > 0} onClick={() => void edit({ action: 'item.edit', id: item.id, status: 'dropped' }).then((r) => r && setMenu(null))}>
              Drop the item
            </button>
          )}
          <button className="btn small quiet" type="button" onClick={() => setMenu(null)}>
            Cancel
          </button>
        </li>
      )}
    </>
  );
}

/** The row the person came from, so Back puts focus on it again. */
let returnTo = '';
const rememberReturn = (id: string): void => void (returnTo = id);

function swap<T>(a: T[], i: number, j: number): T[] {
  const b = [...a];
  [b[i], b[j]] = [b[j]!, b[i]!];
  return b;
}

/**
 * One status line for a work row of the release box. The rule, in the order it is applied:
 *   1. Waiting on you wins (it is the only thing you can act on);
 *   2. then failed checks ("2 failed"), because a failure holds the release whatever the work is doing now;
 *   3. then checks that have not run ("1 not run");
 *   4. otherwise the work's own state (Running, Blocked, ...).
 * The winner is the one chip. Everything else is the detail under the title, which starts with "Also" so the two never read as equals.
 */
export function workLine(w: { state: string; waiting_note?: string }, st: { k: GlyphKind; label: string }, c: { notRun: number; fail: number; pass: number }): { k: GlyphKind; head: string; detail: string } {
  const note = w.waiting_note ? `: ${w.waiting_note.replace(/[.\s]+$/, '')}` : '';
  const checks = c.notRun + c.fail + c.pass === 0 ? 'No checks recorded.' : `${c.notRun} not run, ${c.fail} failed, ${c.pass} passed.`;
  if (w.state === 'waiting' && st.label === 'Waiting on you') return { k: st.k, head: st.label, detail: `${checks}${note ? ` The work${note}.` : ''}` };
  if (c.fail > 0) return { k: 'fail', head: `${c.fail} failed`, detail: `Also ${st.label.toLowerCase()}${note}. ${checks}` };
  if (c.notRun > 0) return { k: 'not-run', head: `${c.notRun} not run`, detail: `Also ${st.label.toLowerCase()}${note}. ${checks}` };
  return { k: st.k, head: st.label, detail: `${note ? note.slice(2) + '. ' : ''}${checks}` };
}

export function WayBlock({ way, s }: { way: Way; s: StateResponse }) {
  const { release } = way;
  const unfinished = way.work;
  const nr = unfinished.reduce((n, w) => n + checkCounts(w).notRun, 0);
  const failed = unfinished.reduce((n, w) => n + checkCounts(w).fail, 0);
  const waits = (way.unknown.length ? 1 : 0) + (way.decisions.length ? 1 : 0) + unfinished.filter((w) => w.state === 'waiting' && w.waiting_on === 'owner').length;
  const inWay = way.unknown.length + way.blockers.length + way.decisions.length + unfinished.length;
  const shown = unfinished.slice(0, 6);
  const clear: string[] = [];
  if (!way.blockers.length) clear.push('no open blocker bug');
  if (!way.unknown.length) clear.push('no bug at severity unknown');
  if (!way.decisions.length) clear.push(`no open question for ${release}`);
  if (!unfinished.length) clear.push('no unfinished work');
  return (
    <section className="way" aria-labelledby="way-h">
      <div className="way-h">
        <h2 className="h2" id="way-h">
          In the way of {releaseLabel(release)}
        </h2>
        <p className="verdict">
          {inWay === 0 ? (
            <>
              <b>Nothing is in the way.</b> No open blocker or unknown bugs, no open decisions, no unfinished work.
            </>
          ) : (
            <>
              <b>Not ready to release.</b>{' '}
              {waits > 0 && <>{plural(waits, 'thing')} {waits === 1 ? 'waits' : 'wait'} on you. </>}
              {nr > 0 && <>{plural(nr, 'check')} {nr === 1 ? 'has' : 'have'} not run. </>}
              {failed > 0 && <>{plural(failed, 'check')} failed. </>}
              {!way.tracked && <>Bugs are not counted: no checkout is set for {release}.</>}
            </>
          )}
        </p>
      </div>
      <ul>
        {way.unknown.length > 0 && (
          <li>
            <span>
              <StatusChip k="waiting" label="Waiting on you" />
            </span>
            <div>
              <b>{plural(way.unknown.length, 'bug')} at severity unknown</b>
              <span className="sub">They hold the release bar until you set a severity. Only you set severity.</span>
            </div>
            <span className="act">
              <a className="btn primary" href={hashOf('bugs', '', { tab: 'judge', holds: release })}>
                Judge the {way.unknown.length} {way.unknown.length === 1 ? 'bug' : 'bugs'}<span className="only-ph"> that hold {release}</span>
              </a>
            </span>
          </li>
        )}
        {way.blockers.length > 0 && (
          <li>
            <span>
              <StatusChip k="blocked" label="Blocked" />
            </span>
            <div>
              <b>{plural(way.blockers.length, 'open blocker bug')}</b>
              <span className="sub">A blocker holds the release until it is fixed.</span>
            </div>
            <span className="act">
              <a className="btn" href={hashOf('bugs', '', { tab: 'all', holds: release })}>
                See the {way.blockers.length === 1 ? 'bug' : 'bugs'}
              </a>
            </span>
          </li>
        )}
        {way.decisions.length > 0 && (
          <li>
            <span>
              <StatusChip k="waiting" label="Waiting on you" />
            </span>
            <div>
              <b>{plural(way.decisions.length, 'open decision')} for {release}</b>
              <span className="sub">{way.decisions.map((d) => `${d.id} ${d.title}`).join('; ')}</span>
            </div>
            <span className="act">
              <a className="btn" href={hashOf('decisions', way.decisions[0]!.id)}>
                Answer
              </a>
            </span>
          </li>
        )}
        {shown.map((w) => {
          const st = workStatus(w);
          const c = checkCounts(w);
          const line = workLine(w, st, c);
          return (
            <li key={w.id}>
              <span>
                <StatusChip k={line.k} label={line.head} />
              </span>
              <div>
                <b>{w.title}</b>
                <span className="sub">{line.detail}</span>
              </div>
              <span className="act">
                <a className="btn" href={hashOf('work', w.id)} aria-label={`See the work: ${w.title}`}>
                  See the work
                </a>
              </span>
            </li>
          );
        })}
        {unfinished.length > shown.length && (
          <li>
            <span />
            <div>
              <span className="sub">and {unfinished.length - shown.length} more unfinished work items of {release}</span>
            </div>
            <span className="act">
              <a className="btn" href={hashOf('work', '', { release })}>
                See them all
              </a>
            </span>
          </li>
        )}
        {clear.length > 0 && (
          <li className="clear">
            <span />
            <span>Nothing else: {clear.join(', ')}.</span>
            <span />
          </li>
        )}
      </ul>
    </section>
  );
}

export function Roadmap() {
  const { state: s, ro, busy, edit } = useStore();
  const phone = usePhone();
  const route = useRoute();
  const [open, setOpen] = useState<Record<string, boolean>>(() => Object.fromEntries((s?.releases ?? []).map((r) => [r.id, r.status === 'in-progress'])));
  const [menu, setMenu] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  // rows the person was sent to (a restored item): their group stays unfolded after the flash is over
  const [pinned, setPinned] = useState<string[]>([]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [activeRow, setActiveRow] = useState<string | null>(null);
  const [railRel, setRailRel] = useState<string | null>(null);
  const doneWanted = useRef('');
  const { undoLast, undoable } = useUndo();
  const first = s ? firstActiveRelease(s.releases) : undefined;


  // #/roadmap?item=I-012 opens the release of that item and scrolls to it.
  const wanted = route.q['item'] ?? (returnTo && !route.id ? returnTo : '');
  const nonce = route.q['n'] ?? '';
  useEffect(() => {
    if (!s || !wanted || !open) return;
    const it = s.items.find((i) => i.id === wanted);
    if (!it || it.archived) return;
    // Once per request and per release the row is in (a read that arrives late may still say the old release): open it, land on it.
    const key = `${wanted}|${nonce}|${it.release}`;
    if (doneWanted.current === key) return;
    doneWanted.current = key;
    if (!open[it.release]) setOpen({ ...open, [it.release]: true });
    if (returnTo === wanted) returnTo = '';
    setFlash(wanted);
    setPinned((p) => (p.includes(wanted) ? p : [...p, wanted]));
    // The row may sit in a closed release or group that is still opening: try until it is on screen.
    let tries = 0;
    const land = () => {
      const row = document.getElementById(`item-${wanted}`);
      if (row && isShown(row)) {
        focusEl(row);
        setActiveRow(wanted);
      } else if (tries++ < 25) window.setTimeout(land, 60);
    };
    window.setTimeout(land, 60);
    window.setTimeout(() => setFlash(null), 3000);
  }, [wanted, s, open]);

  // The rail marks the release that is in view (the first one on screen), or none.
  useEffect(() => {
    const main = document.querySelector<HTMLElement>('.main');
    if (!main) return;
    const on = () => {
      const top = main.getBoundingClientRect().top + 40;
      const bottom = main.getBoundingClientRect().bottom;
      const rels = [...document.querySelectorAll<HTMLElement>('details.rel')];
      const hit = rels.find((r) => r.getBoundingClientRect().bottom > top && r.getBoundingClientRect().top < bottom);
      setRailRel(hit ? hit.id.replace(/^r-/, '') : null);
    };
    on();
    main.addEventListener('scroll', on, { passive: true });
    window.addEventListener('resize', on);
    return () => {
      main.removeEventListener('scroll', on);
      window.removeEventListener('resize', on);
    };
  }, [open, s?.items.length]);

  // Exactly one row must be a Tab stop, and it must be on screen: the first visible row, unless the active one still is.
  useEffect(() => {
    const rows = [...document.querySelectorAll<HTMLElement>('li.it')];
    const visible = rows.filter((r) => isShown(r));
    const cur = activeRow ? document.getElementById(`item-${activeRow}`) : null;
    if (cur && isShown(cur)) return;
    const first = visible[0];
    if (first) setActiveRow(first.id.replace(/^item-/, ''));
  });

  const itemsById = useMemo(() => new Map(s?.items.map((i) => [i.id, i]) ?? []), [s?.items]);
  if (!s) return null;
  const rscope = route.q['reorder'];
  if (phone && rscope && !ro) {
    const [rel = '', grp = ''] = rscope.split('|');
    const relIds = (s.order.roadmap[rel] ?? []).filter((id) => !itemsById.get(id)?.archived);
    const rows = relIds.map((id) => itemsById.get(id)).filter((i): i is Item => !!i && i.group === grp).map((i) => ({ id: i.id, title: i.title, meta: `${i.id} · ${i.release} · ${ITEM_WORD[i.status]}` }));
    return (
      <PhoneReorder
        rows={rows}
        name="group"
        back={hashOf('roadmap')}
        onMove={(id, order) => edit({ action: 'roadmap.move', id, release: rel, before: beforeFor(relIds, order, id) })}
        elsewhere={{ heading: 'Another release', options: s.releases.filter((r) => r.id !== rel && r.status !== 'released').map((r) => ({ key: r.id, label: isBacklog(r.id) ? 'Backlog' : `Release ${releaseName(r.id)}` })), go: (id, key) => edit({ action: 'roadmap.move', id, release: key, before: null }) }}
      />
    );
  }
  const way = first ? wayOf(s, first.id) : null;
  const groupsOf = (rel: string): string[] => [...new Set((s.order.roadmap[rel] ?? []).map((id) => itemsById.get(id)?.group ?? '').filter(Boolean))];
  const firstRowId = '';
  const count = (rel: string) => (s.order.roadmap[rel] ?? []).filter((id) => !itemsById.get(id)?.archived).length;
  // released releases and finished items live in the Archive; the Roadmap says how many
  const live = s.releases.filter((r) => r.status !== 'released');
  const archivedItems = s.items.filter((i) => i.archived).length;
  const releasedN = s.releases.filter((r) => r.status === 'released').length;

  // Show a new item, but only if the person has not gone to another view while the save was running.
  const showItem = (id: string) => {
    if (id && (window.location.hash === '' || window.location.hash.startsWith('#/roadmap'))) window.location.hash = hashOf('roadmap', '', { item: id, n: String(Date.now()) });
  };
  const jump = (id: string) => {
    setOpen({ ...open, [id]: true });
    window.setTimeout(() => scrollWithin(document.getElementById(`r-${id}`), 'start'), 30);
  };

  return (
    <div className="rm">
      <div className="rm-head">
        <h1 className="h1 ls-h">Roadmap</h1>
        {!ro && <span className="muted rm-hint">Order is yours. Drag a row, or use the arrows and Move.</span>}
        {!ro && (
          <button className="btn" type="button" disabled={undoable.length === 0 || busy > 0} onClick={() => void undoLast()}>
            Undo last
          </button>
        )}
        {!ro && (
          <button
            className="btn primary"
            type="button"
            aria-expanded={adding !== null}
            onClick={() => {
              setAdding(adding === null ? (first?.id ?? s.releases[0]?.id ?? '') : null);
              window.setTimeout(() => focusEl(bodyRef.current?.querySelector<HTMLInputElement>('.addrow-top input') ?? null, false), 30);
            }}
          >
            Add an item
          </button>
        )}
      </div>
      <div className="rm-body" ref={bodyRef}>
        {adding !== null && !ro && (
          <div className="box addrow-top">
            <AddItemForm
              releases={live}
              release={adding}
              groups={groupsOf(adding)}
              onDone={(id) => {
                setAdding(null);
                showItem(id);
              }}
            />
          </div>
        )}
        {ro && <AskLine id="the item id, for example I-012" />}
        {way && <WayBlock way={way} s={s} />}
        {live.map((r) => {
          const ids = (s.order.roadmap[r.id] ?? []).filter((id) => !itemsById.get(id)?.archived);
          const allIts = (s.order.roadmap[r.id] ?? []).map((id) => itemsById.get(id)).filter((x): x is Item => !!x);
          const its = ids.map((id) => itemsById.get(id)).filter((x): x is Item => !!x);
          const done = allIts.filter((i) => i.status === 'done').length;
          const tot = new Map<string, { n: number; done: number }>();
          for (const it of allIts) {
            const t = tot.get(it.group) ?? { n: 0, done: 0 };
            t.n++;
            if (it.status === 'done') t.done++;
            tot.set(it.group, t);
          }
          const groups: { name: string; ids: string[] }[] = [];
          for (const it of its) {
            let g = groups.find((x) => x.name === it.group);
            if (!g) groups.push((g = { name: it.group, ids: [] }));
            g.ids.push(it.id);
          }
          const isOpen = open[r.id] ?? false;
          const st: { k: GlyphKind; w: string } = r.status === 'released' ? { k: 'done', w: 'Released' } : r.status === 'in-progress' ? { k: 'in-progress', w: 'In progress' } : { k: 'planned', w: 'Planned' };
          return (
            <details key={r.id} className={`rel${r.id === first?.id ? ' rel-cur' : ''}`} id={`r-${r.id}`} open={isOpen} onToggle={(e) => {
                const now = e.currentTarget.open;
                if (now === isOpen) return; // a late toggle event for a state we already left must not undo a state set by the page
                setOpen((o) => ({ ...o, [r.id]: now }));
              }}>
              <summary>
                <TW />
                <span className="rid">{isBacklog(r.id) ? 'Backlog' : releaseName(r.id)}</span>
                <span className="rt">{r.title}{r.note && !isBacklog(r.id) ? ` · ${r.note}` : ''}</span>
                {!isBacklog(r.id) && <StatusChip k={st.k} label={st.w} />}
                <span className="cnt">{allIts.length ? (isBacklog(r.id) ? plural(its.length, 'item') : `${done} of ${allIts.length} done`) : 'no items'}</span>
              </summary>
              {groups.length === 0 && <Empty>Nothing here yet.</Empty>}
              {groups.map((g) => {
                const gdone = tot.get(g.name)?.done ?? 0;
                const gall = tot.get(g.name)?.n ?? g.ids.length;
                return (
                  <details key={g.name} className="grp" open={g.ids.some((id) => itemsById.get(id)?.status !== 'done') || g.ids.includes(menu ?? '') || g.ids.includes(flash ?? '') || g.ids.some((id) => pinned.includes(id))}>
                    <summary>
                      <TW />
                      {g.name || 'Not grouped yet'}
                      <span className="cnt">
                        {gdone} of {gall} done
                      </span>
                      {phone && !ro && g.ids.length > 1 && (
                        <a className="btn quiet rord" href={withQuery(route, { reorder: `${r.id}|${g.name}` })} onClick={(e) => e.stopPropagation()}>
                          Reorder<span className="sr"> {g.name || 'this group'}</span>
                        </a>
                      )}
                    </summary>
                    <ul>
                      <SortableList
                        ids={g.ids}
                        onMove={(id, order) => {
                          const it = itemsById.get(id)!;
                          return edit({ action: 'roadmap.move', id, release: it.release, before: beforeFor(ids, order, id) });
                        }}
                      >
                        {(shown) =>
                          shown.map((id) => {
                            const it = itemsById.get(id);
                            return it ? <ItemRow key={id} item={it} s={s} group={shown} releaseList={ids} menuOpen={menu === id} setMenu={setMenu} highlight={flash === id} active={(activeRow ?? firstRowId) === id} setActive={setActiveRow} show={showItem} /> : null;
                          })
                        }
                      </SortableList>
                    </ul>
                  </details>
                );
              })}
              {!ro && isOpen && (
                <AddItemForm releases={live} release={r.id} groups={groupsOf(r.id)} label={`Add an item to ${r.id}`} onDone={showItem} />
              )}
            </details>
          );
        })}
        <ArchiveTail kind="dec-item-work" parts={[{ n: archivedItems, what: archivedItems === 1 ? 'done item' : 'done items' }, { n: releasedN, what: releasedN === 1 ? 'released release' : 'released releases' }]} />
        {busy > 0 && <span className="sr" role="status">Saving</span>}
      </div>
      <aside className="rm-rail" aria-label="Releases">
        <h2 className="ph">Jump to a release</h2>
        <ul>
          {live.map((r) => (
            <li key={r.id}>
              <a
                href={`#r-${r.id}`}
                aria-current={r.id === railRel ? 'location' : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  jump(r.id);
                }}
              >
                <span>{isBacklog(r.id) ? 'Backlog' : releaseName(r.id)}</span>
                <span className="muted">{count(r.id) || ''}</span>
              </a>
            </li>
          ))}
        </ul>
        <div className="keys">
          <span className="ph">Keys</span>
          <span>
            <Kbd k="↓" /> or <Kbd k="J" /> from the top of the page: go into the list
          </span>
          <span>
            <Kbd k="↑" /> <Kbd k="↓" /> move between rows
          </span>
          <span>
            <Kbd k="Enter" /> opens the row, <Kbd k="Esc" /> comes back to it
          </span>
          <span>
            <Kbd k="Alt" />+<Kbd k="↑" />/<Kbd k="↓" /> move the row
          </span>
          <span>
            <Kbd k="M" /> move to another release
          </span>
          <span>
            <Kbd k="Z" /> undo your last change
          </span>
        </div>
      </aside>
    </div>
  );

}
