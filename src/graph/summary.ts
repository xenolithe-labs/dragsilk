// Summary and context on a record (W210 a, W211 a, W212 a). A summary says what the record is, in a line; a context says why it
// exists, in two parts. Creating a decision, item, work item, release or initiative is refused without a summary; `setSummary`
// (dragsilk set) fills or changes either on any of those records. summarySource says who wrote the summary.
import { mutate, noteText, type App, type Caller, type Ctx, type Done, type Outcome, type Skipped } from './core.ts';
import { bad, notFound, refuse } from './errors.ts';
import { resolve } from './ids.ts';
import { contextProblem, summaryProblem, type SummarySource } from '../lib/summary.ts';
import type { Tx } from './tx.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

export interface SummaryArgs {
  summary?: string | null | undefined;
  context?: string | null | undefined;
  /** Code inside the server only (never a GraphQL argument): a migration or an import that makes a record with no line to give. */
  summaryExempt?: boolean | undefined;
}

/** Who wrote it: the owner's page = a person; an agent's call = an agent; the sync and the import = a rule. */
export const sourceOf = (ctx: Pick<Ctx, 'isOwner' | 'kind'>): SummarySource => (ctx.isOwner ? 'person' : ctx.kind === 'agent' ? 'agent' : 'rule');

/**
 * The summary and context a new record is made with. Refused without a summary, naming the flag that gives one; refused
 * when the summary repeats the title, runs over a line or 240 characters, or the context lacks a part.
 */
export function takeSummary(ctx: Ctx, a: SummaryArgs, title: string, what: string, opts: { contextRule?: boolean } = {}): { summary: string | null; context: string | null; source: SummarySource | null } {
  const given = typeof a.summary === 'string' ? a.summary.trim() : '';
  const context = a.context == null || String(a.context).trim() === '' ? null : (noteText(a.context, 'context', 50000) ?? '').trim();
  if (given === '') {
    if (a.summaryExempt === true) return { summary: null, context, source: null };
    return bad(`${/^[aeiou]/.test(what) ? 'an' : 'a'} ${what} needs a summary: say in one line what it is, at most 240 characters (--summary "…", or "summary" in the call)`);
  }
  const p = summaryProblem(given, title);
  if (p) return bad(p);
  if (context !== null && opts.contextRule !== false) {
    const c = contextProblem(context);
    if (c) return bad(c);
  }
  return { summary: given, context, source: sourceOf(ctx) };
}

const KINDS = ['release', 'initiative', 'item', 'work', 'decision'] as const;

/** `dragsilk set <id> --summary "…" [--context "…"]`: the summary and the context of a release, initiative, item, work item or decision. */
export function setSummary(app: App, a: { id: string; summary?: string | null; context?: string | null; replace?: boolean | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const ref = await resolve(tx, a.id);
    if (!(KINDS as readonly string[]).includes(ref.kind)) return refuse(`${ref.id} is a ${ref.kind}: a summary is kept on a release, initiative, item, work item or decision`);
    const cur = (await tx.one(`MATCH (n:Record {uid: $uid}) RETURN n.title AS title, n.summary AS summary, n.summarySource AS source, n.context AS context`, { uid: ref.uid }))!;
    if (a.summary == null && a.context == null) return bad('give --summary, --context or both');
    const title = str(cur['title']) || ref.id;
    const sets: Record<string, string | null> = {};
    // M7: a summary a person wrote is the person's: an agent or a rule overwrites it only when the call says so, and then it is recorded and undoable
    const overPerson = a.summary != null && str(cur['summary']).trim() !== '' && str(cur['source']) === 'person' && sourceOf(ctx) !== 'person' && str(cur['summary']).trim() !== a.summary.trim();
    if (overPerson && a.replace !== true) return refuse(`the summary of ${ref.id} was written by a person: it is not overwritten unless you say so (replace: true, or --replace on dragsilk set). The change is then recorded, listed by dragsilk doctor, and the owner can undo it`);
    if (a.summary != null) {
      const p = summaryProblem(a.summary, title);
      if (p) return bad(p);
      sets['summary'] = a.summary.trim();
      sets['summarySource'] = sourceOf(ctx);
    }
    if (a.context != null) {
      if (ref.kind === 'decision') return refuse('a decision keeps its reason in its context: change it with dragsilk decision <W-id> --context "…"');
      if (ref.kind === 'release' || ref.kind === 'initiative') return refuse(`a ${ref.kind} has a summary but no context (its goal and note say the rest)`);
      const t = (noteText(a.context, 'context', 50000) ?? '').trim();
      const p = contextProblem(t);
      if (p) return bad(p);
      sets['context'] = t;
    }
    const changed = Object.entries(sets).filter(([k, v]) => str(cur[k === 'summarySource' ? 'source' : k]) !== v);
    if (changed.length === 0) return { skipped: true, id: ref.id, message: `${ref.id} already says that` };
    await tx.exec(`MATCH (n:Record {uid: $uid}) SET n.summary = coalesce($summary, n.summary), n.summarySource = coalesce($source, n.summarySource), n.context = coalesce($context, n.context)`, { uid: ref.uid, summary: sets['summary'] ?? null, source: sets['summarySource'] ?? null, context: sets['context'] ?? null });
    const prev = { summary: cur['summary'] ?? null, summarySource: cur['source'] ?? null, context: cur['context'] ?? null };
    const replaced = overPerson && sets['summary'] != null;
    return {
      action: replaced ? 'summary.replace' : 'summary.set',
      summary: `${ctx.by} ${replaced ? 'replaced the summary a person wrote on' : 'set the'} ${replaced ? ref.id : `${[sets['summary'] != null ? 'summary' : '', sets['context'] != null ? 'context' : ''].filter(Boolean).join(' and ')} of ${ref.id}`}`,
      from: prev,
      to: sets,
      id: ref.id,
      touched: [ref.uid],
      undo: ctx.isOwner || replaced ? { t: 'summary', uid: ref.uid, prev } : undefined,
    };
  });
}

export async function undoSummary(tx: Tx, u: { uid: string; prev: { summary: string | null; summarySource: string | null; context: string | null } }): Promise<string[]> {
  if (!(await tx.one(`MATCH (n:Record {uid: $uid}) RETURN 1 AS x`, { uid: u.uid }))) return notFound(`${u.uid} is gone: nothing was changed back`);
  await tx.exec(`MATCH (n:Record {uid: $uid}) SET n.summary = $summary, n.summarySource = $source, n.context = $context`, { uid: u.uid, summary: u.prev.summary, source: u.prev.summarySource, context: u.prev.context });
  return [u.uid];
}
