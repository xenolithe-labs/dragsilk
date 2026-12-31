// `contextRead(id, budget)` (I-115): the bounded, ranked "context before work" read behind `dragsilk prime`.
// Candidates come from the typed edges of CONTEXT_TABLE (two hops through the
// record's explainers), research and notes; each gets a tier; the text is packed best first and is never longer than the
// budget, its footer included. Read time only: nothing is stored.
import type { TrackerConfig } from '../config.ts';
import { read, type App } from './core.ts';
import { CONTEXT_TABLE, type ContextRow } from './context-table.ts';
import { bad } from './errors.ts';
import { resolve } from './ids.ts';
import { isArchived } from './plan.ts';
import { cleanLine } from '../lib/summary.ts';
import type { Row, Tx } from './tx.ts';

/** The smallest budget: below it the header and the footer could not both be kept, so the promise "never longer than the budget" could not be. */
export const PRIME_BUDGET_MIN = 200;
/** Defaults of the settings `prime_budget_chars`, `prime_budget_max_chars` and `prime_line_chars` (limits are settings). */
export const DEFAULT_PRIME_BUDGET_CHARS = 1500;
export const DEFAULT_PRIME_BUDGET_MAX_CHARS = 12000;
export const DEFAULT_PRIME_LINE_CHARS = 240;
/** At most this many explainers are followed to the second hop. */
const MAX_EXPLAINERS = 6;

export interface PrimeSettings {
  budget: number;
  max: number;
  lineChars: number;
}

export function primeSettings(config: Pick<TrackerConfig, 'prime_budget_chars' | 'prime_budget_max_chars' | 'prime_line_chars'>): PrimeSettings {
  const max = Math.max(PRIME_BUDGET_MIN, config.prime_budget_max_chars ?? DEFAULT_PRIME_BUDGET_MAX_CHARS);
  const budget = Math.min(max, Math.max(PRIME_BUDGET_MIN, config.prime_budget_chars ?? DEFAULT_PRIME_BUDGET_CHARS));
  return { budget, max, lineChars: config.prime_line_chars ?? DEFAULT_PRIME_LINE_CHARS };
}

/** The budget a call uses: the caller's, clamped to the ceiling setting; none = the default setting. Below the floor is refused. */
export function effectiveBudget(asked: number | null | undefined, s: PrimeSettings): number {
  if (asked === null || asked === undefined) return s.budget;
  if (!Number.isInteger(asked) || asked < PRIME_BUDGET_MIN) return bad(`"budget" is a number of characters, at least ${PRIME_BUDGET_MIN}`);
  return Math.min(asked, s.max);
}

/** Cut a string to at most `max` UTF-16 units without splitting a character, marking the cut with "…". */
export function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  if (max <= 0) return '';
  let out = '';
  for (const ch of s) {
    if (out.length + ch.length > max - 1) break;
    out += ch;
  }
  return `${out.trimEnd()}…`;
}

export interface Candidate {
  id: string;
  kind: string;
  /** 1 explains the record, 2 is open and waiting, 3 research, 4 notes, 5 other live neighbours, 6 closed. */
  tier: number;
  hops: number;
  /** ISO time used for "newest first"; '' when the record has none. */
  stamp: string;
  /** The link that brought it in, in plain words. */
  why: string;
  status: string | null;
  text: string;
}

export interface PrimeLine {
  id: string;
  kind: string;
  tier: number;
  why: string;
  status: string | null;
  line: string;
}

export interface KindCount {
  kind: string;
  count: number;
}

export interface ContextRead {
  id: string;
  kind: string;
  budget: number;
  chars: number;
  text: string;
  lines: PrimeLine[];
  cut: number;
  cutKinds: KindCount[];
  firstCut: string | null;
}

const byNewest = (a: Candidate, b: Candidate): number => (a.stamp < b.stamp ? 1 : a.stamp > b.stamp ? -1 : 0);
const byIdDesc = (a: Candidate, b: Candidate): number => b.id.length - a.id.length || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

/** Best first: tier, then one hop before two, then newest, then the highest id. A record reached twice keeps its best place. */
export function rank(cands: readonly Candidate[]): Candidate[] {
  const order = (a: Candidate, b: Candidate): number => a.tier - b.tier || a.hops - b.hops || byNewest(a, b) || byIdDesc(a, b);
  const best = new Map<string, Candidate>();
  for (const c of cands) {
    const key = `${c.kind}:${c.id}`;
    const had = best.get(key);
    if (!had || order(c, had) < 0) best.set(key, c);
  }
  return [...best.values()].sort(order);
}

const render = (c: Candidate, lineChars: number): string =>
  clip(c.kind === 'context' ? `  ${c.text}` : c.kind === 'note' ? `- note ${c.why}: ${c.text}` : `- ${c.why} ${c.kind} ${c.id}${c.status ? ` [${c.status}]` : ''}: ${c.text}`, lineChars);

/**
 * Pack the header and the ranked candidates into at most `budget` characters, footer included. Lines go in best first; the
 * first one that does not fit (with room for the footer) stops the packing, so a lower line never jumps over a better one.
 * `unread` counts candidates the reads left out by their LIMIT, by kind: they are cut too, and the footer says so.
 */
export function pack(o: { id: string; kind: string; header: string; summary: string | null; ranked: readonly Candidate[]; unread: ReadonlyMap<string, number>; budget: number; max: number; lineChars: number }): ContextRead {
  const { budget } = o;
  const lines = o.ranked.map((c) => render(c, o.lineChars));
  const unreadTotal = [...o.unread.values()].reduce((a, b) => a + b, 0);
  const footer = (k: number): string | null => {
    const cutN = o.ranked.length - k + unreadTotal;
    if (cutN <= 0) return null;
    const kinds = new Map<string, number>(o.unread);
    for (const c of o.ranked.slice(k)) kinds.set(c.kind, (kinds.get(c.kind) ?? 0) + 1);
    const words = [...kinds.entries()].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([kind, n]) => `${n} ${kind}`).join(', ');
    const first = k < o.ranked.length ? `; first cut ${o.ranked[k]!.id}` : '';
    // neutral wording: the command line, MCP and the typed client all read this footer
    const more = budget < o.max ? `. Ask again with a larger budget (up to ${o.max}), e.g. ${Math.min(o.max, Math.max(budget * 2, budget + 500))}` : '';
    return clip(`(${cutN} more not shown: ${words}${first}${more}.)`, Math.min(o.lineChars, Math.floor(budget / 2)));
  };
  // the header line is always kept; it is cut to what the budget leaves next to the longest footer
  const worstFooter = footer(0);
  const head = clip(o.header, budget - (worstFooter === null ? 0 : worstFooter.length + 1));
  const summary = o.summary ? clip(`  ${o.summary}`, o.lineChars) : null;
  const size = (parts: readonly string[]): number => parts.reduce((a, p) => a + p.length, 0) + Math.max(0, parts.length - 1);
  const build = (withSummary: boolean, k: number): string[] => {
    const parts = [head, ...(withSummary && summary ? [summary] : []), ...lines.slice(0, k)];
    const f = footer(k);
    return f === null ? parts : [...parts, f];
  };
  let withSummary = summary !== null && size(build(true, 0)) <= budget;
  // the most lines that fit, then down until the footer fits too (the footer gets longer as fewer lines fit)
  let k = 0;
  let used = size(build(withSummary, 0).slice(0, withSummary ? 2 : 1));
  while (k < lines.length && used + 1 + lines[k]!.length <= budget) used += 1 + lines[k++]!.length;
  while (k > 0 && size(build(withSummary, k)) > budget) k--;
  let parts = build(withSummary, k);
  if (size(parts) > budget && withSummary) {
    withSummary = false;
    parts = build(false, 0);
    k = 0;
  }
  // the last guard: whatever happened above, the text is never longer than the budget
  const text = clip(parts.join('\n'), budget);
  const cutKinds = new Map<string, number>(o.unread);
  for (const c of o.ranked.slice(k)) cutKinds.set(c.kind, (cutKinds.get(c.kind) ?? 0) + 1);
  return {
    id: o.id,
    kind: o.kind,
    budget,
    chars: text.length,
    text,
    lines: o.ranked.slice(0, k).map((c, i) => ({ id: c.id, kind: c.kind, tier: c.tier, why: c.why, status: c.status, line: lines[i]! })),
    cut: o.ranked.length - k + unreadTotal,
    cutKinds: [...cutKinds.entries()].filter(([, n]) => n > 0).map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count || (a.kind < b.kind ? -1 : 1)),
    firstCut: k < o.ranked.length ? o.ranked[k]!.id : null,
  };
}

// ---- reading the graph ----

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const KIND = (label: string): string => label.toLowerCase();
const STAMP = (v: string): string => `toString(coalesce(${v}.created, ${v}.updated, ${v}.at))`;
const FIELDS = (v: string): string =>
  `${v}.id AS id, labels(${v}) AS labels, ${v}.title AS title, ${v}.text AS text, ${v}.summary AS summary, CASE WHEN ${v}:Work THEN ${v}.state ELSE ${v}.status END AS status, ${v}.state AS state, ${v}.archived AS archived, ${STAMP(v)} AS stamp`;

const labelOf = (labels: unknown): string => ((labels as string[] | null) ?? []).find((l) => l !== 'Record') ?? 'Record';

/** Closed by the one archive rule (items, work, bugs, decisions), research by its state, a release once released, an initiative done or dropped. */
function closedOf(r: Row): boolean {
  const kind = KIND(labelOf(r['labels']));
  const status = str(r['status']);
  const flag = typeof r['archived'] === 'boolean' ? r['archived'] : null;
  switch (kind) {
    case 'item':
    case 'work':
    case 'bug':
    case 'decision':
      return isArchived({ kind, flag, status, unpicked: false });
    case 'research':
      return r['superseded'] === true || str(r['state']) === 'superseded';
    case 'release':
      return status === 'released';
    case 'initiative':
      return flag === true || status === 'done' || status === 'dropped';
    default:
      return false;
  }
}

function tierOf(kind: string, explainer: boolean, closed: boolean): number {
  if (explainer) return 1;
  if (closed) return 6;
  if (kind === 'decision' || kind === 'bug') return 2;
  if (kind === 'research') return 3;
  return 5;
}

const statusOf = (r: Row): string | null => (str(r['status']) || str(r['state']) || null);
const textOf = (r: Row): string => cleanLine(str(r['summary']).trim() || str(r['title']).trim() || str(r['text']).trim() || str(r['id']));
const pattern = (r: ContextRow): string => (r.dir === 'out' ? `(n)-[:${r.via}]->(x:${r.to})` : `(n)<-[:${r.via}]-(x:${r.to})`);

interface Hop {
  rows: Row[];
  total: number;
}

/** One row of the table from one record: the newest `limit` neighbours (never `skip`) and how many there are in all. */
async function readRow(tx: Tx, uid: string, r: ContextRow, skip: string, limit: number): Promise<Hop> {
  const got = await tx.all(
    `MATCH (n:Record {uid: $uid}) MATCH ${pattern(r)} WHERE x.uid <> $skip AND coalesce(x.gone, false) = false
     WITH x, ${STAMP('x')} AS st ORDER BY st IS NULL, st DESC, size(x.id) DESC, x.id DESC LIMIT toInteger($limit)
     RETURN ${FIELDS('x')}, x.uid AS uid`,
    { uid, skip, limit },
  );
  const c = await tx.one(`MATCH (n:Record {uid: $uid}) RETURN COUNT { MATCH ${pattern(r)} WHERE x.uid <> $skip AND coalesce(x.gone, false) = false } AS c`, { uid, skip });
  return { rows: got, total: Number(c?.['c'] ?? 0) };
}

export async function contextReadTx(tx: Tx, rawId: string, budget: number, s: PrimeSettings): Promise<ContextRead> {
  const ref = await resolve(tx, rawId);
  const own = (await tx.one(`MATCH (x:Record {uid: $uid}) RETURN ${FIELDS('x')}, x.context AS context, x.next AS next, x.plan AS plan`, { uid: ref.uid }))!;
  const label = labelOf(own['labels']);
  const kind = KIND(label);
  // no more rows than could fit in the budget: a line is never shorter than about 16 characters
  const limit = Math.ceil(budget / 16) + 1;
  const cands: Candidate[] = [];
  const unread = new Map<string, number>();
  const addUnread = (k: string, n: number): void => void (n > 0 && unread.set(k, (unread.get(k) ?? 0) + n));
  const ownContext = str(own['context']).trim();
  if (ownContext) cands.push({ id: ref.id, kind: 'context', tier: 1, hops: 0, stamp: '￿', why: 'why', status: null, text: cleanLine(ownContext, 900) });

  const explainers: { uid: string; id: string; label: string }[] = [];
  for (const r of CONTEXT_TABLE.filter((x) => x.from === label)) {
    const h = await readRow(tx, ref.uid, r, ref.uid, limit);
    addUnread(KIND(r.to), h.total - h.rows.length);
    for (const x of h.rows) {
      const explainer = r.rank === 1;
      if (explainer && explainers.length < MAX_EXPLAINERS && !explainers.some((e) => e.uid === x['uid'])) explainers.push({ uid: str(x['uid']), id: str(x['id']), label: r.to });
      cands.push({ id: str(x['id']), kind: KIND(r.to), tier: tierOf(KIND(r.to), explainer, closedOf(x)), hops: 1, stamp: str(x['stamp']), why: r.word ?? r.via.toLowerCase(), status: statusOf(x), text: textOf(x) });
    }
  }
  // the second hop: what explains the explainers (rank 1) and what is closely related to them (rank 2)
  for (const e of explainers) {
    for (const r of CONTEXT_TABLE.filter((x) => x.from === e.label && x.rank <= 2)) {
      const h = await readRow(tx, e.uid, r, ref.uid, limit);
      addUnread(KIND(r.to), h.total - h.rows.length);
      for (const x of h.rows) {
        cands.push({ id: str(x['id']), kind: KIND(r.to), tier: tierOf(KIND(r.to), r.rank === 1, closedOf(x)), hops: 2, stamp: str(x['stamp']), why: `${e.id}: ${r.word ?? r.via.toLowerCase()}`, status: statusOf(x), text: textOf(x) });
      }
    }
  }
  // research about the record or one of its explainers: title and summary only, never a README
  const about = [ref.uid, ...explainers.map((e) => e.uid)];
  // a link is an imported ABOUT edge (not dismissed by a person) or a person's "linked" judgement, as researchAbout reads them
  const LINKS = `CALL {
       MATCH (x:Research)-[:ABOUT]->(s:Record) WHERE s.uid IN $about AND coalesce(x.gone, false) = false
         AND NOT EXISTS { MATCH (j:Judgement {kind: 'research-about', verdict: 'dismissed'}) WHERE j.research = x.id AND j.target = s.uid }
       RETURN x, s
       UNION
       MATCH (j:Judgement {kind: 'research-about', verdict: 'linked'}) WHERE j.target IN $about
       MATCH (x:Research {id: j.research}) WHERE coalesce(x.gone, false) = false MATCH (s:Record {uid: j.target})
       RETURN x, s
     }`;
  const research = await tx.all(
    `${LINKS}
     WITH x, min(CASE WHEN s.uid = $uid THEN 1 ELSE 2 END) AS hops, collect(s.id)[0] AS via
     WITH x, hops, via, ${STAMP('x')} AS st ORDER BY hops, st IS NULL, st DESC, x.id DESC LIMIT toInteger($limit)
     RETURN ${FIELDS('x')}, EXISTS { (x)-[:SUPERSEDED_BY]->(:Research) } AS superseded, hops, via`,
    { about, uid: ref.uid, limit },
  );
  const researchTotal = Number((await tx.one(`${LINKS} RETURN count(DISTINCT x) AS c`, { about }))?.['c'] ?? 0);
  addUnread('research', researchTotal - research.length);
  for (const x of research) {
    const title = cleanLine(str(x['title']));
    const sum = cleanLine(str(x['summary']));
    cands.push({ id: str(x['id']), kind: 'research', tier: tierOf('research', false, closedOf(x)), hops: Number(x['hops']), stamp: str(x['stamp']), why: `about ${str(x['via'])}`, status: closedOf(x) ? 'superseded' : 'current', text: sum ? `${title}. ${sum}` : title });
  }
  // the newest notes of a work item: where the last agent left it
  if (label === 'Work') {
    // the next step and the plan are kept on the work item itself; they come before the dated notes
    for (const [key, word, stamp] of [['next', 'next step', '\uffff2'], ['plan', 'plan', '\uffff1']] as const) {
      const v = str(own[key]).trim();
      if (v) cands.push({ id: `${ref.id}/${key}`, kind: 'note', tier: 4, hops: 1, stamp, why: word, status: null, text: cleanLine(v) });
    }
    const notes = await tx.all(
      `MATCH (x:Note)-[:NOTE_ON]->(:Work {uid: $uid}) WITH x, toString(x.at) AS st ORDER BY st IS NULL, st DESC, x.id DESC LIMIT toInteger($limit) RETURN x.id AS id, x.kind AS kind, x.text AS text, x.by AS by, st AS stamp`,
      { uid: ref.uid, limit },
    );
    const total = Number((await tx.one(`MATCH (x:Note)-[:NOTE_ON]->(:Work {uid: $uid}) RETURN count(x) AS c`, { uid: ref.uid }))?.['c'] ?? 0);
    addUnread('note', total - notes.length);
    for (const x of notes) cands.push({ id: str(x['id']), kind: 'note', tier: 4, hops: 1, stamp: str(x['stamp']), why: `${str(x['kind'])} ${str(x['stamp']).slice(0, 10)}${x['by'] ? ` by ${cleanLine(str(x['by']), 40)}` : ''}`, status: null, text: cleanLine(str(x['text'])) });
  }
  const ranked = rank(cands.filter((c) => !(c.kind === kind && c.id === ref.id)));
  const status = statusOf(own);
  return pack({
    id: ref.id,
    kind,
    header: `${kind} ${ref.id}${status ? ` [${status}]` : ''}: ${cleanLine(str(own['title']) || ref.id)}`,
    summary: str(own['summary']).trim() ? cleanLine(str(own['summary'])) : null,
    ranked,
    unread,
    budget,
    max: s.max,
    lineChars: s.lineChars,
  });
}

export async function contextRead(app: App, a: { id: string; budget?: number | null }): Promise<ContextRead> {
  const s = primeSettings(app.config);
  const budget = effectiveBudget(a.budget, s);
  return read(app, (tx) => contextReadTx(tx, String(a.id), budget, s));
}
