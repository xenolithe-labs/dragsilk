// F-6, F-7 of the review: a server on a fresh data home made from the example settings writes nothing outside its data home, reads no folder
// in the user's home (a fake HOME here, unreadable), and listens on 127.0.0.1 only.
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { repoRoot } from '../src/env.ts';
import { inboxOf } from '../src/runs/import.ts';
import { networkWanted } from '../src/server/startup.ts';
import { markTestDatabase, testNeo } from './graph/helper.ts';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) {
    try {
      chmodSync(join(d, 'fakehome'), 0o700);
    } catch {
      /* not made */
    }
    rmSync(d, { recursive: true, force: true });
  }
});

describe('F-6: the example settings point at nothing outside the data home', () => {
  it('the run inbox of the example settings is inside the data home; there is no backup folder', () => {
    const config = loadConfig(join(repoRoot, 'dragsilk.config.example.json'));
    expect(config.backup_dir).toBeUndefined();
    expect(config.runs_inbox).toBeUndefined();
    expect(inboxOf({ config, homeDir: '/data/dh' })).toBe('/data/dh/runs-inbox');
    expect(inboxOf({ config: { ...config, runs_inbox: '/elsewhere' }, homeDir: '/data/dh' })).toBe('/elsewhere');
  });

  it('the real entry on a fresh data home: everything it makes is in the data home, the fake HOME stays empty and unread, 127.0.0.1 only', async () => {
    const neo = testNeo();
    const root = mkdtempSync(join(tmpdir(), 'dragsilk-f6-'));
    dirs.push(root);
    const fakeHome = join(root, 'fakehome');
    mkdirSync(fakeHome);
    const auth = join(root, 'auth', 'neo4j-auth');
    mkdirSync(join(root, 'auth'), { mode: 0o700 });
    writeFileSync(auth, `${neo.user}/${neo.password}`, { mode: 0o600 });
    chmodSync(fakeHome, 0o000); // any read of the user's home fails loudly (EACCES) instead of finding nothing
    const home = join(root, 'home');
    const port = 4689; // outside 4600 to 4610: the only port tried
    await markTestDatabase(home); // R3-2: the entry starts only on a database marked for its data home
    const child = spawn(process.execPath, [join(repoRoot, 'src', 'server', 'server.ts')], {
      cwd: root,
      // no DRAGSILK_CONFIG: the settings file is made from dragsilk.config.example.json; the jobs of the real entry all run (git off: the
      // export commit reads the user's git identity on purpose)
      env: { PATH: process.env['PATH'] ?? '', HOME: fakeHome, DRAGSILK_HOME: home, DRAGSILK_PORT: String(port), DRAGSILK_NO_GIT: '1', DRAGSILK_NEO4J_URI: neo.uri, DRAGSILK_NEO4J_AUTH_FILE: auth },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (c: Buffer) => (out += c.toString()));
    child.stderr.on('data', (c: Buffer) => (err += c.toString()));
    const exited = new Promise<number | null>((ok) => child.on('exit', (code) => ok(code)));
    try {
      for (let i = 0; i < 200 && !out.includes('Network access') && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 100));
      expect(out, err).toContain(`tracker: http://127.0.0.1:${port}`);
      expect(out).toContain('Network access is OFF');
      // let the jobs (outbox, sync, export, backup, run import) take a turn
      expect((await fetch(`http://127.0.0.1:${port}/graphql`)).status).toBe(200);
      await new Promise((r) => setTimeout(r, 4000));
    } finally {
      child.kill('SIGTERM');
      const t = setTimeout(() => child.kill('SIGKILL'), 20000);
      await exited;
      clearTimeout(t);
    }
    chmodSync(fakeHome, 0o700);
    expect(readdirSync(fakeHome)).toEqual([]);
    expect(readdirSync(root).sort()).toEqual(['auth', 'fakehome', 'home']);
    expect(`${out}${err}`).not.toContain(fakeHome);
    expect(`${out}${err}`).not.toMatch(/samsung|dragsilk-runs-inbox|EACCES/);
    expect(readFileSync(join(home, 'dragsilk.config.json'), 'utf8')).toBe(readFileSync(join(repoRoot, 'dragsilk.config.example.json'), 'utf8'));
  });
});

describe('F-7: the listener is off on every path unless asked for', () => {
  it('networkWanted: off without a word; the source has no other default for the network setting', () => {
    expect(networkWanted(null, {})).toBe(false);
    for (const f of ['src/server/server.ts', 'src/server/startup.ts', 'src/config.ts', 'src/env.ts']) {
      const text = readFileSync(join(repoRoot, f), 'utf8');
      expect(text, f).not.toMatch(/network(_access)?\s*\?\?\s*true/);
      expect(text, f).not.toMatch(/network_access[^\n]*\.default\(true\)/);
    }
    expect(readFileSync(join(repoRoot, 'src/server/server.ts'), 'utf8')).toContain('const wantNetwork = opts.network === true;');
  });
});
