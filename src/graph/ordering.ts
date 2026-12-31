// Orders are numbers: `position` on the QUEUED and IN_RELEASE edges, `myOrder` on the node. A move is one number
// between its new neighbours; only when no room is left (or a neighbour has no number yet) the whole list is numbered 1..n.
import { notFound } from './errors.ts';

export interface Entry {
  id: string;
  pos: number;
}

export interface MovePlan {
  /** The numbers to write (one entry, or the whole list when it had to be renumbered). */
  sets: Entry[];
  /** True when the whole list was renumbered. */
  renumbered: boolean;
  /** The ids in their new order. */
  ids: string[];
  /** 1-based place of the moved id in the new order. */
  place: number;
}

const MIN_GAP = 1e-6;

/** The id after `id` in the list, or null (last, or absent). */
export const nextOf = (ids: string[], id: string): string | null => {
  const i = ids.indexOf(id);
  return i < 0 ? null : (ids[i + 1] ?? null);
};

export const placeOf = (ids: string[], id: string): number | null => {
  const i = ids.indexOf(id);
  return i < 0 ? null : i + 1;
};

/**
 * Move `id` to just before `before` (the end when null) in a list sorted by number. A `before` that is not in the list
 * is a refusal, unless `loose` (undo: the entry that followed it may be gone, then the end is used).
 */
export function planMove(list: Entry[], id: string, before: string | null, where: string, loose = false): MovePlan {
  const rest = list.filter((e) => e.id !== id);
  let at = before === null ? -1 : rest.findIndex((e) => e.id === before);
  if (before !== null && at < 0 && !loose) return notFound(`"${before}" is not in the list (${where})`);
  if (before === null || at < 0) at = rest.length;
  const order = [...rest.slice(0, at).map((e) => e.id), id, ...rest.slice(at).map((e) => e.id)];
  const prev = rest[at - 1];
  const next = rest[at];
  let pos: number | null = null;
  if (!prev && !next) pos = 1;
  else if (!next && prev) pos = prev.pos + 1;
  else if (!prev && next) pos = next.pos - 1;
  else if (prev && next && next.pos - prev.pos > MIN_GAP) pos = (prev.pos + next.pos) / 2;
  if (pos !== null) return { sets: [{ id, pos }], renumbered: false, ids: order, place: at + 1 };
  return { sets: order.map((x, i) => ({ id: x, pos: i + 1 })), renumbered: true, ids: order, place: at + 1 };
}
