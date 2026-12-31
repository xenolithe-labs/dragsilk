// The adoption record of a data home (`database.json`): which existing database container this data home uses when that container was made
// before data homes existed (no `dragsilk.data-home` label; a label cannot be added without recreating the container). `pnpm db:adopt` writes it
// once; `pnpm db:up`, `pnpm db:down` and the server read the names and ports from it, so nobody exports a shared compose project or port.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { recordContainerOk, recordProjectOk, renamed } from '../renamed.ts';
import { folderState, holdsHome, homeIdOf, homeIdsOf, namesHome, realish, SETTINGS_FILE, unreachableText } from '../home-id.ts';

export const DB_RECORD_FILE = 'database.json';

const Port = z.number().int().min(1024).max(65535);
const RecordSchema = z.strictObject({
  // a record keeps the names of the container it adopted: the new prefix, or an old one this installation lists in renamed.json (a container
  // keeps its name across the rename; a volume cannot be renamed). The prefix rule stays: a record never names any container at all.
  container: z.string().refine((n) => recordContainerOk(n, renamed()), { message: 'is not a container name of this installation (dragsilk-...)' }),
  project: z.string().refine((n) => recordProjectOk(n, renamed()), { message: 'is not a compose project name of this installation (dragsilk...)' }),
  bolt_port: Port,
  http_port: Port,
  /** The container's full id when it was adopted: a container of the same name made later by something else is not the adopted one. */
  container_id: z.string().regex(/^[0-9a-f]{64}$/),
  adopted_at: z.string(),
  /**
   * R4-1: the data home this record was written for (its id and real path). A byte copy of the data home holds the same record, but its own
   * path is another: the record is not the copy's, and nothing (db:up, db:down, the server) uses it there. Missing: written before review 4.
   */
  home_id: z.string().regex(/^[0-9a-f]{16}$/).optional(),
  home_path: z.string().min(1).optional(),
  /** R4-2: the data home a container's label still names after `pnpm db:adopt --moved-from` (labels cannot change without a recreate). */
  label_path: z.string().min(1).optional(),
  /**
   * R5-1: the folders this data home was, each with the ids it had there, as `pnpm db:adopt --moved-from` proved them (the database's mark named
   * that folder). A call queued in one of them is this data home's: `dragsilk outbox --resend` sends the ones a replay set aside. Kept by every
   * later write of the record.
   */
  moved_from: z.array(z.strictObject({ path: z.string().min(1), ids: z.array(z.string().regex(/^[0-9a-f]{16}$/)).min(1) })).optional(),
});
export type DbRecord = z.infer<typeof RecordSchema>;

export const dbRecordPath = (home: string): string => join(home, DB_RECORD_FILE);

/** The adoption record of the data home, or null when there is none. A damaged file is an error that names it, never a guess. */
export function readDbRecord(home: string): DbRecord | null {
  const f = dbRecordPath(home);
  if (!existsSync(f)) return null;
  const parsed = RecordSchema.safeParse((() => {
    try {
      return JSON.parse(readFileSync(f, 'utf8')) as unknown;
    } catch {
      return null;
    }
  })());
  if (!parsed.success) throw new Error(`${f} is not a valid adoption record (written by pnpm db:adopt). Fix it, or remove it and run pnpm db:adopt --container <its name> again (the container this data home uses: docker ps -a).`);
  return parsed.data;
}

/** Written always for the data home it is written into (its id and real path, R4-1). */
export function writeDbRecord(home: string, rec: DbRecord): void {
  const f = dbRecordPath(home);
  writeFileSync(`${f}.part`, `${JSON.stringify(RecordSchema.parse({ ...rec, home_id: homeIdOf(home), home_path: realish(home) }), null, 2)}\n`, { mode: 0o644 });
  renameSync(`${f}.part`, f);
}

/** Does the record name this data home exactly as it is now (same id, same spelling of the path)? false: bound, but to be rewritten. */
export const recordCurrent = (rec: DbRecord, home: string): boolean => rec.home_id === homeIdOf(home) && rec.home_path === realish(home);

/**
 * R4-1: the record is not this data home's (null: it is). A record names the data home it was written for; one that names another folder was
 * copied from there (that folder still holds a data home) or the folder was moved or renamed (nothing is there any more). Both real paths are
 * printed, never the same one twice.
 */
export function recordHomeProblem(rec: DbRecord, home: string): string | null {
  const here = realish(home);
  const f = join(here, DB_RECORD_FILE);
  if (rec.home_id === undefined && rec.home_path === undefined) {
    return `the adoption record ${f} does not say which data home it was written for (an older version wrote it), so it is not used: a byte copy of a data home would hold the same file. Nothing was touched. If this folder is the data home that adopted ${rec.container}, say so once more: pnpm db:adopt --container ${rec.container} (it proves the password and the database's mark first, then writes the record for this folder).`;
  }
  if (namesHome({ id: rec.home_id, path: rec.home_path }, home)) return null;
  const there = rec.home_path ?? `the data home with id ${rec.home_id}`;
  if (rec.home_path !== undefined && holdsHome(rec.home_path, SETTINGS_FILE)) {
    return `the adoption record ${f} belongs to the data home ${rec.home_path}, not to ${here}: this folder is a copy of it (the record was copied with it). Nothing was touched. Use that data home (DRAGSILK_HOME=${rec.home_path}). To make this copy a data home of its own, first give it its own backup_dir, runs_inbox and port in its settings file (its copied settings name the original's), then move its database.json aside and restore its export into a database of its own (docs/install.md, "Restore the records").`;
  }
  if (rec.home_path !== undefined && folderState(rec.home_path) === 'unreachable') {
    return `the adoption record ${f} was written for the data home ${there}, not for ${here}. Nothing was touched. ${unreachableText(there)} (DRAGSILK_HOME=${there}).`;
  }
  return `the adoption record ${f} was written for the data home ${there}, not for ${here}, and ${there} holds no data home any more. Nothing was touched. If this folder was moved or renamed from there on purpose, say so once: pnpm db:adopt --moved-from ${there} (it proves the password, the database's mark and that nothing is left there, then writes everything for ${here}). Otherwise move it back to ${there}.`;
}

/** The adoption record, only when it is this data home's; a record of another data home is a refusal (R4-1), never a guess. */
export function readOwnDbRecord(home: string): DbRecord | null {
  const rec = readDbRecord(home);
  if (rec === null) return null;
  const why = recordHomeProblem(rec, home);
  if (why) throw new Error(why);
  return rec;
}

/** R5-1: every id of a folder this data home provably was (the record's `moved_from`, and the folder its container's label still names). */
export function formerIdsOf(rec: DbRecord | null): { ids: Set<string>; paths: string[] } {
  const ids = new Set<string>();
  const paths: string[] = [];
  for (const f of rec?.moved_from ?? []) {
    paths.push(f.path);
    for (const i of f.ids) ids.add(i);
  }
  if (rec?.label_path !== undefined) {
    if (!paths.includes(rec.label_path)) paths.push(rec.label_path);
    for (const i of homeIdsOf(rec.label_path)) ids.add(i);
  }
  return { ids, paths };
}
