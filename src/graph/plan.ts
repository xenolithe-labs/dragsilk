// The plan: the queue, the owner's order, the roadmap, items and their links, archive and restore.
// One function per mutation of graphql/schema.graphql; each is ONE write transaction (see core.ts).
// Rules and wording are those of the file store's edit.ts, archive.ts and links.ts, which this replaces.
import { mutate, oneOf, optText, ownerOnly, reqText, type App, type Caller, type Ctx, type Done, type Outcome, type Skipped } from './core.ts';
import { resolveReleaseId } from './release-names.ts';
import { takeSummary, type SummaryArgs } from './summary.ts';
import { bad, notFound, refuse } from './errors.ts';
import { BUG_RE, ITEM_RE, resolve, resolveAs, type Ref } from './ids.ts';
import { nextOf, placeOf, planMove, type Entry } from './ordering.ts';
import { endPosition, initiativeOfItem, placeItems, releaseEntries, releaseOfItem, stepEntries } from './groups.ts';
import type { Row, Tx } from './tx.ts';

export const ITEM_STATUSES = ['planned', 'in-progress', 'done', 'dropped'] as const;
export const MAX_VISIBLE = 2000;

const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v));
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

// ───────────────────────── the queue ─────────────────────────

async function readQueue(tx: Tx): Promise<Entry[]> {
  const rows = await tx.all(`MATCH (n)-[r:QUEUED]->(:Queue {id: 'queue'}) RETURN n.id AS id, r.position AS pos ORDER BY r.position, n.id`);
  return rows.map((r) => ({ id: str(r['id']), pos: num(r['pos']) }));
}

async function writeQueuePositions(tx: Tx, sets: Entry[]): Promise<void> {
  await tx.exec(
    `UNWIND $sets AS s
     MATCH (n:Record {id: s.id})-[r:QUEUED]->(:Queue {id: 'queue'}) WHERE n:Bug OR n:Item
     SET r.position = toFloat(s.pos)`,
    { sets },
  );
}

async function queueable(tx: Tx, id: unknown): Promise<Ref> {
  const r = await resolve(tx, id).catch(() => null);
  if (!r || (r.kind !== 'bug' && r.kind !== 'item')) return notFound(`"${String(id).slice(0, 80)}" is not a bug id or an existing item`);
  return r;
}

async function describe(tx: Tx, ref: Ref): Promise<string> {
  if (ref.kind === 'item') {
    const t = await tx.one(`MATCH (n:Item {id: $id}) RETURN n.title AS t`, { id: ref.id });
    return `${ref.id} "${str(t?.['t'])}"`;
  }
  return ref.id;
}

export function queueAdd(app: App, a: { id: string; position?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    ownerOnly(ctx, "change the queue");
    const pos = oneOf(a.position ?? 'bottom', ['top', 'bottom'] as const, 'position');
    const ref = await queueable(tx, a.id);
    const list = await readQueue(tx);
    const ids = list.map((e) => e.id);
    const was = placeOf(ids, ref.id);
    const others = list.filter((e) => e.id !== ref.id);
    const newPos = pos === 'top' ? (others[0] ? others[0].pos - 1 : 1) : others.length ? others[others.length - 1]!.pos + 1 : 1;
    await tx.exec(
      `MATCH (n:Record {uid: $uid}), (q:Queue {id: 'queue'})
       MERGE (n)-[r:QUEUED]->(q) SET r.position = toFloat($pos), r.at = coalesce(r.at, datetime($now))`,
      { uid: ref.uid, pos: newPos, now: ctx.now },
    );
    const after = pos === 'top' ? [ref.id, ...others.map((e) => e.id)] : [...others.map((e) => e.id), ref.id];
    return {
      action: 'queue.add',
      summary: `${ctx.by} ${was ? 'moved' : 'pulled'} ${await describe(tx, ref)} ${was ? 'to' : 'into'} the ${pos === 'top' ? 'top' : 'end'} of the queue`,
      from: was,
      to: placeOf(after, ref.id),
      touched: [ref.uid],
      queue: true,
      undo: ctx.isOwner ? { t: 'queue', id: ref.id, to: was === null ? 'remove' : 'place', next: was === null ? null : nextOf(ids, ref.id) } : undefined,
    };
  });
}

export function queueRemove(app: App, a: { id: string; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    ownerOnly(ctx, "change the queue");
    const ref = await queueable(tx, a.id);
    const ids = (await readQueue(tx)).map((e) => e.id);
    const was = placeOf(ids, ref.id);
    if (was === null) return notFound(`${ref.id} is not in the queue`);
    await tx.exec(`MATCH (n:Record {uid: $uid})-[r:QUEUED]->(:Queue {id: 'queue'}) DELETE r`, { uid: ref.uid });
    return {
      action: 'queue.remove',
      summary: `${ctx.by} took ${await describe(tx, ref)} out of the queue`,
      from: was,
      to: null,
      touched: [ref.uid],
      queue: true,
      undo: ctx.isOwner ? { t: 'queue', id: ref.id, to: 'place', next: nextOf(ids, ref.id) } : undefined,
    };
  });
}

export function queueMove(app: App, a: { id: string; before?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    ownerOnly(ctx, "change the queue");
    const ref = await queueable(tx, a.id);
    const list = await readQueue(tx);
    const ids = list.map((e) => e.id);
    const was = placeOf(ids, ref.id);
    if (was === null) return notFound(`${ref.id} is not in the queue`);
    const plan = planMove(list, ref.id, a.before ?? null, 'the queue');
    await writeQueuePositions(tx, plan.sets);
    return {
      action: 'queue.move',
      summary: `${ctx.by} moved ${await describe(tx, ref)} to place ${plan.place} in the queue`,
      from: was,
      to: plan.place,
      touched: [ref.uid],
      queue: true,
      undo: ctx.isOwner ? { t: 'queue', id: ref.id, to: 'place', next: nextOf(ids, ref.id) } : undefined,
    };
  });
}

/** Undo of a queue change: back before the entry that followed it (the end when that one is gone), or out of the queue. */
export async function undoQueue(tx: Tx, ctx: Ctx, u: { id: string; to: 'remove' | 'place'; next: string | null }): Promise<string[]> {
  const ref = await resolve(tx, u.id);
  if (u.to === 'remove') {
    await tx.exec(`MATCH (n:Record {uid: $uid})-[r:QUEUED]->(:Queue {id: 'queue'}) DELETE r`, { uid: ref.uid });
    return [ref.uid];
  }
  const list = (await readQueue(tx)).filter((e) => e.id !== u.id);
  const withMe: Entry[] = [...list, { id: u.id, pos: (list[list.length - 1]?.pos ?? 0) + 1 }];
  await tx.exec(
    `MATCH (n:Record {uid: $uid}), (q:Queue {id: 'queue'}) MERGE (n)-[r:QUEUED]->(q) SET r.position = toFloat($pos), r.at = coalesce(r.at, datetime($now))`,
    { uid: ref.uid, pos: withMe[withMe.length - 1]!.pos, now: ctx.now },
  );
  const plan = planMove(withMe, u.id, u.next, 'the queue', true);
  await writeQueuePositions(tx, plan.sets);
  return [ref.uid];
}

// ───────────────────────── the owner's order (My order) ─────────────────────────

const SEV_RANK: Record<string, number> = { blocker: 0, unknown: 1, major: 2, minor: 3 };

interface Cand {
  id: string;
  uid: string;
  isBug: boolean;
  myOrder: number | null;
  sev: string;
  found: string;
}

/** Everything that can be in the owner's list: open bugs, open backlog items, and anything already placed. */
async function candidates(tx: Tx): Promise<Cand[]> {
  const rows = await tx.all(
    `MATCH (n:Record) WHERE (n:Bug OR n:Item) AND (
       n.myOrder IS NOT NULL
       OR (n:Bug AND n.status = 'open' AND coalesce(n.gone, false) = false)
       OR (n:Item AND n.status IN ['planned', 'in-progress'] AND EXISTS { (n)-[:IN_RELEASE]->(sh:Release) WHERE sh.id = 'backlog' OR sh.id ENDS WITH '@backlog' }))
     RETURN n.id AS id, n.uid AS uid, n:Bug AS isBug, n.myOrder AS myOrder, n.effectiveSeverity AS sev, coalesce(n.found, '') AS found`,
  );
  return rows.map((r) => ({ id: str(r['id']), uid: str(r['uid']), isBug: r['isBug'] === true, myOrder: r['myOrder'] == null ? null : num(r['myOrder']), sev: str(r['sev']), found: str(r['found']) }));
}

/** The owner's order first (placed ones), then the rest in the default order: bugs by severity then newest, then items by id. */
function resolvedBacklog(all: Cand[]): Cand[] {
  const placed = all.filter((c) => c.myOrder !== null).sort((a, b) => a.myOrder! - b.myOrder! || a.id.localeCompare(b.id));
  const rest = all.filter((c) => c.myOrder === null);
  const bugs = rest.filter((c) => c.isBug).sort((a, b) => (SEV_RANK[a.sev] ?? 9) - (SEV_RANK[b.sev] ?? 9) || b.found.localeCompare(a.found) || b.id.localeCompare(a.id));
  const items = rest.filter((c) => !c.isBug).sort((a, b) => a.id.localeCompare(b.id));
  return [...placed, ...bugs, ...items];
}

async function setMyOrder(tx: Tx, sets: { id: string; pos: number | null }[]): Promise<void> {
  await tx.exec(
    `UNWIND $sets AS s MATCH (n:Record {id: s.id}) WHERE n:Bug OR n:Item
     SET n.myOrder = CASE WHEN s.pos IS NULL THEN null ELSE toFloat(s.pos) END`,
    { sets },
  );
}

export function myOrderMove(app: App, a: { id: string; before?: string | null; visible?: string[] | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    ownerOnly(ctx, "change the owner's own order");
    const ref = await queueable(tx, a.id);
    const visible = a.visible ?? undefined;
    if (visible) {
      if (visible.length > MAX_VISIBLE) return bad(`"visible" holds ${visible.length} ids, at most ${MAX_VISIBLE} are allowed`);
      for (const v of visible) if (!BUG_RE.test(v) && !ITEM_RE.test(v)) return bad(`"visible" holds "${String(v).slice(0, 80)}", which is not a bug or item id`);
    }
    const all = await candidates(tx);
    if (!all.some((c) => c.id === ref.id)) {
      const me = await tx.one(`MATCH (n:Record {uid: $uid}) RETURN n.uid AS uid, n:Bug AS isBug, n.myOrder AS myOrder, n.effectiveSeverity AS sev, coalesce(n.found, '') AS found`, { uid: ref.uid });
      if (me) all.push({ id: ref.id, uid: ref.uid, isBug: me['isBug'] === true, myOrder: me['myOrder'] == null ? null : num(me['myOrder']), sev: str(me['sev']), found: str(me['found']) });
    }
    const resolved = resolvedBacklog(all);
    let base = resolved;
    const nobodyPlaced = all.every((c) => c.myOrder === null);
    if (nobodyPlaced && visible) {
      const byId = new Map(resolved.map((c) => [c.id, c]));
      const first = visible.filter((v) => byId.has(v)).map((v) => byId.get(v)!);
      const seen = new Set(first.map((c) => c.id));
      base = [...first, ...resolved.filter((c) => !seen.has(c.id))];
    }
    const ids = base.map((c) => c.id);
    const was = placeOf(ids, ref.id);
    const before = a.before ?? null;
    if (before !== null && !ids.includes(before)) return notFound(`"${before}" is not in the list (the backlog)`);
    const rest = base.filter((c) => c.id !== ref.id);
    const at = before === null ? rest.length : rest.findIndex((c) => c.id === before);
    const order = [...rest.slice(0, at), base.find((c) => c.id === ref.id)!, ...rest.slice(at)];
    const prev = order[at - 1];
    const next = order[at + 1];
    const unplacedExist = order.some((c) => c.myOrder === null && c.id !== ref.id);
    let single: number | null = null;
    if (!prev && next && next.myOrder !== null) single = next.myOrder - 1;
    else if (prev && prev.myOrder !== null && next && next.myOrder !== null && next.myOrder - prev.myOrder > 1e-6) single = (prev.myOrder + next.myOrder) / 2;
    else if (!next && prev && prev.myOrder !== null && !unplacedExist) single = prev.myOrder + 1;
    else if (!prev && !next) single = 1;
    const me = order[at]!;
    let undo: unknown;
    if (single !== null) {
      await setMyOrder(tx, [{ id: ref.id, pos: single }]);
      undo = { t: 'backlog', id: ref.id, prev: me.myOrder };
    } else {
      await setMyOrder(tx, order.map((c, i) => ({ id: c.id, pos: i + 1 })));
      undo = { t: 'backlog', id: ref.id, prev: me.myOrder, all: order.map((c) => [c.id, c.myOrder]) };
    }
    return {
      action: 'backlog.move',
      summary: `${ctx.by} moved ${await describe(tx, ref)} to place ${at + 1} in the backlog`,
      from: was,
      to: at + 1,
      touched: [ref.uid],
      undo: ctx.isOwner ? undo : undefined,
    };
  });
}

export async function undoMyOrder(tx: Tx, u: { id: string; prev: number | null; all?: [string, number | null][] }): Promise<string[]> {
  if (u.all) await setMyOrder(tx, u.all.map(([id, pos]) => ({ id, pos })));
  else await setMyOrder(tx, [{ id: u.id, pos: u.prev }]);
  const ref = await resolve(tx, u.id);
  return [ref.uid];
}

// ───────────────────────── the roadmap and items ─────────────────────────

const currentRelease = releaseOfItem;

async function requireRelease(tx: Tx, id: unknown, what = 'release'): Promise<Ref> {
  if (typeof id !== 'string' || !id.trim()) return bad(`"${what}" must be a release name`);
  const full = await resolveReleaseId(tx, id);
  if (!full) return notFound(`unknown release "${id.slice(0, 64)}"`);
  return { kind: 'release', id: full, uid: `release:${full}` };
}

/** Review 7: nothing is added to or moved into a released release, whoever asks. */
export async function requireOpenRelease(tx: Tx, id: unknown, what = 'release'): Promise<Ref> {
  const ref = await requireRelease(tx, id, what);
  const r = await tx.one(`MATCH (r:Release {id: $id}) RETURN r.status AS status`, { id: ref.id });
  if (r?.['status'] === 'released') return refuse(`${ref.id} is released and takes no new work.`);
  return ref;
}

export const GROUP_GONE = 'group is gone: use --initiative P-… (dragsilk list initiatives)';

export function roadmapMove(app: App, a: { id: string; release: string; before?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    ownerOnly(ctx, "move items on the roadmap");
    const item = await resolveAs(tx, a.id, ['item'], 'id');
    const rel = await requireOpenRelease(tx, a.release);
    const oldRelease = await currentRelease(tx, item.id);
    const p = await initiativeOfItem(tx, item.id);
    if (p && oldRelease === rel.id) {
      const steps = await stepEntries(tx, p);
      if (a.before != null && !steps.some((e) => e.id === a.before)) return refuse(`${item.id} is in initiative ${p}: move its group (releaseGroupMove) or its step (initiativeStepMove)`);
      const plan = planMove(steps, item.id, a.before ?? null, `initiative ${p}`);
      await tx.exec(`UNWIND $sets AS s MATCH (:Item {id: s.id})-[r:IN_INITIATIVE]->(:Initiative {id: $p}) SET r.position = toFloat(s.pos)`, { sets: plan.sets, p });
      const title0 = str((await tx.one(`MATCH (i:Item {id: $id}) SET i.updated = datetime($now) RETURN i.title AS t`, { id: item.id, now: ctx.now }))?.['t']);
      return { action: 'roadmap.move', summary: `${ctx.by} moved ${item.id} "${title0}" to step ${plan.place} of ${p}`, from: null, to: plan.place, touched: [item.uid, `initiative:${p}`], undo: ctx.isOwner ? { t: 'initiative.step', id: item.id, p, next: nextOf(steps.map((e) => e.id), item.id) } : undefined };
    }
    const [placed] = await placeItems(tx, ctx, [item.id], rel.id, a.before ?? null);
    const was = placed!;
    const place = (await releaseEntries(tx, rel.id)).findIndex((e) => e.id === (p || item.id)) + 1;
    const title = str((await tx.one(`MATCH (i:Item {id: $id}) SET i.updated = datetime($now) RETURN i.title AS t`, { id: item.id, now: ctx.now }))?.['t']);
    return {
      action: 'roadmap.move',
      summary:
        oldRelease === rel.id
          ? `${ctx.by} moved ${item.id} "${title}" to place ${place} in release ${rel.id}`
          : `${ctx.by} moved ${item.id} "${title}" from release ${oldRelease} to ${rel.id}, place ${place}`,
      from: { release: oldRelease, position: was.fromPosition },
      to: { release: rel.id, position: place },
      touched: [item.uid, rel.uid, ...(oldRelease && oldRelease !== rel.id ? [`release:${oldRelease}`] : [])],
      moves: [{ uid: item.uid, fromRelease: oldRelease, toRelease: rel.id, fromPosition: was.fromPosition, toPosition: was.toPosition, fromInitiative: p || null, toInitiative: p || null }],
      undo: ctx.isOwner ? { t: 'roadmap', id: item.id, release: oldRelease, next: was.next, to: rel.id } : undefined,
    };
  });
}

export async function undoRoadmap(tx: Tx, ctx: Ctx, u: { id: string; release: string; next: string | null; to?: string }): Promise<string[]> {
  const rel = await requireOpenRelease(tx, u.release);
  const cur = await currentRelease(tx, u.id);
  if (u.to !== undefined && cur !== u.to) return refuse(`${u.id} is now in ${cur}, not in ${u.to} where the move put it: nothing was moved back`);
  if (cur && (await tx.one(`MATCH (r:Release {id: $id}) RETURN r.status AS status`, { id: cur }))?.['status'] === 'released') return refuse(`${u.id} is in ${cur}, which is released: it cannot be moved out of it. Nothing was moved back.`);
  await placeItems(tx, ctx, [u.id], rel.id, u.next, true);
  return [`item:${u.id}`, rel.uid, ...(cur && cur !== rel.id ? [`release:${cur}`] : [])];
}

export async function nextItemId(tx: Tx): Promise<string> {
  const r = await tx.one(`MATCH (c:Counter {id: 'item'}) SET c.value = c.value + 1 RETURN c.value AS v`);
  return `I-${String(num(r?.['v'])).padStart(3, '0')}`;
}

export function addItem(app: App, a: { title: string; release: string; group?: string | null; description?: string | null; caller: Caller } & SummaryArgs): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    const title = reqText(a.title, 'title', 500);
    if (a.group != null && a.group !== '') return refuse(GROUP_GONE);
    const rel = await requireOpenRelease(tx, a.release);
    const group = '';
    const description = (optText(a.description, 'description', 50000) ?? '').trim();
    const line = takeSummary(ctx, a, title, 'item');
    const id = await nextItemId(tx);
    await tx.exec(
      `CREATE (i:Item:Record {id: $id, uid: $uid, title: $title, description: $description, status: 'planned', group: $group, created: datetime($now), updated: datetime($now)})
       SET i.summary = $summary, i.summarySource = $source, i.context = $context
       WITH i MATCH (r:Release {id: $rel}) CREATE (i)-[:IN_RELEASE {position: toFloat($pos), since: datetime($now)}]->(r)`,
      { id, uid: `item:${id}`, title, description, group, rel: rel.id, pos: await endPosition(tx, rel.id), now: ctx.now, summary: line.summary, source: line.source, context: line.context },
    );
    return {
      action: 'item.add',
      summary: `${ctx.by} added ${id} "${title}" to ${rel.id}`,
      from: null,
      to: id,
      id,
      touched: [`item:${id}`, rel.uid],
      undo: ctx.isOwner ? { t: 'item.add', id } : undefined,
    };
  });
}

export interface ItemFields {
  title?: string;
  description?: string;
  status?: string;
  group?: string;
  release?: string;
}

/** Change fields of an item. Returns the old and new values of what really differs (empty when nothing does). */
async function changeItemFields(tx: Tx, ctx: Ctx, id: string, f: ItemFields): Promise<{ from: Record<string, string>; to: Record<string, string>; title: string }> {
  const cur = await tx.one(`MATCH (i:Item {id: $id}) RETURN i.title AS title, coalesce(i.description, '') AS description, i.status AS status, coalesce(i.group, '') AS group`, { id });
  if (!cur) return notFound(`unknown item ${id}`);
  const from: Record<string, string> = {};
  const to: Record<string, string> = {};
  const set = (k: 'title' | 'description' | 'status' | 'group', v: string | undefined) => {
    if (v === undefined || v === str(cur[k])) return;
    from[k] = str(cur[k]);
    to[k] = v;
  };
  set('title', f.title);
  set('description', f.description);
  set('status', f.status);
  set('group', f.group);
  const oldRelease = await currentRelease(tx, id);
  if (f.release !== undefined && f.release !== oldRelease) {
    await requireOpenRelease(tx, f.release);
    from['release'] = oldRelease;
    to['release'] = f.release;
  }
  if (Object.keys(to).length === 0) return { from, to, title: str(cur['title']) };
  await tx.exec(
    `MATCH (i:Item {id: $id}) SET i.updated = datetime($now),
       i.title = coalesce($title, i.title), i.description = coalesce($description, i.description),
       i.status = coalesce($status, i.status), i.group = coalesce($group, i.group)`,
    { id, now: ctx.now, title: to['title'] ?? null, description: to['description'] ?? null, status: to['status'] ?? null, group: to['group'] ?? null },
  );
  if (to['release'] !== undefined) await placeItems(tx, ctx, [id], to['release'], null);
  return { from, to, title: to['title'] ?? str(cur['title']) };
}

export function editItem(app: App, a: { id: string; title?: string | null; description?: string | null; status?: string | null; group?: string | null; release?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    const item = await resolveAs(tx, a.id, ['item'], 'id');
    const f: ItemFields = {};
    if (a.title != null) f.title = reqText(a.title, 'title', 500);
    if (a.description != null) f.description = (optText(a.description, 'description', 50000) ?? '').trim();
    if (a.status != null) f.status = oneOf(a.status, ITEM_STATUSES, 'status');
    if (a.group != null && a.group !== '') return refuse(GROUP_GONE);
    if (a.release != null) f.release = (await requireRelease(tx, a.release)).id;
    const r = await changeItemFields(tx, ctx, item.id, f);
    const fields = Object.keys(r.to);
    if (fields.length === 0) return refuse('nothing to change');
    return {
      action: 'item.edit',
      summary: `${ctx.by} changed ${fields.join(', ')} of ${item.id} "${r.title}"${r.to['status'] ? ` (now ${r.to['status']})` : ''}${r.to['release'] ? ` (now in ${r.to['release']})` : ''}`,
      from: r.from,
      to: r.to,
      touched: [item.uid, ...(r.to['release'] ? [`release:${r.to['release']}`, ...(r.from['release'] ? [`release:${r.from['release']}`] : [])] : [])],
      undo: ctx.isOwner ? { t: 'item.edit', id: item.id, from: r.from } : undefined,
    };
  });
}

export async function undoItemFields(tx: Tx, ctx: Ctx, u: { id: string; from: ItemFields }): Promise<string[]> {
  const r = await changeItemFields(tx, ctx, u.id, u.from);
  return [`item:${u.id}`, ...(r.to['release'] ? [`release:${r.to['release']}`, ...(r.from['release'] ? [`release:${r.from['release']}`] : [])] : [])];
}

export async function undoItemAdd(tx: Tx, ctx: Ctx, u: { id: string }): Promise<string[]> {
  return undoItemFields(tx, ctx, { id: u.id, from: { status: 'dropped' } });
}

/** Orchestrator: `dragsilk item <I-id> --status S`. */
export function setItemStatus(app: App, a: { id: string; status: string; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const item = await resolveAs(tx, a.id, ['item'], 'id');
    const status = oneOf(a.status, ITEM_STATUSES, 'status');
    const r = await changeItemFields(tx, ctx, item.id, { status });
    if (Object.keys(r.to).length === 0) return { skipped: true, id: item.id, message: `${item.id} is already ${status}` };
    return { action: 'item.status', summary: `${item.id} is now ${status}`, from: r.from['status'], to: status, touched: [item.uid], undo: ctx.isOwner ? { t: 'item.edit', id: item.id, from: r.from } : undefined };
  });
}

// ───────────────────────── links between records ─────────────────────────

async function linkState(tx: Tx, item: string, t: Ref): Promise<string | boolean> {
  if (t.kind === 'work') return str((await tx.one(`MATCH (:Work {id: $w})-[:BUILDS]->(i:Item) RETURN i.id AS id LIMIT 1`, { w: t.id }))?.['id']);
  if (t.kind === 'bug') return (await tx.one(`MATCH (:Item {id: $i})-[:COVERS]->(:Bug {id: $b}) RETURN 1 AS x`, { i: item, b: t.id })) !== null;
  return (await tx.one(`MATCH (:Decision {id: $d})-[:ABOUT]->(:Item {id: $i}) RETURN 1 AS x`, { i: item, d: t.id })) !== null;
}

/** `now` (I-118): a new link is true, and known, from the time of the call; an undo passes none (the link it puts back had no time). */
async function setLink(tx: Tx, item: string, t: Ref, on: boolean, now: string | null = null): Promise<void> {
  if (t.kind === 'work') {
    await tx.exec(`MATCH (:Work {id: $w})-[r:BUILDS]->(:Item) DELETE r`, { w: t.id });
    if (on) await tx.exec(`MATCH (w:Work {id: $w}), (i:Item {id: $i}) CREATE (w)-[r:BUILDS]->(i) SET r.validFrom = datetime($now), r.learnedAt = datetime($now)`, { w: t.id, i: item, now });
  } else if (t.kind === 'bug') {
    if (on) await tx.exec(`MATCH (i:Item {id: $i}), (b:Bug {id: $b}) MERGE (i)-[r:COVERS]->(b) ON CREATE SET r.validFrom = datetime($now), r.learnedAt = datetime($now)`, { i: item, b: t.id, now });
    else await tx.exec(`MATCH (:Item {id: $i})-[r:COVERS]->(:Bug {id: $b}) DELETE r`, { i: item, b: t.id });
  } else if (on) await tx.exec(`MATCH (d:Decision {id: $d}), (i:Item {id: $i}) MERGE (d)-[r:ABOUT]->(i) ON CREATE SET r.validFrom = datetime($now), r.learnedAt = datetime($now)`, { d: t.id, i: item, now });
  else await tx.exec(`MATCH (:Decision {id: $d})-[r:ABOUT]->(:Item {id: $i}) DELETE r`, { d: t.id, i: item });
}

function itemLink(on: boolean) {
  return (app: App, a: { id: string; target: string; caller: Caller }): Promise<Done> =>
    mutate(app, a.caller, async (tx, ctx) => {
      const item = await resolveAs(tx, a.id, ['item'], 'id');
      const t = await resolveAs(tx, a.target, ['work', 'bug', 'decision'], 'target').catch((e: unknown) => {
        if (e instanceof Error && /^"target" ".*" is a /.test(e.message)) return bad(`"${String(a.target).slice(0, 80)}" cannot be linked to an item: give a work slug, a BUG- id or a W id`);
        throw e;
      });
      if (on && t.kind === 'work') {
        // review L2: the work would be shown under the item's release; a released release takes no new work, by any path
        const relId = await currentRelease(tx, item.id);
        const st = relId ? (await tx.one(`MATCH (r:Release {id: $id}) RETURN r.status AS status`, { id: relId }))?.['status'] : null;
        if (st === 'released') return refuse(`${item.id} is in ${relId}, which is released and takes no new work.`);
      }
      const was = await linkState(tx, item.id, t);
      const linked = t.kind === 'work' ? was === item.id : was === true;
      if (on === linked) return refuse(`${t.id} is ${on ? 'already linked to' : 'not linked to'} ${item.id}`);
      await setLink(tx, item.id, t, on, ctx.now);
      const title = str((await tx.one(`MATCH (i:Item {id: $i}) RETURN i.title AS t`, { i: item.id }))?.['t']);
      return {
        action: on ? 'item.link' : 'item.unlink',
        summary: `${ctx.by} ${on ? 'linked' : 'unlinked'} ${t.id} ${on ? 'to' : 'from'} ${item.id} "${title}"`,
        from: on ? null : t.id,
        to: on ? t.id : null,
        touched: [item.uid, t.uid],
        undo: ctx.isOwner ? { t: 'item.link', id: item.id, target: t.id, kind: t.kind, was } : undefined,
      };
    });
}
export const linkItem = itemLink(true);
export const unlinkItem = itemLink(false);

export async function undoItemLink(tx: Tx, u: { id: string; target: string; kind: string; was: string | boolean }): Promise<string[]> {
  const t = await resolve(tx, u.target);
  if (t.kind === 'work') {
    await tx.exec(`MATCH (:Work {id: $w})-[r:BUILDS]->(:Item) DELETE r`, { w: t.id });
    if (typeof u.was === 'string' && u.was) await tx.exec(`MATCH (w:Work {id: $w}), (i:Item {id: $i}) CREATE (w)-[:BUILDS]->(i)`, { w: t.id, i: u.was });
  } else await setLink(tx, u.id, t, u.was === true);
  return [`item:${u.id}`, t.uid];
}

// ───────────────────────── archive and restore (ROUND2.md section 3) ─────────────────────────

export interface ArchiveFacts {
  kind: 'item' | 'work' | 'decision' | 'bug';
  /** The owner's word: true / false, or null when none was given. An explicit value wins (bugs have none). */
  flag: boolean | null;
  /** Item status, work state, decision status or bug status. */
  status: string;
  /** A decision: its answer is not picked up yet. */
  unpicked?: boolean;
}

/** THE rule. Nothing else decides whether a record is archived. */
export function isArchived(f: ArchiveFacts): boolean {
  if (f.kind !== 'bug' && f.flag !== null) return f.flag;
  switch (f.kind) {
    case 'item':
    case 'work':
      return f.status === 'done' || f.status === 'dropped';
    case 'bug':
      return f.status === 'fixed' || f.status === 'wontfix';
    case 'decision':
      return f.status === 'answered' && !f.unpicked;
  }
}

async function archiveFacts(tx: Tx, ref: Ref): Promise<ArchiveFacts & { title: string }> {
  const r = await tx.one(
    `MATCH (n:Record {uid: $uid})
     RETURN n.archived AS flag, coalesce(n.title, '') AS title, CASE WHEN n:Work THEN n.state ELSE n.status END AS status,
       EXISTS { MATCH (c:Change)-[:CHANGED]->(n) WHERE c.kind = 'owner' AND c.action IN ['decision.answer', 'decision.accept'] AND c.pickedUpAt IS NULL AND coalesce(c.undone, false) = false } AS unpicked`,
    { uid: ref.uid },
  );
  if (!r) return notFound(`unknown record ${ref.id}`);
  return { kind: ref.kind as ArchiveFacts['kind'], flag: typeof r['flag'] === 'boolean' ? r['flag'] : null, status: str(r['status']), unpicked: r['unpicked'] === true, title: str(r['title']) };
}

function archiveOp(archive: boolean) {
  return (app: App, a: { id: string; caller: Caller }): Promise<Done> =>
    mutate(app, a.caller, async (tx, ctx) => {
      const ref = await resolveAs(tx, a.id, ['item', 'work', 'decision'], 'id').catch((e: unknown) => {
        if (e instanceof Error && /is a /.test(e.message)) return bad(`"${String(a.id).slice(0, 80)}" cannot be archived: only items, work items and answered decisions can`);
        throw e;
      });
      const facts = await archiveFacts(tx, ref);
      const now = isArchived(facts);
      if (archive) {
        if (ref.kind === 'decision' && facts.status !== 'answered') return refuse(`${ref.id} is still open: only an answered decision can be archived`);
        if (now) return refuse(`${ref.id} is already archived`);
      } else if (!now) return refuse(`${ref.id} is not archived`);
      await tx.exec(`MATCH (n:Record {uid: $uid}) SET n.archived = $v`, { uid: ref.uid, v: archive });
      return {
        action: archive ? 'archive' : 'restore',
        summary: `${ctx.by} ${archive ? 'archived' : 'restored'} ${ref.id}${facts.title ? ` "${facts.title}"` : ''}`,
        from: facts.flag,
        to: archive,
        touched: [ref.uid],
        undo: ctx.isOwner ? { t: 'archive', id: ref.id, uid: ref.uid, prev: facts.flag } : undefined,
      };
    });
}
export const archive = archiveOp(true);
export const restore = archiveOp(false);

export async function undoArchive(tx: Tx, u: { uid: string; prev: boolean | null }): Promise<string[]> {
  await tx.exec(`MATCH (n:Record {uid: $uid}) SET n.archived = $v`, { uid: u.uid, v: u.prev });
  return [u.uid];
}
