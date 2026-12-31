// Which folder a data home is, and whether a file that names a data home (the database's mark, the adoption record `database.json`, the
// volume note `.db-volume.json`, the backup folder's owner file, the server's port file) names THIS one (review 4, R4-1 and R4-2).
//
// A data home is its folder, found by its real path. A byte copy (`cp -a`, a Time Machine restore beside the original, a rehearsal) holds the
// same files but lives at another path, so the path is what tells it from the original: every file above carries the path (and the id derived
// from it) of the data home that wrote it, and a file whose path is not this folder is not this data home's.
//
// The same folder under another spelling is the same data home: a symbolic link, and on a file system that ignores case (APFS and HFS+ by
// default) a change of case only (`mv hA HA`). The id is therefore taken from the real path with its case folded where the file system folds
// it, and a stored path counts as this data home when it is this very folder now (its real path is this data home's real path).
//
// A folder that was MOVED or RENAMED on purpose is another path, so it is another data home until it says otherwise once:
// `pnpm db:adopt --moved-from <old path>` proves the database and that nothing is left at the old path, then rewrites every file above.
//
// This file imports nothing of the tracker (src/env.ts and src/db/record.ts both use it).
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

/** The real path of a folder that may not exist yet: the nearest existing parent's real path plus the rest. */
export function realish(p: string): string {
  let cur = resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpathSync.native(cur), ...rest.reverse());
    } catch {
      const up = dirname(cur);
      if (up === cur) return resolve(p);
      rest.push(basename(cur)); // not cur.slice(up.length + 1): for a top-level folder `up` is '/' and that cut off the folder's first letter
      cur = up;
    }
  }
}

/** The settings file's name in a data home (re-exported by src/env.ts, where its comment is). */
export const SETTINGS_FILE = 'dragsilk.config.json';

const swapCase = (s: string): string => s.replace(/[A-Za-z]/g, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
const folds = new Map<string, boolean>();

/** Does the file system that holds this real path ignore case? Tested on the nearest existing folder: its case-swapped spelling is the same file. */
export function foldsCase(real: string): boolean {
  let cur = real;
  while (!existsSync(cur)) {
    const up = dirname(cur);
    if (up === cur) return false;
    cur = up;
  }
  const known = folds.get(cur);
  if (known !== undefined) return known;
  const swapped = swapCase(cur);
  let answer = false;
  if (swapped !== cur) {
    try {
      const a = statSync(cur);
      const b = statSync(swapped);
      answer = a.ino === b.ino && a.dev === b.dev;
    } catch {
      answer = false;
    }
  }
  folds.set(cur, answer);
  return answer;
}

/** The key a data home's id and derived names are made from: its real path, case-folded where the file system ignores case. */
export function homeKey(home: string): string {
  const r = realish(home);
  return foldsCase(r) ? r.normalize('NFC').toLowerCase() : r;
}

/**
 * Which data home a server serves, as `dragsilk` and the server both compute it: 16 hex of the SHA-256 of the home's key (two spellings of one
 * folder agree, a change of case only on a case-insensitive volume too; the path itself is never sent).
 */
export const homeIdOf = (home: string): string => createHash('sha256').update(homeKey(home)).digest('hex').slice(0, 16);

/** The id the code before review 4 gave this data home (the real path, case kept): a file written then still names this data home. */
export const legacyHomeIdOf = (home: string): string => createHash('sha256').update(realish(home)).digest('hex').slice(0, 16);

/** Every id this data home has had for the code that wrote it (its id, and the one of the code before review 4). */
export const homeIdsOf = (home: string): string[] => [...new Set([homeIdOf(home), legacyHomeIdOf(home)])];

/**
 * Are two paths the same folder? Compared by their keys (`homeKey`): the real path, case and Unicode form folded where the file system that
 * holds them ignores them. R5-2: also for a folder that is gone, whose key folds by its nearest existing parent's file system, so the spelling a
 * message printed after a change of case still names the folder a label or a mark was written for.
 */
export const sameFolder = (a: string, b: string): boolean => homeKey(a) === homeKey(b);

/**
 * Does a file that names a data home (by id, path or both) name THIS one? Its id is this data home's, or its path is this very folder now
 * (the same folder: `sameFolder`). A byte copy's files name the original's path, which is another folder: never this one.
 */
export function namesHome(stored: { id?: string | null | undefined; path?: string | null | undefined }, home: string): boolean {
  if (typeof stored.id === 'string' && stored.id !== '' && homeIdsOf(home).includes(stored.id)) return true;
  return typeof stored.path === 'string' && stored.path !== '' && sameFolder(stored.path, home);
}

/** Does `path` hold a data home now (its settings file is there)? `settingsFile` is the settings file's name. */
export const holdsHome = (path: string, settingsFile: string): boolean => path !== '' && existsSync(join(path, settingsFile));

/**
 * R5-3 (b): what a folder that a file names is now: `holds` (a data home is there), `gone` (its disk is there and the folder or its settings
 * file is not: it was moved, renamed or deleted), or `unreachable` (it is under /Volumes/<drive> and that drive is not connected: nothing can
 * be said about it, and no message may advise to claim its database). An unplugged drive can leave an empty /Volumes/<drive> folder on the
 * startup disk: a drive counts as connected only when its folder is a mount of its own (another device than /).
 */
export function folderState(path: string, settingsFile: string = SETTINGS_FILE): 'holds' | 'gone' | 'unreachable' {
  if (holdsHome(path, settingsFile)) return 'holds';
  const m = /^(\/Volumes\/[^/]+)(\/|$)/.exec(resolve(path));
  if (m) {
    try {
      // C5-2: /Volumes/<name> can be a link to / (the start-up disk, "Macintosh HD"): a folder there is on a disk that is always there
      if (existsSync(m[1]!) && lstatSync(m[1]!).isSymbolicLink()) return 'gone';
      if (!existsSync(m[1]!) || statSync(m[1]!).dev === statSync('/').dev) return 'unreachable';
    } catch {
      return 'unreachable';
    }
  }
  return 'gone';
}

/** The words for a folder that is not reachable now (R5-3 b): said instead of any advice to claim its database. */
export const unreachableText = (path: string): string => `${path} is not reachable now (is its drive connected?): connect it and use that data home there`;
