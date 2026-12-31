import { useCallback } from 'react';
import { canUndo } from './derive.ts';
import { hhmm, plural, type HistoryRow } from './r3.ts';
import { useStore } from './store.tsx';
import { keepFocus } from './util.ts';

/** What an undo says it did, from the row it undid: "5 items are back in 0.9.0." */
export function undoneWords(row: HistoryRow | undefined, message: string | null): string {
  let words = 'The change is taken back.';
  if (row?.moves.length) {
    const by = new Map<string, number>();
    for (const m of row.moves) by.set(m.fromRelease ?? 'no release', (by.get(m.fromRelease ?? '') ?? 0) + 1);
    const parts = [...by].map(([r, n]) => `${n === 1 ? (row.moves.length === 1 ? row.moves[0]!.item : '1 item') : `${n} items`} ${n === 1 && row.moves.length === 1 ? 'is' : n === 1 ? 'is' : 'are'} back in ${r}`);
    words = `${parts.join(' and ')}.`;
  } else if (row?.action === 'release.add') words = 'The release is gone.';
  else if (row?.action === 'release.close') words = 'The release is open again and its items are as they were.';
  else if (row?.action === 'release.edit') words = 'The release is as it was.';
  else if (row?.action === 'release.order') words = 'The release order is as it was.';
  else if (row?.action === 'initiative.new') words = 'The initiative is gone and its items are back where they were.';
  else if (row?.action === 'initiative.edit') words = 'The name, goal and status are as they were.';
  else if (row?.action === 'item.initiative') words = 'The items are back in their old initiatives.';
  else if (row?.action === 'initiative.step' || row?.action === 'release.group') words = 'The order is as it was.';
  return `${words}${message ? ` ${message.charAt(0).toUpperCase()}${message.slice(1)}${/[.!?]$/.test(message) ? '' : '.'}` : ''}`;
}

/** Undo for the band, Z and History. Z and the band reach only the changes made in this tab; History reaches every one the agent has not read. */
export function useUndo() {
  const { state, edit, write, history, mine, setStatus, busy } = useStore();
  const rowOf = useCallback((n: number) => history.find((r) => r.ownerN === n), [history]);
  /** The changes made in this tab that can still be undone, newest first. */
  const undoable = history.filter((r) => r.ownerN != null && mine.has(r.ownerN) && r.canUndo);

  const undoOne = useCallback(
    async (n: number) => {
      const row = rowOf(n);
      // a move, a release or an initiative change: the round 3 words and the History link; anything else keeps the old words
      if (row?.isMove) {
        const r = await write('undo', { ownerN: n }, (d) => ({ kind: 'ok', lead: 'Undone.', text: undoneWords(row, d.message), hist: true }));
        if (!r.ok) setStatus({ kind: 'bad', text: r.message, hist: true, seq: Date.now() });
        window.setTimeout(keepFocus, 60);
        return r.ok ? ({ ok: true } as const) : null;
      }
      const r = await edit({ action: 'undo', n });
      window.setTimeout(keepFocus, 60);
      return r;
    },
    [edit, write, rowOf, setStatus],
  );

  /** Z: the newest change of this tab that can still be undone; else one plain sentence. */
  const undoLast = useCallback(async () => {
    if (busy > 0) return;
    const last = undoable[0];
    if (last?.ownerN != null) {
      await undoOne(last.ownerN);
      return;
    }
    const other = history.find((r) => r.canUndo);
    setStatus(
      other
        ? { kind: 'mine', lead: 'Z undoes changes made in this tab only.', text: `The newest change was ${other.device ? `made on ${other.device}` : 'made earlier'} at ${hhmm(other.at)}: undo it from History. (${other.summary.replace(/^owner /, 'You ')})`, hist: true, seq: Date.now() }
        : { kind: 'mine', lead: 'Nothing to undo in this tab.', text: 'History lists every change, with Undo while the agent has not read it.', hist: true, seq: Date.now() },
    );
  }, [undoable, undoOne, history, setStatus, busy]);

  const undoMany = useCallback(
    async (ns: number[]) => {
      for (const n of [...ns].sort((a, b) => b - a)) {
        const r = await edit({ action: 'undo', n });
        if (!r) break;
      }
      window.setTimeout(keepFocus, 60);
    },
    [edit],
  );

  /** History's "Undo all N": every change the agent has not read that can be undone, newest first. */
  const undoAll = useCallback(async () => {
    const rows = history.filter((r) => r.canUndo && r.ownerN != null);
    let n = 0;
    for (const row of rows) {
      const r = await write('undo', { ownerN: row.ownerN });
      if (!r.ok) {
        setStatus({ kind: 'bad', text: r.message, hist: true, seq: Date.now() });
        break;
      }
      n++;
    }
    if (n) setStatus({ kind: 'ok', lead: 'Undone.', text: `The ${plural(n, 'change')} the agent had not read ${n === 1 ? 'is' : 'are'} back as ${n === 1 ? 'it' : 'they'} were. Read changes are not touched.`, seq: Date.now() });
    window.setTimeout(keepFocus, 60);
  }, [history, write, setStatus]);

  // kept for the views that still read it
  const pendingUndoable = (state?.pending ?? []).filter(canUndo);
  return { undoOne, undoMany, undoLast, undoAll, undoable, pendingUndoable };
}
