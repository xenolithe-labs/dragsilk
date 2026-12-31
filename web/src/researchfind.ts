// The Research page's search: pure functions, no React. Every research note is indexed once when the list arrives (not per keystroke);
// a query is split into words and each word must start a word of some field (title, summary, id, subjects, location, project).
import type { ResearchRow } from './r4feat.ts';
import { cleanText, hostOf, plainText } from './r4feat.ts';

const WORDS = /[^\p{L}\p{N}]+/u;
export const wordsOf = (s: string): string[] => s.toLowerCase().split(WORDS).filter(Boolean);

/** The project of a note: the repository its location is in ('' for a web address or a vault note, which name no project). */
export const projectOf = (r: ResearchRow): string => (r.location.kind === 'repo' ? (r.location.repo ?? '') : '');

/** The text a person sees for where a note lives: the path, the address host, or the vault path. */
export const whereText = (r: ResearchRow): string => {
  const l = r.location;
  const bits = [l.path, l.url ? hostOf(l.url) : null, l.vaultPath, l.vault, l.path || l.url || l.vaultPath ? null : l.text].filter((x): x is string => !!x);
  return [...new Set(bits)].join(' ');
};

export interface Indexed {
  row: ResearchRow;
  /** field name to its word list, weights in WEIGHT */
  f: Record<'id' | 'title' | 'subjects' | 'summary' | 'where' | 'project', string[]>;
  newest: string;
}
const WEIGHT: Record<keyof Indexed['f'], number> = { id: 6, title: 5, project: 3, subjects: 3, summary: 2, where: 2 };

export function indexRows(rows: ResearchRow[]): Indexed[] {
  return rows.map((row) => ({
    row,
    newest: row.date ?? '',
    f: {
      id: wordsOf(`${row.id} ${row.id.replace('-', '')}`),
      title: wordsOf(cleanText(row.title)),
      subjects: wordsOf((row.about ?? []).filter((a) => a.state !== 'dismissed').map((a) => `${a.id} ${cleanText(a.title)}`).join(' ')),
      summary: wordsOf(plainText(row.summary)),
      where: wordsOf(whereText(row)),
      project: wordsOf(projectOf(row)),
    },
  }));
}

export interface Filters {
  state: string;
  where: string;
  /** the kind of subject a note is about: feature, initiative, item, work, bug, decision */
  kind: string;
  project: string;
}
export const NO_FILTER: Filters = { state: '', where: '', kind: '', project: '' };

/** The score of a row for the words, or 0 when some word starts no word of any field. */
function score(x: Indexed, want: string[]): number {
  let total = 0;
  for (const w of want) {
    let best = 0;
    for (const k of Object.keys(WEIGHT) as (keyof Indexed['f'])[]) {
      if (WEIGHT[k] > best && x.f[k].some((h) => h.startsWith(w))) best = WEIGHT[k] + (x.f[k].includes(w) ? 1 : 0);
    }
    if (!best) return 0;
    total += best;
  }
  return total;
}

export function passes(r: ResearchRow, f: Filters): boolean {
  return (!f.state || r.state === f.state) && (!f.where || r.location.kind === f.where) && (!f.project || projectOf(r) === f.project) && (!f.kind || (r.about ?? []).some((a) => a.kind === f.kind && a.state !== 'dismissed'));
}

/** The rows that pass the filters and the words; with words, by relevance then newest, without them newest first (the server's order). */
export function searchRows(index: Indexed[], query: string, f: Filters, order: 'best' | 'new' = 'best'): ResearchRow[] {
  const want = wordsOf(query);
  const kept: { x: Indexed; s: number }[] = [];
  for (const x of index) {
    if (!passes(x.row, f)) continue;
    const s = want.length ? score(x, want) : 1;
    if (s > 0) kept.push({ x, s });
  }
  if (want.length && order === 'best') kept.sort((a, b) => b.s - a.s || b.x.newest.localeCompare(a.x.newest) || b.x.row.id.localeCompare(a.x.row.id));
  else kept.sort((a, b) => b.x.newest.localeCompare(a.x.newest) || b.x.row.id.localeCompare(a.x.row.id));
  return kept.map((k) => k.x.row);
}

/** `text` cut into parts, `hit` marking the words that start with one of the query words. */
export function highlightParts(text: string, query: string): { text: string; hit: boolean }[] {
  const want = wordsOf(query);
  if (!want.length || !text) return [{ text, hit: false }];
  const out: { text: string; hit: boolean }[] = [];
  let last = 0;
  for (const m of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    const at = m.index ?? 0;
    const w = m[0].toLowerCase();
    const len = want.filter((q) => w.startsWith(q)).reduce((a, q) => Math.max(a, q.length), 0);
    if (!len) continue;
    if (at > last) out.push({ text: text.slice(last, at), hit: false });
    out.push({ text: text.slice(at, at + len), hit: true });
    last = at + len;
  }
  if (last < text.length) out.push({ text: text.slice(last), hit: false });
  return out;
}

/** About `max` characters of `text` around its first matched word (the whole text when it is short). */
export function snippet(text: string, query: string, max = 240): string {
  if (text.length <= max) return text;
  const first = highlightParts(text, query).find((p) => p.hit);
  const at = first ? text.toLowerCase().indexOf(first.text.toLowerCase()) : 0;
  const from = Math.max(0, Math.min(at - 60, text.length - max));
  const body = text.slice(from, from + max).trim();
  return `${from > 0 ? '…' : ''}${body}${from + max < text.length ? '…' : ''}`;
}

/** The sorted distinct values for a filter box. */
export const projectsOf = (rows: ResearchRow[]): string[] => [...new Set(rows.map(projectOf).filter(Boolean))].sort();
export const kindsOf = (rows: ResearchRow[]): string[] => [...new Set(rows.flatMap((r) => (r.about ?? []).filter((a) => a.state !== 'dismissed').map((a) => a.kind)))].sort();
