// Drag reorder on a vertical list. Every drag has button twins in the caller (Move up, Move down, Top, ...).
import { useState, type CSSProperties, type ReactNode } from 'react';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useStore } from './store.tsx';

interface ListProps {
  ids: string[];
  /** Called with the id that moved and the whole new order; resolves when the server has answered. */
  onMove: (id: string, order: string[]) => Promise<unknown>;
  children: (ids: string[]) => ReactNode;
}

/** Shows the dropped order at once; goes back to the server's order when the save fails or finishes. */
export function SortableList({ ids, onMove, children }: ListProps) {
  const { ro } = useStore();
  const [local, setLocal] = useState<string[] | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const shown = local ?? ids;
  const end = async (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const from = shown.indexOf(String(active.id));
    const to = shown.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    const next = arrayMove(shown, from, to);
    setLocal(next);
    try {
      await onMove(String(active.id), next);
    } finally {
      setLocal(null);
    }
  };
  if (ro) return <>{children(ids)}</>;
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={(e) => void end(e)}>
      <SortableContext items={shown} strategy={verticalListSortingStrategy}>
        {children(shown)}
      </SortableContext>
    </DndContext>
  );
}

export interface RowDrag {
  setNodeRef: (el: HTMLElement | null) => void;
  style: CSSProperties;
  grip: ReactNode;
  dragging: boolean;
}

/** Hook for one sortable row: attach `setNodeRef` and `style` to the row and put `grip` inside it. */
export function useRowDrag(id: string, label: string, tab = 0): RowDrag {
  const { ro } = useStore();
  const s = useSortable({ id, disabled: ro });
  const style: CSSProperties = {
    transform: CSS.Translate.toString(s.transform),
    transition: s.transition,
    ...(s.isDragging ? { position: 'relative', zIndex: 2, boxShadow: 'inset 0 0 0 2px var(--accent)', background: 'var(--accent-bg)' } : {}),
  };
  const grip = ro ? (
    <span className="grip off" aria-hidden="true" />
  ) : (
    <button
      type="button"
      className="grip"
      ref={s.setActivatorNodeRef}
      {...s.attributes}
      {...s.listeners}
      tabIndex={tab}
      aria-label={`Drag to reorder: ${label}. With the keyboard: Space to pick up, arrow keys to move, Space to drop. Or use the buttons.`}
      title="Drag to reorder"
    />
  );
  return { setNodeRef: s.setNodeRef, style, grip, dragging: s.isDragging };
}
