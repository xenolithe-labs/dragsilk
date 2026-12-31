// The one place that reads process.env for the server and the scripts. Parsed once at boot and frozen.
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { agentNameProblem } from './lib/names.ts';
import { readOwnDbRecord, type DbRecord } from './db/record.ts';
import { homeKey, realish, SETTINGS_FILE } from './home-id.ts';

export { homeIdOf, homeIdsOf, homeKey, namesHome, realish } from './home-id.ts';
import { oldHomeProblem, oldSettingsProblem, oldVariableProblem, renamed } from './renamed.ts';

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const DbPort = z.coerce.number().int().min(1024).max(65535);
const Schema = z.object({
  DRAGSILK_CONFIG: z.string().min(1).optional(),
  DRAGSILK_DATA: z.string().min(1).optional(),
  DRAGSILK_NEO4J_URI: z.string().regex(/^(bolt|neo4j)(\+s|\+ssc)?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/, 'must be a bolt:// address on this computer').optional(),
  DRAGSILK_NEO4J_AUTH_FILE: z.string().min(1).optional(),
  /** The database's bolt port (what db:up starts the container on); the server dials it when DRAGSILK_NEO4J_URI is not set (F-2). */
  DRAGSILK_DB_BOLT_PORT: DbPort.optional(),
  /**
   * The data home: the one folder that holds everything that is the user's (settings file, `.secrets/`, `data/`, `export/`, `outbox/`,
   * `legacy/`, `seed/`) and its own git repository, which the export is committed to. Default `~/.dragsilk`. Never inside the code checkout.
   */
  DRAGSILK_HOME: z.string().min(1).optional(),
  /** The port the server listens on; wins over `port` in the settings file (1024 to 65535; outside 4600 to 4610 it is the only port tried). */
  DRAGSILK_PORT: z.coerce.number().int().min(1024).max(65535).optional(),
  /** `dragsilk` talks to this server (http://127.0.0.1:<port>); without it `dragsilk` looks for the server on 4600 to 4610. */
  DRAGSILK_URL: z.string().regex(/^http:\/\/(127\.0\.0\.1|localhost):\d+$/, 'must be http://127.0.0.1:<port>').optional(),
  /** 1 = never run git (tests, a copy that is not a repository). */
  DRAGSILK_NO_GIT: z.string().optional(),
  /** Who `dragsilk` says it is when it cannot tell from the work item. */
  /** 0 = listen on 127.0.0.1 only, 1 = also on the home network. Wins over `network_access` in the settings file. */
  DRAGSILK_NETWORK: z.enum(['0', '1'], { error: 'must be 0 or 1' }).optional(),
  /** The paired devices (hashes only, mode 600). Default: .secrets/devices.json in the data home. */
  DRAGSILK_DEVICES_FILE: z.string().min(1).optional(),
  /** Round 5: the project `dragsilk` uses when nothing else names one (briefs that run from a scratch folder). */
  DRAGSILK_PROJECT: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'must be a project id such as my-app').optional(),
  /** I-120: the agent session `dragsilk` ties every write to (its harness's session id); unset: no session, no lease unless asked. */
  DRAGSILK_SESSION: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, 'must be 1 to 128 letters, digits and . _ : - (a session id, never a path)').optional(),
  DRAGSILK_BY: z.string().superRefine((v, ctx) => {
    const why = agentNameProblem(v);
    if (why !== null) ctx.addIssue({ code: 'custom', message: why });
  }).optional(),
});

/**
 * The settings file's name in a data home (one place: the rename changes it here). Also how another data home is recognised as still there
 * (src/db/ownership.ts markerProblem, src/ops/backup.ts claimBackupDir): a literal elsewhere would, after a rename, make every live data home
 * look gone and let its database or backup folder be taken over.
 */
export { SETTINGS_FILE } from './home-id.ts';

/** The name of the data home folder under the user's home folder (one place, so a rename of the product is one edit). */
export const DEFAULT_HOME_NAME = '.dragsilk';

/** The data home when DRAGSILK_HOME is not set: `~/.dragsilk`. */
export const defaultHome = (): string => join(homedir(), DEFAULT_HOME_NAME);

/** The data home the environment asks for (DRAGSILK_HOME, else the default), as an absolute path. Read by `parseEnv` and by `scripts/dbenv.ts`. */
export function homeOf(raw: NodeJS.ProcessEnv): string {
  // an old data home variable that is set must never fall through to the default home (renamed.ts)
  const old = oldVariableProblem(raw, renamed());
  if (old) throw new Error(old);
  const v = raw['DRAGSILK_HOME'];
  return resolve(v !== undefined && v !== '' ? v : defaultHome());
}

/**
 * The database a data home uses when the environment does not name one: container, compose project and ports come from the data home's real path,
 * so a second checkout or a second data home on one machine never shares (or replaces) another installation's database by default.
 * Container `dragsilk-db-<6 hex>` (the volume follows it), bolt 19000 + 2 * slot, http one above, slot 0 to 299. No data home, the default one
 * included, maps to fixed names. An installation that already has a database under other names is tied to it only by its adoption record
 * (`pnpm db:adopt`, database.json), or names it in DRAGSILK_DB_CONTAINER, DRAGSILK_DB_PROJECT, DRAGSILK_DB_BOLT_PORT and DRAGSILK_DB_HTTP_PORT.
 */
export function dbDefaultsOf(home: string): { container: string; project: string; boltPort: number; httpPort: number } {
  // R4-2: from the home's key (its real path, case-folded where the file system ignores case): a change of case only keeps the names
  const h = createHash('sha256').update(homeKey(home)).digest();
  const suffix = h.subarray(0, 3).toString('hex');
  const slot = h.readUInt32BE(3) % 300;
  return { container: `dragsilk-db-${suffix}`, project: `dragsilk-db-${suffix}`, boltPort: 19000 + slot * 2, httpPort: 19001 + slot * 2 };
}

/**
 * The ports of a data home's database, one answer for the server (`parseEnv`) and `pnpm db:up` (`parseDbEnv`), so the server dials the port
 * the container is on (F-2): DRAGSILK_DB_BOLT_PORT / DRAGSILK_DB_HTTP_PORT, else the data home's adoption record (`pnpm db:adopt`, when it
 * names the container in use), else the ports derived from the data home (`dbDefaultsOf`).
 */
export function dbPortsOf(raw: NodeJS.ProcessEnv, home: string, rec: DbRecord | null = readOwnDbRecord(home)): { boltPort: number; httpPort: number } {
  const e = z.object({ DRAGSILK_DB_BOLT_PORT: DbPort.optional(), DRAGSILK_DB_HTTP_PORT: DbPort.optional() }).parse(raw);
  const conflict = recordConflict(raw, home, rec);
  if (conflict) throw new Error(conflict);
  const d = dbDefaultsOf(home);
  return { boltPort: e.DRAGSILK_DB_BOLT_PORT ?? rec?.bolt_port ?? d.boltPort, httpPort: e.DRAGSILK_DB_HTTP_PORT ?? rec?.http_port ?? d.httpPort };
}

/**
 * N-1: the environment names another database (container, compose project, ports, or the bolt address) than the data home's adoption record.
 * That is a checkout with its own database run on another installation's data home (most often: DRAGSILK_HOME forgotten, so the default home):
 * refused with one plain line, never ignored. The record's own values given again are fine.
 */
export function recordConflict(raw: NodeJS.ProcessEnv, home: string, rec: DbRecord | null = readOwnDbRecord(home)): string | null {
  if (!rec) return null;
  const named: string[] = [];
  const differs = (k: string, want: string | number): void => {
    const v = raw[k];
    if (v !== undefined && v !== '' && String(v) !== String(want)) named.push(`${v} (${k})`);
  };
  differs('DRAGSILK_DB_CONTAINER', rec.container);
  differs('DRAGSILK_DB_PROJECT', rec.project);
  differs('DRAGSILK_DB_BOLT_PORT', rec.bolt_port);
  differs('DRAGSILK_DB_HTTP_PORT', rec.http_port);
  const uri = raw['DRAGSILK_NEO4J_URI'];
  if (uri !== undefined && uri !== '' && Number(/:(\d+)$/.exec(uri)?.[1] ?? 7687) !== rec.bolt_port) named.push(`${uri} (DRAGSILK_NEO4J_URI)`);
  if (named.length === 0) return null;
  return `this data home's database is ${rec.container} (bolt ${rec.bolt_port}); you named ${named.join(', ')}. Nothing was touched. Set your own DRAGSILK_HOME (a folder of yours): ${home} is the data home of an installation whose database is recorded in ${join(home, 'database.json')}, and a checkout with a database of its own must never run on it.`;
}

/** The database address of the live tracker: what `neo4jUri` is when DRAGSILK_NEO4J_URI is not set. */
export const LIVE_NEO4J_URI = 'bolt://127.0.0.1:7690';

export interface Env {
  readonly configPath: string;
  readonly dataDir: string;
  readonly neo4jUri: string;
  readonly authFile: string;
  readonly homeDir: string;
  readonly url: string | null;
  readonly noGit: boolean;
  readonly by: string | null;
  /** true / false when DRAGSILK_NETWORK is set, else null (the settings file decides). */
  readonly network: boolean | null;
  readonly devicesFile: string;
  /** DRAGSILK_PROJECT, or null. */
  readonly project: string | null;
  /** DRAGSILK_PORT, or null (the settings file decides). */
  readonly port: number | null;
  /** true when DRAGSILK_CONFIG names the settings file (it is never made from the example then). */
  readonly configExplicit: boolean;
  /** true when DRAGSILK_HOME is set (the data home was chosen, not defaulted). */
  readonly homeExplicit: boolean;
  /** DRAGSILK_SESSION, or null (I-120). */
  readonly session?: string | null;
}

/**
 * The variables were renamed from TRACKER_* to DRAGSILK_* with the product (W204): no alias is read. A TRACKER_* variable in the
 * environment is one clear line naming its new name, never silently ignored (a setting that does nothing is worse than an error).
 */
/** Every variable the tracker read under its old name (checked against the code of `main`). Only these are refused: an unrelated TRACKER_* is none of our business. */
export const OLD_VARIABLES: readonly string[] = [
  'TRACKER_URL', 'TRACKER_BY', 'TRACKER_NETWORK', 'TRACKER_CONFIG', 'TRACKER_DATA', 'TRACKER_HOME', 'TRACKER_NO_GIT', 'TRACKER_NEO4J_URI', 'TRACKER_NEO4J_AUTH_FILE',
  'TRACKER_DEVICES_FILE', 'TRACKER_DB_CONTAINER', 'TRACKER_DB_PROJECT', 'TRACKER_DB_BOLT_PORT', 'TRACKER_DB_HTTP_PORT', 'TRACKER_SECRETS_DIR', 'TRACKER_COMPOSE_OVERRIDE',
  'TRACKER_WEB_DIST', 'TRACKER_LIVE_COPY', 'TRACKER_TEST_DOWN_PORT', 'TRACKER_TEST_HANG_PORT', 'TRACKER_TEST_SERVER_PORT', 'TRACKER_TEST_SERVER_PORT_B', 'TRACKER_TEST_FORWARD_PORT',
];

/**
 * The variables were renamed from TRACKER_* to DRAGSILK_* with the product (W204): no alias is read. One of the OLD names in the
 * environment is one clear line naming its new name, never silently ignored (a setting that does nothing is worse than an error).
 */
export function oldNameProblem(raw: NodeJS.ProcessEnv): string | null {
  const renamedVar = oldVariableProblem(raw, renamed());
  if (renamedVar) return renamedVar;
  const old = OLD_VARIABLES.filter((k) => raw[k] !== undefined).sort();
  if (old.length === 0) return null;
  const k = old[0]!;
  return `${k} is no longer read: the variables were renamed. Use DRAGSILK_${k.slice('TRACKER_'.length)} instead${old.length > 1 ? ` (also: ${old.slice(1).join(', ')})` : ''}.`;
}

/** The settings file was renamed from tracker.config.json to dragsilk.config.json (W204): one line when only the old one is there. */
export function oldConfigProblem(configPath: string, explicit: boolean): string | null {
  if (explicit) return null;
  const old = join(dirname(configPath), 'tracker.config.json');
  return !existsSync(configPath) && existsSync(old) ? `${old} was renamed: move it to ${configPath} (same content).` : null;
}

/**
 * `anyRecord`: do not read the adoption record at all (`pnpm db:adopt`, which writes it, and `--moved-from`, which proves and rewrites one that
 * names another folder). Everything else refuses a record that is not this data home's (R4-1), in one line, before it touches anything.
 */
export function parseEnv(raw: NodeJS.ProcessEnv, o: { anyRecord?: boolean } = {}): Env {
  const bad = oldNameProblem(raw);
  if (bad) throw new Error(bad);
  const e = Schema.parse(raw);
  const homeDir = homeOf(raw);
  const configPath = resolve(e.DRAGSILK_CONFIG ?? join(homeDir, SETTINGS_FILE));
  const oldConfig = oldConfigProblem(configPath, e.DRAGSILK_CONFIG !== undefined) ?? oldHomeProblem(homeDir, e.DRAGSILK_HOME === undefined || e.DRAGSILK_HOME === '', homedir(), renamed()) ?? oldSettingsProblem(homeDir, configPath, e.DRAGSILK_CONFIG !== undefined, renamed());
  if (oldConfig) throw new Error(oldConfig);
  const rec = o.anyRecord ? null : readOwnDbRecord(homeDir);
  const conflict = recordConflict(raw, homeDir, rec);
  if (conflict) throw new Error(conflict);
  return Object.freeze({
    configPath,
    dataDir: resolve(e.DRAGSILK_DATA ?? join(homeDir, 'data')),
    neo4jUri: e.DRAGSILK_NEO4J_URI ?? `bolt://127.0.0.1:${dbPortsOf(raw, homeDir, rec).boltPort}`,
    authFile: resolve(e.DRAGSILK_NEO4J_AUTH_FILE ?? join(homeDir, '.secrets', 'dragsilk-neo4j-auth')),
    homeDir,
    url: e.DRAGSILK_URL ?? null,
    noGit: e.DRAGSILK_NO_GIT === '1',
    by: e.DRAGSILK_BY ?? null,
    network: e.DRAGSILK_NETWORK === undefined ? null : e.DRAGSILK_NETWORK === '1',
    devicesFile: resolve(e.DRAGSILK_DEVICES_FILE ?? join(homeDir, '.secrets', 'devices.json')),
    project: e.DRAGSILK_PROJECT ?? null,
    port: e.DRAGSILK_PORT ?? null,
    configExplicit: e.DRAGSILK_CONFIG !== undefined,
    homeExplicit: e.DRAGSILK_HOME !== undefined,
    session: e.DRAGSILK_SESSION ?? null,
  });
}

const inside = (child: string, dir: string): boolean => child === dir || child.startsWith(dir.endsWith(sep) ? dir : dir + sep);

type WatchedConfig = { repo?: string | undefined; worktrees_folder?: string | undefined; reference_checkouts?: { path: string }[] | undefined; repos?: { path: string; worktrees_folder?: string | undefined }[] | undefined };

/** The folders the tracker only reads: the bug repository, its worktrees folder and checkouts, and every repository of the (compiled) profiles. */
export function watchedFolders(config: WatchedConfig): string[] {
  const out: string[] = [];
  if (config.repo) {
    out.push(config.repo);
    if (config.worktrees_folder) out.push(join(config.repo, config.worktrees_folder));
    for (const r of config.reference_checkouts ?? []) out.push(resolve(config.repo, r.path));
  }
  for (const r of config.repos ?? []) out.push(r.path, ...(r.worktrees_folder ? [join(r.path, r.worktrees_folder)] : []));
  return out.map(realish);
}

/** Throws when the home, the data folder or the profiles folder is inside a repository the tracker watches (git, export and copies would write there). */
export function assertNotWatched(env: Pick<Env, 'homeDir' | 'dataDir'>, config: WatchedConfig, profilesFolder?: string): void {
  const watched = [...watchedFolders(config), realish(repoRoot)];
  const dirs: [string, string][] = [['DRAGSILK_HOME', env.homeDir], ['DRAGSILK_DATA', env.dataDir], ...(profilesFolder ? [['the profiles folder', profilesFolder] as [string, string]] : [])];
  for (const [what, dir] of dirs) {
    const real = realish(dir);
    const hit = watched.find((w) => inside(real, w));
    if (hit) throw new Error(`${what} (${dir}) is inside ${hit}, a repository the tracker only reads (or the code checkout itself). Choose a folder outside it.`);
  }
}
