// Where one worktree's tests run their throwaway databases. Two worktrees running `pnpm test` or `pnpm e2e` at the same time used
// to share one container name and one set of ports, so each destroyed the other's run (item I-084). Now the name and the ports
// come from the worktree's absolute path: the same worktree always gets the same ones, another worktree gets others.
//
//   suffix  = the first 6 hex characters of SHA-256 of the worktree's real path           (container dragsilk-test-s1-<suffix>)
//   slot    = the first 4 bytes of the same hash, modulo 300                              (0 to 299)
//   ports   = 17000 + slot*3 + k for bolt, 18000 + slot*3 + k for http; k = 0 unit run, 1 restore test, 2 e2e
//
// So bolt ports lie in 17000 to 17899 and http ports in 18000 to 18899: far from the live database (7690, 7476), Neo4j's own
// 7687 and 7474 and the old fixed test ports (7692 to 7694, 7478 to 7480). Two worktrees can still land on one slot (1 in 300);
// the free-port check then stops the run with a message that names the variable to set.
//
// Overrides (each wins over the derived value; a port is 1024 to 65535, a suffix is lowercase letters, digits and dashes):
//   DRAGSILK_TEST_SUFFIX
//   DRAGSILK_TEST_BOLT_PORT, DRAGSILK_TEST_HTTP_PORT                  (unit run: container dragsilk-test-s1-<suffix>)
//   DRAGSILK_TEST_RESTORE_BOLT_PORT, DRAGSILK_TEST_RESTORE_HTTP_PORT  (restore test: dragsilk-test-restore-<suffix>)
//   DRAGSILK_TEST_E2E_BOLT_PORT, DRAGSILK_TEST_E2E_HTTP_PORT          (e2e: dragsilk-test-p1-<suffix>)
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';

export const SLOTS = 300;
export const BOLT_BASE = 17000;
export const HTTP_BASE = 18000;

export interface TestDbSpec {
  readonly container: string;
  readonly bolt: number;
  readonly http: number;
  /** The variables that override the bolt and http port of this database, for the error message. */
  readonly boltVar: string;
  readonly httpVar: string;
}

export interface TestEnv {
  readonly worktree: string;
  readonly suffix: string;
  readonly slot: number;
  readonly unit: TestDbSpec;
  readonly restore: TestDbSpec;
  readonly e2e: TestDbSpec;
}

function port(raw: NodeJS.ProcessEnv, name: string, derived: number): number {
  const v = raw[name];
  if (v === undefined || v === '') return derived;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1024 || n > 65535) throw new Error(`${name} must be a port from 1024 to 65535 (got "${v}")`);
  return n;
}

/** The names and ports for the worktree at `worktreePath` (its real path is hashed, so a symlink and its target agree). */
export function deriveTestEnv(worktreePath: string, raw: NodeJS.ProcessEnv = process.env): TestEnv {
  let real: string;
  try {
    real = realpathSync(worktreePath);
  } catch {
    real = resolve(worktreePath);
  }
  const hash = createHash('sha256').update(real).digest();
  const slot = hash.readUInt32BE(0) % SLOTS;
  const overrideSuffix = raw['DRAGSILK_TEST_SUFFIX'];
  if (overrideSuffix !== undefined && overrideSuffix !== '' && !/^[a-z0-9][a-z0-9-]{0,30}$/.test(overrideSuffix)) throw new Error(`DRAGSILK_TEST_SUFFIX must be lowercase letters, digits and dashes (got "${overrideSuffix}")`);
  const suffix = overrideSuffix ? overrideSuffix : hash.toString('hex').slice(0, 6);
  const spec = (k: number, kind: string, boltVar: string, httpVar: string): TestDbSpec => ({
    container: `dragsilk-test-${kind}-${suffix}`,
    bolt: port(raw, boltVar, BOLT_BASE + slot * 3 + k),
    http: port(raw, httpVar, HTTP_BASE + slot * 3 + k),
    boltVar,
    httpVar,
  });
  return {
    worktree: real,
    suffix,
    slot,
    unit: spec(0, 's1', 'DRAGSILK_TEST_BOLT_PORT', 'DRAGSILK_TEST_HTTP_PORT'),
    restore: spec(1, 'restore', 'DRAGSILK_TEST_RESTORE_BOLT_PORT', 'DRAGSILK_TEST_RESTORE_HTTP_PORT'),
    e2e: spec(2, 'p1', 'DRAGSILK_TEST_E2E_BOLT_PORT', 'DRAGSILK_TEST_E2E_HTTP_PORT'),
  };
}

/** The environment of the worktree this file lives in. */
export const TEST_ENV: TestEnv = deriveTestEnv(resolve(import.meta.dirname, '..'));

function bindable(p: number): Promise<boolean> {
  return new Promise((done) => {
    const s = createServer();
    s.once('error', () => done(false));
    s.listen(p, '127.0.0.1', () => s.close(() => done(true)));
  });
}

/** Say plainly which port is taken and which variable moves it. Call it after any container of the same name was removed. */
export async function assertPortsFree(db: TestDbSpec): Promise<void> {
  for (const [p, name] of [[db.bolt, db.boltVar], [db.http, db.httpVar]] as const) {
    if (!(await bindable(p))) throw new Error(`port ${p} on this computer is in use, so the test database ${db.container} cannot start. Free it, or choose another port with ${name}=<port> (1024 to 65535).`);
  }
}
