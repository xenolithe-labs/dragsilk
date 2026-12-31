// Helpers for the tests of `dragsilk` and the server around it: temporary folders, a real server on a port the system gave away
// (never a fixed one: two test runs on one computer must not meet) against the throwaway database, and `dragsilk` run as a child process (ASYNC: the server runs in this very process,
// so a blocking spawn would starve it and every call would time out into the outbox).
import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadConfig, SETTING_KEYS, type TrackerConfig } from '../src/config.ts';
import { ownerCookieName, startServer, type Running, type ServerOptions } from '../src/server/server.ts';
import type { JobSwitches } from '../src/server/jobs.ts';
import { markTestDatabase, testNeo } from './graph/helper.ts';
import { splitConfig } from '../scripts/profile-split.ts';
import { holdRangePorts, releaseAllRangePorts, systemPort, withFreePort } from './ports.ts';

/** The owner cookie of every test server (the server hands out a random one; a test fixes it, so its page-shaped calls can carry it). */
export const TEST_OWNER_TOKEN = ['test', 'owner', 'token', '0123456789abcdef'].join('-');
/** What the owner's page sends: the browser adds Sec-Fetch-Site and the cookie it was given on its first load. */
export const pageHeaders = (port: number): Record<string, string> => ({ 'x-dragsilk': '1', 'sec-fetch-site': 'same-origin', cookie: `${ownerCookieName(port)}=${TEST_OWNER_TOKEN}` });

export const ROOT = resolve(import.meta.dirname, '..');
export const TRACK = join(ROOT, 'bin', 'dragsilk.ts');
/** The first records used by the import-seed tests (a copy of real records until the synthetic fixtures of slice 5 replace it). */
export const SEED = join(ROOT, 'test', 'fixtures', 'seed-synthetic.json');

/**
 * The ports of the tests that need a port nobody listens on or one they hold themselves. They are CHOSEN when the suite starts,
 * never assumed, and never fixed (item I-140: two test runs on one computer must not meet): the system gives them away (bind to 0,
 * read the number back, see test/ports.ts). The variables DRAGSILK_TEST_DOWN_PORT, DRAGSILK_TEST_HANG_PORT and
 * DRAGSILK_TEST_FORWARD_PORT still force a port. A test that needs a port of the server's own range (4601 to 4610) uses
 * `holdRangePorts` from test/ports.ts, which locks it across processes. A server takes its port when it starts
 * (`startTestServer`, `freeServer`), never one picked hours before.
 */
function envPort(name: string): number | null {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1024 || n > 65535) throw new Error(`${name} must be a port from 1024 to 65535`);
  return n;
}
const pick = async (name: string): Promise<number> => envPort(name) ?? (await systemPort());
export const TEST_PORTS = {
  down: await pick('DRAGSILK_TEST_DOWN_PORT'),
  hang: await pick('DRAGSILK_TEST_HANG_PORT'),
  forward: await pick('DRAGSILK_TEST_FORWARD_PORT'),
};
export { holdRangePorts, systemPort, withFreePort };
/**
 * Where a child process (`dragsilk`, the server entry) looks for a database when its test names none: a port nothing listens on.
 * Without it the child derives a port from its data home's path (src/env.ts dbDefaultsOf) and would try the password of this run's
 * database on whatever database of another checkout or another test run sits there: the "incorrect authentication details too many
 * times" of two suites on one computer. A test that wants the throwaway database says so (dbEnv(), DRAGSILK_NEO4J_URI in `extra`).
 */
export const DEAD_DB_URI = `bolt://127.0.0.1:${TEST_PORTS.down}`;

const made: string[] = [];

export function tmp(prefix = 'tracker-test-'): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

/** A tree made read-only by `dragsilk migrate --keep-legacy` must be made writable before it can be removed. */
function makeWritable(p: string): void {
  try {
    chmodSync(p, 0o755);
    if (statSync(p).isDirectory()) for (const n of readdirSync(p)) makeWritable(join(p, n));
  } catch {
    /* gone already */
  }
}

export function cleanup(): void {
  releaseAllRangePorts();
  for (const d of made.splice(0)) {
    makeWritable(d);
    rmSync(d, { recursive: true, force: true });
  }
}

export interface Run {
  code: number;
  out: string;
  err: string;
}

export interface Env {
  /** http://127.0.0.1:<port> of the server `dragsilk` talks to. A port nothing listens on = the tracker is down. */
  url: string;
  data: string;
  home: string;
  config: string;
  neo?: { uri: string; passwordFile: string };
}

/** The settings of a test: no repository, no reference checkouts (a test that needs them says so), a backup folder in the temp dir. */
export function testConfig(over: Partial<TrackerConfig> = {}): TrackerConfig {
  return { repo: '/nonexistent/acme-app', reference_checkouts: [], next_w: 153, port: 4601, repos: [], runs_repo: 'acme-app', machines: [{ name: 'main', os: 'macos' }, { name: 'lane', os: 'linux' }], bugs_path: 'docs/bugs', not_on_screen_areas: ['e2e-real', 'test', 'testing', 'proof', 'release', 'scripts', 'stories', 'agent-access', 'agents', 'mcp'], backup_dir: join(tmp(), 'backup'), runs_inbox: tmp('tracker-runs-inbox-'), ...over };
}

/**
 * Write a test's config the way an installation holds it: the installation settings file, and (with `home`) one profile per project under
 * `<home>/projects`, split from the in-memory config by the same code as scripts/profile-split.ts. Without `home` the project fields are dropped.
 */
export function writeConfigFile(cfg: TrackerConfig, home?: string): string {
  const dir = tmp();
  const f = join(dir, 'dragsilk.config.json');
  const r = splitConfig(cfg as unknown as Record<string, unknown>, cfg, dir);
  // the in-memory config of a test holds project fields (bugs_path, worktrees_folder, ...) that a settings file never holds: an unknown key is refused
  const settings = Object.fromEntries(Object.entries(r.settings).filter(([k]) => SETTING_KEYS.includes(k)));
  writeFileSync(f, JSON.stringify(settings));
  if (home) writeProfiles(home, r.profiles);
  return f;
}

/** Write profiles (`{ id, json }`) into `<home>/projects/<id>/project.json`. */
export function writeProfiles(home: string, profiles: readonly { id: string; json: Record<string, unknown> }[]): void {
  for (const p of profiles) {
    mkdirSync(join(home, 'projects', p.id), { recursive: true });
    writeFileSync(join(home, 'projects', p.id, 'project.json'), JSON.stringify(p.json, null, 2));
  }
}

export interface TestServer extends Env {
  srv: Running;
  cfg: TrackerConfig;
  close: () => Promise<void>;
}

/**
 * A real server (jobs off unless asked) with its own data folder, home folder (outbox, export) and settings file.
 * `port` is a port the caller already owns (a free one it took itself); without it the server takes one from the system.
 * `range: true` takes a port of the server's own range (4601 to 4610) under a lock shared with other test runs; the lock is
 * given back when the server is closed.
 */
export async function startTestServer(o: { config?: Partial<TrackerConfig>; jobs?: JobSwitches; noGit?: boolean; port?: number; range?: boolean; home?: string; neo?: { uri: string; user: string; password: string }; data?: string; extra?: Partial<ServerOptions> } = {}): Promise<TestServer> {
  const cfg = testConfig(o.config);
  const data = o.data ?? join(tmp(), 'data');
  mkdirSync(data, { recursive: true });
  const home = o.home ?? tmp('tracker-home-');
  // R3-5: the export (and the backup's export) writes only for a database marked for its data home
  if (o.jobs?.export || o.jobs?.backup) await markTestDatabase(home);
  const start = (port: number): Promise<Running> => startServer({ neo4j: o.neo ?? testNeo(), dataDir: data, config: cfg, port, webDist: join(tmp(), 'no-dist'), ownerToken: TEST_OWNER_TOKEN, homeDir: home, noGit: o.noGit ?? true, ...(o.jobs ? { jobs: o.jobs } : {}), ...(o.extra ?? {}) });
  const range = o.range ? await holdRangePorts(1) : null;
  let srv: Running;
  try {
    srv = range ? await start(range.ports[0]!) : o.port !== undefined ? await start(o.port) : await withFreePort(start);
  } catch (e) {
    range?.release();
    throw e;
  }
  return { url: srv.url, data, home, config: writeConfigFile(cfg, home), srv, cfg, close: async () => { await srv.close(); range?.release(); } };
}

/** `startServer` on a port the system gave away (retried when it was lost); for the tests that call the server directly. */
export function freeServer(o: Omit<ServerOptions, 'port'>): Promise<Running> {
  return withFreePort((port) => startServer({ ...o, port }));
}

export function track(env: Env, ...args: string[]): Promise<Run> {
  return trackEnv(env, {}, ...args);
}

/** `dragsilk new item|work|initiative` and `dragsilk ask` need a summary (W212 a): a test that does not care gets this one; NO_DEFAULT_SUMMARY in `extra` says otherwise. */
const NEEDS_SUMMARY_CMD = (a: string[]): boolean => a[0] === 'ask' || (a[0] === 'new' && ['item', 'work', 'initiative'].includes(a[1] ?? ''));
export async function trackEnv(env: Env, extra: Record<string, string>, ...args0: string[]): Promise<Run> {
  // R3-1: the commands that connect to the database themselves (export, backup, migrate-*) are bound to their data home: run against the
  // throwaway database, it is marked for the test home first
  if (extra['DRAGSILK_NEO4J_URI'] === testNeo().uri) await markTestDatabase(env.home);
  return trackRun(env, extra, ...args0);
}

function trackRun(env: Env, extra: Record<string, string>, ...args0: string[]): Promise<Run> {
  const { NO_DEFAULT_SUMMARY, ...rest } = extra;
  const args = NO_DEFAULT_SUMMARY === undefined && NEEDS_SUMMARY_CMD(args0) && !args0.includes('--summary') ? [...args0, '--summary', 'A test record with a line that says what it is.'] : args0;
  extra = rest;
  return new Promise((ok) => {
    execFile(
      process.execPath,
      [TRACK, ...args],
      {
        // R3-6: `env.url` is this test home's own server (DRAGSILK_PORT says so), so a write while it is down waits in the home's outbox
        env: { PATH: process.env['PATH'] ?? '', DRAGSILK_URL: env.url, DRAGSILK_PORT: /:(\d+)$/.exec(env.url)?.[1] ?? '', DRAGSILK_CONFIG: env.config, DRAGSILK_DATA: env.data, DRAGSILK_HOME: env.home, DRAGSILK_NO_GIT: '1', DRAGSILK_NEO4J_URI: DEAD_DB_URI, ...extra },
        encoding: 'utf8',
        timeout: 60_000,
        maxBuffer: 16 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        const code = err === null ? 0 : typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : -1;
        ok({ code, out: stdout, err: stderr });
      },
    );
  });
}

export function lines(path: string): unknown[] {
  try {
    return readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as unknown);
  } catch {
    return [];
  }
}

export function bugText(id: string, o: { severity?: string; status?: string; title?: string; extra?: string } = {}): string {
  return `---
id: ${id}
title: ${o.title ?? `Title of ${id}`}
severity: ${o.severity ?? 'major'}
status: ${o.status ?? 'open'}
kind: product
area: app
found: 2026-12-03
source: e2e
fixed_in:${o.extra ?? ''}
---

## What happens

Something.

## How to see it

Steps.
`;
}

/** Write one bug file under <repo>/<where>/docs/bugs. */
export function putBug(repo: string, where: string, id: string, text: string, mtime?: number): string {
  const d = join(repo, where, 'docs', 'bugs');
  mkdirSync(d, { recursive: true });
  const f = join(d, `${id}.md`);
  writeFileSync(f, text);
  if (mtime) utimesSync(f, mtime, mtime);
  return f;
}

export { loadConfig };

// ---- a second throwaway database, for the restore test ----

import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';
import type { Driver } from 'neo4j-driver';
import neo4j from 'neo4j-driver';
import { dbUp } from '../scripts/db-up.ts';
import { parseDbEnv } from '../scripts/dbenv.ts';
import { readAuthFile } from '../src/db/auth.ts';
import { TEST_ENV, assertPortsFree } from '../scripts/testenv.ts';

const run = promisify(execFileCb);
export const RESTORE_CONTAINER = TEST_ENV.restore.container;
export const RESTORE_BOLT = TEST_ENV.restore.bolt;
export const RESTORE_HTTP = TEST_ENV.restore.http;

export interface RestoreDb {
  uri: string;
  user: string;
  password: string;
  /** The password file (mode 600) for `dragsilk restore-graph --password-file`. */
  passwordFile: string;
  remove: () => Promise<void>;
}

/** Start `dragsilk-test-restore-<suffix>` (ports from scripts/testenv.ts, data on tmpfs, no fixed nodes) and give a way to remove it by its exact name. */
export async function startRestoreDb(): Promise<RestoreDb> {
  const secrets = tmp('tracker-restore-secrets-');
  chmodSync(secrets, 0o700);
  const override = join(secrets, 'override.yml');
  writeFileSync(override, 'services:\n  neo4j:\n    volumes: !reset []\n    tmpfs:\n      - /data\n');
  const env = parseDbEnv({
    DRAGSILK_DB_CONTAINER: RESTORE_CONTAINER,
    DRAGSILK_DB_BOLT_PORT: String(RESTORE_BOLT),
    DRAGSILK_DB_HTTP_PORT: String(RESTORE_HTTP),
    DRAGSILK_DB_PROJECT: RESTORE_CONTAINER,
    DRAGSILK_SECRETS_DIR: secrets,
    DRAGSILK_CONFIG: join(ROOT, 'dragsilk.config.example.json'),
    DRAGSILK_COMPOSE_OVERRIDE: override,
    DRAGSILK_HOME: join(secrets, 'home'), // its own data home, never the default one
  });
  const remove = async (): Promise<void> => {
    await run('docker', ['rm', '-f', '-v', RESTORE_CONTAINER]).catch(() => undefined);
    await run('docker', ['network', 'rm', `${RESTORE_CONTAINER}_default`]).catch(() => undefined);
    const left = await run('docker', ['ps', '-a', '--filter', `name=^/${RESTORE_CONTAINER}$`, '-q']);
    if (left.stdout.trim()) throw new Error(`the test container ${RESTORE_CONTAINER} is still there`);
  };
  await remove();
  try {
    await assertPortsFree(TEST_ENV.restore);
    await dbUp(env, () => undefined, { seed: false });
  } catch (e) {
    await remove();
    throw e;
  }
  const auth = readAuthFile(env.authFile);
  return { uri: `bolt://127.0.0.1:${RESTORE_BOLT}`, ...auth, passwordFile: env.authFile, remove };
}

/** A password file for the throwaway database of this run (mode 600), for the commands that read it themselves (`dragsilk export`). */
export function testAuthFile(): string {
  const neo = testNeo();
  const f = join(tmp('tracker-auth-'), 'neo4j-auth');
  writeFileSync(f, `${neo.user}/${neo.password}`, { mode: 0o600 });
  chmodSync(f, 0o600);
  return f;
}

export function dbEnv(): Record<string, string> {
  return { DRAGSILK_NEO4J_URI: testNeo().uri, DRAGSILK_NEO4J_AUTH_FILE: testAuthFile() };
}

/** What a database holds, in numbers that must be the same after a restore: nodes per label, edges per type, the type of every property (the properties the export leaves out are left out here too). */
export async function census(driver: Driver) {
  const s = driver.session();
  try {
    const nodes = await s.run(`MATCH (n) UNWIND labels(n) AS l RETURN l, count(*) AS c ORDER BY l`);
    const edges = await s.run(`MATCH ()-[r]->() RETURN type(r) AS t, count(*) AS c ORDER BY t`);
    // the properties the export leaves out (they change with no change of the data) are left out of the comparison too
    const types = await s.run(
      `MATCH (n) UNWIND keys(n) AS k WITH labels(n)[0] AS l, k, valueType(n[k]) AS t
       WHERE NOT (l = 'Bug' AND k IN ['syncRun', 'syncedAt']) AND NOT (l = 'Counter' AND k = 'lock') AND NOT (l = 'Meta' AND (k ENDS WITH 'At' OR k ENDS WITH 'Problem' OR k IN ['dataHome', 'dataHomeId']))
       RETURN l, k, t, count(*) AS c ORDER BY l, k, t`,
    );
    const edgeTypes = await s.run(`MATCH ()-[r]->() UNWIND keys(r) AS k RETURN type(r) AS t, k, valueType(r[k]) AS vt, count(*) AS c ORDER BY t, k, vt`);
    const f = (rs: typeof nodes): unknown[] => rs.records.map((r) => r.keys.map((k) => String(neo4j.isInt(r.get(k)) ? (r.get(k) as { toString(): string }).toString() : r.get(k))));
    return { nodes: f(nodes), edges: f(edges), types: f(types), edgeTypes: f(edgeTypes) };
  } finally {
    await s.close();
  }
}
