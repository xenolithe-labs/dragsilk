// One throwaway Neo4j for the whole run: container dragsilk-test-s1-<suffix> (image neo4j:5-community), 127.0.0.1 with the bolt
// and http port that scripts/testenv.ts derives from this worktree's path (so two worktrees never share them), started by the real `scripts/db-up.ts` (so db:up is proven here), data on tmpfs (nothing kept), its own
// random password that lives in this process only (the file it was made in is removed once the database is up).
// Removed by exact name when the run ends, also after a failure, and checked.
import { execFile } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { TestProject } from 'vitest/node';
import { dbUp } from '../scripts/db-up.ts';
import { parseDbEnv } from '../scripts/dbenv.ts';
import { readAuthFile } from '../src/db/auth.ts';
import { renamed } from '../src/renamed.ts';
import { TEST_ENV, assertPortsFree } from '../scripts/testenv.ts';

const run = promisify(execFile);
export const TEST_CONTAINER = TEST_ENV.unit.container;
export const TEST_BOLT = TEST_ENV.unit.bolt;
export const TEST_HTTP = TEST_ENV.unit.http;

declare module 'vitest' {
  export interface ProvidedContext {
    neo: { uri: string; user: string; password: string };
    /** The owner's real container as it was before this run (id and start time, or empty when there is none): the run must not start or restart it. */
    realContainerBefore: string;
  }
}

async function removeContainer(): Promise<void> {
  await run('docker', ['rm', '-f', '-v', TEST_CONTAINER]).catch(() => undefined);
  await run('docker', ['network', 'rm', `${TEST_CONTAINER}_default`]).catch(() => undefined);
}

/** The real database containers a suite must never restart: the default one, and this installation's under its old names (renamed.json). */
export const REAL_CONTAINERS: readonly string[] = ['dragsilk-neo4j', ...(renamed()?.containers ?? [])];

/** Identity of the owner's real containers (id and last start of each), '' for one that does not exist. Read only. */
export async function realContainerState(): Promise<string> {
  const states = await Promise.all(REAL_CONTAINERS.map(async (n) => {
    const r = await run('docker', ['inspect', n, '--format', '{{.Id}} {{.State.StartedAt}}']).catch(() => null);
    return `${n}=${r ? r.stdout.trim() : ''}`;
  }));
  return states.join(' ');
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const secrets = mkdtempSync(join(tmpdir(), 'tracker-test-secrets-'));
  chmodSync(secrets, 0o700);
  const override = join(secrets, 'override.yml');
  // data on tmpfs instead of the named volume
  writeFileSync(override, 'services:\n  neo4j:\n    volumes: !reset []\n    tmpfs:\n      - /data\n');
  const env = parseDbEnv({
    DRAGSILK_DB_CONTAINER: TEST_CONTAINER,
    DRAGSILK_DB_BOLT_PORT: String(TEST_BOLT),
    DRAGSILK_DB_HTTP_PORT: String(TEST_HTTP),
    DRAGSILK_DB_PROJECT: TEST_CONTAINER,
    DRAGSILK_SECRETS_DIR: secrets,
    DRAGSILK_CONFIG: join(import.meta.dirname, '..', 'dragsilk.config.example.json'),
    DRAGSILK_COMPOSE_OVERRIDE: override,
    // its own data home: never the default one in the user's home folder
    DRAGSILK_HOME: join(secrets, 'home'),
  });
  project.provide('realContainerBefore', await realContainerState());
  await removeContainer();
  try {
    await assertPortsFree(TEST_ENV.unit);
    await dbUp(env, () => undefined);
    const auth = readAuthFile(env.authFile);
    project.provide('neo', { uri: `bolt://127.0.0.1:${TEST_BOLT}`, user: auth.user, password: auth.password });
  } catch (e) {
    await removeContainer();
    rmSync(secrets, { recursive: true, force: true });
    throw e;
  } finally {
    rmSync(secrets, { recursive: true, force: true });
  }
  return async () => {
    await removeContainer();
    const left = await run('docker', ['ps', '-a', '--filter', `name=^/${TEST_CONTAINER}$`, '-q']);
    if (left.stdout.trim()) throw new Error(`the test container ${TEST_CONTAINER} is still there`);
  };
}
