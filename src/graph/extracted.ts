// Extracted facts (I-133, D723 = W262 c). A fact a language model wrote from text: an agent reads a source (a comment, a decision,
// research, an item...), asks its model, and WRITES what came out through `dragsilk extracted add`. The tracker calls no model and makes
// no network call; it stores the fact, marks it, shows it beside the record, and keeps it out of everything typed.
//
// THE HARD RULES:
//   - A fact is an `Extracted` node: its own label, NO `Record` label, NO uid, NO edge. Subject, object and source are record uids
//     held as properties, so no typed read, walk, count, doctor list, roadmap or release bar can reach one (they match `Record`,
//     typed labels and edges). The test test/extracted-facts.test.ts proves typed reads are byte-identical with and without facts.
//   - A change made here touches no record (`touched: []`): the subject's history, work facts and turns do not move. The change
//     log (dragsilk feed, History) is the one place an add, a confirm or a dismiss shows, as every write does.
//   - Always labelled "extracted": every row this module answers carries `label: 'extracted'`.
//   - The owner may confirm a fact (state `confirmed`, nothing more: it never becomes a typed record) or dismiss it. The agent that
//     extracted a fact may dismiss its own. Nothing is deleted: a dismissed fact is closed and stays in the export.
//   - The statement and the quote go through the read gate's secret net (src/lib/read-gate.ts `gateText`) on the way in (a hit is
//     refused, naming the rule and the line, never the text) and again on the way out (a newer gate withholds what an older one let in).
import { gateText } from '../lib/read-gate.ts';
import { agentOnly, lineText, mutate, noteText, read, type App, type Caller, type Done, type Outcome, type Skipped } from './core.ts';
import { bad, notFound, refuse } from './errors.ts';
import { resolve } from './ids.ts';
import type { Row, Tx } from './tx.ts';

export const EXTRACTED_RE = /^X-\d{3,}$/;
export const EXTRACTED_STATES = ['extracted', 'confirmed', 'dismissed'] as const;
export type ExtractedState = (typeof EXTRACTED_STATES)[number];
const COMMENT_RE = /^CM-\d+$/;
const LINES_RE = /^\d{1,7}(?:-\d{1,7})?$/;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/ -]{0,119}$/;

export const MAX_STATEMENT = 500;
/** What a read shows in place of a statement the secret net withholds on the way out. */
export const EXTRACTED_WITHHELD = 'This fact is not shown: it looks like it holds a secret';
export const MAX_QUOTE = 2000;
const MAX_LIST = 500;

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const kindOfUid = (uid: string): string => uid.slice(0, uid.indexOf(':'));
const idOfUid = (uid: string): string => uid.slice(uid.indexOf(':') + 1);
const norm = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** The uid of a record id the caller gave: any record `resolve` knows, or a comment (CM-12). */
async function recordUid(tx: Tx, raw: unknown, what: string): Promise<string> {
  if (typeof raw === 'string' && COMMENT_RE.test(raw.trim())) {
    const id = raw.trim();
    const hit = await tx.one(`MATCH (c:Comment {id: $id}) RETURN c.uid AS uid`, { id });
    return hit ? str(hit['uid']) : notFound(`unknown comment "${id}"`);
  }
  return (await resolve(tx, raw, what)).uid;
}

/** Refuse a text the secret net catches: the rule and the line, never the text. Returns the text as the page draws it. */
function gated(text: string, what: string): string {
  const g = gateText(text);
  if (g.finding !== null) return refuse(`"${what}" looks like it holds a secret (rule ${g.finding.rule}, line ${g.finding.line}): nothing was saved. Extracted text is shown on the page; leave the value out.`);
  return g.text;
}

/** Whether the quote is in the text the tracker holds for the source (a comment's text, a record's title, description, context...). Null: the tracker holds no text for it (research text lives in its file). */
async function quoteSeen(tx: Tx, sourceUid: string, quote: string): Promise<boolean | null> {
  const r = await tx.one(
    `MATCH (n:Record {uid: $uid}) RETURN [x IN [n.text, n.title, n.description, n.context, n.summary, n.goal, n.brief, n.plan, n.answerNote, n.note] WHERE x IS NOT NULL | toString(x)] AS texts`,
    { uid: sourceUid },
  );
  const texts = ((r?.['texts'] as unknown[] | undefined) ?? []).map(str).filter((t) => t !== '');
  if (texts.length === 0) return null;
  const q = norm(quote);
  return texts.some((t) => norm(t).includes(q));
}

async function nextId(tx: Tx): Promise<string> {
  await tx.exec(`MERGE (c:Counter {id: 'extracted'}) ON CREATE SET c.value = 0, c.lock = 0`);
  const r = await tx.one(`MATCH (c:Counter {id: 'extracted'}) SET c.value = c.value + 1 RETURN c.value AS v`);
  return `X-${String(r?.['v']).padStart(3, '0')}`;
}

export interface AddArgs {
  subject: string;
  statement: string;
  object?: string | null;
  source: string;
  quote?: string | null;
  lines?: string | null;
  model: string;
  caller: Caller;
}

/** `addExtractedFact`: agents only. Answers the new id (X-001); the same fact from the same agent and source again is skipped. */
export function addExtractedFact(app: App, a: AddArgs): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    agentOnly(ctx, 'writing an extracted fact');
    const statement = gated(lineText(a.statement, 'statement', MAX_STATEMENT), 'statement');
    const model = lineText(a.model, 'model', 120);
    if (!MODEL_RE.test(model)) return bad('"model" is the name of the model that extracted the fact (letters, digits, . _ : @ / - and blanks)');
    const quoteIn = noteText(a.quote ?? undefined, 'quote', MAX_QUOTE)?.trim() || null;
    const quote = quoteIn === null ? null : gated(quoteIn, 'quote');
    const lines = a.lines == null || a.lines === '' ? null : str(a.lines).trim();
    if (lines !== null) {
      if (!LINES_RE.test(lines)) return bad('"lines" is a line or a line range of the source, like 12 or 12-18');
      const [from, to] = lines.split('-').map(Number);
      if (from! < 1 || (to !== undefined && to < from!)) return bad('"lines" starts at line 1 and the range does not run backwards');
    }
    if (quote === null && lines === null) return bad('say where in the source the fact was read: give "quote" (the words) or "lines" (12-18), or both');
    const subject = await recordUid(tx, a.subject, 'subject');
    const object = a.object == null || a.object === '' ? null : await recordUid(tx, a.object, 'object');
    const source = await recordUid(tx, a.source, 'source');
    const seen = quote === null ? null : await quoteSeen(tx, source, quote);
    const dup = await tx.one(
      `MATCH (x:Extracted {subject: $subject, statement: $statement, source: $source, by: $by}) WHERE coalesce(x.object, '') = $object RETURN x.id AS id`,
      { subject, statement, source, by: ctx.by, object: object ?? '' },
    );
    if (dup) return { skipped: true, id: str(dup['id']), message: `${str(dup['id'])} already holds this fact` };
    const id = await nextId(tx);
    await tx.exec(
      `CREATE (x:Extracted {id: $id, statement: $statement, subject: $subject, source: $source, by: $by, model: $model, at: datetime($now), state: 'extracted'})
       SET x.object = $object, x.quote = $quote, x.lines = $lines, x.quoteSeen = $seen`,
      { id, statement, subject, source, by: ctx.by, model, now: ctx.now, object, quote, lines, seen },
    );
    const short = statement.length > 120 ? `${statement.slice(0, 120)}...` : statement;
    return { action: 'extracted.add', summary: `${ctx.by} wrote extracted fact ${id} about ${idOfUid(subject)} (model ${model}, from ${idOfUid(source)}): ${short}`, from: null, to: statement, id, touched: [] };
  });
}

function setState(app: App, a: { id: string; note?: string | null; caller: Caller }, to: 'confirmed' | 'dismissed'): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const id = str(a.id).trim();
    if (!EXTRACTED_RE.test(id)) return bad(`"${id.slice(0, 40)}" is not an extracted fact (X-001)`);
    const note = noteText(a.note ?? undefined, 'note', 1000)?.trim() || null;
    if (note !== null) gated(note, 'note');
    const cur = await tx.one(`MATCH (x:Extracted {id: $id}) RETURN x.state AS state, x.by AS by, x.stateBy AS stateBy`, { id });
    if (!cur) return notFound(`unknown extracted fact ${id}`);
    if (to === 'confirmed' && !ctx.isOwner) return refuse(`only the owner can confirm an extracted fact; the owner confirms ${id} on the record's page (section "Extracted (not typed)")`);
    if (to === 'dismissed' && !ctx.isOwner && ctx.by !== str(cur['by'])) return refuse(`only the owner or the agent that wrote ${id} (${str(cur['by'])}) can dismiss it`);
    if (str(cur['state']) === to) return { skipped: true, id, message: `${id} is already ${to}` };
    if (!ctx.isOwner && str(cur['state']) !== 'extracted') return refuse(`${id} is ${str(cur['state'])} by ${str(cur['stateBy']) || 'the owner'}: only the owner can change it`);
    await tx.exec(`MATCH (x:Extracted {id: $id}) SET x.state = $to, x.stateBy = $by, x.stateAt = datetime($now), x.stateNote = $note`, { id, to, by: ctx.by, now: ctx.now, note });
    const verb = to === 'confirmed' ? 'confirmed' : 'dismissed';
    return { action: `extracted.${to === 'confirmed' ? 'confirm' : 'dismiss'}`, summary: `${ctx.by} ${verb} extracted fact ${id}${note ? `: ${note.slice(0, 200)}` : ''}`, from: cur['state'], to, id, touched: [] };
  });
}

/** `confirmExtractedFact`: the owner only. The fact is `confirmed` and nothing more: it stays out of every typed read. */
export const confirmExtractedFact = (app: App, a: { id: string; note?: string | null; caller: Caller }): Promise<Done> => setState(app, a, 'confirmed');
/** `dismissExtractedFact`: the owner, or the agent that wrote the fact while the owner has not judged it. */
export const dismissExtractedFact = (app: App, a: { id: string; note?: string | null; caller: Caller }): Promise<Done> => setState(app, a, 'dismissed');

export interface ExtractedRef {
  id: string;
  kind: string;
}
export interface ExtractedRow {
  id: string;
  /** Always `extracted`: the class of the fact, so no reader can take it for a typed record. */
  label: 'extracted';
  statement: string;
  subject: ExtractedRef;
  object: ExtractedRef | null;
  source: ExtractedRef;
  quote: string | null;
  lines: string | null;
  /** The quote was found in the text the tracker holds for the source; null when the tracker holds none (research lives in its file). */
  quoteSeen: boolean | null;
  by: string;
  model: string;
  at: string;
  state: ExtractedState;
  stateBy: string | null;
  stateAt: string | null;
  stateNote: string | null;
  /** The rule of the secret net that withheld the statement and quote on the way out, or null. */
  withheld: string | null;
}

const ref = (uid: string): ExtractedRef => ({ id: idOfUid(uid), kind: kindOfUid(uid) });
const iso = (v: unknown): string | null => (v == null ? null : str(v));

/** One stored row as the reads give it: the secret net runs again on the way out. */
export function rowOf(r: Row): ExtractedRow {
  const statement = gateText(str(r['statement']));
  const quote = r['quote'] == null ? null : gateText(str(r['quote']));
  const note = r['stateNote'] == null ? null : gateText(str(r['stateNote']));
  const hit = statement.finding ?? quote?.finding ?? note?.finding ?? null;
  return {
    id: str(r['id']),
    label: 'extracted',
    statement: hit ? EXTRACTED_WITHHELD : statement.text,
    subject: ref(str(r['subject'])),
    object: r['object'] == null ? null : ref(str(r['object'])),
    source: ref(str(r['source'])),
    quote: hit || quote === null ? null : quote.text,
    lines: r['lines'] == null ? null : str(r['lines']),
    quoteSeen: typeof r['quoteSeen'] === 'boolean' ? r['quoteSeen'] : null,
    by: str(r['by']),
    model: str(r['model']),
    at: str(r['at']),
    state: (EXTRACTED_STATES as readonly string[]).includes(str(r['state'])) ? (str(r['state']) as ExtractedState) : 'extracted',
    stateBy: r['stateBy'] == null ? null : str(r['stateBy']),
    stateAt: iso(r['stateAt']),
    stateNote: hit || note === null ? null : note.text,
    withheld: hit ? hit.rule : null,
  };
}

export interface ListArgs {
  about?: string | null;
  state?: string | null;
  limit?: number | null;
}

/**
 * `Query.extractedFacts`: facts about a record (as subject or object, or read from it as source), newest first. `state` = extracted |
 * confirmed | dismissed | all; the default leaves the dismissed out. This read and the page's section are the only places facts are shown.
 */
export function extractedFacts(app: App, a: ListArgs): Promise<ExtractedRow[]> {
  return read(app, async (tx) => {
    const state = a.state == null || a.state === '' ? 'open' : str(a.state);
    if (state !== 'open' && state !== 'all' && !(EXTRACTED_STATES as readonly string[]).includes(state)) return bad(`"state" is one of: ${EXTRACTED_STATES.join(', ')}, all`);
    const limit = a.limit == null ? 200 : Math.trunc(Number(a.limit));
    if (!Number.isFinite(limit) || limit < 1 || limit > MAX_LIST) return bad(`"limit" is 1 to ${MAX_LIST}`);
    const uid = a.about == null || a.about === '' ? null : await recordUid(tx, a.about, 'about');
    const rows = await tx.all(
      `MATCH (x:Extracted)
       WHERE ($uid IS NULL OR x.subject = $uid OR x.object = $uid OR x.source = $uid)
         AND ($state = 'all' OR ($state = 'open' AND x.state <> 'dismissed') OR x.state = $state)
       RETURN x.id AS id, x.statement AS statement, x.subject AS subject, x.object AS object, x.source AS source, x.quote AS quote, x.lines AS lines,
              x.quoteSeen AS quoteSeen, x.by AS by, x.model AS model, toString(x.at) AS at, x.state AS state, x.stateBy AS stateBy,
              toString(x.stateAt) AS stateAt, x.stateNote AS stateNote
       ORDER BY x.at DESC, x.id DESC LIMIT toInteger($limit)`,
      { uid, state, limit },
    );
    return rows.map(rowOf);
  });
}
