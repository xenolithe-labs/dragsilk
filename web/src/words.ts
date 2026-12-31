// Plain words for a change: records are named by title, never by id alone, and never "place 4" without a neighbour.
import type { Change, StateResponse } from '../../src/lib/types.ts';
import { SEV_WORD } from './derive.ts';

const q = (t: string): string => `'${t.length > 60 ? `${t.slice(0, 57)}...` : t}'`;

export function titleOf(s: StateResponse, id: string): string {
  return (
    s.items.find((i) => i.id === id)?.title ??
    s.bugs.find((b) => b.id === id)?.title ??
    s.work.find((w) => w.id === id)?.title ??
    s.decisions.find((d) => d.id === id)?.title ??
    s.evidence.find((e) => e.id === id)?.title ??
    id
  );
}

/** "'Title' (I-012)" for a record: title first, the id after it. */
export const named = (s: StateResponse, id: string): string => {
  const t = titleOf(s, id);
  return t === id ? id : `${q(t)}`;
};

/** Where the target sits now, in words: "above 'X'", "at the end", "first". */
function placeWords(list: string[], id: string, s: StateResponse): string {
  const i = list.indexOf(id);
  if (i < 0) return '';
  const next = list[i + 1];
  if (next) return `above ${named(s, next)}`;
  return list.length > 1 ? `at the end, below ${named(s, list[i - 1]!)}` : 'as the only one';
}

/** What an undo took back, named after the record: "You took back the severity of 'X'". */
export function undoWords(undone: Change, s: StateResponse): string {
  const t = undone.target ? named(s, undone.target) : '';
  const of = t ? ` of ${t}` : '';
  switch (undone.action) {
    case 'bug.severity':
      return `You took back the severity${of}`;
    case 'queue.add':
    case 'queue.remove':
    case 'queue.move':
      return `You took back a change to the queue${t ? ` for ${t}` : ''}`;
    case 'backlog.move':
    case 'roadmap.move':
      return `You took back a move${t ? ` of ${t}` : ''}`;
    case 'item.add':
      return `You took back adding${t ? ` ${t}` : ' the item'}`;
    case 'item.edit':
    case 'item.link':
    case 'item.unlink':
      return `You took back a change${t ? ` to ${t}` : ''}`;
    case 'decision.answer':
    case 'decision.accept':
      return `You took back your answer${t ? ` to ${t}` : ''}`;
    case 'evidence.edit':
      return `You took back a change to the file${t ? ` ${t}` : ''}`;
    case 'archive':
      return `You took back archiving${t ? ` ${t}` : ''}`;
    case 'restore':
      return `You took back restoring${t ? ` ${t}` : ''}`;
    default:
      return `You undid a change${t ? ` to ${t}` : ''}`;
  }
}

const where = (s: StateResponse, id: string): string => (id.includes('/') ? `${id.split('/')[0]}, option ${id.split('/')[1]}` : named(s, id));
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const listOf = (s: StateResponse, l: string[]): string => l.map((x) => where(s, x)).join(' and ');

/** A change to a file, in words: a move names both ends, "also on" names the new place, a removal says where the file is now. */
export function evidenceWords(c: Change, s: StateResponse): string {
  const f = (c.from ?? {}) as Record<string, unknown>;
  const t = (c.to ?? {}) as Record<string, unknown>;
  const ev = s.evidence.find((e) => e.id === c.target);
  const file = `the file ${q(ev?.title || ev?.file || c.target)}`;
  if (typeof t['title'] === 'string' && !t['links']) return `You renamed the file ${q(String(f['title'] ?? ''))} to ${q(String(t['title']))}`;
  const before = ids(f['links']).filter((x) => !/^W\d+$/.test(x) || !ids(f['links']).some((y) => y.startsWith(`${x}/`)));
  const after = ids(t['links']).filter((x) => !/^W\d+$/.test(x) || !ids(t['links']).some((y) => y.startsWith(`${x}/`)));
  const gone = before.filter((x) => !after.includes(x));
  const added = after.filter((x) => !before.includes(x));
  const now = after.length === 0 ? 'It is on no record now; it stays in Evidence.' : `It is on ${listOf(s, after)}.`;
  if (gone.length && added.length) return `You moved ${file} from ${listOf(s, gone)} to ${listOf(s, added)}. ${now}`;
  if (added.length) return `You also put ${file} on ${listOf(s, added)}. ${now}`;
  if (gone.length) return `You took ${file} off ${listOf(s, gone)}. ${now}`;
  return `You changed ${file}`;
}

export function changeWords(c: Change, s: StateResponse): string {
  const t = named(s, c.target);
  switch (c.action) {
    case 'bug.severity':
      return `You set the severity of ${t} to ${SEV_WORD[String(c.to)] ?? String(c.to)}${c.from ? ` (it was ${SEV_WORD[String(c.from)] ?? String(c.from)})` : ''}`;
    case 'queue.add':
      return `You put ${t} into the queue`;
    case 'queue.remove':
      return `You took ${t} out of the queue`;
    case 'queue.move':
      return `You moved ${t} in the queue, ${placeWords(s.order.queue, c.target, s) || 'to a new place'}`;
    case 'backlog.move':
      return `You moved ${t} in your order, ${placeWords(s.order.backlog, c.target, s) || 'to a new place'}`;
    case 'roadmap.move': {
      const to = c.to as { release?: string } | null;
      const from = c.from as { release?: string } | null;
      const list = s.order.roadmap[to?.release ?? ''] ?? [];
      return from?.release && to?.release && from.release !== to.release
        ? `You moved ${t} from ${from.release} to ${to.release}, ${placeWords(list, c.target, s) || 'to a new place'}`
        : `You moved ${t} in ${to?.release ?? 'its release'}, ${placeWords(list, c.target, s) || 'to a new place'}`;
    }
    case 'item.add': {
      const it = s.items.find((i) => i.id === c.target);
      return `You added ${t}${it ? ` to ${it.release}` : ''}`;
    }
    case 'item.edit':
      return `You changed ${t}`;
    case 'decision.answer':
    case 'decision.accept': {
      const d = s.decisions.find((x) => x.id === c.target);
      return `You answered ${c.target} ${t}${d?.answer ? `: option ${d.answer}` : ': in your own words'}`;
    }
    case 'comment':
      return `You commented on ${t}`;
    case 'restore': {
      const it = s.items.find((i) => i.id === c.target);
      return it ? `You restored ${t}. It is back in the Roadmap, in ${it.release}, in the group '${it.group || 'Not grouped yet'}'${it.status === 'done' || it.status === 'dropped' ? ' (a folded group while its items are done)' : ''}` : `You restored ${t}`;
    }
    case 'evidence.add':
      return `You added the file ${t}`;
    case 'evidence.edit':
      return evidenceWords(c, s);
    case 'undo':
      return !c.target ? 'You undid a change' : `You undid a change to ${t}`;
    default:
      return c.summary.replace(/^owner /, 'You ');
  }
}
