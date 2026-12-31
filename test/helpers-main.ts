// Runs the real entry of the server (`node src/server/server.ts`) against the throwaway database and gives back how it ended.
// Used where the entry's own checks are the thing under test (the migration marker).
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repoRoot } from '../src/env.ts';
import { markTestDatabase, testNeo } from './graph/helper.ts';

export async function spawnMain(port: number, // a port from `systemPort()`, never a fixed one
   waitForStart = false): Promise<{ code: number | null; out: string; err: string }> {
  const neo = testNeo();
  const dir = mkdtempSync(join(tmpdir(), 'tracker-main-'));
  try {
    const cfg = join(dir, 'dragsilk.config.json');
    writeFileSync(cfg, JSON.stringify({ next_w: 140, port: 4601, backup_dir: join(dir, 'backup') }));
    const auth = join(dir, 'neo4j-auth');
    writeFileSync(auth, `${neo.user}/${neo.password}`, { mode: 0o600 });
    chmodSync(auth, 0o600);
    await markTestDatabase(join(dir, 'home'));
    const child = spawn('node', [join(repoRoot, 'src', 'server', 'server.ts')], {
      cwd: dir,
      env: { PATH: process.env['PATH'] ?? '', DRAGSILK_CONFIG: cfg, DRAGSILK_DATA: join(dir, 'data'), DRAGSILK_HOME: join(dir, 'home'), DRAGSILK_NO_GIT: '1', DRAGSILK_NEO4J_URI: neo.uri, DRAGSILK_NEO4J_AUTH_FILE: auth, DRAGSILK_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (c: Buffer) => (out += c.toString()));
    child.stderr.on('data', (c: Buffer) => (err += c.toString()));
    const exited = new Promise<number | null>((ok) => child.on('exit', (code) => ok(code)));
    if (waitForStart) {
      for (let i = 0; i < 100 && !out.includes('tracker: http://') && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 100));
      child.kill('SIGTERM');
    }
    const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
    const code = await exited;
    clearTimeout(timer);
    return { code, out, err };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
