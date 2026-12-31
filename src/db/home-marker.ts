// Which data home a database belongs to, and whether a data home already holds records (review round 2, N-2 and N-3).
//
// A container made before data homes has no `dragsilk.data-home` label, and a label cannot be added without recreating it. So the database
// itself says whose it is: `pnpm db:adopt` and `pnpm db:up` (R3-2) write the data home's id and real path on the Meta node (`dataHomeId`,
// `dataHome`) once its password is proven, and every path refuses a database whose marker is not this data home's (src/db/ownership.ts). The two properties never reach the
// export (src/ops/export.ts leaves them out), so a restore into another data home's database does not carry them.
//
// A data home that holds records (an export with records, data files, or a copy made by the move script) must never get a NEW, empty
// database by accident: `db:up` refuses to make one and the server refuses to start on an empty one; both name `pnpm db:adopt`.
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Driver } from 'neo4j-driver';
import { dbDefaultsOf, homeIdOf, realish } from '../env.ts';
import { readOwnDbRecord } from './record.ts';
import { folderState, unreachableText } from '../home-id.ts';
import { runOne, withReadRaw } from './access.ts';
import { MARK_QUERY, markOfRow, markerProblem, markStale, type HomeMarker } from './ownership.ts';

export const MOVED_MARKER = '.moved-from.json';

export type { HomeMarker } from './ownership.ts';
export { markerProblem, ownMarkProblem } from './ownership.ts';

/** The marker on the database's Meta node, or null when none was written (a database made by the old code, or not yet marked by `db:up`). */
export async function readHomeMarker(driver: Driver): Promise<HomeMarker | null> {
  const rows = await withReadRaw(driver, (q) => q(MARK_QUERY));
  return markOfRow(rows[0]);
}

/** Write this data home's marker on the database (made with the Meta node when there is none yet). */
export async function writeHomeMarker(driver: Driver, home: string): Promise<void> {
  await runOne(driver, `MERGE (m:Meta {id: 'meta'}) SET m.dataHomeId = $id, m.dataHome = $path`, { id: homeIdOf(home), path: realish(home) });
}

/**
 * db:up (R3-2), once this data home's password opened the database: refuse a database marked for another data home, mark one that has no
 * mark yet. true = the mark was written now.
 */
export async function markForHome(driver: Driver, home: string, what: string, o: { write?: boolean } = {}): Promise<boolean> {
  const m = await readHomeMarker(driver);
  const why = markerProblem(m, home, { what });
  if (why) throw new Error(why);
  // R4-2: a mark that names this folder under another spelling (a change of case) or the id of the code before review 4 is written again
  if (m !== null && !markStale(m, home)) return false;
  if (m === null && o.write === false) return false;
  await writeHomeMarker(driver, home);
  return true;
}

/** db:adopt: refuse a database another existing data home claimed, else write this data home's marker on it. */
export async function claimDatabase(driver: Driver, home: string, what: string): Promise<void> {
  const why = markerProblem(await readHomeMarker(driver), home, { what, adopting: true });
  if (why) throw new Error(why);
  await writeHomeMarker(driver, home);
}

/** How many records (nodes labelled Record) the database holds. */
export async function databaseRecords(driver: Driver): Promise<number> {
  const rows = await withReadRaw(driver, (q) => q(`MATCH (n:Record) RETURN count(n) AS c`));
  return Number(rows[0]?.get('c') ?? 0);
}

/** Is this one line of an export a record (a node with the label Record)? */
export function isRecordLine(line: string): boolean {
  if (!line.startsWith('{"k":"node"')) return false;
  try {
    const o = JSON.parse(line) as { labels?: unknown };
    return Array.isArray(o.labels) && o.labels.includes('Record');
  } catch {
    return false;
  }
}

/** How many records an export text holds. */
export const recordsInText = (text: string): number => text.split('\n').filter(isRecordLine).length;

/** How many records the export file holds (read line by line: the file can be large). 0 when there is no file. */
export async function exportRecords(path: string): Promise<number> {
  if (!existsSync(path)) return 0;
  let n = 0;
  const lines = createInterface({ input: createReadStream(path, 'utf8'), crlfDelay: Infinity });
  for await (const l of lines) if (isRecordLine(l)) n++;
  return n;
}

function hasFile(dir: string, depth = 0): boolean {
  if (depth > 6 || !existsSync(dir)) return false;
  for (const e of readdirSync(dir)) {
    if (e === '.DS_Store') continue;
    const p = join(dir, e);
    const s = statSync(p);
    if (s.isFile() || (s.isDirectory() && hasFile(p, depth + 1))) return true;
  }
  return false;
}

/** What the data home already holds that a new, empty database would hide (null: nothing, a new home). */
export async function homeHolds(home: string): Promise<string | null> {
  const found: string[] = [];
  const n = await exportRecords(join(home, 'export', 'graph.jsonl'));
  if (n > 0) found.push(`export/graph.jsonl holds ${n} records`);
  if (existsSync(join(home, MOVED_MARKER))) found.push(`${MOVED_MARKER}: it was moved from an installation`);
  if (hasFile(join(home, 'data'))) found.push('data/ holds files');
  return found.length > 0 ? found.join('; ') : null;
}

/** db:up would make a new, empty database for a data home that holds records: the refusal (null: fine). */
export function freshDatabaseProblem(holds: string | null, home: string, container: string, movedFrom: string | null = null, o: { recorded?: boolean } = {}): string | null {
  if (holds === null) return null;
  // R5-4: a home whose adoption record names a container that is gone (its volume lost) has a record: the text says what is missing
  const none = o.recorded ? `its adoption record (database.json) names ${container}, but there is no such container and no volume ${container}-data` : `no adoption record (database.json), no container labelled for it and no volume ${container}-data`;
  // R4-2: this folder's volume note names another folder that holds no data home any more: most likely it was moved or renamed from there
  const moved = !movedFrom ? '' : folderState(movedFrom) === 'unreachable' ? ` Its volume note names ${movedFrom}: ${unreachableText(movedFrom)}.` : ` Its volume note names ${movedFrom}, which holds no data home any more: if this folder was moved or renamed from there on purpose, say so once: pnpm db:adopt --moved-from ${movedFrom}.`;
  return `the data home ${realish(home)} already holds records (${holds}), but it has no database of its own: ${none}. A new database would be empty and the next export would hide the records. Nothing was made.${moved} If its database is a container made before data homes (the installation it was moved from), say so once: pnpm db:adopt --container <its name> (docs/move-to-data-home.md). If you meant another data home, set DRAGSILK_HOME to it. If its database was lost (its volume removed), make an empty one on purpose and restore the export into it: pnpm db:up --no-seed, then dragsilk restore-graph ${join(realish(home), 'export', 'graph.jsonl')} (docs/install.md, "Restore the records").`;
}

/** The server would start on an empty database while the data home's export holds records: the refusal (null: fine). */
export function emptyDatabaseProblem(inExport: number, inDatabase: number, home: string, uri: string, o: { marked?: boolean; container?: string } = {}): string | null {
  if (inExport === 0 || inDatabase > 0) return null;
  const file = join(home, 'export', 'graph.jsonl');
  // R5-4: marked for this data home and holding no records: the empty database of a restore that was set up (marked, seeded) before the restore
  const seeded = o.marked && o.container
    ? ` If it is the empty database made for a restore (pnpm db:up --no-seed) and it was started before the restore, make it again: it holds no records (0; only the fixed nodes), so after checking that ${file} holds your ${inExport} records, docker rm -v ${o.container} && docker volume rm ${o.container}-data, then pnpm db:up --no-seed, then dragsilk restore-graph ${file} --into ${uri} --yes-this-database, then pnpm start.`
    : '';
  return `the database at ${uri} holds no records, but this data home's export (${file}) holds ${inExport}: it is not this data home's database. Nothing was started.${seeded} If the data home was moved and its database is a container made before data homes, say so once: pnpm db:adopt --container <its name>; if you meant another data home, set DRAGSILK_HOME to it (docs/move-to-data-home.md).`;
}

/** R5-4: db:up would mark and seed the empty database of a restore before the restore: the refusal (the restore must come first). */
export function restoreFirstText(home: string, container: string, boltPort: number, holds: string): string {
  return `the database of ${container} is empty and has no mark: the empty database for a restore (pnpm db:up --no-seed), while this data home holds records (${holds}). It is not marked or seeded (a seeded database can no longer be restored into). Nothing was changed. Restore first: dragsilk restore-graph ${join(realish(home), 'export', 'graph.jsonl')} --into bolt://127.0.0.1:${boltPort} --yes-this-database (or a backup's graph/graph-<date>.jsonl when the export is older), then pnpm start.`;
}

/**
 * Check 5 LOW: the container this data home's names put at `uri` (its adoption record's, else the derived one), or null when the address is
 * not that container's bolt port (the environment named another database): a removal is never advised for a container that may not be the one.
 */
export function containerAtUri(uri: string, home: string): string | null {
  let rec: { container: string; bolt_port: number } | null = null;
  try {
    rec = readOwnDbRecord(home);
  } catch {
    return null;
  }
  const d = dbDefaultsOf(home);
  const want = rec ? { container: rec.container, port: rec.bolt_port } : { container: d.container, port: d.boltPort };
  const m = /^bolt:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/?$/.exec(uri);
  return m && Number(m[1]) === want.port ? want.container : null;
}
