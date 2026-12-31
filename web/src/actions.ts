import { useCallback } from 'react';
import { canUndo } from './derive.ts';
import { useUndo } from './Shell.tsx';
import { useStore } from './store.tsx';

/** "Out of the queue": if "into the queue" for the same record is still pending, undo that instead of adding a second line. */
export function useQueueOut() {
  const { state, edit } = useStore();
  const { undoOne } = useUndo();
  return useCallback(
    async (id: string) => {
      const mine = (state?.pending ?? []).filter((c) => c.target === id && c.action.startsWith('queue'));
      const last = mine[mine.length - 1];
      const laterQueueChange = last && (state?.pending ?? []).some((c) => c.n > last.n && c.action.startsWith('queue') && c.target !== id);
      if (last && last.action === 'queue.add' && canUndo(last) && !laterQueueChange) return undoOne(last.n);
      return edit({ action: 'queue.remove', id });
    },
    [state, edit, undoOne],
  );
}
