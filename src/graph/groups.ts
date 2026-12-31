// The order of a release (round 3, review B(a)): its ENTRIES are the initiative groups (GROUP_IN) and the items in no
// initiative (IN_RELEASE), ordered by one number space; inside a group items follow IN_INITIATIVE.position. This file
// is the one place that reads and writes that structure; plan.ts, initiatives.ts and releases.ts call it.
import { notFound, refuse } from './errors.ts';
import { INITIATIVE_RE, ITEM_RE, SHELF_IDS } from './ids.ts';
import { planMove, type Entry } from './ordering.ts';
import { versionOf } from './release-names.ts';
import type { Ctx } from './core.ts';
import type { Row, Tx } from './tx.ts';

const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v));
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

/** A release's entries in order: P-… (a group) and I-… (a loose item). */
export async function releaseEntries(tx: Tx, release: string): Promise<Entry[]> {
  const rows = await tx.all(
    `MATCH (i:Item)-[r:IN_RELEASE]->(:Release {id: $r}) WHERE NOT (i)-[:IN_INITIATIVE]->(:Initiative)-[:GROUP_IN]->(:Release {id: $r}) RETURN i.id AS id, r.position AS pos
     UNION ALL
     MATCH (p:Initiative)-[g:GROUP_IN]->(:Release {id: $r}) RETURN p.id AS id, g.position AS pos`,
    { r: release },
  );
  return rows.map((r) => ({ id: str(r['id']), pos: num(r['pos']) })).sort((a, b) => a.pos - b.pos || a.id.localeCompare(b.id));
}

/** The number a new entry gets at the end of a release. */
export async function endPosition(tx: Tx, release: string): Promise<number> {
  const list = await releaseEntries(tx, release);
  return (list[list.length - 1]?.pos ?? 0) + 1;
}

/** An initiative's items in step order. */
export async function stepEntries(tx: Tx, initiative: string): Promise<Entry[]> {
  const rows = await tx.all(`MATCH (i:Item)-[r:IN_INITIATIVE]->(:Initiative {id: $p}) RETURN i.id AS id, r.position AS pos ORDER BY r.position, i.id`, { p: initiative });
  return rows.map((r) => ({ id: str(r['id']), pos: num(r['pos']) }));
}

export async function releaseOfItem(tx: Tx, item: string): Promise<string> {
  return str((await tx.one(`MATCH (:Item {id: $id})-[:IN_RELEASE]->(r:Release) RETURN r.id AS id`, { id: item }))?.['id']);
}

export async function initiativeOfItem(tx: Tx, item: string): Promise<string> {
  return str((await tx.one(`MATCH (:Item {id: $id})-[:IN_INITIATIVE]->(p:Initiative) RETURN p.id AS id`, { id: item }))?.['id']);
}

/** The position the item's entry has in its release (a loose item: its own; an item of a group: the group's), or null. */
export async function entryPositionOfItem(tx: Tx, item: string): Promise<number | null> {
  const r = await tx.one(
    `MATCH (i:Item {id: $id})-[ir:IN_RELEASE]->(rel:Release)
     OPTIONAL MATCH (i)-[:IN_INITIATIVE]->(p:Initiative)-[g:GROUP_IN]->(rel)
     RETURN CASE WHEN g IS NULL THEN ir.position ELSE g.position END AS pos`,
    { id: item },
  );
  return r?.['pos'] == null ? null : num(r['pos']);
}

/** The entry that follows this item's entry in its release (the item's own entry when loose, else its group's), or null. */
export async function entryAfterItem(tx: Tx, item: string): Promise<string | null> {
  const rel = await releaseOfItem(tx, item);
  if (!rel) return null;
  const p = await initiativeOfItem(tx, item);
  const list = (await releaseEntries(tx, rel)).map((e) => e.id);
  const i = list.indexOf(p && list.includes(p) ? p : item);
  return i < 0 ? null : (list[i + 1] ?? null);
}

export async function writeEntryPositions(tx: Tx, release: string, sets: Entry[]): Promise<void> {
  const items = sets.filter((s) => ITEM_RE.test(s.id));
  const groups = sets.filter((s) => INITIATIVE_RE.test(s.id));
  if (items.length) await tx.exec(`UNWIND $sets AS s MATCH (:Item {id: s.id})-[r:IN_RELEASE]->(:Release {id: $rel}) SET r.position = toFloat(s.pos)`, { sets: items, rel: release });
  if (groups.length) await tx.exec(`UNWIND $sets AS s MATCH (:Initiative {id: s.id})-[g:GROUP_IN]->(:Release {id: $rel}) SET g.position = toFloat(s.pos)`, { sets: groups, rel: release });
}

/**
 * Make GROUP_IN match the items: one edge per release where the initiative has an item, created at the end of the
 * release (not in a released one: it keeps its places), removed when the last item has left. Returns the (initiative, release) pairs it created.
 */
export async function syncGroups(tx: Tx, ctx: Ctx, initiatives: Iterable<string>): Promise<{ initiative: string; release: string }[]> {
  const created: { initiative: string; release: string }[] = [];
  for (const p of [...new Set(initiatives)].sort()) {
    if (!p) continue;
    const want = (await tx.all(`MATCH (:Initiative {id: $p})<-[:IN_INITIATIVE]-(:Item)-[:IN_RELEASE]->(r:Release) RETURN DISTINCT r.id AS id ORDER BY r.id`, { p })).map((r) => str(r['id']));
    const have = (await tx.all(`MATCH (:Initiative {id: $p})-[:GROUP_IN]->(r:Release) RETURN r.id AS id`, { p })).map((r) => str(r['id']));
    for (const rel of have) if (!want.includes(rel)) await tx.exec(`MATCH (:Initiative {id: $p})-[g:GROUP_IN]->(:Release {id: $r}) DELETE g`, { p, r: rel });
    for (const rel of want) {
      if (have.includes(rel)) continue;
      // review L2: a released release keeps its places as they are: its items stay loose entries, no group is added
      if (str((await tx.one(`MATCH (r:Release {id: $r}) RETURN r.status AS s`, { r: rel }))?.['s']) === 'released') continue;
      const pos = await endPosition(tx, rel);
      await tx.exec(`MATCH (p:Initiative {id: $p}), (r:Release {id: $r}) CREATE (p)-[:GROUP_IN {position: toFloat($pos), since: datetime($now)}]->(r)`, { p, r: rel, pos, now: ctx.now });
      created.push({ initiative: p, release: rel });
    }
  }
  return created;
}

/** Put one entry (an item in no initiative, or a group) before another entry of the release (the end when null). */
export async function placeEntry(tx: Tx, release: string, entry: string, before: string | null, loose = false): Promise<number> {
  const list = await releaseEntries(tx, release);
  if (!list.some((e) => e.id === entry)) return notFound(`${entry} has no place in release ${release}`);
  const plan = planMove(list, entry, before, `release ${release}`, loose);
  await writeEntryPositions(tx, release, plan.sets);
  return plan.place;
}

/** A `before` that names an item inside a group means that group; one that names nothing in the release is refused. */
export async function normalizeBefore(tx: Tx, release: string, before: string | null | undefined): Promise<string | null> {
  if (before == null || before === '') return null;
  if (INITIATIVE_RE.test(before)) return before;
  if (!ITEM_RE.test(before)) return refuse(`"${before.slice(0, 40)}" is not an entry of release ${release} (a P-… or I-… id)`);
  const p = await initiativeOfItem(tx, before);
  return p || before;
}

export const isShelf = (id: string, kind: unknown): boolean => (kind == null || kind === '' ? SHELF_IDS.includes(versionOf(id)) : kind === 'shelf');

export type { Row };

/** What a bulk placement did to one item: the structured from and to, and what undo needs. */
export interface Placed {
  id: string;
  fromRelease: string;
  toRelease: string;
  fromPosition: number | null;
  toPosition: number | null;
  /** The initiative of the item (it does not change here). */
  initiative: string;
  /** The entry that followed the item's entry in its old release (undo puts it back before that one). */
  next: string | null;
}

/**
 * Put items into `release`: at the end, or before the entry `before` (P-… or I-…). An item of an initiative joins that
 * initiative's group in the release (created when it is missing). Does no rule checks (the callers do), writes no
 * Change. `loose`: a `before` that is not in the release means the end (undo).
 */
export async function placeItems(tx: Tx, ctx: Ctx, ids: string[], release: string, before: string | null, loose = false): Promise<Placed[]> {
  const b = loose && before !== null && !INITIATIVE_RE.test(before) && !ITEM_RE.test(before) ? null : await normalizeBefore(tx, release, before);
  if (b !== null && !loose && !(await releaseEntries(tx, release)).some((e) => e.id === b)) return notFound(`${b} is not an entry of release ${release} (a group, or an item in no initiative)`);
  const froms: Placed[] = [];
  for (const id of ids) {
    const fromRelease = await releaseOfItem(tx, id);
    froms.push({ id, fromRelease, toRelease: release, fromPosition: await entryPositionOfItem(tx, id), toPosition: null, initiative: await initiativeOfItem(tx, id), next: await entryAfterItem(tx, id) });
  }
  const touchedInitiatives = new Set<string>();
  const firstOfGroup = new Set<string>();
  for (const f of froms) {
    if (f.initiative) {
      touchedInitiatives.add(f.initiative);
      if (f.fromRelease) touchedInitiatives.add(f.initiative);
      if (f.fromRelease !== release) {
        await tx.exec(`MATCH (:Item {id: $id})-[r:IN_RELEASE]->() DELETE r`, { id: f.id });
        await tx.exec(`MATCH (i:Item {id: $id}), (r:Release {id: $rel}) CREATE (i)-[:IN_RELEASE {position: toFloat($pos), since: datetime($now)}]->(r)`, { id: f.id, rel: release, pos: await endPosition(tx, release), now: ctx.now });
        firstOfGroup.add(f.initiative);
      }
      continue;
    }
    if (f.fromRelease !== release) {
      await tx.exec(`MATCH (:Item {id: $id})-[r:IN_RELEASE]->() DELETE r`, { id: f.id });
      await tx.exec(`MATCH (i:Item {id: $id}), (r:Release {id: $rel}) CREATE (i)-[:IN_RELEASE {position: toFloat($pos), since: datetime($now)}]->(r)`, { id: f.id, rel: release, pos: await endPosition(tx, release), now: ctx.now });
    }
    if (b !== null && b !== f.id) await placeEntry(tx, release, f.id, b, loose);
    else if (f.fromRelease === release && b === null) await placeEntry(tx, release, f.id, null, loose);
  }
  // groups: the old release's group goes when its last item left, the new release's group is created at the end
  const created = await syncGroups(tx, ctx, touchedInitiatives);
  if (b !== null) {
    for (const c of created) if (c.release === release && firstOfGroup.has(c.initiative) && b !== c.initiative) await placeEntry(tx, release, c.initiative, b, loose);
  }
  for (const f of froms) f.toPosition = await entryPositionOfItem(tx, f.id);
  return froms;
}

/** The release a work is shown under: the release of the item it builds; only a work that builds no item uses its stored FOR_RELEASE. */
export async function derivedWorkRelease(tx: Tx, work: string): Promise<string | null> {
  const r = await tx.one(
    `MATCH (w:Work {id: $w})
     OPTIONAL MATCH (w)-[:BUILDS]->(:Item)-[:IN_RELEASE]->(r1:Release)
     OPTIONAL MATCH (w)-[:FOR_RELEASE]->(r2:Release)
     RETURN coalesce(r1.id, r2.id) AS id`,
    { w: work },
  );
  return r?.['id'] == null ? null : str(r['id']);
}

/** Round 3 migration step 4 (retire) has run: group and FOR_RELEASE are no longer written. */
export async function isRetired(tx: Tx): Promise<boolean> {
  const r = await tx.one(`MATCH (m:Meta {id: 'meta'}) RETURN coalesce(m.round3Retired, false) AS v`);
  return r?.['v'] === true;
}
