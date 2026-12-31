// I-117: dependencies between work items and the ready read. Design: docs/protocol.md.
//   addDependency     (a)-[:DEPENDS_ON]->(b): a cannot start before b has finished. A cycle is refused.
//   removeDependency  takes the edge away.
//   readyWork         the work items that can start now: open, before `merged`, nobody holds them (src/graph/claim-rule.ts),
//                     and no dependency still open.
// Each mutation runs in the one transaction of `mutate`, under the counter lock every mutation takes, so the "already
// there" and cycle checks cannot race another write.
import { mutate, read, type App, type Caller, type Done, type Outcome, type Skipped } from './core.ts';
import { Refusal, bad, notFound, refuse } from './errors.ts';
import { resolveAs } from './ids.ts';
import { isClaimed } from './claim-rule.ts';
import { FINISHED_STATES, OPEN_STAGES, READY_STATES } from '../lib/ready-rule.ts';
import type { Tx } from './tx.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const shown = (v: unknown): string => String(v).replace(/[\u0000-\u001f]/g, ' ').slice(0, 80);

async function workOf(tx: Tx, id: unknown, what: string): Promise<{ id: string; uid: string }> {
  try {
    return await resolveAs(tx, id, ['work'], 'id');
  } catch (e) {
    if (e instanceof Refusal && e.code === 'NOT_FOUND') return notFound(`${what}: unknown work item "${shown(id)}"`);
    throw e;
  }
}

export function addDependency(app: App, a: { id: string; on: string; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const w = await workOf(tx, a.id, 'id');
    const on = await workOf(tx, a.on, 'on');
    if (w.id === on.id) return bad(`${w.id} cannot depend on itself`);
    const had = await tx.one(`MATCH (:Work {id: $w})-[:DEPENDS_ON]->(:Work {id: $on}) RETURN 1 AS x`, { w: w.id, on: on.id });
    if (had) return { skipped: true, id: w.id, message: `${w.id} already depends on ${on.id}` };
    // a path on -> ... -> w would close a cycle with the new edge w -> on
    const loop = await tx.one(
      `MATCH (b:Work {id: $on}), (a:Work {id: $w}) MATCH p = shortestPath((b)-[:DEPENDS_ON*]->(a)) RETURN [n IN nodes(p) | n.id] AS path`,
      { w: w.id, on: on.id },
    );
    if (loop) return refuse(`${w.id} cannot depend on ${on.id}: it would make a cycle (${cycleWords((loop['path'] as unknown[]).map(str))})`);
    await tx.exec(
      `MATCH (a:Work {id: $w}), (b:Work {id: $on}) CREATE (a)-[:DEPENDS_ON {since: datetime($now), by: $by}]->(b) SET a.updated = datetime($now)`,
      { w: w.id, on: on.id, now: ctx.now, by: ctx.by },
    );
    return { action: 'work.depends', summary: `${w.id} depends on ${on.id}`, from: null, to: on.id, id: w.id, touched: [w.uid, on.uid] };
  });
}

/** "b depends on c, which depends on a": the path the database found, in words. */
export function cycleWords(path: readonly string[]): string {
  if (path.length < 2) return path.join('');
  return path.slice(2).reduce((s, id) => `${s}, which depends on ${id}`, `${path[0]} depends on ${path[1]}`);
}

export function removeDependency(app: App, a: { id: string; on: string; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const w = await workOf(tx, a.id, 'id');
    const on = await workOf(tx, a.on, 'on');
    const gone = await tx.one(
      `MATCH (a:Work {id: $w})-[e:DEPENDS_ON]->(:Work {id: $on}) DELETE e SET a.updated = datetime($now) RETURN 1 AS x`,
      { w: w.id, on: on.id, now: ctx.now },
    );
    if (!gone) return { skipped: true, id: w.id, message: `${w.id} does not depend on ${on.id}` };
    return { action: 'work.depends-remove', summary: `${w.id} no longer depends on ${on.id}`, from: on.id, to: null, id: w.id, touched: [w.uid, on.uid] };
  });
}

export interface ReadyRow {
  id: string;
  title: string;
  stage: string;
  state: string;
  /** The work's release as every reader shows it: its item's release, else the stored one. */
  release: string | null;
  item: string | null;
  /** Its dependencies, all finished (else it would not be ready). */
  dependsOn: string[];
  /** How many open work items wait on this one. */
  unblocks: number;
}

/** The work items that can start now (docs/protocol.md). */
export function readyWork(app: App): Promise<ReadyRow[]> {
  return read(app, async (tx) => {
    const rows = await tx.all(
      `MATCH (w:Work)
       WHERE w.state IN $ready AND w.stage IN $open AND coalesce(w.archived, false) = false AND coalesce(w.fromCommit, false) = false
         AND NOT EXISTS {
           MATCH (w)-[:DEPENDS_ON]->(d:Work)
           WHERE NOT d.state IN $finished AND d.stage IN $open AND coalesce(d.archived, false) = false
         }
       OPTIONAL MATCH (w)-[:BUILDS]->(i:Item)
       OPTIONAL MATCH (i)-[:IN_RELEASE]->(ri:Release)
       OPTIONAL MATCH (w)-[:FOR_RELEASE]->(rf:Release)
       WITH w, head(collect(DISTINCT i.id)) AS item, head(collect(DISTINCT coalesce(ri.id, rf.id))) AS release
       RETURN properties(w) AS props, item, release,
              [(w)-[:DEPENDS_ON]->(d:Work) | d.id] AS deps,
              COUNT { (w)<-[:DEPENDS_ON]-(x:Work) WHERE x.state IN $ready AND x.stage IN $open AND coalesce(x.archived, false) = false } AS unblocks
       ORDER BY release, w.id`,
      { ready: [...READY_STATES], open: [...OPEN_STAGES], finished: [...FINISHED_STATES] },
    );
    const now = new Date();
    return rows
      .filter((r) => !isClaimed(r['props'] as Record<string, unknown>, now))
      .map((r): ReadyRow => {
        const p = r['props'] as Record<string, unknown>;
        return {
          id: str(p['id']),
          title: str(p['title']),
          stage: str(p['stage']),
          state: str(p['state']),
          release: r['release'] == null ? null : str(r['release']),
          item: r['item'] == null ? null : str(r['item']),
          dependsOn: (r['deps'] as unknown[]).map(str).sort(),
          unblocks: Number(r['unblocks'] ?? 0),
        };
      });
  });
}
