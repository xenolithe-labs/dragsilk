// Work state from facts, A: a work item whose every commit is held by a release tag is released. The sync sets stage `released` and
// state `done`, as its own change ("by the sync, from tag v0.7.1") that the owner can undo like the other changes the sync and the
// agents make on purpose (`undoAgentChange`, History). It never touches work at a stage before `merged` (the stages before the merge are
// judgement), work that was dropped or archived, or work with no commit that names it.
//
// After an undo it does not fire again for the same tags: the undone change keeps, in its undo plan, every tag that held all of the work's
// commits at that time (the change is in the export, so this survives a rebuild of the cache). A tag that appears later, or a commit that
// brings the work into another tag, is not in that list: the sync then acts again.
import { mutate, read, type App, type Outcome, type Skipped } from '../graph/core.ts';
import { loadFacts, stageIndex } from '../graph/work-facts.ts';
import { STAGES } from '../graph/work.ts';
import type { Tx } from '../graph/tx.ts';

export const AUTO_RELEASE_BY = 'sync';
export const AUTO_RELEASE_ACTION = 'work.autoRelease';
const MERGED_AT = STAGES.indexOf('merged');
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

export interface AutoReleasePlan {
  t: 'work.autoRelease';
  slug: string;
  tag: string;
  /** Every tag (`repo:tag`) that held all of the work's commits when the sync acted. */
  tags: string[];
  prev: { stage: string; state: string; waitingOn: string | null; waitingNote: string | null };
}

/** For each work item, the tags (`repo:tag`) of the changes of this kind that the owner undid. */
async function undoneTags(tx: Tx): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  for (const r of await tx.all(`MATCH (c:Change {action: $action}) WHERE coalesce(c.undone, false) = true MATCH (c)-[:CHANGED]->(w:Work) RETURN w.id AS w, c.undo AS undo`, { action: AUTO_RELEASE_ACTION })) {
    try {
      const plan = JSON.parse(str(r['undo'])) as Partial<AutoReleasePlan>;
      const set = out.get(str(r['w'])) ?? new Set<string>();
      for (const t of plan.tags ?? []) set.add(t);
      out.set(str(r['w']), set);
    } catch {
      /* a plan that does not read blocks nothing */
    }
  }
  return out;
}

export interface ReleaseCandidate {
  slug: string;
  /** The tags (`repo:tag`) that hold every commit of the work and that it may be released from (see `releasable` in the facts). */
  tags: string[];
  /** The tag the change names: the earliest one; after an undo, the newest one the owner did not see. */
  tag: string;
}

/** The work the sync would set to released now: the same rule the sync acts on, readable without acting (`dragsilk doctor` lists it). */
export async function releaseCandidates(app: App, tx: Tx): Promise<ReleaseCandidate[]> {
  const { facts, works } = await loadFacts(app, tx);
  const blocked = await undoneTags(tx);
  const found: ReleaseCandidate[] = [];
  for (const [slug, f] of facts) {
    const w = works.get(slug)!;
    if (w.archived || w.state === 'dropped' || w.stage === 'released' || stageIndex(w.stage) < MERGED_AT) continue;
    if (f.commits === 0 || f.releasable.length === 0) continue;
    const seen = blocked.get(slug);
    if (seen && f.releasable.every((t) => seen.has(t))) continue;
    const fresh = seen ? f.releasable.filter((t) => !seen.has(t)) : f.releasable;
    const named = seen ? fresh[fresh.length - 1]! : f.releasable[0]!;
    found.push({ slug, tags: f.tags, tag: named.slice(named.indexOf(':') + 1) });
  }
  return found;
}

/** The tags (`repo:tag`) that hold every commit of a work item now: what an undo remembers, so that it is not reverted by a tag that already exists. */
export async function tagsHolding(app: App, tx: Tx, slug: string): Promise<string[]> {
  return (await loadFacts(app, tx)).facts.get(slug)?.tags ?? [];
}

/** The slugs the sync released in this run (none when the setting `auto_release` is false). */
export async function autoRelease(app: App): Promise<string[]> {
  if (app.config.auto_release === false) return [];
  const candidates = await read(app, (tx) => releaseCandidates(app, tx));
  const done: string[] = [];
  for (const c of candidates) {
    const made = await mutate(
      app,
      { by: AUTO_RELEASE_BY },
      async (tx, ctx): Promise<Outcome | Skipped> => {
        const cur = await tx.one(`MATCH (w:Work {id: $id}) RETURN w.stage AS stage, w.state AS state, w.waitingOn AS on, w.waitingNote AS note, w.uid AS uid`, { id: c.slug });
        if (!cur || str(cur['stage']) === 'released' || stageIndex(str(cur['stage'])) < MERGED_AT || str(cur['state']) === 'dropped') return { skipped: true, id: c.slug };
        const tag = c.tag;
        await tx.exec(
          `MATCH (w:Work {id: $id}) SET w.stage = 'released', w.state = 'done', w.updated = datetime($now) REMOVE w.waitingOn, w.waitingNote
           WITH w OPTIONAL MATCH (w)-[o:AT_STAGE]->() DELETE o WITH w MATCH (s:Stage {id: 'released'}) CREATE (w)-[:AT_STAGE {since: datetime($now)}]->(s)`,
          { id: c.slug, now: ctx.now },
        );
        await tx.exec(`MATCH (w:Work {id: $id}) CREATE (n:Note {id: $nid, kind: 'log', text: $text, at: datetime($now), by: $by}) CREATE (n)-[:NOTE_ON]->(w)`, {
          id: c.slug,
          nid: `NT-${ctx.n}`,
          text: `stage released, done, by the sync, from tag ${tag}`,
          now: ctx.now,
          by: ctx.by,
        });
        const plan: AutoReleasePlan = { t: 'work.autoRelease', slug: c.slug, tag, tags: c.tags, prev: { stage: str(cur['stage']), state: str(cur['state']), waitingOn: cur['on'] == null ? null : str(cur['on']), waitingNote: cur['note'] == null ? null : str(cur['note']) } };
        return {
          action: AUTO_RELEASE_ACTION,
          summary: `${c.slug} set to released, done, by the sync, from tag ${tag}: every commit that names it is in the tag`,
          from: str(cur['stage']),
          to: 'released',
          id: c.slug,
          touched: [str(cur['uid'])],
          undo: plan,
        };
      },
      { kind: 'sync' },
    );
    if (made.change) done.push(c.slug);
  }
  return done;
}

/** The owner's undo of one of these changes: the stage, state and waiting note come back; nothing is put back when somebody moved the work since. */
export async function undoAutoRelease(tx: Tx, u: AutoReleasePlan): Promise<string[]> {
  const cur = await tx.one(`MATCH (w:Work {id: $id}) RETURN w.stage AS stage, w.state AS state, w.uid AS uid`, { id: u.slug });
  if (!cur) return [];
  if (str(cur['stage']) !== 'released' || str(cur['state']) !== 'done') throw new Error(`${u.slug} was changed after the sync released it (it is at ${str(cur['stage'])}, ${str(cur['state'])}): nothing was changed back`);
  await tx.exec(
    `MATCH (w:Work {id: $id}) SET w.stage = $stage, w.state = $state, w.waitingOn = $on, w.waitingNote = $note, w.updated = datetime()
     WITH w OPTIONAL MATCH (w)-[o:AT_STAGE]->() DELETE o WITH w MATCH (s:Stage {id: $stage}) CREATE (w)-[:AT_STAGE {since: datetime()}]->(s)`,
    { id: u.slug, stage: u.prev.stage, state: u.prev.state, on: u.prev.waitingOn, note: u.prev.waitingNote },
  );
  return [str(cur['uid'])];
}
