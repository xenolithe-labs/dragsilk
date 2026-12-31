// The real entry of the server (`node src/server/server.ts`, what `pnpm start` runs after db:up): it reads the settings
// file and the password file, finds its port, answers /graphql, and stops on SIGTERM.
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { repoRoot } from '../src/env.ts';
import { markTestDatabase, testNeo } from './graph/helper.ts';
import { DEAD_DB_URI } from './helpers.ts';
import { systemPort } from './ports.ts';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('node src/server/server.ts', () => {
  it('starts from the settings and password files, answers a query on its own port, and stops on SIGTERM', async () => {
    const neo = testNeo();
    const port = await systemPort(); // never a fixed one: another test run may hold it
    const dir = mkdtempSync(join(tmpdir(), 'tracker-main-'));
    dirs.push(dir);
    const cfg = join(dir, 'dragsilk.config.json');
    writeFileSync(cfg, JSON.stringify({ next_w: 140, port: 4601, backup_dir: join(dir, 'backup') }));
    const auth = join(dir, 'neo4j-auth');
    writeFileSync(auth, `${neo.user}/${neo.password}`, { mode: 0o600 });
    chmodSync(auth, 0o600);
    mkdirSync(join(dir, 'home'));
    await markTestDatabase(join(dir, 'home'));
    const child = spawn('node', [join(repoRoot, 'src', 'server', 'server.ts')], {
      cwd: dir,
      // the jobs of the real entry (outbox, bug sync, export, backup) all run: their folders are in the temp dir and git is off
      env: { PATH: process.env['PATH'] ?? '', DRAGSILK_CONFIG: cfg, DRAGSILK_DATA: join(dir, 'data'), DRAGSILK_HOME: join(dir, 'home'), DRAGSILK_NO_GIT: '1', DRAGSILK_NEO4J_URI: neo.uri, DRAGSILK_NEO4J_AUTH_FILE: auth, DRAGSILK_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const pid = child.pid!;
    let out = '';
    let err = '';
    child.stdout.on('data', (c: Buffer) => (out += c.toString()));
    child.stderr.on('data', (c: Buffer) => (err += c.toString()));
    const exited = new Promise<number | null>((ok) => child.on('exit', (code) => ok(code)));
    try {
      for (let i = 0; i < 100 && !out.includes('tracker: http://'); i++) await new Promise((r) => setTimeout(r, 100));
      expect(err).toBe('');
      expect(out).toMatch(new RegExp(`^tracker: http://127\\.0\\.0\\.1:${port} `));
      expect(out).not.toContain(neo.password);
      const r = await fetch(`http://127.0.0.1:${port}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dragsilk': '1' }, body: JSON.stringify({ query: '{ health { database version } }' }) });
      expect(r.status).toBe(200);
      expect(((await r.json()) as { data: { health: { database: boolean } } }).data.health.database).toBe(true);
    } finally {
      child.kill('SIGTERM');
    }
    expect(await exited).toBe(0);
    expect(() => process.kill(pid, 0)).toThrow();
    await new Promise((r) => setTimeout(r, 200)); // the last bytes of its output
    expect(out.trim().split('\n').filter((l) => l.startsWith('tracker: stopped'))).toHaveLength(1);
  });

  it('says plainly how to make the password file when it is missing, and exits 1', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tracker-main-'));
    dirs.push(dir);
    const cfg = join(dir, 'dragsilk.config.json');
    writeFileSync(cfg, JSON.stringify({ next_w: 140, port: 4601, backup_dir: join(dir, 'backup') }));
    const child = spawn('node', [join(repoRoot, 'src', 'server', 'server.ts')], {
      cwd: dir,
      env: { PATH: process.env['PATH'] ?? '', DRAGSILK_CONFIG: cfg, DRAGSILK_DATA: join(dir, 'data'), DRAGSILK_HOME: join(dir, 'home'), DRAGSILK_NO_GIT: '1', DRAGSILK_NEO4J_AUTH_FILE: join(dir, 'nothing'), DRAGSILK_NEO4J_URI: DEAD_DB_URI, DRAGSILK_PORT: String(await systemPort()) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let err = '';
    child.stderr.on('data', (c: Buffer) => (err += c.toString()));
    const code = await new Promise<number | null>((ok) => child.on('exit', (c) => ok(c)));
    expect(code).not.toBe(0);
    expect(err).toContain('Make it with: pnpm db:up');
  });
});
