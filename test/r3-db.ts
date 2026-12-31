// The databases of the review-3 tests (test/homes-isolated-3.test.ts): containers `dragsilk-test-r3<k>-<suffix>` (suffix and ports from
// scripts/testenv.ts: this worktree's restore slot, never a fixed port), each on its own named volume so that a stop and a start keep
// its records and its mark. Every container, volume and network is removed by its exact name.
import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parseDbEnv, type DbEnv } from '../scripts/dbenv.ts';
import { TEST_ENV } from '../scripts/testenv.ts';
import { repoRoot } from '../src/env.ts';

const run = promisify(execFile);
export const R3_BOLT = TEST_ENV.restore.bolt;
export const R3_HTTP = TEST_ENV.restore.http;
export const r3Name = (k: string): string => `dragsilk-test-r3${k}-${TEST_ENV.suffix}`;

/** A new data home folder with a settings file (backup and run inbox inside it). */
export function r3Home(base: string, name: string, port = 4609): string {
  const home = join(base, name);
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'dragsilk.config.json'), JSON.stringify({ next_w: 1, port, network_access: false, backup_dir: join(home, 'backup'), runs_inbox: join(home, 'runs-inbox') }));
  return home;
}

/** The db:up environment of a data home whose database is the container `name` on the r3 ports (explicit names: no record, no default). */
export function r3Env(home: string, name: string, more: Record<string, string> = {}): Record<string, string> {
  return { DRAGSILK_HOME: home, DRAGSILK_DB_CONTAINER: name, DRAGSILK_DB_PROJECT: name, DRAGSILK_DB_BOLT_PORT: String(R3_BOLT), DRAGSILK_DB_HTTP_PORT: String(R3_HTTP), ...more };
}
export const r3DbEnv = (home: string, name: string, more: Record<string, string> = {}): DbEnv => parseDbEnv(r3Env(home, name, more));

/** Remove a container, its volume and its compose network by exact name (each name printed first). */
export async function r3Remove(name: string, log: (s: string) => void = () => undefined): Promise<void> {
  if (!name.startsWith('dragsilk-test-r3')) throw new Error(`refusing to remove ${name}: not a review-3 test container`);
  log(`removing container ${name}, volume ${name}-data, network ${name}_default`);
  await run('docker', ['rm', '-f', '-v', name]).catch(() => undefined);
  await run('docker', ['volume', 'rm', `${name}-data`]).catch(() => undefined);
  await run('docker', ['network', 'rm', `${name}_default`]).catch(() => undefined);
}

/**
 * A container made the way the code before data homes made it: compose with the tracker's file, NO data-home label, the password file of
 * `secrets`. What a data home adopts with `pnpm db:adopt`.
 */
export async function r3OldContainer(name: string, secrets: string): Promise<void> {
  await run('docker', ['compose', '-f', join(repoRoot, 'db', 'compose.yml'), '-p', name, 'up', '-d'], {
    env: { ...process.env, DRAGSILK_DB_CONTAINER: name, DRAGSILK_DB_BOLT_PORT: String(R3_BOLT), DRAGSILK_DB_HTTP_PORT: String(R3_HTTP), DRAGSILK_SECRETS_DIR: secrets, DRAGSILK_DATA_HOME: '' },
  });
}

export const scratchDir = (made: string[], prefix: string): string => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  chmodSync(d, 0o700);
  made.push(d);
  return d;
};

export async function docker(...args: string[]): Promise<string> {
  return (await run('docker', args)).stdout.trim();
}

/** A TCP proxy on a system port in front of a database: `cut()` drops every connection and refuses new ones until `resume()`. */
export async function tcpProxy(upstreamPort: number): Promise<{ port: number; cut: () => void; resume: () => void; close: () => Promise<void> }> {
  const { createServer, connect } = await import('node:net');
  type Sock = import('node:net').Socket;
  const open = new Set<Sock>();
  let refusing = false;
  const server = createServer((client) => {
    if (refusing) return void client.destroy();
    const up = connect(upstreamPort, '127.0.0.1');
    open.add(client).add(up);
    const drop = (): void => {
      client.destroy();
      up.destroy();
      open.delete(client);
      open.delete(up);
    };
    client.on('error', drop).on('close', drop);
    up.on('error', drop).on('close', drop);
    client.pipe(up).pipe(client);
  });
  const port = await new Promise<number>((ok) => server.listen(0, '127.0.0.1', () => ok((server.address() as { port: number }).port)));
  return {
    port,
    cut: () => {
      refusing = true;
      for (const s of open) s.destroy();
      open.clear();
    },
    resume: () => {
      refusing = false;
    },
    close: () =>
      new Promise<void>((ok) => {
        refusing = true;
        for (const s of open) s.destroy();
        server.close(() => ok());
      }),
  };
}
