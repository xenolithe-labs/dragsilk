// One database serves one data home, proven on the connection in use (review 3, R3-1 and R3-2).
//
// `pnpm db:up` and `pnpm db:adopt` write the data home's mark on the database's Meta node (`dataHomeId`, `dataHome`) once its password is
// proven. A driver bound to a data home (`bindHome`: the server's real entry, `dragsilk export` / `dragsilk backup`, `sample:*`, `project:init`)
// reads that mark at the start of EVERY transaction src/db/access.ts runs, in the same transaction, before the caller's own statements:
// a write, a job, an outbox replay, an export or a backup therefore never runs on a database whose mark is not this data home's, even when
// the driver reconnected after a loss to a database that came back as someone else's (the driver's retry opens a new connection by itself).
// A mark that is missing counts as not proven. The binding's `onForeign` is told once per refusal (the server stops with one line).
//
// This file imports nothing from src/db/access.ts (access.ts imports it).
import type { Driver, ManagedTransaction } from 'neo4j-driver';
import { folderState, homeIdOf, namesHome, realish, SETTINGS_FILE, unreachableText } from '../home-id.ts';

export interface HomeMarker {
  id: string;
  path: string;
}

interface HomeBinding {
  readonly home: string;
  readonly id: string;
  readonly onForeign: (why: string) => void;
}

const bindings = new WeakMap<Driver, HomeBinding>();

/** The database is not proven to be this data home's: nothing of the transaction ran. Never "the database is down". */
export class ForeignDatabase extends Error {}

/** Bind the driver to a data home: from now on every transaction of src/db/access.ts proves the mark first. Returns the driver. */
export function bindHome<D extends Driver>(driver: D, home: string, onForeign: (why: string) => void = () => undefined): D {
  bindings.set(driver, { home, id: homeIdOf(home), onForeign });
  return driver;
}

export const isBound = (driver: Driver): boolean => bindings.has(driver);

/**
 * Refusal when the database's marker names another data home, else null (none, or this one). `adopting`: `pnpm db:adopt` may take a
 * database over from a data home that no longer exists (the folder was moved or deleted); nothing else ever does. The mark names this data
 * home when its id is this data home's or its path is this very folder now (R4-2: a change of case only, a mark written before review 4).
 * `touched` replaces "Nothing was touched." where something was (R4-1: db:up made a container and says what it did with it instead).
 */
export function markerProblem(m: HomeMarker | null, home: string, o: { what: string; adopting?: boolean; touched?: string }): string | null {
  if (m === null || namesHome({ id: m.id, path: m.path }, home)) return null;
  // R5-3 (b): a folder on a drive that is not connected is neither there nor gone: its database is not taken over, and no claim is advised
  const state = m.path === '' ? 'gone' : folderState(m.path, SETTINGS_FILE);
  if (o.adopting && state === 'gone') return null;
  const where = m.path || `the data home with id ${m.id}`;
  const nothing = o.touched ?? 'Nothing was touched.';
  // R5-9: a copy that adopted (or claimed) the database first is named with the way to give it back (the move documents say the same)
  const tail = state === 'holds' ? ` If ${where} is a copy of this folder that took the database first, give it back: DRAGSILK_HOME=${where} pnpm db:adopt --undo, then run this again.` : state === 'unreachable' ? ` ${unreachableText(where)}.` : ` ${where} holds no data home any more: if this folder was moved or renamed from there on purpose, say so once from this data home: pnpm db:adopt --moved-from ${where}.`;
  return `${o.what} belongs to the data home ${where} (its mark says so), not to ${realish(home)}. ${nothing} One database serves one data home: if ${where} is yours, use it (DRAGSILK_HOME=${where}); otherwise give this data home its own database.${tail}`;
}

/** The mark names this data home, but not as it is now (another spelling of the same folder, or the id of the code before review 4): rewrite it. */
export const markStale = (m: HomeMarker | null, home: string): boolean => m !== null && namesHome({ id: m.id, path: m.path }, home) && (m.id !== homeIdOf(home) || m.path !== realish(home));

/** Refusal unless the mark is THIS data home's: a database with no mark is not proven either (R3-2). */
export function ownMarkProblem(m: HomeMarker | null, home: string, what: string): string | null {
  if (m === null) {
    return `${what} carries no data-home mark, so it is not proven to be the database of ${home}. Nothing was done. Run pnpm db:up with this DRAGSILK_HOME (it checks this data home's password and marks its own database), or pnpm db:adopt --container <its name> for a database made before data homes (docs/move-to-data-home.md).`;
  }
  return markerProblem(m, home, { what });
}

/** The mark in a row of `MATCH (m:Meta {id: 'meta'}) RETURN m.dataHomeId AS id, m.dataHome AS path` (null: no mark). */
export function markOfRow(row: { get(k: string): unknown } | undefined): HomeMarker | null {
  const id = row?.get('id');
  const path = row?.get('path');
  return typeof id === 'string' && id !== '' ? { id, path: typeof path === 'string' ? path : '' } : null;
}

export const MARK_QUERY = `OPTIONAL MATCH (m:Meta {id: 'meta'}) RETURN m.dataHomeId AS id, m.dataHome AS path`;

/** In a transaction of a bound driver: prove the mark first, or throw ForeignDatabase (after telling the binding). Unbound: nothing. */
export async function proveOwner(driver: Driver, raw: ManagedTransaction): Promise<void> {
  const b = bindings.get(driver);
  if (!b) return;
  const res = await raw.run(MARK_QUERY);
  const why = ownMarkProblem(markOfRow(res.records[0]), b.home, 'the database');
  if (why === null) return;
  b.onForeign(why);
  throw new ForeignDatabase(why);
}

/**
 * R3-1: the server's start waits at most `seconds` for the database to answer, then refuses to start (fail closed: nothing runs on a
 * database that was never proven). `pnpm start` runs db:up first, which waits for the database itself, so a normal start does not wait here.
 */
export async function waitForDatabase(driver: Driver, o: { uri: string; seconds: number; authFile: string }): Promise<void> {
  const { isAuthRefused } = await import('./driver.ts');
  const until = Date.now() + o.seconds * 1000;
  for (;;) {
    try {
      await driver.verifyConnectivity();
      return;
    } catch (e) {
      if (isAuthRefused(e)) throw new Error(`the database at ${o.uri} refused the password in ${o.authFile}: it is not this data home's database, or the password file is not this data home's. Nothing was started.`);
      if (Date.now() >= until) throw new Error(`the database at ${o.uri} did not answer within ${o.seconds} seconds (db_start_wait_seconds). Nothing was started: no write, job, outbox replay, export or backup runs before this data home's database is proven. Start it with "pnpm bootstrap" (it is also started by "pnpm start"), then start the server again.`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}
