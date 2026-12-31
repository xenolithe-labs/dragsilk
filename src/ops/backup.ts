// `dragsilk backup`: copy what the graph does not hold to a drive. Layout of <backup_dir>:
//   files/                evidence files, one copy of each, added or replaced when new or changed (never deleted, never
//                         copied again when unchanged, so a daily backup of unchanged files writes nothing)
//   graph/graph-YYYY-MM-DD.jsonl   the export of that day, written only when it differs from the newest one before
//   runs/<machine>/<run folder>/*.gz (and _raw.zst unless the setting runs_backup_raw is false, D741: raw reports are unredacted, so the drive holds unredacted test reports)   the archive of imported test run files (data/runs): what a rebuild of the run observations reads
//   last-backup.json      when, how many files were copied
// Copies are plain files (no hard links: the drive may be exFAT). When the drive is not connected nothing is written.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Driver } from 'neo4j-driver';
import { runOne } from '../db/access.ts';
import { type TrackerConfig } from '../config.ts';
import { exportGraph } from './export.ts';
import { homeIdOf, namesHome, realish, SETTINGS_FILE } from '../env.ts';
import { sameFolder } from '../home-id.ts';
import { formerIdsOf, readOwnDbRecord } from '../db/record.ts';
import { ownMarkProblem, readHomeMarker } from '../db/home-marker.ts';
import { isMounted } from './mount.ts';

export interface BackupResult {
  mounted: boolean;
  copied: number;
  unchanged: number;
  graphFile: string | null;
  text: string;
}

const same = (a: { size: number; mtimeMs: number }, b: { size: number; mtimeMs: number }): boolean => a.size === b.size && Math.abs(a.mtimeMs - b.mtimeMs) < 2500; // exFAT keeps 2 s

async function meta(driver: Driver | null, cypher: string, params: Record<string, unknown> = {}): Promise<void> {
  if (!driver) return;
  await runOne(driver, cypher, params);
}

export const BACKUP_OWNER = '.data-home.json';

/** Whose the backup folder is, from its owner file: this data home's, nobody's yet, a data home that is still there, or one that is gone. */
type BackupOwner = { kind: 'own'; stale: boolean } | { kind: 'none' } | { kind: 'live'; path: string } | { kind: 'gone'; path: string };

function backupOwner(dir: string, home: string): BackupOwner {
  let owner: { home_id?: unknown; path?: unknown } | null = null;
  try {
    owner = JSON.parse(readFileSync(join(dir, BACKUP_OWNER), 'utf8')) as { home_id?: unknown; path?: unknown };
  } catch {
    owner = null;
  }
  if (!owner) return { kind: 'none' };
  const id = typeof owner.home_id === 'string' ? owner.home_id : '';
  const path = typeof owner.path === 'string' ? owner.path : '';
  // R4-2: the same folder under another spelling (a change of case) or the id of the code before review 4 is this data home
  if (namesHome({ id, path }, home)) return { kind: 'own', stale: id !== homeIdOf(home) || path !== realish(home) };
  return path !== '' && existsSync(join(path, SETTINGS_FILE)) ? { kind: 'live', path } : { kind: 'gone', path };
}

/**
 * R3-5: the backup folder's owner file names the data home that backs up into it (its id and path). Another data home is refused while that
 * one still exists (a copy of the data home, a rehearsal); when its folder holds no data home any more (it was moved), this one takes over.
 * R4-3: runBackup calls this for a folder that is not this data home's yet only once the database's mark proved this data home.
 */
export function claimBackupDir(dir: string, home: string): void {
  const f = join(dir, BACKUP_OWNER);
  const o = backupOwner(dir, home);
  if (o.kind === 'own' && !o.stale) return;
  if (o.kind === 'live') {
    throw new Error(`the backup folder ${dir} belongs to the data home ${o.path}, not to ${realish(home)}. Nothing was copied. Give this data home its own backup_dir in its settings file; if ${o.path} is no longer used, remove ${f}.`);
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${f}.part`, `${JSON.stringify({ home_id: homeIdOf(home), path: realish(home) }, null, 2)}\n`);
  renameSync(`${f}.part`, f);
}

/**
 * R4-3: a folder that is not this data home's yet (no owner file: every folder written by the code before review 3, the owner's included; or
 * an owner that is gone) is claimed only with the same proof as a write: this data home's mark read from its running database. Never with the
 * database down, so a copy of the data home (whose database is the original's, marked for the original) can never claim it. Returns true when
 * the folder was claimed now.
 */
/**
 * R5-5: does the folder hold backups written before, by whoever (the layout this code writes: graph/, files/, runs/, last-backup.json)? A
 * drive's own entries (.fseventsd, .Spotlight-V100, .Trashes, ._ files of exFAT) are not backups: a folder with none of these has nothing
 * another installation could lose.
 */
function holdsBackups(dir: string): boolean {
  const has = (p: string): boolean => {
    try {
      return statSync(join(dir, p)).isFile() || readdirSync(join(dir, p)).some((n) => !n.startsWith('.'));
    } catch {
      return false;
    }
  };
  return ['graph', 'files', 'runs', 'last-backup.json'].some(has);
}

/** R5-5: the folders this data home provably was (`pnpm db:adopt --moved-from` wrote them into its database.json). */
function formerPaths(home: string): string[] {
  try {
    return formerIdsOf(readOwnDbRecord(home)).paths;
  } catch {
    return [];
  }
}

async function claimIfProven(dir: string, home: string, driver: Driver | null, claim: boolean): Promise<boolean> {
  const o = backupOwner(dir, home);
  if (o.kind === 'own') {
    if (o.stale) claimBackupDir(dir, home);
    return false;
  }
  if (o.kind === 'live') claimBackupDir(dir, home); // throws: another data home that is still there
  // R5-5: backups already there may be another installation's: a copy of this data home made "a data home of its own" has the same settings
  // (backup_dir) and, restored from the same export, the same records, so nothing in the folder or the database proves whose they are. Such a
  // folder is claimed only when told (--claim), or when its owner is a folder this data home provably was (a move said with --moved-from)
  const movedHere = o.kind === 'gone' && formerPaths(home).some((p) => sameFolder(p, o.path));
  if (!claim && !movedHere && holdsBackups(dir)) {
    const whose = o.kind === 'none' ? 'has no owner file and already holds backups' : `belonged to ${o.path}, which holds no data home any more and is not a folder this data home was, and it holds backups`;
    throw new Error(`the backup folder ${dir} ${whose} that this data home may not have written (a copy of a data home has the same settings and records, so nothing proves whose they are). Nothing was copied. ${o.kind === 'none' ? "If they are this data home's (an installation from before backup folders had an owner file)" : `If ${o.path} was this data home (moved before database.json kept the folders it was) or its backups are yours`}, claim the folder once: dragsilk backup --claim (it still needs this data home's database up and its mark). Otherwise give this data home its own backup_dir in its settings file.`);
  }
  const whose = o.kind === 'none' ? 'has no owner file yet' : `belonged to ${o.path}, which holds no data home any more`;
  if (!driver) throw new Error(`the backup folder ${dir} ${whose}: it is claimed only by a backup with this data home's database up (its mark proves the data home). Nothing was copied. Start the database (pnpm start), then the next backup claims it.`);
  const why = ownMarkProblem(await readHomeMarker(driver), home, 'the database');
  if (why) throw new Error(`${why} The backup folder ${dir} was not claimed; nothing was copied.`);
  claimBackupDir(dir, home);
  return true;
}

/** `claim`: `dragsilk backup --claim` (R5-5): take a backup folder that holds backups and has no owner (or a gone one) for this data home. */
export async function runBackup(o: { config: TrackerConfig; dataDir: string; homeDir: string; driver: Driver | null; now?: Date; claim?: boolean }): Promise<BackupResult> {
  const dir = o.config.backup_dir;
  if (dir === undefined) {
    return { mounted: false, copied: 0, unchanged: 0, graphFile: null, text: `No backup: the settings file has no "backup_dir". Write the folder to copy to in ${SETTINGS_FILE} ("backup_dir": "<folder>"), then run dragsilk backup again.` };
  }
  if (!isMounted(dir)) {
    await meta(o.driver, `MERGE (m:Meta {id: 'meta'}) SET m.backupProblem = 'the backup drive is not connected'`).catch(() => undefined);
    return { mounted: false, copied: 0, unchanged: 0, graphFile: null, text: `No backup: the drive is not connected (${dir}). Nothing was copied; the next backup after it is plugged in copies everything new.` };
  }
  try {
    // R3-5: a backup folder belongs to one data home (a copied settings file names the original's folder); R4-3: claimed only when proven
    const claimed = await claimIfProven(dir, o.homeDir, o.driver, o.claim === true);
    const now = o.now ?? new Date();
    const src = join(o.dataDir, 'evidence', 'files');
    const dest = join(dir, 'files');
    mkdirSync(dest, { recursive: true });
    let copied = 0;
    let unchanged = 0;
    for (const name of existsSync(src) ? readdirSync(src) : []) {
      if (name.startsWith('.')) continue;
      const from = lstatSync(join(src, name));
      if (!from.isFile()) continue; // a symbolic link is not copied: it could point at anything on this computer
      const to = join(dest, name);
      const have = existsSync(to) ? statSync(to) : null;
      if (have && same(have, from)) {
        unchanged++;
        continue;
      }
      const tmp = join(dest, `.${name}.part`);
      copyFileSync(join(src, name), tmp);
      utimesSync(tmp, from.atime, from.mtime);
      renameSync(tmp, to);
      copied++;
    }
    // the archive of test run files (observations are not in the export: they are rebuilt from these)
    const runsSrc = join(o.dataDir, 'runs');
    let runsCopied = 0;
    let runsUnchanged = 0;
    if (existsSync(runsSrc)) {
      for (const m of readdirSync(runsSrc)) {
        const mdir = join(runsSrc, m);
        if (m.startsWith('.') || !lstatSync(mdir).isDirectory()) continue;
        for (const f of readdirSync(mdir)) {
          const fdir = join(mdir, f);
          if (f.startsWith('.') || !lstatSync(fdir).isDirectory()) continue;
          const out = join(dir, 'runs', m, f);
          mkdirSync(out, { recursive: true });
          // the identity file is copied LAST (and a folder being changed loses its old one first): a folder on the drive with an identity file is whole
          const names = readdirSync(fdir).filter((n) => n.endsWith('.gz') || (o.config.runs_backup_raw !== false && n === '_raw.zst')).sort((a, b) => Number(a === '_identity.json.gz') - Number(b === '_identity.json.gz') || (a < b ? -1 : 1));
          const changed = names.some((n) => { const to = join(out, n); return !existsSync(to) || !same(statSync(to), lstatSync(join(fdir, n))); });
          if (changed) rmSync(join(out, '_identity.json.gz'), { force: true });
          for (const n of names) {
            const from = lstatSync(join(fdir, n));
            if (!from.isFile()) continue;
            const to = join(out, n);
            if (existsSync(to) && same(statSync(to), from)) {
              runsUnchanged++;
              continue;
            }
            const tmp = join(out, `.${n}.part`);
            copyFileSync(join(fdir, n), tmp);
            utimesSync(tmp, from.atime, from.mtime);
            renameSync(tmp, to);
            runsCopied++;
          }
        }
      }
    }
    // the graph: a fresh export when the database is there, else the last one written
    const exportPath = join(o.homeDir, 'export', 'graph.jsonl');
    if (o.driver) await exportGraph(o.driver, exportPath, { homeDir: o.homeDir, setMeta: true, ...(o.config.export_shrink_max_percent !== undefined ? { maxShrinkPercent: o.config.export_shrink_max_percent } : {}) });
    let graphFile: string | null = null;
    let keptToday: string | null = null;
    if (existsSync(exportPath)) {
      const text = readFileSync(exportPath);
      const gdir = join(dir, 'graph');
      mkdirSync(gdir, { recursive: true });
      const names = readdirSync(gdir).filter((n) => /^graph-\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort();
      const hash = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
      const newest = names.at(-1);
      const day = `graph-${now.toISOString().slice(0, 10)}.jsonl`;
      // R4-3: today's file of a folder claimed just now was written before this data home owned it (the old code, another home): kept
      if (claimed && existsSync(join(gdir, day))) keptToday = day;
      else if (!newest || hash(readFileSync(join(gdir, newest))) !== hash(text)) {
        const tmp = join(gdir, `.${day}.part`);
        writeFileSync(tmp, text);
        renameSync(tmp, join(gdir, day));
        graphFile = day;
      }
    }
    writeFileSync(join(dir, 'last-backup.json'), `${JSON.stringify({ at: now.toISOString(), evidence_files_copied: copied, evidence_files_unchanged: unchanged, run_files_copied: runsCopied, run_files_unchanged: runsUnchanged, graph_file: graphFile }, null, 2)}\n`);
    await meta(o.driver, `MERGE (m:Meta {id: 'meta'}) SET m.lastBackupAt = datetime(), m.backupProblem = null`);
    return {
      mounted: true,
      copied,
      unchanged,
      graphFile,
      text: `${claimed ? `claimed the backup folder ${dir} for this data home (${realish(o.homeDir)}; its database's mark proved it). ` : ''}backup to ${dir}: ${copied} evidence file${copied === 1 ? '' : 's'} copied, ${unchanged} already there${runsCopied + runsUnchanged > 0 ? `; run archive: ${runsCopied} copied, ${runsUnchanged} already there` : ''}; graph: ${keptToday ? `today's graph file ${keptToday} was there before this data home claimed the folder: kept as it is (the next day's backup writes its own)` : graphFile ? `saved as graph/${graphFile}` : 'unchanged since the last saved export'}`,
    };
  } catch (e) {
    await meta(o.driver, `MERGE (m:Meta {id: 'meta'}) SET m.backupProblem = $p`, { p: `the backup failed: ${(e as Error).message}`.slice(0, 300) }).catch(() => undefined);
    throw e;
  }
}
