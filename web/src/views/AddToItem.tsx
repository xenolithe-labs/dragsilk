// "Add to a roadmap item": a quiet button on a bug, decision or work pane. The owner links the record to an item himself.
import { useId, useMemo, useRef, useState } from 'react';
import { stableHash } from '../hash.ts';
import { useStore } from '../store.tsx';

export function AddToItem({ recordId }: { recordId: string }) {
  const { state: s, edit, busy, ro } = useStore();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const uid = useId();
  const input = useRef<HTMLInputElement>(null);
  const workItem = s?.work.find((w) => w.id === recordId)?.item ?? '';
  const linked = useMemo(() => (s ? s.items.filter((i) => i.bugs.includes(recordId) || i.decisions.includes(recordId) || i.id === workItem) : []), [s, recordId, workItem]);
  const cands = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!s || !t) return [];
    return s.items.filter((i) => !i.archived && !linked.some((l) => l.id === i.id) && `${i.id} ${i.title}`.toLowerCase().includes(t)).slice(0, 8);
  }, [s, q, linked]);
  if (!s || ro) return null;
  return (
    <span className="add-item">
      {linked.map((i) => (
        <span key={i.id} className="chip on-item">
          on <a href={stableHash(i.id)}>{i.id}</a> {i.title.length > 40 ? `${i.title.slice(0, 38)}…` : i.title}
          <button className="lnk" type="button" disabled={busy > 0} aria-label={`Take it off ${i.id}`} onClick={() => void edit({ action: 'item.unlink', id: i.id, target: recordId })}>
            Unlink
          </button>
        </span>
      ))}
      <button
        className="btn quiet small"
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOpen((o) => !o);
          window.setTimeout(() => input.current?.focus(), 30);
        }}
      >
        Add to a roadmap item
      </button>
      {open && (
        <span className="add-pop" role="group" aria-label="Add to a roadmap item">
          <label className="sr" htmlFor={`${uid}q`}>
            Search roadmap items by id or title
          </label>
          <input
            id={`${uid}q`}
            ref={input}
            className="field"
            placeholder="I-001 or a title"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setOpen(false);
              }
            }}
          />
          {q.trim() && cands.length === 0 && <span className="muted small-t">No roadmap item matches.</span>}
          {cands.map((i) => (
            <span className="cand" key={i.id}>
              <span className="mono">{i.id}</span> {i.title}
              <button
                className="btn small"
                type="button"
                disabled={busy > 0}
                aria-label={`Add to ${i.id}`}
                onClick={async () => {
                  if (await edit({ action: 'item.link', id: i.id, target: recordId })) {
                    setOpen(false);
                    setQ('');
                  }
                }}
              >
                Add
              </button>
            </span>
          ))}
        </span>
      )}
    </span>
  );
}
