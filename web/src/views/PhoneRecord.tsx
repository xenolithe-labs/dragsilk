// Record pages on a phone: a field is edited on a page of its own (Save docked, Back cancels, typed text is kept), and the
// comment bar of a record is docked at the bottom (the phone design).
import { useState } from 'react';
import { goBack, goBackTo, stableHash } from '../hash.ts';
import { Dock, NO_REACH, useDraft, useRetryWith, useWritable } from '../phone.tsx';
import { useStore } from '../store.tsx';
import { GrowBox } from './PhoneJudge.tsx';
import type { StateResponse } from '../../../src/lib/types.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;
const STATUS: [string, string][] = [
  ['planned', 'Planned'],
  ['in-progress', 'In progress'],
  ['done', 'Done'],
  ['dropped', 'Dropped'],
];
export const EDIT_FIELDS = ['title', 'description', 'release', 'group', 'status'] as const;
export type EditField = (typeof EDIT_FIELDS)[number];
const FIELD_WORD: Record<EditField, string> = { title: 'title', description: 'description', release: 'release', group: 'group', status: 'status' };
export const fieldWord = (f: string): string => FIELD_WORD[f as EditField] ?? f;

export function PhoneEditPage({ item, s, field }: { item: J; s: StateResponse; field: EditField }) {
  const { edit, busy } = useStore();
  const { blocked } = useWritable();
  const current: Record<EditField, string> = { title: item.title ?? '', description: item.description ?? '', release: item.release?.[0]?.id ?? '', group: item.group ?? '', status: item.status ?? 'planned' };
  const initial = current[field];
  const [v, setV, clear] = useDraft(`edit:${item.id}:${field}`, initial);
  const changed = v !== initial;
  const groups = [...new Set(s.items.filter((i) => i.release === (item.release?.[0]?.id ?? '')).map((i) => i.group).filter(Boolean))];
  const empty = field === 'title' && !v.trim();
  const off = !changed || empty || busy > 0 || blocked;
  const why = blocked ? NO_REACH : empty ? 'A title is needed' : !changed ? 'Change something to save' : 'Nothing changes until you press Save.';
  const wordOf = (x: string): string => (field === 'status' ? (STATUS.find(([k]) => k === x)?.[1] ?? x) : x || 'none');
  const save = async () => {
    if (off) return;
    const body: J = { action: 'item.edit', id: item.id };
    if (field === 'title') body.title = v.trim();
    else if (field === 'description') body.body = v;
    else body[field] = v;
    const r = await edit(body);
    if (r) {
      clear();
      goBackTo(stableHash(item.id));
    }
  };
  useRetryWith(save);
  const radios: [string, string][] | null = field === 'status' ? STATUS : field === 'release' ? s.releases.map((r) => [r.id, r.id] as [string, string]) : null;
  return (
    <div className="ppage pedit">
      <h1 className="sr">Edit {fieldWord(field)}</h1>
      {radios && (
        <div className="prows" role="radiogroup" aria-label={fieldWord(field)}>
          {radios.map(([k, w]) => (
            <label key={k} className={`pradio${v === k ? ' on' : ''}`}>
              <input type="radio" name="pedit" checked={v === k} onChange={() => setV(k)} disabled={blocked} />
              <span className="pdot" aria-hidden="true" />
              <span>{w}</span>
            </label>
          ))}
        </div>
      )}
      {field === 'group' && (
        <div className="pfield">
          <label className="lbl" htmlFor="pgroup">
            Group
          </label>
          <input id="pgroup" className="field" list="pgroups" value={v} onChange={(e) => setV(e.target.value)} disabled={blocked} placeholder="No group" autoComplete="off" />
          <datalist id="pgroups">
            {groups.map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>
        </div>
      )}
      {field === 'title' && (
        <div className="pfield">
          <label className="lbl" htmlFor="ptitle">
            Title
          </label>
          <input id="ptitle" className="field" value={v} onChange={(e) => setV(e.target.value)} disabled={blocked} enterKeyHint="done" onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), e.currentTarget.blur())} />
        </div>
      )}
      {field === 'description' && (
        <div className="pfield">
          <label className="lbl" htmlFor="pdesc">
            Description
          </label>
          <textarea id="pdesc" className="field" rows={10} value={v} onChange={(e) => setV(e.target.value)} disabled={blocked} />
          <span className="muted small-t">Plain text. A blank line starts a new paragraph.</span>
        </div>
      )}
      <p className="pnote">Nothing changes until you press Save. After it, the change waits for your lead agent to pick it up.</p>
      <Dock reserve={false}>
        <form
          className="dbar"
          aria-label={`Edit ${fieldWord(field)}`}
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <button className="btn primary" type="submit" disabled={off}>
            {radios || field === 'group' ? `Save: ${wordOf(v)}` : 'Save'}
          </button>
          <button
            className="btn"
            type="button"
            onClick={() => {
              clear();
              goBack(stableHash(item.id));
            }}
          >
            Cancel
          </button>
          <p className="why">{why}</p>
        </form>
      </Dock>
    </div>
  );
}

/** The docked comment bar of a record page: a one-line box that grows, Send, and the line saying why Send is off. */
export function PhoneCommentBar({ id }: { id: string }) {
  const { edit, busy } = useStore();
  const { blocked } = useWritable();
  const [text, setText, clear] = useDraft(`bar:${id}`);
  const [sent, setSent] = useState(0);
  const send = async () => {
    if (!text.trim() || busy > 0 || blocked) return;
    const r = await edit({ action: 'comment', id, text: text.trim() });
    if (r) {
      clear();
      setSent((n) => n + 1);
      (document.activeElement as HTMLElement | null)?.blur();
    }
  };
  useRetryWith(send);
  const off = !text.trim() || busy > 0 || blocked;
  return (
    <Dock>
      <form
        className="dbar pcbar"
        aria-label="Add a comment"
        data-sent={sent}
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <div className="pcrow">
          <GrowBox id="pcbox" label="Add a comment" placeholder="Add a comment" value={text} onChange={setText} disabled={blocked} />
          <button className="btn primary" type="submit" disabled={off}>
            Send
          </button>
        </div>
        <p className="why">{blocked ? NO_REACH : !text.trim() ? 'Write something to send.' : 'Nothing is sent until you press Send.'}</p>
      </form>
    </Dock>
  );
}
