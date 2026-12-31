// Round 3 page state that lives above the views: which items are ticked, which dialog is open, and the model of the boards
// (items, initiatives, releases and work looked up by id) every Round 3 view reads.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { WorkRow } from '../../src/lib/types.ts';
import { holdSeverity, orderedReleases, type Entry, type HistoryRow, type IniSummary, type ItemLine, type RelSummary } from './r3.ts';
import { useStore } from './store.tsx';
import { focusEl } from './util.ts';

export type Dialog =
  | { type: 'move'; ids?: string[]; pid?: string; from?: string; back?: HistoryRow }
  | { type: 'release'; mode: 'new' | 'edit'; rid?: string }
  | { type: 'relorder' }
  | { type: 'close'; rid: string }
  | { type: 'reopen'; rid: string; at?: string }
  | { type: 'newini'; items: string[] }
  | { type: 'additem'; pid: string }
  | { type: 'addto'; ids: string[] }
  | { type: 'editini'; pid: string }
  | { type: 'attach'; bid: string }
  | { type: 'jump' };

interface Ctx {
  sel: ReadonlySet<string>;
  toggle: (id: string) => void;
  clear: () => void;
  /** Reorder mode (a narrow screen): the arrows of every row and group show. Each move is saved at once. */
  reorder: boolean;
  setReorder: (on: boolean) => void;
  dialog: Dialog | null;
  open: (d: Dialog) => void;
  /** Close the dialog; focus goes to `row` (a moved row in its new place) when it is on the page, else back to what opened it. */
  close: (row?: string) => void;
}
const C = createContext<Ctx | null>(null);
export const useR3 = (): Ctx => {
  const c = useContext(C);
  if (!c) throw new Error('no round 3 context');
  return c;
};

/** Put focus on a row of the Roadmap or of an initiative's steps once it is on the page (a read may still be arriving). */
export function focusRow(id: string, tries = 30): void {
  const row = document.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`);
  if (row && row.offsetParent !== null) {
    row.dispatchEvent(new CustomEvent('r3-activate'));
    focusEl(row);
  } else if (tries > 0) window.setTimeout(() => focusRow(id, tries - 1), 60);
}

export function R3Provider({ children }: { children: ReactNode }) {
  const [sel, setSel] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [reorder, setReorder] = useState(false);
  useEffect(() => {
    document.body.classList.toggle('reorder', reorder);
    return () => document.body.classList.remove('reorder');
  }, [reorder]);
  const opener = useRef<HTMLElement | null>(null);
  const toggle = useCallback((id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; }), []);
  const clear = useCallback(() => setSel(new Set()), []);
  const open = useCallback((d: Dialog) => {
    const a = document.activeElement as HTMLElement | null;
    opener.current = a && a !== document.body ? a : null;
    setDialog(d);
  }, []);
  const close = useCallback((row?: string) => {
    setDialog(null);
    const back = opener.current;
    window.setTimeout(() => {
      if (row && document.querySelector(`[data-row="${CSS.escape(row)}"]`)) return focusRow(row);
      if (back && document.body.contains(back)) focusEl(back, false);
    }, 30);
    if (row) focusRow(row);
  }, []);
  const v = useMemo(() => ({ sel, toggle, clear, reorder, setReorder, dialog, open, close }), [sel, toggle, clear, reorder, dialog, open, close]);
  return <C.Provider value={v}>{children}</C.Provider>;
}

/* ───────────────────────── the model ───────────────────────── */

export interface Model {
  ready: boolean;
  releases: RelSummary[];
  open: RelSummary[];
  shelves: RelSummary[];
  released: RelSummary[];
  rel: (id: string) => RelSummary | undefined;
  inis: IniSummary[];
  ini: (id: string | null | undefined) => IniSummary | undefined;
  item: (id: string) => ItemLine | undefined;
  allItems: ItemLine[];
  /** An initiative's items in step order (every release). */
  itemsOf: (pid: string) => ItemLine[];
  /** A release's rows in its order: groups opened into their items. */
  itemsIn: (rid: string) => ItemLine[];
  entriesOf: (rid: string) => Entry[];
  worksOf: (itemId: string) => WorkRow[];
  /** The bugs an item covers (state.bugs ids) are not needed: the bug page reads the item's own links. */
  holding: (rid: string) => { id: string; title: string; severity: string }[];
}

export function useModel(): Model {
  const { boards, state } = useStore();
  return useMemo<Model>(() => {
    // an item archived by hand (archived_flag) leaves the Roadmap (it is in the Archive, with Restore); a done item the Archive lists by its own rule stays; a group whose items are all archived goes with them
    const archived = new Set((state?.items ?? []).filter((i) => i.archived_flag === true).map((i) => i.id));
    const roadmap = (boards?.roadmap ?? []).map((r) => ({ ...r, entries: r.entries.map((e) => ({ ...e, items: e.items.filter((i) => !archived.has(i.id)) })).filter((e) => e.items.length) }));
    const releases = boards?.releases.length ? boards.releases : roadmap.map((r) => r.release);
    const o = boards ? orderedReleases(boards) : { open: [], shelves: [], released: [] };
    const byRel = new Map(roadmap.map((r) => [r.release.id, r]));
    const items = new Map<string, ItemLine>();
    for (const r of roadmap) for (const e of r.entries) for (const i of e.items) items.set(i.id, i);
    const inis = boards?.initiatives.initiatives ?? [];
    const iniById = new Map(inis.map((p) => [p.id, p]));
    const works = new Map<string, WorkRow[]>();
    for (const w of state?.work ?? []) if (w.item) (works.get(w.item) ?? works.set(w.item, []).get(w.item)!).push(w);
    const byItem = new Map<string, ItemLine[]>();
    return {
      ready: !!boards,
      releases,
      open: o.open,
      shelves: o.shelves,
      released: o.released,
      rel: (id) => releases.find((r) => r.id === id),
      inis,
      ini: (id) => (id ? iniById.get(id) : undefined),
      item: (id) => items.get(id),
      allItems: [...items.values()],
      itemsOf: (pid) => {
        let l = byItem.get(pid);
        if (!l) byItem.set(pid, (l = [...items.values()].filter((i) => i.initiative === pid).sort((a, b) => (a.step ?? 0) - (b.step ?? 0))));
        return l;
      },
      itemsIn: (rid) => (byRel.get(rid)?.entries ?? []).flatMap((e) => e.items),
      entriesOf: (rid) => byRel.get(rid)?.entries ?? [],
      worksOf: (id) => works.get(id) ?? [],
      holding: (rid) => (state?.bugs ?? []).filter((b) => b.status === 'open' && b.holds_releases?.includes(rid)).map((b) => ({ id: b.id, title: b.title, severity: holdSeverity(state, b, rid) })),
    };
  }, [boards, state]);
}
