// Reordering on a phone is a mode: tap a row, then Up, Down or "Move to…" in the bar at the bottom. Each move is saved at once.
// From the phone design. Dragging is not built here (it stays optional); every row has the buttons.
import { useState, type ReactNode } from 'react';
import { goBack, useRoute, withQuery } from '../hash.ts';
import { Dock, NO_REACH, useWritable } from '../phone.tsx';
import { useStore } from '../store.tsx';

export interface ReorderRow {
  id: string;
  title: string;
  meta: string;
}
export interface Elsewhere {
  /** "Another group or release" */
  heading: string;
  options: { key: string; label: string }[];
  go: (id: string, key: string) => Promise<unknown>;
}

const ORDINAL = (n: number): string => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`;

export function PhoneReorder({ rows, name, onMove, out, elsewhere, back }: { rows: ReorderRow[]; name: string; onMove: (id: string, order: string[]) => Promise<unknown>; out?: (id: string) => Promise<unknown>; elsewhere?: Elsewhere; back: string }) {
  const { busy } = useStore();
  const { blocked } = useWritable();
  const route = useRoute();
  const [picked, setPicked] = useState<string>('');
  const [msg, setMsg] = useState('');
  const [target, setTarget] = useState<string>('');
  const ids = rows.map((r) => r.id);
  const at = picked ? ids.indexOf(picked) : -1;
  const pickedRow = rows[at];
  const moving = route.q['moveto'] === '1' && !!pickedRow;
  const off = blocked || busy > 0;

  const move = async (order: string[], id: string) => {
    const r = await onMove(id, order);
    if (r) setMsg(`Moved to ${order.indexOf(id) + 1} of ${order.length}`);
    return r;
  };
  const swap = (a: number, b: number): string[] => {
    const c = [...ids];
    [c[a], c[b]] = [c[b]!, c[a]!];
    return c;
  };

  if (moving && pickedRow) {
    // "After X" means: right after that row once the picked row has left its place
    const rest = ids.filter((x) => x !== picked);
    const choices: { key: string; label: ReactNode; order?: string[]; disabled?: boolean; plain?: string }[] = [
      { key: 'top', label: 'At the top', order: [picked, ...rest], plain: 'at the top' },
      ...rest.map((x, i) => {
        const r = rows.find((y) => y.id === x)!;
        return { key: `after:${x}`, label: `After ${r.title}`, order: [...rest.slice(0, i + 1), picked, ...rest.slice(i + 1)], plain: `after ${r.title}` };
      }),
      { key: 'end', label: 'At the end', order: [...rest, picked], plain: 'at the end' },
    ];
    // the place it holds now is not a choice
    const now = choices.find((c) => c.order && c.order.join('|') === ids.join('|'));
    if (now) now.disabled = true;
    const chosen = choices.find((c) => c.key === target);
    const el = target.startsWith('else:') ? elsewhere?.options.find((o) => `else:${o.key}` === target) : undefined;
    const done = async () => {
      const r = chosen?.order ? await move(chosen.order, picked) : el && elsewhere ? await elsewhere.go(picked, el.key) : null;
      if (r) {
        setTarget('');
        if (el) setPicked('');
        goBack(withQuery(route, { moveto: '' }));
      }
    };
    return (
      <div className="ppage preorder">
        <h1 className="sr">Move to</h1>
        <p className="pgrp">In this {name}</p>
        <div className="prows" role="radiogroup" aria-label="Where to">
          {choices.map((c, i) => (
            <label key={c.key} className={`pradio${target === c.key ? ' on' : ''}${c.disabled ? ' dis' : ''}`}>
              <input type="radio" name="moveto" disabled={c.disabled || off} checked={target === c.key} onChange={() => setTarget(c.key)} />
              <span className="pdot" aria-hidden="true" />
              <span>{c.disabled ? `Where it is now (${ORDINAL(at + 1)})` : c.label}</span>
              <span className="sr">{i}</span>
            </label>
          ))}
        </div>
        {elsewhere && elsewhere.options.length > 0 && (
          <>
            <p className="pgrp">{elsewhere.heading}</p>
            <div className="prows" role="radiogroup" aria-label={elsewhere.heading}>
              {elsewhere.options.map((o) => (
                <label key={o.key} className={`pradio${target === `else:${o.key}` ? ' on' : ''}`}>
                  <input type="radio" name="moveto" disabled={off} checked={target === `else:${o.key}`} onChange={() => setTarget(`else:${o.key}`)} />
                  <span className="pdot" aria-hidden="true" />
                  <span>{o.label}</span>
                </label>
              ))}
            </div>
          </>
        )}
        <Dock reserve>
          <div className="dbar">
            <p className="choice">{blocked ? NO_REACH : chosen ? <>Chosen: <b>{chosen.plain}</b></> : el ? <>Chosen: <b>{el.label}</b></> : 'Choose where it goes'}</p>
            <button className="btn primary" type="button" disabled={off || (!chosen && !el)} onClick={() => void done()}>
              Move here
            </button>
          </div>
        </Dock>
      </div>
    );
  }

  return (
    <div className="ppage preorder">
      <h1 className="sr">Reorder {name}</h1>
      <p className="pnote" role="status">
        {msg ? `${msg}. ` : ''}Tap a row to pick it.
      </p>
      <ol className="rolist" aria-label={`${name}, ${rows.length} in order`}>
        {rows.map((r, i) => (
          <li key={r.id}>
            <button className={`rorow${r.id === picked ? ' picked' : ''}`} type="button" aria-pressed={r.id === picked} onClick={() => setPicked(r.id === picked ? '' : r.id)}>
              <span className="grip6" aria-hidden="true" />
              <span className="rn">{i + 1}</span>
              <span className="rt">
                <span className="rtt">{r.title}</span>
                <span className="rmeta">{r.meta}</span>
              </span>
              {r.id === picked && <span className="rpick">picked</span>}
            </button>
          </li>
        ))}
      </ol>
      <Dock reserve>
        <div className="dbar rbar">
          <p className="choice">{pickedRow ? <><b>{pickedRow.title}</b> · now {at + 1} of {rows.length}</> : 'Tap a row to pick it'}</p>
          <div className="rp3">
            <button className="btn" type="button" disabled={off || !pickedRow || at <= 0} onClick={() => void move(swap(at, at - 1), picked)}>
              ↑ Up
            </button>
            <button className="btn" type="button" disabled={off || !pickedRow || at >= rows.length - 1} onClick={() => void move(swap(at, at + 1), picked)}>
              ↓ Down
            </button>
            <button className="btn" type="button" disabled={off || !pickedRow} onClick={() => (location.hash = withQuery(route, { moveto: '1' }))}>
              Move to…
            </button>
          </div>
          {out && (
            <button
              className="btn wide"
              type="button"
              disabled={off || !pickedRow}
              onClick={async () => {
                if (pickedRow && (await out(picked))) {
                  setMsg('Taken out of the queue');
                  setPicked('');
                }
              }}
            >
              Out of the queue
            </button>
          )}
          {blocked && <p className="why">{NO_REACH}</p>}
          <span className="sr">{back}</span>
        </div>
      </Dock>
    </div>
  );
}
