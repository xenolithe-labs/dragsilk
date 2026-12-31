// Releases you can change, bulk moves and closing (round 3). All owner-only (review: agents ask with `dragsilk ask`).
// Nothing here moves an item into a released release; every bulk mutation takes `expect` and is ONE Change whose
// CHANGED edges keep each item's from and to.
import { lineText, mutate, noteText, oneOf, ownerOnly, type App, type Caller, type Ctx, type Done, type MoveEdge, type Outcome } from './core.ts';
import { bad, notFound, refuse } from './errors.ts';
import { INITIATIVE_RE, ITEM_RE, NEW_RELEASE_RE, PROJECT_RE, SHELF_IDS } from './ids.ts';
import { resolveReleaseId, versionOf } from './release-names.ts';
import { recomputeBugs } from './bugs.ts';
import { entryAfterItem, initiativeOfItem, isShelf, placeEntry, placeItems, releaseEntries, releaseOfItem, type Placed } from './groups.ts';
import { planMove, nextOf, type Entry } from './ordering.ts';
import { requireOpenRelease } from './plan.ts';
import { takeSummary, type SummaryArgs } from './summary.ts';
import type { Tx } from './tx.ts';

export interface Expect {
  id: string;
  release: string;
}
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v));
export const RELEASE_STATUSES = ['planned', 'in-progress', 'released'] as const;
const MAX_BULK = 500;
const MAX_RELEASE_ID = 32;
const MAX_TITLE = 200;
const MAX_NOTE = 2000;
const STALE = 'Changed since you opened this. Look again.';
const LATE_STAGES = ['merged', 'combined-check', 'proof', 'owner-word', 'released'];

async function releaseRow(tx: Tx, id: unknown, what = 'release'): Promise<{ id: string; uid: string; status: string; kind: string; title: string; position: number }> {
  if (typeof id !== 'string' || !id.trim()) return bad(`"${what}" must be a release name`);
  const full = await resolveReleaseId(tx, id);
  if (!full) return notFound(`unknown release "${id.slice(0, 64)}"`);
  const r = (await tx.one(`MATCH (r:Release {id: $id}) RETURN r.id AS id, r.status AS status, r.kind AS kind, coalesce(r.title, r.id) AS title, r.position AS position`, { id: full }))!;
  return { id: str(r['id']), uid: `release:${str(r['id'])}`, status: str(r['status']), kind: isShelf(str(r['id']), r['kind']) ? 'shelf' : 'release', title: str(r['title']), position: num(r['position']) };
}

async function allReleases(tx: Tx): Promise<(Entry & { kind: string; status: string })[]> {
  const rows = await tx.all(`MATCH (r:Release) RETURN r.id AS id, r.position AS pos, r.kind AS kind, r.status AS status ORDER BY r.position, r.id`);
  return rows.map((r) => ({ id: str(r['id']), pos: num(r['pos']), kind: isShelf(str(r['id']), r['kind']) ? 'shelf' : 'release', status: str(r['status']) }));
}

async function itemIds(tx: Tx, raw: unknown, what: string): Promise<string[]> {
  if (!Array.isArray(raw)) return bad(`"${what}" must be a list of item ids`);
  if (raw.length > MAX_BULK) return bad(`"${what}" holds ${raw.length} ids, at most ${MAX_BULK} are allowed`);
  const out: string[] = [];
  for (const x of raw) {
    if (typeof x !== 'string' || !ITEM_RE.test(x)) return bad(`"${what}" holds "${String(x).slice(0, 40)}", which is not an item id`);
    const hit = await tx.one(`MATCH (i:Item {id: $id}) RETURN 1 AS x`, { id: x });
    if (!hit) return notFound(`unknown item ${x}`);
    if (out.includes(x)) return bad(`${x} is listed twice`);
    out.push(x);
  }
  return out;
}

/** The dialog's view must still be true: every listed item is in the release the dialog saw. */
async function checkExpect(tx: Tx, ids: string[], expect: unknown): Promise<void> {
  const list = Array.isArray(expect) ? (expect as Expect[]) : [];
  const seen = new Map<string, string>();
  for (const e of list) {
    if (!e || typeof e.id !== 'string' || typeof e.release !== 'string') return bad('"expect" must hold {id, release} entries');
    seen.set(e.id, e.release);
  }
  for (const id of ids) {
    if (!seen.has(id)) return bad(`"expect" has no entry for ${id}: say where the dialog saw it`);
  }
  for (const id of ids) {
    if ((await releaseOfItem(tx, id)) !== seen.get(id)) return refuse(STALE);
  }
}

const moveEdges = (placed: Placed[]): MoveEdge[] =>
  placed.map((p) => ({ uid: `item:${p.id}`, fromRelease: p.fromRelease, toRelease: p.toRelease, fromPosition: p.fromPosition, toPosition: p.toPosition, fromInitiative: p.initiative || null, toInitiative: p.initiative || null }));

const listIds = (ids: string[], max = 6): string => (ids.length <= max ? ids.join(', ') : `${ids.slice(0, max).join(', ')} and ${ids.length - max} more`);

async function initiativesOf(tx: Tx, ids: string[]): Promise<string[]> {
  const out = new Set<string>();
  for (const id of ids) {
    const p = await initiativeOfItem(tx, id);
    if (p) out.add(p);
  }
  return [...out];
}

// ───────────────────────── moveItems ─────────────────────────

interface MovedPlan {
  id: string;
  /** Where undo puts it: its old release, before the entry that followed it. */
  release: string;
  next: string | null;
  /** Where the move put it (undo only moves it back from there). */
  to: string;
}

export function moveItems(app: App, a: { ids: string[]; release: string; expect: Expect[]; before?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome> => {
    ownerOnly(ctx, 'move items between releases');
    const ids = await itemIds(tx, a.ids, 'ids');
    if (ids.length === 0) return bad('"ids" must name at least one item');
    const rel = await requireOpenRelease(tx, a.release);
    await checkExpect(tx, ids, a.expect);
    const before = a.before ?? null;
    if (before !== null && before !== '' && !INITIATIVE_RE.test(before) && !ITEM_RE.test(before)) return bad(`"before" must be an entry of ${rel.id} (a P-… or I-… id)`);
    const inRel = (await Promise.all(ids.map((i) => releaseOfItem(tx, i)))).every((r) => r === rel.id);
    if (inRel && before === null) return refuse('nothing to change: every item is already in that release');
    const placed = await placeItems(tx, ctx, ids, rel.id, before === '' ? null : before);
    const from = [...new Set(placed.map((p) => p.fromRelease).filter((r) => r && r !== rel.id))];
    const n = ids.length;
    const inits = await initiativesOf(tx, ids);
    return {
      action: 'items.move',
      summary: `${ctx.by} moved ${n === 1 ? ids[0]! : `${n} items (${listIds(ids)})`} ${from.length ? `from ${from.join(', ')} ` : ''}to ${rel.id}`,
      from: placed.map((p) => `${p.id} ${p.fromRelease}`).join('; '),
      to: rel.id,
      touched: [...ids.map((i) => `item:${i}`), rel.uid, ...from.map((r) => `release:${r}`), ...inits.map((p) => `initiative:${p}`)],
      moves: moveEdges(placed),
      undo: { t: 'items.move', items: placed.map((p): MovedPlan => ({ id: p.id, release: p.fromRelease, next: p.next, to: p.toRelease })) },
    };
  });
}

export interface UndoResult {
  touched: string[];
  moves?: MoveEdge[];
  message?: string;
}

/** Undo of a bulk move: each item goes back before the entry that followed it, unless it is no longer where the move put it. */
export async function undoItemsMove(tx: Tx, ctx: Ctx, u: { items: MovedPlan[] }): Promise<UndoResult> {
  const skipped: string[] = [];
  const done: Placed[] = [];
  const rels = new Set<string>();
  for (const it of u.items) {
    const cur = await releaseOfItem(tx, it.id);
    const target = await tx.one(`MATCH (r:Release {id: $id}) RETURN r.status AS status`, { id: it.release });
    if (cur !== it.to) {
      skipped.push(`${it.id} is now in ${cur || 'no release'}, not in ${it.to}`);
      continue;
    }
    if (!target) {
      skipped.push(`${it.id}: release ${it.release} is gone`);
      continue;
    }
    // review M2: an item that sits in a released release (it shipped there) is not taken out of it
    if (cur && (await tx.one(`MATCH (r:Release {id: $id}) RETURN r.status AS status`, { id: cur }))?.['status'] === 'released') {
      skipped.push(`${it.id} is in ${cur}, which is released: it cannot be moved out of it`);
      continue;
    }
    if (target['status'] === 'released') {
      skipped.push(`${it.id}: ${it.release} is released and takes no new work`);
      continue;
    }
    const [p] = await placeItems(tx, ctx, [it.id], it.release, it.next, true);
    done.push(p!);
    rels.add(it.release);
    rels.add(it.to);
  }
  if (done.length === 0 && skipped.length > 0) return refuse(`nothing was moved back: ${skipped.join('; ')}`);
  return {
    touched: [...done.map((d) => `item:${d.id}`), ...[...rels].map((r) => `release:${r}`)],
    moves: moveEdges(done),
    ...(skipped.length ? { message: `not moved back: ${skipped.join('; ')}` } : {}),
  };
}

// ───────────────────────── the order inside a release ─────────────────────────

export function releaseGroupMove(app: App, a: { release: string; entry: string; before?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    ownerOnly(ctx, 'change the order inside a release');
    const rel = await releaseRow(tx, a.release);
    const entries = await releaseEntries(tx, rel.id);
    if (!INITIATIVE_RE.test(a.entry) && !ITEM_RE.test(a.entry)) return bad('"entry" must be a P-… or I-… id');
    if (!entries.some((e) => e.id === a.entry)) return notFound(`${a.entry} is not an entry of release ${rel.id} (a group, or an item in no initiative)`);
    let before: string | null = a.before ?? null;
    if (before !== null && ITEM_RE.test(before) && !entries.some((e) => e.id === before)) before = (await initiativeOfItem(tx, before)) || before;
    if (before !== null && !entries.some((e) => e.id === before)) return notFound(`${before} is not an entry of release ${rel.id}`);
    if (before === a.entry) return refuse('nothing to change');
    const ids = entries.map((e) => e.id);
    const was = ids.indexOf(a.entry) + 1;
    const place = await placeEntry(tx, rel.id, a.entry, before);
    if (place === was) return refuse('nothing to change');
    return {
      action: 'release.group',
      summary: `${ctx.by} moved ${a.entry} to place ${place} of ${rel.id}`,
      from: was,
      to: place,
      touched: [rel.uid, ...(INITIATIVE_RE.test(a.entry) ? [`initiative:${a.entry}`] : [`item:${a.entry}`])],
      undo: { t: 'release.group', release: rel.id, entry: a.entry, next: nextOf(ids, a.entry) },
    };
  });
}

export async function undoReleaseGroup(tx: Tx, u: { release: string; entry: string; next: string | null }): Promise<string[]> {
  const entries = await releaseEntries(tx, u.release);
  if (!entries.some((e) => e.id === u.entry)) return refuse(`${u.entry} is no longer an entry of ${u.release}: nothing was moved back`);
  await placeEntry(tx, u.release, u.entry, u.next, true);
  return [`release:${u.release}`, INITIATIVE_RE.test(u.entry) ? `initiative:${u.entry}` : `item:${u.entry}`];
}

// ───────────────────────── releases ─────────────────────────

export function addRelease(app: App, a: { id: string; project?: string | null; title?: string | null; note?: string | null; after?: string | null; status?: string | null; caller: Caller } & SummaryArgs): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    ownerOnly(ctx, 'add a release');
    const raw = typeof a.id === 'string' ? a.id.trim() : '';
    const sep = raw.indexOf('@');
    const version = sep < 0 ? raw : raw.slice(sep + 1);
    if (!NEW_RELEASE_RE.test(version)) return bad('Use a version number, for example 0.8.1.');
    if (version.length > MAX_RELEASE_ID) return bad(`A release name is at most ${MAX_RELEASE_ID} characters.`);
    // W200: a release belongs to a project and its id is <project>@<version>. A database with no project yet (before the migration) keeps the bare version.
    const known = (await tx.all(`MATCH (p:Project) RETURN p.id AS id ORDER BY p.position`)).map((p) => str(p['id']));
    let project: string | null = sep >= 0 ? raw.slice(0, sep) : (a.project ?? null);
    if (project !== null && !PROJECT_RE.test(project)) return bad(`"${String(project).slice(0, 40)}" is not a project id`);
    if (sep >= 0 && a.project != null && a.project !== project) return bad(`the id names project ${project} but --project says ${a.project}`);
    if (project === null && known.length === 1) project = known[0]!;
    if (project === null && known.length > 1) return bad(`say which project the release is in (${known.join(', ')})`);
    if (project !== null && !known.includes(project)) return notFound(`unknown project "${project}"`);
    const id = project ? `${project}@${version}` : version;
    if (await tx.one(`MATCH (n:Record {id: $id}) RETURN 1 AS x`, { id })) return refuse(`"${id}" is already the id of another record`);
    const status = a.status != null ? oneOf(a.status, ['planned', 'in-progress'] as const, 'status') : 'planned';
    const title = a.title == null || String(a.title).trim() === '' ? `Release ${version}` : lineText(a.title, 'title', MAX_TITLE);
    const note = (noteText(a.note, 'note', MAX_NOTE) ?? '').trim();
    const line = takeSummary(ctx, a, title, 'release');
    const list = await allReleases(tx);
    let at: number;
    if (a.after != null && a.after !== '') {
      const afterId = (await resolveReleaseId(tx, String(a.after), project)) ?? String(a.after);
      const i = list.findIndex((r) => r.id === afterId);
      if (i < 0) return notFound(`unknown release "${String(a.after).slice(0, 64)}"`);
      if (list[i]!.kind === 'shelf') return refuse(`${a.after} is a shelf: a release goes before the shelves`);
      at = i + 1;
    } else {
      const lastRelease = list.map((r) => r.kind).lastIndexOf('release');
      at = lastRelease + 1;
    }
    const prev = list[at - 1];
    const next = list[at];
    const pos = !prev && !next ? 1 : !next ? prev!.pos + 1 : !prev ? next.pos - 1 : (prev.pos + next.pos) / 2;
    const gap = prev && next ? next.pos - prev.pos : 1;
    if (gap < 1e-6) {
      const order = [...list.slice(0, at), { id, pos: 0, kind: 'release', status: 'planned' }, ...list.slice(at)];
      await tx.exec(`UNWIND $sets AS s MATCH (r:Release {id: s.id}) SET r.position = toFloat(s.pos)`, { sets: order.filter((r) => r.id !== id).map((r) => ({ id: r.id, pos: order.indexOf(r) + 1 })) });
      await tx.exec(`CREATE (:Release:Record {id: $id, uid: $uid, version: $version, title: $title, note: $note, status: $status, kind: 'release', position: toFloat($pos)})`, { id, version, uid: `release:${id}`, title, note, status, pos: at + 1 });
    } else await tx.exec(`CREATE (:Release:Record {id: $id, uid: $uid, version: $version, title: $title, note: $note, status: $status, kind: 'release', position: toFloat($pos)})`, { id, version, uid: `release:${id}`, title, note, status, pos });
    await tx.exec(`MATCH (r:Release {id: $id}) SET r.summary = $summary, r.summarySource = $source`, { id, summary: line.summary, source: line.source });
    if (project) await tx.exec(`MATCH (r:Release {id: $id}), (p:Project {id: $p}) CREATE (r)-[:OF_PROJECT]->(p)`, { id, p: project });
    return {
      action: 'release.add',
      summary: `${ctx.by} added release ${id} "${title}"`,
      from: null,
      to: id,
      id,
      touched: [`release:${id}`],
      message: `No checkout carries ${id} yet, so bugs cannot hold it. Add a checkout for it to the profile (repos[].checkouts) when its release branch exists.`,
      undo: { t: 'release.add', id },
    };
  });
}

export async function undoReleaseAdd(tx: Tx, u: { id: string }): Promise<string[]> {
  const held = await tx.one(`MATCH (:Item)-[:IN_RELEASE]->(:Release {id: $id}) RETURN count(*) AS n`, { id: u.id });
  const n = num(held?.['n']);
  if (n > 0) return refuse(`release ${u.id} holds ${n} item${n === 1 ? '' : 's'}: move them out first`);
  // review L3: only the release's own add may hang on it; work, bugs, groups or later changes mean the undo is refused
  const other = await tx.one(
    `MATCH (r:Release {id: $id}) OPTIONAL MATCH (r)-[e]-(o) WHERE NOT (type(e) = 'CHANGED' AND o.action = 'release.add')
     RETURN count(e) AS n, collect(DISTINCT type(e))[..4] AS kinds`,
    { id: u.id },
  );
  const m = num(other?.['n']);
  if (m > 0) return refuse(`release ${u.id} is already used (${(other?.['kinds'] as string[]).join(', ')}): ${m} link${m === 1 ? '' : 's'} would be lost. Nothing was removed.`);
  await tx.exec(`MATCH (r:Release {id: $id}) DETACH DELETE r`, { id: u.id });
  return [];
}

export function editRelease(app: App, a: { id: string; title?: string | null; note?: string | null; status?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    ownerOnly(ctx, 'edit a release');
    const rel = await releaseRow(tx, a.id, 'id');
    const cur = (await tx.one(`MATCH (r:Release {id: $id}) RETURN coalesce(r.title, '') AS title, coalesce(r.note, '') AS note, r.status AS status`, { id: rel.id }))!;
    const from: Record<string, string> = {};
    const to: Record<string, string> = {};
    const set = (k: 'title' | 'note' | 'status', v: string | undefined): void => {
      if (v === undefined || v === str(cur[k])) return;
      from[k] = str(cur[k]);
      to[k] = v;
    };
    if (a.title != null) {
      set('title', lineText(a.title, 'title', MAX_TITLE));
    }
    if (a.note != null) set('note', (noteText(a.note, 'note', MAX_NOTE) ?? '').trim());
    if (a.status != null) {
      const s = oneOf(a.status, RELEASE_STATUSES, 'status');
      if (s === 'released') return refuse('a release is marked released with closeRelease (it asks where the unfinished items go)');
      if (rel.kind === 'shelf') return refuse(`${rel.id} is a shelf: it has no status to change`);
      set('status', s);
    }
    if (Object.keys(to).length === 0) return refuse('nothing to change');
    await applyReleaseFields(tx, rel.id, to);
    return {
      action: 'release.edit',
      summary: `${ctx.by} changed ${Object.keys(to).join(', ')} of release ${rel.id}${to['status'] ? ` (now ${to['status']})` : ''}`,
      from,
      to,
      touched: [rel.uid],
      undo: { t: 'release.edit', id: rel.id, from, to },
    };
  });
}

async function applyReleaseFields(tx: Tx, id: string, f: Record<string, string>): Promise<void> {
  await tx.exec(`MATCH (r:Release {id: $id}) SET r.title = coalesce($title, r.title), r.note = coalesce($note, r.note), r.status = coalesce($status, r.status)`, { id, title: f['title'] ?? null, note: f['note'] ?? null, status: f['status'] ?? null });
  // a release that is no longer released can be held again
  if (f['status'] !== undefined) await recomputeBugs(tx, null);
}

export async function undoReleaseEdit(tx: Tx, u: { id: string; from: Record<string, string>; to?: Record<string, string> }): Promise<string[]> {
  if (u.to) {
    const cur = await tx.one(`MATCH (r:Release {id: $id}) RETURN coalesce(r.title, '') AS title, coalesce(r.note, '') AS note, r.status AS status`, { id: u.id });
    if (!cur) return refuse(`release ${u.id} is gone: nothing was changed back`);
    const moved = Object.keys(u.to).filter((k) => str(cur[k]) !== u.to![k]);
    if (moved.length) return refuse(`release ${u.id} was changed since: ${moved.map((k) => `${k} is now "${str(cur[k]).slice(0, 60)}", not "${u.to![k]!.slice(0, 60)}"`).join('; ')}. Nothing was changed back.`);
  }
  await applyReleaseFields(tx, u.id, u.from);
  return [`release:${u.id}`];
}

export function releaseOrderMove(app: App, a: { id: string; before?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    ownerOnly(ctx, 'change the order of the releases');
    const rel = await releaseRow(tx, a.id, 'id');
    const list = await allReleases(tx);
    const ids = list.map((r) => r.id);
    let before = a.before ?? null;
    if (before !== null) {
      const b = list.find((r) => r.id === before);
      if (!b) return notFound(`unknown release "${String(before).slice(0, 64)}"`);
      if (rel.kind === 'shelf' && b.kind !== 'shelf') return refuse(`${rel.id} is a shelf: it stays after the releases`);
    }
    if (rel.kind === 'release') {
      const firstShelf = list.find((r) => r.kind === 'shelf')?.id ?? null;
      if (before === null || list.find((r) => r.id === before)?.kind === 'shelf') before = firstShelf;
    }
    if (before === rel.id) return refuse('nothing to change');
    const was = ids.indexOf(rel.id) + 1;
    const plan = planMove(list, rel.id, before, 'the releases');
    if (plan.place === was) return refuse('nothing to change');
    await tx.exec(`UNWIND $sets AS s MATCH (r:Release {id: s.id}) SET r.position = toFloat(s.pos)`, { sets: plan.sets });
    return {
      action: 'release.order',
      summary: `${ctx.by} moved release ${rel.id} to place ${plan.place}`,
      from: was,
      to: plan.place,
      touched: [rel.uid],
      undo: { t: 'release.order', id: rel.id, next: nextOf(ids, rel.id) },
    };
  });
}

export async function undoReleaseOrder(tx: Tx, u: { id: string; next: string | null }): Promise<string[]> {
  const list = await allReleases(tx);
  const plan = planMove(list, u.id, u.next, 'the releases', true);
  await tx.exec(`UNWIND $sets AS s MATCH (r:Release {id: s.id}) SET r.position = toFloat(s.pos)`, { sets: plan.sets });
  return [`release:${u.id}`];
}

// ───────────────────────── closing a release ─────────────────────────

interface CloseMove {
  id: string;
  release: string;
}

export function closeRelease(app: App, a: { id: string; ship?: string[] | null; moves?: CloseMove[] | null; expect: Expect[]; anyway?: boolean | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome> => {
    ownerOnly(ctx, 'mark a release released');
    const rel = await releaseRow(tx, a.id, 'id');
    if (rel.kind === 'shelf') return refuse(`${rel.id} is a shelf: a shelf cannot be released`);
    if (rel.status === 'released') return refuse(`${rel.id} is already released`);
    const ship = await itemIds(tx, a.ship ?? [], 'ship');
    const moves = a.moves ?? [];
    const moveIds = await itemIds(tx, moves.map((m) => m.id), 'moves');
    for (const id of ship) if (moveIds.includes(id)) return bad(`${id} is in both ship and moves`);
    await checkExpect(tx, [...ship, ...moveIds], a.expect);
    for (const id of [...ship, ...moveIds]) if ((await releaseOfItem(tx, id)) !== rel.id) return refuse(`${id} is not in ${rel.id}: only the release's own items ship or move here`);
    const targets = [...new Set(moves.map((m) => m.release))];
    for (const t of targets) {
      if (t === rel.id) return refuse(`items cannot move to ${rel.id}, the release being closed`);
      await requireOpenRelease(tx, t, 'moves.release');
    }
    // review 2: refuse only an item chosen to move that already has work at merged or later
    const late = await tx.all(
      `UNWIND $ids AS id MATCH (w:Work)-[:BUILDS]->(i:Item {id: id}) WHERE w.stage IN $late AND w.state <> 'dropped'
       RETURN i.id AS item, w.id AS work, w.stage AS stage ORDER BY i.id`,
      { ids: moveIds, late: LATE_STAGES },
    );
    if (late.length) return refuse(`${late.map((r) => `${str(r['item'])} has work ${str(r['work'])} at ${str(r['stage'])}`).join('; ')}: that work is already in ${rel.id}, so it ships with the release. Tick it as shipping instead of moving it.`);
    // review 3: the bugs that hold the release
    const held = await tx.all(`MATCH (b:Bug)-[:HOLDS]->(:Release {id: $id}) WHERE b.status = 'open' RETURN b.id AS id ORDER BY b.id`, { id: rel.id });
    if (held.length && a.anyway !== true) return refuse(`${held.length} bug${held.length === 1 ? '' : 's'} hold ${rel.id}: ${listIds(held.map((r) => str(r['id'])))}. Mark released anyway (anyway: true) is the owner's word that they do not.`);
    // apply
    const shipped: { id: string; was: string }[] = [];
    const edges: MoveEdge[] = [];
    for (const id of ship) {
      const st = str((await tx.one(`MATCH (i:Item {id: $id}) RETURN i.status AS s`, { id }))?.['s']);
      if (st === 'planned' || st === 'in-progress') {
        await tx.exec(`MATCH (i:Item {id: $id}) SET i.status = 'done', i.updated = datetime($now)`, { id, now: ctx.now });
        shipped.push({ id, was: st });
      }
      edges.push({ uid: `item:${id}`, fromRelease: rel.id, toRelease: rel.id });
    }
    const movedPlans: MovedPlan[] = [];
    for (const t of targets) {
      const group = moves.filter((m) => m.release === t).map((m) => m.id);
      const placed = await placeItems(tx, ctx, group, t, null);
      for (const p of placed) movedPlans.push({ id: p.id, release: p.fromRelease, next: p.next, to: p.toRelease });
      edges.push(...moveEdges(placed));
    }
    await tx.exec(`MATCH (r:Release {id: $id}) SET r.status = 'released'`, { id: rel.id });
    await recomputeBugs(tx, null);
    const inits = await initiativesOf(tx, [...ship, ...moveIds]);
    return {
      action: 'release.close',
      summary: `${ctx.by} marked ${rel.id} released: ${ship.length} item${ship.length === 1 ? '' : 's'} ship with it${shipped.length ? ` (${shipped.length} marked done)` : ''}, ${moveIds.length} move${moveIds.length === 1 ? 's' : ''}${targets.length ? ` to ${targets.join(', ')}` : ''}${held.length ? `, anyway: ${held.length} bug${held.length === 1 ? '' : 's'} hold it` : ''}. Orchestrator: set work at merged and later for ${rel.id} to released.`,
      from: rel.status,
      to: 'released',
      touched: [rel.uid, ...[...ship, ...moveIds].map((i) => `item:${i}`), ...targets.map((t) => `release:${t}`), ...inits.map((p) => `initiative:${p}`)],
      moves: edges,
      undo: { t: 'release.close', id: rel.id, prevStatus: rel.status, shipped, moved: movedPlans },
    };
  });
}

export async function undoReleaseClose(tx: Tx, ctx: Ctx, u: { id: string; prevStatus: string; shipped: { id: string; was: string }[]; moved: MovedPlan[] }): Promise<UndoResult> {
  const notes: string[] = [];
  const touched = [`release:${u.id}`];
  await tx.exec(`MATCH (r:Release {id: $id}) SET r.status = $s`, { id: u.id, s: u.prevStatus });
  for (const s of u.shipped) {
    const cur = str((await tx.one(`MATCH (i:Item {id: $id}) RETURN i.status AS s`, { id: s.id }))?.['s']);
    if (cur === 'done') {
      await tx.exec(`MATCH (i:Item {id: $id}) SET i.status = $s, i.updated = datetime($now)`, { id: s.id, s: s.was, now: ctx.now });
      touched.push(`item:${s.id}`);
    } else notes.push(`${s.id} is now ${cur}, not done: its status was left`);
  }
  let moves: MoveEdge[] | undefined;
  if (u.moved.length) {
    const r = await undoItemsMove(tx, ctx, { items: u.moved }).catch((e: unknown) => {
      if (e instanceof Error && /^nothing was moved back/.test(e.message)) {
        notes.push(e.message);
        return null;
      }
      throw e;
    });
    if (r) {
      touched.push(...r.touched);
      moves = r.moves;
      if (r.message) notes.push(r.message);
    }
  }
  await recomputeBugs(tx, null);
  return { touched, ...(moves ? { moves } : {}), ...(notes.length ? { message: notes.join('; ') } : {}) };
}

export { entryAfterItem, SHELF_IDS };
