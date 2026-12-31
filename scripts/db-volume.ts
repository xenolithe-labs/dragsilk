// R3-4: `db:up` never attaches an EXISTING volume it did not make for this data home. A container name can come from the environment
// (DRAGSILK_DB_CONTAINER) or from a forgotten variable; when that container is gone but its volume is left (between `docker rm` and `compose up`
// of a recreate, after a failed recreate, after a hand `docker rm`), `compose up` would attach the volume, label the new container for THIS
// data home and lock the volume's own data home out. The volume is attached only when:
//   - the data home's adoption record (database.json) names the container, or
//   - the data home's own note `.db-volume.json` (written by db:up once it proved the database is this data home's) names the volume and this
//     data home's id (a copy of the folder elsewhere has another id), or
//   - the command names the volume: `pnpm db:up --adopt-volume <volume>`. Then this data home's password must open the database and its mark
//     must be none or this data home's; otherwise db:up removes the container it has just made (never the volume).
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { holdsHome, homeIdOf, namesHome, realish, SETTINGS_FILE } from '../src/home-id.ts';

export const VOLUME_NOTE = '.db-volume.json';
const Note = z.object({
  volume: z.string().min(1),
  home_id: z.string().regex(/^[0-9a-f]{16}$/),
  /** R4-1: the data home's real path (a copy of the folder elsewhere is another path); missing in a note written before review 4. */
  path: z.string().min(1).optional(),
  /** R4-1 (c): the container db:up proved on this volume; `db:down --container` stops a database that does not answer only when it is this one. */
  container: z.string().min(1).optional(),
  container_id: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});
export type VolumeNote = z.infer<typeof Note>;

/** This data home's own note, or null (none, damaged, or written for another folder: a byte copy's note is the original's). */
export function ownNote(home: string): VolumeNote | null {
  const f = join(home, VOLUME_NOTE);
  if (!existsSync(f)) return null;
  try {
    const n = Note.parse(JSON.parse(readFileSync(f, 'utf8')));
    return namesHome({ id: n.home_id, path: n.path }, home) ? n : null;
  } catch {
    return null;
  }
}

/** R4-2: the folder a note names that is not this data home and holds no data home any more (this folder was moved from there?), or null. */
export function noteMovedFrom(home: string): string | null {
  const f = join(home, VOLUME_NOTE);
  if (!existsSync(f)) return null;
  try {
    const n = Note.parse(JSON.parse(readFileSync(f, 'utf8')));
    if (n.path === undefined || namesHome({ id: n.home_id, path: n.path }, home) || holdsHome(n.path, SETTINGS_FILE)) return null;
    return n.path;
  } catch {
    return null;
  }
}

/** Does this data home's own note say that db:up made (and proved) this volume for it? */
export const noteNames = (home: string, volume: string): boolean => ownNote(home)?.volume === volume;

/** Written once db:up proved the database on `volume` (container and its id included); rewritten only when something in it changed. */
export function writeVolumeNote(home: string, volume: string, made?: { container: string; id: string }): void {
  const f = join(home, VOLUME_NOTE);
  if (!existsSync(home)) return; // a db:up with no data home folder (the tests' own databases) keeps no note
  const want: VolumeNote = { volume, home_id: homeIdOf(home), path: realish(home), ...(made ? { container: made.container, container_id: made.id } : {}) };
  const have = ownNote(home);
  if (have && JSON.stringify(have) === JSON.stringify(want)) return;
  writeFileSync(`${f}.part`, `${JSON.stringify(want, null, 2)}\n`, { mode: 0o644 });
  renameSync(`${f}.part`, f);
}

/** The refusal to attach an existing volume (null: it may be attached). */
export function attachProblem(env: { homeDir: string; container: string; containerFrom: 'record' | 'env' | 'derived' }, volume: string, adoptVolume: string | null): string | null {
  if (adoptVolume !== null && adoptVolume !== volume) return `--adopt-volume names ${adoptVolume}, but the container ${env.container} of this data home keeps its records in ${volume}. Nothing was touched.`;
  if (adoptVolume === volume || env.containerFrom === 'record' || noteNames(env.homeDir, volume)) return null;
  return `the volume ${volume} already exists, but this data home did not make it (no adoption record names ${env.container}, and the data home's note ${VOLUME_NOTE} does not name the volume): attaching it would give this data home another installation's records and lock that installation out. Nothing was touched. If ${volume} holds THIS data home's records (its container was removed), say so once: pnpm db:up --adopt-volume ${volume} (this data home's password must open it; otherwise the container made for it is removed again and the volume stays as it is). Otherwise unset DRAGSILK_DB_CONTAINER, so this data home gets its own database.`;
}
