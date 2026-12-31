// What the Roadmap and an initiative's steps share: the item row (tick, grip, number, work lines, arrows, Move…), the floating
// selection bar, the order moves (steps and entries), and the keys on a focused row or header.
import { CommentCount } from './r4comments.tsx';
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { useDraggable } from '@dnd-kit/core';
import { stageWord } from '../derive.ts';
import { useModel, useR3, type Model } from '../r3ctx.tsx';
import { St } from '../r3ui.tsx';
import { STATUS_WORD, STATE_WORD, plural, type ItemLine } from '../r3.ts';
import { useRel } from '../relname.ts';
import { useStore } from '../store.tsx';
import { focusEl } from '../util.ts';

/** The row the person came from, so Back puts focus on it again. */
let returnRow = '';
export const rememberReturn = (ctx: string, id: string): void => void (returnRow = `${ctx}|${id}`);
export const takeReturn = (ctx: string): string => {
  const [c, id] = returnRow.split('|');
  if (c !== ctx || !id) return '';
  returnRow = '';
  return id;
};

const stateText = (s: string): string => (s === 'done' ? 'done' : (STATE_WORD[s] ?? s).toLowerCase());

export interface RowProps {
  item: ItemLine;
  ctx: 'rm' | 'steps';
  num?: number;
  active: boolean;
  flash: boolean;
  drag?: boolean;
  ro: boolean;
  total?: number;
  onOrder: (id: string, dir: -1 | 1) => void;
  onMove: (id: string) => void;
  onTakeOut?: (id: string) => void;
}

export function ItemRow({ item: i, ctx, num, active, flash, drag, ro, total, onOrder, onMove, onTakeOut }: RowProps) {
  const relName = useRel();
  const m = useModel();
  const { sel, toggle } = useR3();
  const d = useDraggable({ id: i.id, disabled: !drag || ro });
  const ws = m.worksOf(i.id);
  const wk = ws.filter((w) => w.state !== 'done').concat(ws.filter((w) => w.state === 'done')).slice(0, 2);
  const tab = active ? 0 : -1;
  const ini = m.ini(i.initiative);
  const rel = m.rel(i.release ?? '');
  const where = ctx === 'steps' || i.initiative ? 'in the steps' : `in ${relName(i.release ?? '')}`;
  return (
    <div
      ref={d.setNodeRef}
      {...(drag && !ro ? d.listeners : {})}
      className={`x-row${flash ? ' x-flash' : ''}${active ? ' active' : ''}${d.isDragging ? ' dragging' : ''}`}
      data-row={i.id}
      data-ctx={ctx}
      tabIndex={tab}
      aria-label={`${i.id} ${i.title}, ${STATUS_WORD[i.status] ?? i.status}, ${rel?.kind === 'shelf' ? 'on the shelf' : 'in'} ${relName(i.release ?? '')}${ini ? `, ${ini.title}, step ${m.itemsOf(ini.id).findIndex((x) => x.id === i.id) + 1} of ${total ?? m.itemsOf(ini.id).length}` : ''}`}
    >
      {!ro && <input type="checkbox" className="cb" checked={sel.has(i.id)} onChange={() => toggle(i.id)} aria-label={`Select ${i.id}`} tabIndex={tab} />}
      {drag && !ro && <span className="grip" aria-hidden="true" title="Drag to move" />}
      {num ? <span className="num">{num}.</span> : null}
      <span className="x-id">{i.id}</span>
      <span className="x-t">
        <a href={`#/item/${i.id}`} tabIndex={tab} draggable={false} onClick={() => rememberReturn(ctx, i.id)}>
          {i.title}
        </a>
        {wk.length > 0 && (
          <span className="wk">
            Work: {wk.map((w) => `${w.id} · ${stageWord(w.stage)}, ${stateText(w.state)}`).join(' · ')}
          </span>
        )}
        <CommentCount id={i.id} tabIndex={tab} />
      </span>
      {ctx === 'steps' && (
        <span className="relc">
          <span className="chip rel">{rel?.kind === 'shelf' ? `Shelf: ${relName(i.release ?? '')}` : relName(i.release ?? '')}</span>
        </span>
      )}
      <span className="stc">
        <St k={i.status} />
      </span>
      {!ro && (
        <span className="acts">
          <button type="button" className="btn small quiet ib ord" tabIndex={tab} aria-label={`Move ${i.id} up ${where}`} onClick={() => onOrder(i.id, -1)}>
            &#8593; <span className="sr">Up</span>
          </button>
          <button type="button" className="btn small quiet ib ord" tabIndex={tab} aria-label={`Move ${i.id} down ${where}`} onClick={() => onOrder(i.id, 1)}>
            &#8595; <span className="sr">Down</span>
          </button>
          <button type="button" className="btn small" tabIndex={tab} onClick={() => onMove(i.id)}>
            Move…<span className="sr"> {i.id} to another release</span>
          </button>
          {ctx === 'steps' && onTakeOut && (
            <button type="button" className="btn small quiet" tabIndex={tab} onClick={() => onTakeOut(i.id)}>
              Take out<span className="sr"> {i.id} of this initiative</span>
            </button>
          )}
        </span>
      )}
    </div>
  );
}

/** The selection bar floats over the foot of the page (fixed): ticking a row never moves the rows. */
export function SelBar({ pid }: { pid?: string }) {
  const { sel, clear, open } = useR3();
  const { write, ro } = useStore();
  if (ro || sel.size === 0) return null;
  const ids = [...sel];
  const takeOut = async () => {
    for (const id of ids) {
      const r = await write('setItemInitiative', { id, initiative: null, before: null }, () => ({ lead: `${ids.join(', ')} ${ids.length === 1 ? 'is' : 'are'} in no initiative now.`, text: ' They stay in their releases.', hist: true, flash: ids }));
      if (!r.ok) break;
    }
    clear();
  };
  return (
    <div className="selbar" role="region" aria-label="Ticked items">
      <b>{sel.size} ticked</b>
      <button type="button" className="btn small primary" onClick={() => open({ type: 'move', ids })}>
        Move {sel.size} selected to a release…
      </button>
      <button type="button" className="btn small" onClick={() => open({ type: 'newini', items: ids })}>
        Make an initiative…
      </button>
      <button type="button" className="btn small" onClick={() => open({ type: 'addto', ids })}>
        Add to an initiative…
      </button>
      {pid && (
        <button type="button" className="btn small" onClick={() => void takeOut()}>
          Take out of this initiative
        </button>
      )}
      <button type="button" className="btn small quiet" onClick={clear}>
        Clear selection
      </button>
      <span className="muted" style={{ fontSize: 12 }}>
        {ids.join(', ')}
      </span>
    </div>
  );
}

/* ───────────────────────── the order moves ───────────────────────── */

export function useOrder() {
  const m = useModel();
  const { write, setStatus } = useStore();
  const bad = (text: string, lead = 'Not moved:') => setStatus({ kind: 'bad', lead, text, seq: Date.now() });

  /** Steps: put `id` before (dir -1) or after (dir 1) its neighbour. `within` = the items the neighbour is chosen from (a release's group, or the whole order). */
  const step = async (id: string, dir: -1 | 1, within: ItemLine[] | null, where: string | null): Promise<boolean> => {
    const it = m.item(id);
    if (!it?.initiative) return false;
    const whole = m.itemsOf(it.initiative);
    const pool = within ?? whole;
    const k = pool.findIndex((x) => x.id === id);
    const nb = pool[k + dir];
    const name = m.ini(it.initiative)?.title ?? '';
    if (!nb) {
      bad(`${id} is already the ${dir < 0 ? 'first' : 'last'} step of ${name}${where ? ` in ${where}` : ''}.`);
      return false;
    }
    const wi = whole.findIndex((x) => x.id === nb.id);
    const before = dir < 0 ? nb.id : (whole[wi + 1]?.id ?? null);
    const newIdx = (() => {
      const rest = whole.filter((x) => x.id !== id);
      const at = before ? rest.findIndex((x) => x.id === before) : rest.length;
      return at;
    })();
    const r = await write('initiativeStepMove', { id, before }, () => ({
      lead: `${id} is now step ${newIdx + 1} of ${whole.length}`,
      text: ` in ${name}${where ? `, in ${where} and on the initiative's page` : ', here and in its group on the Roadmap'}.`,
      hist: true,
      flash: [id],
    }));
    if (!r.ok) bad(r.message, '');
    return r.ok;
  };

  /** Entries of a release (a group or a loose item): move `entry` before the entry above it, or after the one below. */
  const entry = async (rid: string, entryId: string, dir: -1 | 1, label: string): Promise<boolean> => {
    const es = m.entriesOf(rid);
    const k = es.findIndex((e) => e.id === entryId);
    if (k < 0) return false;
    const nb = es[k + dir];
    if (!nb) {
      bad(`${label} is already ${dir < 0 ? 'first' : 'last'} in ${rid}.`);
      return false;
    }
    const before = dir < 0 ? nb.id : (es[k + 2]?.id ?? null);
    const r = await write('releaseGroupMove', { release: rid, entry: entryId, before }, () => ({
      lead: `${label} is now ${dir < 0 ? 'before' : 'after'} ${nb.kind === 'group' ? nb.title : nb.id}`,
      text: ` in ${rid}.`,
      hist: true,
      flash: es[k]!.items.map((i) => i.id),
    }));
    if (!r.ok) bad(r.message, '');
    return r.ok;
  };
  return { step, entry, bad };
}

/* ───────────────────────── keys ───────────────────────── */

/**
 * Keys on a focused row or header (inside `[data-nav]` containers): arrows step through rows and headers (also from a button on
 * them), Alt+arrows move, M moves, Space ticks, Enter opens. The row that has focus is the Tab stop of its list.
 */
export function useNavKeys(opts: {
  ro: boolean;
  onAlt: (el: HTMLElement, dir: -1 | 1) => void;
  onM: (el: HTMLElement) => void;
  onSpace: (el: HTMLElement) => void;
  onOpen: (el: HTMLElement) => void;
  steps?: boolean;
}) {
  return (e: KeyboardEvent<HTMLElement>) => {
    const t = e.target as HTMLElement;
    if (t.closest('input:not([type=checkbox]),select,textarea')) return;
    const cur = t.closest<HTMLElement>('[data-row],[data-grp],[data-relh]');
    if (!cur || e.metaKey || e.ctrlKey) return;
    const k = e.key;
    const up = k === 'ArrowUp' || k === 'k';
    const arrow = k === 'ArrowUp' || k === 'ArrowDown';
    if (arrow && e.altKey) {
      e.preventDefault();
      if (!opts.ro) opts.onAlt(cur, up ? -1 : 1);
      return;
    }
    if (arrow || ((k === 'j' || k === 'k') && !e.altKey && t === cur)) {
      e.preventDefault();
      const scope = e.currentTarget;
      const all = [...scope.querySelectorAll<HTMLElement>('[data-row],[data-grp],[data-relh]')].filter((x) => x.offsetParent !== null && (opts.steps ? x.dataset['ctx'] === 'steps' : true));
      const n = all[all.indexOf(cur) + (up ? -1 : 1)];
      if (n) {
        n.dispatchEvent(new CustomEvent('r3-activate'));
        n.focus({ preventScroll: true });
        n.scrollIntoView({ block: 'nearest' });
      }
      return;
    }
    if ((k === 'ArrowRight' || k === 'ArrowLeft') && !e.altKey && cur.dataset['grp']) {
      // a group header is one Tab stop: its buttons are reached with the right arrow
      const bs = [...cur.querySelectorAll<HTMLElement>('button:not([disabled])')];
      const at = t === cur ? -1 : bs.indexOf(t.closest('button') as HTMLElement);
      const n = at + (k === 'ArrowRight' ? 1 : -1);
      e.preventDefault();
      if (n < 0) cur.focus();
      else bs[n]?.focus();
      return;
    }
    if ((k === 'm' || k === 'M') && !e.altKey && !opts.ro) {
      e.preventDefault();
      opts.onM(cur);
      return;
    }
    if (t === cur && cur.dataset['row'] && !opts.ro && k === ' ') {
      e.preventDefault();
      opts.onSpace(cur);
      return;
    }
    if (t === cur && (cur.dataset['row'] || cur.dataset['grp']) && k === 'Enter') {
      e.preventDefault();
      opts.onOpen(cur);
    }
  };
}

/** Roving Tab stop for the rows of a list: the row last focused, else the first one. Returns [activeId, setActive]. */
export function useActiveRow(selector: string): [string, (id: string) => void] {
  const [, force] = useStateTick();
  const active = useRef('');
  const set = (id: string) => {
    if (active.current !== id) {
      active.current = id;
      force();
    }
  };
  useEffect(() => {
    const on = (e: Event) => {
      const r = (e.target as HTMLElement | null)?.closest?.<HTMLElement>(selector);
      if (r?.dataset['row']) set(`${r.dataset['ctx']}:${r.dataset['row']}`);
    };
    document.addEventListener('focusin', on);
    document.addEventListener('r3-activate', on, true);
    return () => {
      document.removeEventListener('focusin', on);
      document.removeEventListener('r3-activate', on, true);
    };
  }, [selector]);
  return [active.current, set];
}

import { useReducer } from 'react';
function useStateTick(): [number, () => void] {
  return useReducer((n: number) => n + 1, 0) as unknown as [number, () => void];
}

export const Lead = ({ children }: { children: ReactNode }) => <p className="lead">{children}</p>;
export { focusEl, plural, type Model };
