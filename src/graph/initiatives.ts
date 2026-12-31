// Initiatives (round 3): a project is a node (P-001) with a goal; an item is in at most one; a release shows an
// initiative as one group (see groups.ts). Agents may create and edit initiatives and put an item in one; the order of
// steps and of the tab is the owner's.
import { lineText, mutate, noteText, oneOf, ownerOnly, type App, type Caller, type Ctx, type Done, type MoveEdge, type Outcome, type Skipped } from './core.ts';
import { bad, notFound, refuse } from './errors.ts';
import { INITIATIVE_RE, ITEM_RE, resolve, resolveAs } from './ids.ts';
import { endPosition, entryAfterItem, entryPositionOfItem, initiativeOfItem, placeEntry, releaseEntries, releaseOfItem, stepEntries, syncGroups } from './groups.ts';
import { nextOf, planMove, type Entry } from './ordering.ts';
import type { Tx } from './tx.ts';
import { inferProject, linkProject } from './projects.ts';
import { takeSummary, type SummaryArgs } from './summary.ts';

const MAX_TITLE = 200;
const MAX_GOAL = 1000;
const MAX_ITEMS = 200;
export const INITIATIVE_STATUSES = ['active', 'paused', 'done', 'dropped'] as const;
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v));
/** The one way a title becomes its uniqueness key (checkTitle, create and edit all use it; the database never lower-cases). */
export const titleKey = (t: string): string => t.normalize('NFC').toLowerCase();

async function nextInitiativeId(tx: Tx): Promise<string> {
  const r = await tx.one(`MERGE (c:Counter {id: 'initiative'}) ON CREATE SET c.value = 0, c.lock = 0 SET c.value = c.value + 1 RETURN c.value AS v`);
  return `P-${String(num(r?.['v'])).padStart(3, '0')}`;
}

async function initiative(tx: Tx, id: unknown, what = 'initiative') {
  try {
    return await resolveAs(tx, id, ['initiative'], what);
  } catch (e) {
    if (e instanceof Error && /^unknown /.test(e.message)) return notFound(`unknown initiative "${String(id).slice(0, 40)}" (dragsilk list initiatives)`);
    throw e;
  }
}

async function checkTitle(tx: Tx, title: string, self: string | null): Promise<void> {
  const hit = await tx.one(`MATCH (p:Initiative {titleKey: $k}) WHERE p.id <> $self RETURN p.id AS id`, { k: titleKey(title), self: self ?? '' });
  if (hit) refuse(`initiative title "${title.slice(0, 80)}" is already used by ${str(hit['id'])}`);
}

async function allInitiatives(tx: Tx): Promise<Entry[]> {
  const rows = await tx.all(`MATCH (p:Initiative) RETURN p.id AS id, p.position AS pos ORDER BY p.position, p.id`);
  return rows.map((r) => ({ id: str(r['id']), pos: num(r['pos']) }));
}

interface Left {
  id: string;
  /** The initiative the item was in before (empty = none). */
  was: string;
  /** The item after it in the old initiative's steps (undo puts it back before that one). */
  next: string | null;
  /** The entry that followed the item's entry in its release (undo of a join puts the item back before it). */
  nextEntry?: string | null;
}

/** Put items at the end of an initiative's steps (or before `before`), leaving their old initiatives. Returns what undo needs. */
async function joinItems(tx: Tx, ctx: Ctx, p: string, ids: string[], before: string | null): Promise<{ left: Left[]; moves: MoveEdge[] }> {
  const left: Left[] = [];
  const moves: MoveEdge[] = [];
  const touched = new Set<string>([p]);
  // review M1: an agent never changes the order of a release, so a group this call creates takes the place the first item's entry had
  const slots = new Map<string, number>();
  for (const id of ids) {
    const was = await initiativeOfItem(tx, id);
    const steps = was ? await stepEntries(tx, was) : [];
    const next = was ? nextOf(steps.map((e) => e.id), id) : null;
    const rel = await releaseOfItem(tx, id);
    const fromPosition = await entryPositionOfItem(tx, id);
    const nextEntry = await entryAfterItem(tx, id);
    if (!ctx.isOwner && rel && fromPosition !== null && !slots.has(rel)) slots.set(rel, fromPosition);
    if (was) {
      await tx.exec(`MATCH (:Item {id: $id})-[r:IN_INITIATIVE]->() DELETE r`, { id });
      touched.add(was);
    }
    const cur = await stepEntries(tx, p);
    const withMe: Entry[] = [...cur, { id, pos: (cur[cur.length - 1]?.pos ?? 0) + 1 }];
    const plan = planMove(withMe, id, before, `initiative ${p}`, true);
    await tx.exec(`MATCH (i:Item {id: $id}), (p:Initiative {id: $p}) CREATE (i)-[:IN_INITIATIVE {position: toFloat($pos), since: datetime($now)}]->(p)`, { id, p, pos: withMe[withMe.length - 1]!.pos, now: ctx.now });
    await tx.exec(`UNWIND $sets AS s MATCH (:Item {id: s.id})-[r:IN_INITIATIVE]->(:Initiative {id: $p}) SET r.position = toFloat(s.pos)`, { sets: plan.sets, p });
    left.push({ id, was, next, nextEntry });
    moves.push({ uid: `item:${id}`, fromRelease: rel, toRelease: rel, fromPosition, fromInitiative: was || null, toInitiative: p });
  }
  const created = await syncGroups(tx, ctx, touched);
  for (const c of created) {
    const at = slots.get(c.release);
    if (c.initiative !== p || at === undefined) continue;
    // a tie with another entry would be a reorder: then the group stays at the end
    if ((await releaseEntries(tx, c.release)).some((e) => e.id !== p && e.pos === at)) continue;
    await tx.exec(`MATCH (:Initiative {id: $p})-[g:GROUP_IN]->(:Release {id: $r}) SET g.position = toFloat($pos)`, { p, r: c.release, pos: at });
  }
  for (const m of moves) m.toPosition = await entryPositionOfItem(tx, m.uid.slice(5));
  return { left, moves };
}

/** Take items out of their initiative; they become loose items at the end of their release. */
async function leaveItems(tx: Tx, ctx: Ctx, ids: string[], putBefore: Record<string, string | null> = {}): Promise<{ left: Left[]; moves: MoveEdge[] }> {
  const left: Left[] = [];
  const moves: MoveEdge[] = [];
  const touched = new Set<string>();
  for (const id of ids) {
    const was = await initiativeOfItem(tx, id);
    if (!was) continue;
    const steps = await stepEntries(tx, was);
    const rel = await releaseOfItem(tx, id);
    const fromPosition = await entryPositionOfItem(tx, id);
    await tx.exec(`MATCH (:Item {id: $id})-[r:IN_INITIATIVE]->() DELETE r`, { id });
    // review M1: an agent never changes the order: when the item was its group's last one in this release, it takes the group's place
    const grouped = (await tx.one(`MATCH (:Initiative {id: $p})-[g:GROUP_IN]->(:Release {id: $rel}) RETURN 1 AS x`, { p: was, rel })) !== null;
    const others = num((await tx.one(`MATCH (:Initiative {id: $p})<-[:IN_INITIATIVE]-(o:Item)-[:IN_RELEASE]->(:Release {id: $rel}) WHERE o.id <> $id RETURN count(o) AS n`, { p: was, rel, id }))?.['n']);
    const pos = !ctx.isOwner && others === 0 && fromPosition !== null ? fromPosition : await endPosition(tx, rel);
    // no group edge (a released release): the item already is a loose entry in its place
    if (grouped) await tx.exec(`MATCH (:Item {id: $id})-[r:IN_RELEASE]->(:Release {id: $rel}) SET r.position = toFloat($pos)`, { id, rel, pos });
    touched.add(was);
    const nextEntry = await entryAfterItem(tx, id);
    left.push({ id, was, next: nextOf(steps.map((e) => e.id), id), nextEntry });
    moves.push({ uid: `item:${id}`, fromRelease: rel, toRelease: rel, fromPosition, fromInitiative: was, toInitiative: null });
  }
  await syncGroups(tx, ctx, touched);
  for (const id of Object.keys(putBefore)) {
    const rel = await releaseOfItem(tx, id);
    if (rel && !(await initiativeOfItem(tx, id))) await placeEntry(tx, rel, id, putBefore[id] ?? null, true);
  }
  for (const m of moves) m.toPosition = await entryPositionOfItem(tx, m.uid.slice(5));
  return { left, moves };
}

async function distinctItems(tx: Tx, ids: unknown): Promise<string[]> {
  const out: string[] = [];
  const list = Array.isArray(ids) ? ids : [];
  if (list.length > MAX_ITEMS) return bad(`"items" holds ${list.length} ids, at most ${MAX_ITEMS} are allowed`);
  for (const raw of list) {
    const it = await resolveAs(tx, raw, ['item'], 'items');
    if (out.includes(it.id)) return bad(`${it.id} is listed twice`);
    out.push(it.id);
  }
  return out;
}

export function newInitiative(app: App, a: { title: string; goal?: string | null; items?: string[] | null; project?: string | null; caller: Caller } & SummaryArgs): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    const title = lineText(a.title, 'title', MAX_TITLE);
    const goal = (noteText(a.goal, 'goal', MAX_GOAL) ?? '').trim();
    await checkTitle(tx, title, null);
    const line = takeSummary(ctx, a, title, 'initiative');
    const ids = await distinctItems(tx, a.items ?? []);
    const id = await nextInitiativeId(tx);
    const all = await allInitiatives(tx);
    await tx.exec(
      `CREATE (p:Initiative:Record {id: $id, uid: $uid, title: $title, titleKey: $key, goal: $goal, status: 'active', position: toFloat($pos), created: datetime($now)}) SET p.summary = $summary, p.summarySource = $source`,
      { id, uid: `initiative:${id}`, title, key: titleKey(title), goal, pos: (all[all.length - 1]?.pos ?? 0) + 1, now: ctx.now, summary: line.summary, source: line.source },
    );
    await linkProject(tx, `initiative:${id}`, await inferProject(tx, a.project, ids.map((i) => `item:${i}`)));
    const j = await joinItems(tx, ctx, id, ids, null);
    return {
      action: 'initiative.new',
      summary: `${ctx.by} created initiative ${id} "${title}"${ids.length ? ` with ${ids.length} item${ids.length === 1 ? '' : 's'}` : ''}`,
      from: null,
      to: id,
      id,
      touched: [`initiative:${id}`, ...ids.map((i) => `item:${i}`)],
      moves: j.moves,
      undo: ctx.isOwner ? { t: 'initiative.new', id, left: j.left } : undefined,
    };
  });
}

export function editInitiative(app: App, a: { id: string; title?: string | null; goal?: string | null; status?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const p = await initiative(tx, a.id, 'id');
    const cur = (await tx.one(`MATCH (p:Initiative {id: $id}) RETURN p.title AS title, coalesce(p.goal, '') AS goal, p.status AS status`, { id: p.id }))!;
    const from: Record<string, string> = {};
    const to: Record<string, string> = {};
    const set = (k: 'title' | 'goal' | 'status', v: string | undefined): void => {
      if (v === undefined || v === str(cur[k])) return;
      from[k] = str(cur[k]);
      to[k] = v;
    };
    set('title', a.title != null ? lineText(a.title, 'title', MAX_TITLE) : undefined);
    set('goal', a.goal != null ? (noteText(a.goal, 'goal', MAX_GOAL) ?? '').trim() : undefined);
    set('status', a.status != null ? oneOf(a.status, INITIATIVE_STATUSES, 'status') : undefined);
    if (Object.keys(to).length === 0) return refuse('nothing to change');
    if (to['title'] !== undefined) await checkTitle(tx, to['title'], p.id);
    await applyInitiativeFields(tx, p.id, to);
    return {
      action: 'initiative.edit',
      summary: `${ctx.by} changed ${Object.keys(to).join(', ')} of ${p.id} "${to['title'] ?? str(cur['title'])}"${to['status'] ? ` (now ${to['status']})` : ''}`,
      from,
      to,
      touched: [p.uid],
      undo: ctx.isOwner ? { t: 'initiative.edit', id: p.id, from, to } : undefined,
    };
  });
}

async function applyInitiativeFields(tx: Tx, id: string, f: Record<string, string>): Promise<void> {
  await tx.exec(
    `MATCH (p:Initiative {id: $id}) SET p.title = coalesce($title, p.title), p.titleKey = coalesce($key, p.titleKey), p.goal = coalesce($goal, p.goal), p.status = coalesce($status, p.status)`,
    { id, title: f['title'] ?? null, key: f['title'] === undefined ? null : titleKey(f['title']), goal: f['goal'] ?? null, status: f['status'] ?? null },
  );
}

export function setItemInitiative(app: App, a: { id: string; initiative?: string | null; before?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const item = await resolveAs(tx, a.id, ['item'], 'id');
    const title = str((await tx.one(`MATCH (i:Item {id: $id}) RETURN i.title AS t`, { id: item.id }))?.['t']);
    const now = await initiativeOfItem(tx, item.id);
    if (a.initiative == null || a.initiative === '') {
      if (!now) return { skipped: true, id: item.id, message: `${item.id} is in no initiative already` };
      const l = await leaveItems(tx, ctx, [item.id]);
      return {
        action: 'item.initiative',
        summary: `${ctx.by} took ${item.id} "${title}" out of initiative ${now}`,
        from: now,
        to: null,
        touched: [item.uid, `initiative:${now}`],
        moves: l.moves,
        undo: ctx.isOwner ? { t: 'item.initiative', ...l.left[0]!, to: '' } : undefined,
      };
    }
    const p = await initiative(tx, a.initiative, 'initiative');
    let before: string | null = null;
    if (a.before != null && a.before !== '') {
      if (!ITEM_RE.test(a.before)) return bad(`"before" must be an item of ${p.id}`);
      if (!(await stepEntries(tx, p.id)).some((e) => e.id === a.before)) return notFound(`${a.before} is not a step of ${p.id}`);
      before = a.before;
    }
    if (now === p.id && before === null) return { skipped: true, id: item.id, message: `${item.id} is already in ${p.id}` };
    if (now === p.id) {
      // only the place of the step: initiativeStepMove is the owner's; an agent may not reorder
      return refuse(`${item.id} is already in ${p.id}; its place among the steps is the owner's: ask the owner: dragsilk ask …`);
    }
    const j = await joinItems(tx, ctx, p.id, [item.id], before);
    return {
      action: 'item.initiative',
      summary: `${ctx.by} put ${item.id} "${title}" in initiative ${p.id}${now ? ` (was ${now})` : ''}`,
      from: now || null,
      to: p.id,
      touched: [item.uid, p.uid, ...(now ? [`initiative:${now}`] : [])],
      moves: j.moves,
      undo: ctx.isOwner ? { t: 'item.initiative', ...j.left[0]!, to: p.id } : undefined,
    };
  });
}

export function initiativeStepMove(app: App, a: { id: string; before?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    ownerOnly(ctx, 'change the order of an initiative\'s steps');
    const item = await resolveAs(tx, a.id, ['item'], 'id');
    const p = await initiativeOfItem(tx, item.id);
    if (!p) return refuse(`${item.id} is in no initiative`);
    const steps = await stepEntries(tx, p);
    const before = a.before ?? null;
    if (before !== null && !steps.some((e) => e.id === before)) return notFound(`${before} is not a step of ${p}`);
    if (before === item.id) return refuse('nothing to change');
    const ids = steps.map((e) => e.id);
    const was = ids.indexOf(item.id) + 1;
    const plan = planMove(steps, item.id, before, `initiative ${p}`);
    if (plan.place === was) return refuse('nothing to change');
    await tx.exec(`UNWIND $sets AS s MATCH (:Item {id: s.id})-[r:IN_INITIATIVE]->(:Initiative {id: $p}) SET r.position = toFloat(s.pos)`, { sets: plan.sets, p });
    return {
      action: 'initiative.step',
      summary: `${ctx.by} moved ${item.id} to step ${plan.place} of ${p}`,
      from: was,
      to: plan.place,
      touched: [item.uid, `initiative:${p}`],
      undo: { t: 'initiative.step', id: item.id, p, next: nextOf(ids, item.id) },
    };
  });
}

export async function undoStep(tx: Tx, u: { id: string; p: string; next: string | null }): Promise<string[]> {
  const now = await initiativeOfItem(tx, u.id);
  if (now !== u.p) return refuse(`${u.id} is no longer in ${u.p}: nothing was moved back`);
  const steps = await stepEntries(tx, u.p);
  const plan = planMove(steps, u.id, u.next, `initiative ${u.p}`, true);
  await tx.exec(`UNWIND $sets AS s MATCH (:Item {id: s.id})-[r:IN_INITIATIVE]->(:Initiative {id: $p}) SET r.position = toFloat(s.pos)`, { sets: plan.sets, p: u.p });
  return [`item:${u.id}`, `initiative:${u.p}`];
}

export function initiativeOrderMove(app: App, a: { id: string; before?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    ownerOnly(ctx, 'change the order of initiatives');
    const p = await initiative(tx, a.id, 'id');
    const list = await allInitiatives(tx);
    const ids = list.map((e) => e.id);
    const before = a.before ?? null;
    if (before !== null && !INITIATIVE_RE.test(before)) return bad('"before" must be an initiative id (P-001)');
    if (before !== null && !ids.includes(before)) return notFound(`unknown initiative "${before}"`);
    if (before === p.id) return refuse('nothing to change');
    const was = ids.indexOf(p.id) + 1;
    const plan = planMove(list, p.id, before, 'the initiatives');
    if (plan.place === was) return refuse('nothing to change');
    await tx.exec(`UNWIND $sets AS s MATCH (p:Initiative {id: s.id}) SET p.position = toFloat(s.pos)`, { sets: plan.sets });
    return {
      action: 'initiative.order',
      summary: `${ctx.by} moved ${p.id} to place ${plan.place} of the initiatives`,
      from: was,
      to: plan.place,
      touched: [p.uid],
      undo: { t: 'initiative.order', id: p.id, next: nextOf(ids, p.id) },
    };
  });
}

export async function undoInitiativeOrder(tx: Tx, u: { id: string; next: string | null }): Promise<string[]> {
  const list = await allInitiatives(tx);
  const plan = planMove(list, u.id, u.next, 'the initiatives', true);
  await tx.exec(`UNWIND $sets AS s MATCH (p:Initiative {id: s.id}) SET p.position = toFloat(s.pos)`, { sets: plan.sets });
  return [`initiative:${u.id}`];
}

export async function undoInitiativeEdit(tx: Tx, u: { id: string; from: Record<string, string>; to?: Record<string, string> }): Promise<string[]> {
  // review L4: only back from what the change set; a later edit is not written over
  if (u.to) {
    const cur = await tx.one(`MATCH (p:Initiative {id: $id}) RETURN p.title AS title, coalesce(p.goal, '') AS goal, p.status AS status`, { id: u.id });
    if (!cur) return refuse(`initiative ${u.id} is gone: nothing was changed back`);
    const moved = Object.keys(u.to).filter((k) => str(cur[k]) !== u.to![k]);
    if (moved.length) return refuse(`${u.id} was changed since: ${moved.map((k) => `${k} is now "${str(cur[k]).slice(0, 60)}", not "${u.to![k]!.slice(0, 60)}"`).join('; ')}. Nothing was changed back.`);
  }
  if (u.from['title'] !== undefined) await checkTitle(tx, u.from['title'], u.id);
  await applyInitiativeFields(tx, u.id, u.from);
  return [`initiative:${u.id}`];
}

/** Undo of a new initiative: the items go back where they were; the initiative stays, marked dropped (its number is not reused). */
export async function undoInitiativeNew(tx: Tx, ctx: Ctx, u: { id: string; left: Left[] }): Promise<string[]> {
  const uids = [`initiative:${u.id}`];
  // review L4: only the items this change put in, and only while they are still in it; items added later stay
  const was = new Set(u.left.map((l) => l.id));
  const members = (await stepEntries(tx, u.id)).map((e) => e.id).filter((id) => was.has(id));
  const stay = new Set(members);
  await leaveItems(tx, ctx, members, Object.fromEntries(u.left.filter((l) => !l.was).map((l) => [l.id, l.nextEntry ?? null])));
  for (const l of u.left) {
    if (!stay.has(l.id)) continue;
    if (l.was) await joinItems(tx, ctx, l.was, [l.id], l.next);
    uids.push(`item:${l.id}`);
  }
  await tx.exec(`MATCH (p:Initiative {id: $id}) SET p.status = 'dropped'`, { id: u.id });
  return uids;
}

/** Undo of putting an item in or out of an initiative. */
export async function undoItemInitiative(tx: Tx, ctx: Ctx, u: Left & { to?: string }): Promise<string[]> {
  const uids = [`item:${u.id}`];
  const cur = await initiativeOfItem(tx, u.id);
  if (u.to !== undefined && cur !== u.to) return refuse(`${u.id} is now in ${cur ? `initiative ${cur}` : 'no initiative'}, not ${u.to ? `in ${u.to}` : 'out of every initiative'} where the change put it: nothing was changed back`);
  if (cur) uids.push(`initiative:${cur}`);
  if (u.was) {
    if (cur === u.was) return refuse(`${u.id} is already back in ${u.was}`);
    await joinItems(tx, ctx, u.was, [u.id], u.next);
    uids.push(`initiative:${u.was}`);
  } else await leaveItems(tx, ctx, [u.id], { [u.id]: u.nextEntry ?? null });
  return uids;
}

export type { Left };
export { resolve };
