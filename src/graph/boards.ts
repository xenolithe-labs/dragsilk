// The read models of round 3: the Initiatives tab, one initiative, the releases, the Roadmap in the release's order and
// History. One place counts and orders, so the page and `dragsilk` show the same numbers. Plain Cypher reads.
import { read, type App } from './core.ts';
import { bad } from './errors.ts';
import { INITIATIVE_RE, resolveAs } from './ids.ts';
import { derivedWorkRelease, isShelf } from './groups.ts';
import { blockersIn, openOwnerChanges } from './history.ts';
import type { Row, Tx } from './tx.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v));
const orNull = (v: unknown): string | null => (v == null || v === '' ? null : str(v));

interface Counts {
  planned: number;
  inProgress: number;
  done: number;
  dropped: number;
  total: number;
  k: number;
}

function counts(statuses: string[]): Counts {
  const c = { planned: 0, inProgress: 0, done: 0, dropped: 0 };
  for (const s of statuses) {
    if (s === 'planned') c.planned++;
    else if (s === 'in-progress') c.inProgress++;
    else if (s === 'done') c.done++;
    else if (s === 'dropped') c.dropped++;
  }
  const total = statuses.length;
  return { ...c, total, k: total - c.dropped };
}

const ITEM_ROWS = `
  MATCH (i:Item) OPTIONAL MATCH (i)-[ir:IN_RELEASE]->(r:Release) OPTIONAL MATCH (i)-[ii:IN_INITIATIVE]->(p:Initiative)
  OPTIONAL MATCH (i)-[:IN_INITIATIVE]->(:Initiative)-[g:GROUP_IN]->(r)
  RETURN i.id AS id, i.title AS title, i.status AS status, r.id AS release, p.id AS initiative, ii.position AS step,
         CASE WHEN g IS NULL THEN ir.position ELSE g.position END AS position, ir.position AS ownPosition,
         COUNT { (i)<-[:BUILDS]-(:Work) } AS workCount`;

interface ItemRowT {
  id: string;
  title: string;
  status: string;
  release: string | null;
  initiative: string | null;
  step: number | null;
  position: number | null;
  workCount: number;
}

const toItem = (r: Row): ItemRowT => ({
  id: str(r['id']),
  title: str(r['title']),
  status: str(r['status']),
  release: orNull(r['release']),
  initiative: orNull(r['initiative']),
  step: r['step'] == null ? null : num(r['step']),
  position: r['position'] == null ? null : num(r['position']),
  workCount: num(r['workCount']),
});

async function allItems(tx: Tx): Promise<ItemRowT[]> {
  return (await tx.all(ITEM_ROWS)).map(toItem);
}

interface Rel {
  id: string;
  title: string | null;
  note: string | null;
  kind: string;
  status: string;
  position: number;
}

async function releases(tx: Tx): Promise<Rel[]> {
  const rows = await tx.all(`MATCH (r:Release) RETURN r.id AS id, r.title AS title, r.note AS note, r.kind AS kind, r.status AS status, r.position AS position ORDER BY r.position, r.id`);
  return rows.map((r) => ({ id: str(r['id']), title: orNull(r['title']), note: orNull(r['note']), kind: isShelf(str(r['id']), r['kind']) ? 'shelf' : 'release', status: str(r['status']), position: num(r['position']) }));
}

const WORK_ROWS = `
  MATCH (w:Work)
  OPTIONAL MATCH (w)-[:BUILDS]->(i:Item) OPTIONAL MATCH (i)-[:IN_RELEASE]->(r1:Release) OPTIONAL MATCH (w)-[:FOR_RELEASE]->(r2:Release)
  RETURN w.id AS id, w.title AS title, w.stage AS stage, w.state AS state, w.waitingOn AS waitingOn, coalesce(r1.id, r2.id) AS release, i.id AS item, i.id AS itemId`;

const toWork = (r: Row) => ({ id: str(r['id']), title: str(r['title']), stage: str(r['stage']), state: str(r['state']), waitingOn: orNull(r['waitingOn']), release: orNull(r['release']), item: orNull(r['item']) });

const itemLine = (i: ItemRowT) => ({ id: i.id, title: i.title, status: i.status, release: i.release, initiative: i.initiative, step: i.step, position: i.position, workCount: i.workCount });

export async function summaries(tx: Tx, only: string | null): Promise<Record<string, unknown>[]> {
  const ps = await tx.all(`MATCH (p:Initiative) ${only ? 'WHERE p.id = $only' : ''} RETURN p.id AS id, p.title AS title, p.goal AS goal, p.status AS status, p.position AS position ORDER BY p.position, p.id`, { only });
  const items = (await allItems(tx)).filter((i) => i.initiative);
  const rels = await releases(tx);
  const work = (await tx.all(WORK_ROWS)).map((r) => ({ ...toWork(r), initiativeItem: orNull(r['itemId']) }));
  const decisions = await tx.all(
    `MATCH (d:Decision {status: 'open'})-[:ABOUT]->(x) WHERE x:Item OR x:Work
     OPTIONAL MATCH (x)-[:BUILDS]->(wi:Item)
     RETURN d.id AS id, d.title AS title, d.status AS status, CASE WHEN x:Item THEN x.id ELSE wi.id END AS item`,
  );
  const bugs = await tx.all(
    `MATCH (i:Item)-[:COVERS]->(b:Bug) WHERE b.status = 'open' AND EXISTS { (b)-[:HOLDS]->(:Release) }
     MATCH (b)-[:HOLDS]->(r:Release) RETURN i.id AS item, b.id AS id, b.title AS title, b.effectiveSeverity AS severity, b.status AS status, r.id AS holds`,
  );
  return ps.map((p) => {
    const id = str(p['id']);
    const mine = items.filter((i) => i.initiative === id);
    const mineIds = new Set(mine.map((i) => i.id));
    const w = work.filter((x) => x.item && mineIds.has(x.item));
    const byRel = rels.map((r) => ({ release: r.id, count: mine.filter((i) => i.release === r.id).length })).filter((x) => x.count > 0);
    const states = new Map<string, number>();
    for (const x of w) states.set(x.state, (states.get(x.state) ?? 0) + 1);
    const seenD = new Set<string>();
    const open = decisions.filter((d) => d['item'] != null && mineIds.has(str(d['item'])) && !seenD.has(str(d['id'])) && seenD.add(str(d['id']))).map((d) => ({ id: str(d['id']), title: str(d['title']), status: str(d['status']) }));
    const seenB = new Set<string>();
    const held = bugs.filter((b) => mineIds.has(str(b['item'])) && !seenB.has(str(b['id'])) && seenB.add(str(b['id']))).map((b) => ({ id: str(b['id']), title: str(b['title']), severity: str(b['severity']), status: str(b['status']), holds: str(b['holds']) }));
    return {
      id,
      title: str(p['title']),
      goal: orNull(p['goal']),
      status: str(p['status']),
      position: num(p['position']),
      counts: counts(mine.map((i) => i.status)),
      releases: byRel,
      workByState: [...states.entries()].map(([state, count]) => ({ state, count })).sort((a, b) => a.state.localeCompare(b.state)),
      work: w.map(({ initiativeItem: _x, ...rest }) => rest),
      openDecisions: open,
      holdingBugs: held,
    };
  });
}

/** `Work.inRelease`: the release of the item the work builds, else its stored release; scalar fields of the Release. */
export function workRelease(app: App, work: string): Promise<Row[]> {
  return read(app, async (tx) => {
    const id = await derivedWorkRelease(tx, work);
    if (id === null) return [];
    return tx.all(`MATCH (r:Release {id: $id}) RETURN r.id AS id, r.uid AS uid, r.title AS title, r.status AS status, r.note AS note, r.position AS position, r.kind AS kind`, { id });
  });
}

/** `Release.derivedWork`: the work whose derived release is this one; scalar fields of Work. */
export function releaseWork(app: App, release: string): Promise<Row[]> {
  return read(app, (tx) =>
    tx.all(
      `MATCH (w:Work) OPTIONAL MATCH (w)-[:BUILDS]->(:Item)-[:IN_RELEASE]->(r1:Release) OPTIONAL MATCH (w)-[:FOR_RELEASE]->(r2:Release)
       WITH w, coalesce(r1.id, r2.id) AS rel WHERE rel = $id
       RETURN w.id AS id, w.uid AS uid, w.title AS title, w.stage AS stage, w.state AS state, w.waitingOn AS waitingOn, w.waitingNote AS waitingNote, w.model AS model,
              w.brief AS brief, w.plan AS plan, w.next AS next, w.claimedAt AS claimedAt, w.updated AS updated, w.archived AS archived ORDER BY w.id`,
      { id: release },
    ),
  );
}

export function initiativeBoard(app: App): Promise<Row> {
  return read(app, async (tx) => {
    const initiatives = await summaries(tx, null);
    const rels = await releases(tx);
    const items = (await allItems(tx)).filter((i) => !i.initiative);
    const loose = rels
      .map((r) => ({ release: r.id, items: items.filter((i) => i.release === r.id).sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.id.localeCompare(b.id)).map(itemLine) }))
      .filter((x) => x.items.length > 0);
    return { initiatives, loose };
  });
}

export function initiativeDetail(app: App, a: { id: string }): Promise<Row> {
  return read(app, async (tx) => {
    const ref = await resolveAs(tx, a.id, ['initiative'], 'id');
    const [summary] = await summaries(tx, ref.id);
    const rels = await releases(tx);
    const mine = (await allItems(tx)).filter((i) => i.initiative === ref.id).sort((a2, b) => (a2.step ?? 0) - (b.step ?? 0) || a2.id.localeCompare(b.id));
    const ids = mine.map((i) => i.id);
    const steps = rels.map((r) => ({ release: r.id, items: mine.filter((i) => i.release === r.id).map(itemLine) })).filter((x) => x.items.length > 0);
    const work = (await tx.all(WORK_ROWS)).map(toWork).filter((w) => w.item && ids.includes(w.item));
    const covers = (await tx.all(
      `MATCH (i:Item)-[:COVERS]->(b:Bug) WHERE i.id IN $ids OPTIONAL MATCH (b)-[:HOLDS]->(r:Release)
       RETURN DISTINCT b.id AS id, b.title AS title, b.effectiveSeverity AS severity, b.status AS status, r.id AS holds ORDER BY b.id`,
      { ids },
    )).map((b) => ({ id: str(b['id']), title: str(b['title']), severity: str(b['severity']), status: str(b['status']), holds: orNull(b['holds']) }));
    const decisions = (await tx.all(
      `MATCH (d:Decision)-[:ABOUT]->(x) WHERE (x:Item AND x.id IN $ids) OR (x:Work AND EXISTS { (x)-[:BUILDS]->(i:Item) WHERE i.id IN $ids })
       RETURN DISTINCT d.id AS id, d.title AS title, d.status AS status ORDER BY d.id`,
      { ids },
    )).map((d) => ({ id: str(d['id']), title: str(d['title']), status: str(d['status']) }));
    const history = await historyRows(tx, `EXISTS { (c)-[:CHANGED]->(t:Record) WHERE t.uid = $uid OR t.id IN $ids }`, { uid: ref.uid, ids }, 100);
    return { initiative: summary, steps, work, covers, decisions, history };
  });
}

export function releaseBoard(app: App): Promise<Row[]> {
  return read(app, async (tx) => {
    const rels = await releases(tx);
    return releaseSummaries(tx, rels);
  });
}

async function releaseSummaries(tx: Tx, rels: Rel[]): Promise<Row[]> {
  const items = await allItems(tx);
  const carried = await tx.all(`MATCH (w:Worktree)-[:CARRIES]->(r:Release) RETURN r.id AS release, w.id AS wt ORDER BY w.id`);
  const held = await tx.all(`MATCH (b:Bug)-[:HOLDS]->(r:Release) WHERE b.status = 'open' RETURN r.id AS release, count(DISTINCT b) AS n`);
  const work = (await tx.all(WORK_ROWS)).map(toWork);
  return rels.map((r) => ({
    id: r.id,
    title: r.title,
    note: r.note,
    kind: r.kind,
    status: r.status,
    position: r.position,
    counts: counts(items.filter((i) => i.release === r.id).map((i) => i.status)),
    carriedBy: carried.filter((c) => str(c['release']) === r.id).map((c) => str(c['wt'])),
    heldBugCount: num(held.find((h) => str(h['release']) === r.id)?.['n'] ?? 0),
    workCount: work.filter((w) => w.release === r.id).length,
  }));
}

export function roadmapBoard(app: App): Promise<Row[]> {
  return read(app, async (tx) => {
    const rels = await releases(tx);
    const summaryRows = await releaseSummaries(tx, rels);
    const items = await allItems(tx);
    const inits = await tx.all(`MATCH (p:Initiative) RETURN p.id AS id, p.title AS title, p.status AS status`);
    const initOf = new Map(inits.map((p) => [str(p['id']), p]));
    return rels.map((r, n) => {
      const here = items.filter((i) => i.release === r.id);
      const entries: { kind: string; id: string; title: string; position: number; status: string; items: ReturnType<typeof itemLine>[] }[] = [];
      for (const i of here.filter((x) => !x.initiative)) entries.push({ kind: 'item', id: i.id, title: i.title, position: i.position ?? 0, status: i.status, items: [itemLine(i)] });
      for (const pid of new Set(here.filter((x) => x.initiative).map((x) => x.initiative!))) {
        const members = here.filter((x) => x.initiative === pid).sort((a, b) => (a.step ?? 0) - (b.step ?? 0) || a.id.localeCompare(b.id));
        const p = initOf.get(pid);
        entries.push({ kind: 'group', id: pid, title: str(p?.['title']), position: members[0]?.position ?? 0, status: str(p?.['status']), items: members.map(itemLine) });
      }
      entries.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
      return { release: summaryRows[n], entries };
    });
  });
}

// ───────────────────────── History ─────────────────────────

const MOVE_ACTIONS = ['items.move', 'roadmap.move', 'release.add', 'release.edit', 'release.order', 'release.group', 'release.close', 'item.initiative', 'initiative.new', 'initiative.edit', 'initiative.step', 'initiative.order'];
const MOVE_FILTER = `(c.action IN $moveActions OR (c.action = 'item.edit' AND c.to CONTAINS 'release') OR EXISTS { (c)-[:UNDOES]->(o:Change) WHERE o.action IN $moveActions OR (o.action = 'item.edit' AND o.to CONTAINS 'release') })`;

async function historyRows(tx: Tx, where: string, params: Row, limit: number, movesOnly = false, before: number | null = null): Promise<Row[]> {
  const rows = await tx.all(
    `MATCH (c:Change {kind: 'owner'})
     WHERE ${where} ${movesOnly ? `AND ${MOVE_FILTER}` : ''} ${before !== null ? 'AND c.ownerN < $before' : ''}
     OPTIONAL MATCH (c)-[:UNDOES]->(o:Change)
     RETURN c.id AS id, c.n AS n, c.ownerN AS ownerN, c.at AS at, c.action AS action, c.summary AS summary, c.by AS by, c.device AS device, c.pickedUpAt AS pickedUpAt,
            coalesce(c.undone, false) AS undone, c.undo IS NOT NULL AS hasPlan, c.to AS to, o.action AS undoesAction, o.to AS undoesTo, o.ownerN AS undoesOwnerN
     ORDER BY c.n DESC LIMIT toInteger($limit)`,
    { ...params, moveActions: MOVE_ACTIONS, before, limit },
  );
  const ids = rows.map((r) => str(r['id']));
  const edges = ids.length
    ? await tx.all(
        `UNWIND $ids AS id MATCH (c:Change {id: id})-[r:CHANGED]->(t:Item)
         WHERE r.fromRelease IS NOT NULL OR r.toRelease IS NOT NULL OR r.fromInitiative IS NOT NULL OR r.toInitiative IS NOT NULL
         RETURN c.id AS change, t.id AS item, r.fromRelease AS fromRelease, r.toRelease AS toRelease, r.fromPosition AS fromPosition, r.toPosition AS toPosition, r.fromInitiative AS fromInitiative, r.toInitiative AS toInitiative ORDER BY t.id`,
        { ids },
      )
    : [];
  // the records the change touched, other than items (which `moves` covers): the release a close shut, the bug or decision a link points at
  const targets = ids.length
    ? await tx.all(
        `UNWIND $ids AS id MATCH (c:Change {id: id})-[:CHANGED]->(t:Record) WHERE NOT t:Item
         RETURN c.id AS change, [l IN labels(t) WHERE l <> 'Record'][0] AS kind, t.id AS rid ORDER BY t.id`,
        { ids },
      )
    : [];
  const out: Row[] = [];
  // review L7: the blockers of every row come from one read of the open changes, not one query per row
  const open = rows.some((r) => r['pickedUpAt'] == null && r['hasPlan'] === true) ? await openOwnerChanges(tx) : [];
  const byId = new Map(open.map((c) => [c.id, c]));
  for (const r of rows) {
    const id = str(r['id']);
    const action = str(r['action']);
    const acknowledged = r['pickedUpAt'] != null;
    const undone = r['undone'] === true;
    const isUndo = action === 'undo';
    const moveish = (a: string, to: unknown): boolean => MOVE_ACTIONS.includes(a) || (a === 'item.edit' && str(to).includes('release'));
    let canUndo = false;
    if (!acknowledged && !undone && !isUndo && r['hasPlan'] === true) {
      const me = byId.get(id);
      canUndo = me === undefined || blockersIn(open, me).length === 0;
    }
    out.push({
      id,
      n: num(r['n']),
      ownerN: r['ownerN'] == null ? null : num(r['ownerN']),
      at: str(r['at']),
      action,
      summary: str(r['summary']),
      by: str(r['by']),
      device: orNull(r['device']),
      acknowledged,
      acknowledgedAt: r['pickedUpAt'] == null ? null : str(r['pickedUpAt']),
      undone,
      isUndo,
      isMove: moveish(action, r['to']) || (isUndo && r['undoesAction'] != null && moveish(str(r['undoesAction']), r['undoesTo'])),
      canUndo,
      undoesOwnerN: r['undoesOwnerN'] == null ? null : num(r['undoesOwnerN']),
      targets: targets.filter((e) => str(e['change']) === id && e['kind'] != null && e['rid'] != null).map((e) => ({ kind: str(e['kind']).toLowerCase(), id: str(e['rid']) })),
      moves: edges
        .filter((e) => str(e['change']) === id)
        .map((e) => ({ item: str(e['item']), fromRelease: orNull(e['fromRelease']), toRelease: orNull(e['toRelease']), fromPosition: e['fromPosition'] == null ? null : num(e['fromPosition']), toPosition: e['toPosition'] == null ? null : num(e['toPosition']), fromInitiative: orNull(e['fromInitiative']), toInitiative: orNull(e['toInitiative']) })),
    });
  }
  return out;
}

export const OWNER_HISTORY_MAX = 500;

export function ownerHistory(app: App, a: { moves?: boolean | null; limit?: number | null; before?: number | null }): Promise<Row[]> {
  const limit = a.limit ?? 200;
  if (!Number.isInteger(limit) || limit < 1 || limit > OWNER_HISTORY_MAX) return Promise.reject(bad(`"limit" must be between 1 and ${OWNER_HISTORY_MAX}`));
  return read(app, (tx) => historyRows(tx, 'true', {}, limit, a.moves === true, a.before ?? null));
}

export { INITIATIVE_RE };
