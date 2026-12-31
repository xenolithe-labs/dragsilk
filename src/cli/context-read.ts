// `dragsilk prime` and `dragsilk find` (I-115): the command line of the context read and of the text search. Both are thin: the
// server ranks, cuts and bounds (src/graph/context-read.ts, src/graph/find.ts); these print what it answers. `prime` prints
// the server's `text` as it is, so the printed answer is never longer than the budget.
import { parseArgs } from 'node:util';
import { Usage } from './tracker.ts';
import type { ContextRead } from '../graph/context-read.ts';
import type { Found } from '../graph/find.ts';

export type Reader = <T>(query: string, variables: Record<string, unknown>) => Promise<T>;
export type Out = (text: string) => void;

const PRIME_QUERY = `query($id: ID!, $budget: Int) { contextRead(id: $id, budget: $budget) { id kind budget chars text lines { id kind tier why status line } cut cutKinds { kind count } firstCut } }`;
const FIND_QUERY = `query($q: String!, $limit: Int) { findRecords(q: $q, limit: $limit) { id kind title status archived } }`;

function intFlag(v: string | undefined, name: string): number | null {
  if (v === undefined) return null;
  if (!/^\d{1,7}$/.test(v)) throw new Usage(`--${name} must be a whole number`);
  return Number(v);
}

/** `dragsilk prime <id> [--budget N] [--json]` */
export async function primeCommand(read: Reader, argv: string[], out: Out): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, options: { budget: { type: 'string' }, json: { type: 'boolean' } }, allowPositionals: true, strict: true });
  const id = positionals[0];
  if (id === undefined || positionals.length > 1) throw new Usage('prime takes one record id: dragsilk prime <id> [--budget N] [--json]');
  const d = await read<{ contextRead: ContextRead }>(PRIME_QUERY, { id, budget: intFlag(values.budget, 'budget') });
  if (values.json === true) return out(`${JSON.stringify(d.contextRead, null, 2)}\n`);
  out(`${d.contextRead.text}\n`);
}

/** `dragsilk find <words...> [--limit N] [--json]` */
export async function findCommand(read: Reader, argv: string[], out: Out): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, options: { limit: { type: 'string' }, json: { type: 'boolean' } }, allowPositionals: true, strict: true });
  const q = positionals.join(' ').trim();
  if (q === '') throw new Usage('find needs words to look for: dragsilk find <words...> [--limit N] [--json]');
  const limit = intFlag(values.limit, 'limit');
  if (limit !== null && (limit < 1 || limit > 100)) throw new Usage('--limit is 1 to 100');
  const d = await read<{ findRecords: Found[] }>(FIND_QUERY, { q, limit });
  if (values.json === true) return out(`${JSON.stringify(d.findRecords, null, 2)}\n`);
  const rows = d.findRecords;
  if (rows.length === 0) return out(`nothing found for "${q}"\n`);
  const w = (k: (f: Found) => string): number => Math.max(...rows.map((f) => k(f).length));
  const idW = w((f) => f.id);
  const kindW = w((f) => f.kind);
  const stW = w((f) => f.status ?? '-');
  const lines = rows.map((f) => `${f.id.padEnd(idW)}  ${f.kind.padEnd(kindW)}  ${(f.status ?? '-').padEnd(stW)}  ${f.title.slice(0, 100)}${f.archived ? '  (archived)' : ''}`);
  out(`${lines.join('\n')}\n${rows.length} found${limit === null && rows.length === 30 ? ' (the first 30: --limit up to 100 shows more)' : ''}\n`);
}
