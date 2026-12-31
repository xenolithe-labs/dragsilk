// "More is owed on this work" (work state from facts, B): a work item whose commits are all merged is normally past `merged`; a
// multi-part work item (a reform whose first part is merged) is the legitimate exception. This says so, with a reason, as a Judgement
// (in the export, kept by a rebuild of the cache). It is keyed by the newest commit that names the work: when a new commit names the
// work, the acknowledgement lapses by itself and the health check looks at the work again.
import { clean } from '../git/safe.ts';
import { createHash } from 'node:crypto';
import { mutate, type App, type Caller, type Done, type Outcome, type Skipped } from './core.ts';
import { bad, refuse } from './errors.ts';
import { resolveAs } from './ids.ts';
import { createProps, mergeProps } from '../db/write.ts';
import { newestCommitOf } from './work-facts.ts';

const REASON_MAX = 500;
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const jidOf = (slug: string): string => `J-${createHash('sha1').update(JSON.stringify(['work-more-owed', slug])).digest('hex').slice(0, 16)}`;

/** What `undo` restores of the judgement: the old properties, or its absence. */
export async function undoWorkOwed(tx: import('./tx.ts').Tx, u: { id: string; prev: Record<string, unknown> | null }): Promise<string[]> {
  await tx.exec(`MATCH (j:Judgement {id: $id}) DETACH DELETE j`, { id: u.id });
  if (u.prev) await createProps(tx, 'Judgement', u.prev);
  return [];
}

export function setWorkOwed(app: App, a: { id: string; reason?: string | null; clear?: boolean | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const w = await resolveAs(tx, a.id, ['work'], 'id');
    const id = jidOf(w.id);
    const prev = (await tx.one(`MATCH (j:Judgement {id: $id}) RETURN properties(j) AS p`, { id }))?.['p'] as Record<string, unknown> | undefined;
    if (a.clear === true) {
      if (!prev) return { skipped: true, id: w.id, message: `${w.id} has no "more is owed" note` };
      await tx.exec(`MATCH (j:Judgement {id: $id}) DETACH DELETE j`, { id });
      return { action: 'work.owed.clear', summary: `${ctx.by} took away the "more is owed" note of ${w.id}`, from: str(prev['note']), to: null, touched: [w.uid], undo: ctx.isOwner ? { t: 'work.owed', id, prev } : undefined };
    }
    const reason = clean(a.reason ?? '', REASON_MAX + 1).trim();
    if (reason === '') return bad('a reason is needed: say what is still owed on this work');
    if (reason.length > REASON_MAX) return bad(`the reason is at most ${REASON_MAX} characters`);
    const sha = await newestCommitOf(tx, w.id);
    if (sha === null) return refuse(`no commit names ${w.id}: there is nothing merged to say more is owed on`);
    await mergeProps(tx, 'Judgement', 'id', id, { id, kind: 'work-more-owed', verdict: 'owed', slug: w.id, sha, note: reason, by: ctx.by, at: ctx.now });
    return { action: 'work.owed', summary: `${ctx.by} said more is owed on ${w.id}: ${clean(reason, 120)}`, from: prev ? str(prev['note']) : null, to: reason, touched: [w.uid], undo: ctx.isOwner ? { t: 'work.owed', id, prev: prev ?? null } : undefined };
  });
}
