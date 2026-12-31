// The data home: where the defaults point, that it is made once, and that the move script copies, verifies and changes nothing in the old folder.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { dbDefaultsOf, defaultHome, parseEnv, repoRoot } from '../src/env.ts';
import { ensureHome, ensureHomeRepository, oldLayoutProblem } from '../src/home.ts';
import { compare } from '../scripts/move-to-data-home.ts';

const made: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'dragsilk-home-'));
  made.push(d);
  return d;
};
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('where things are by default', () => {
  it('everything the user owns is under DRAGSILK_HOME, nothing under the code folder', () => {
    const home = tmp();
    const e = parseEnv({ DRAGSILK_HOME: home });
    expect(e.homeDir).toBe(home);
    expect(e.configPath).toBe(join(home, 'dragsilk.config.json'));
    expect(e.dataDir).toBe(join(home, 'data'));
    expect(e.authFile).toBe(join(home, '.secrets', 'dragsilk-neo4j-auth'));
    expect(e.devicesFile).toBe(join(home, '.secrets', 'devices.json'));
    for (const p of [e.configPath, e.dataDir, e.authFile, e.devicesFile]) expect(p.startsWith(repoRoot)).toBe(false);
  });
  it('without DRAGSILK_HOME the home is ~/.dragsilk', () => {
    expect(parseEnv({}).homeDir).toBe(defaultHome());
    expect(defaultHome().endsWith('.dragsilk')).toBe(true);
  });
  it('DRAGSILK_PORT is read, and a bad one is refused', () => {
    expect(parseEnv({ DRAGSILK_PORT: '4710' }).port).toBe(4710);
    expect(() => parseEnv({ DRAGSILK_PORT: '80' })).toThrow();
  });
});

describe('ensureHome and ensureHomeRepository', () => {
  it('makes the home, the settings file from the example (once), a git repository, and never overwrites', async () => {
    const home = join(tmp(), 'h');
    const env = parseEnv({ DRAGSILK_HOME: home });
    expect(ensureHome(env).length).toBe(2);
    expect(JSON.parse(readFileSync(env.configPath, 'utf8'))).toEqual(JSON.parse(readFileSync(join(repoRoot, 'dragsilk.config.example.json'), 'utf8')));
    writeFileSync(env.configPath, '{"mine":true}');
    expect(ensureHome(env)).toEqual([]);
    expect(readFileSync(env.configPath, 'utf8')).toBe('{"mine":true}');
    expect(await ensureHomeRepository(home)).toMatch(/made the git repository/);
    expect(existsSync(join(home, '.git'))).toBe(true);
    expect(await ensureHomeRepository(home)).toBeNull();
  });
  it('an explicit settings file is never made from the example', () => {
    const home = join(tmp(), 'h');
    const env = parseEnv({ DRAGSILK_HOME: home, DRAGSILK_CONFIG: join(home, 'x.json') });
    ensureHome(env);
    expect(existsSync(join(home, 'x.json'))).toBe(false);
  });
  it('a home inside another repository is left alone', async () => {
    const outer = tmp();
    execFileSync('git', ['init', '-q'], { cwd: outer });
    const inner = join(outer, 'home');
    mkdirSync(inner);
    expect(await ensureHomeRepository(inner)).toBeNull();
    expect(existsSync(join(inner, '.git'))).toBe(false);
  });
});

describe('an old installation is not started on an empty default home', () => {
  it('refuses when the code folder still holds its files, the home is the default and absent; not when DRAGSILK_HOME is set or the home exists', () => {
    const code = tmp();
    mkdirSync(join(code, '.secrets'));
    const absent = join(tmp(), 'nope');
    expect(oldLayoutProblem({ homeDir: absent, configExplicit: false, homeExplicit: false }, code)).toMatch(/move-to-data-home/);
    expect(oldLayoutProblem({ homeDir: absent, configExplicit: false, homeExplicit: true }, code)).toBeNull();
    expect(oldLayoutProblem({ homeDir: tmp(), configExplicit: false, homeExplicit: false }, code)).toBeNull();
    expect(oldLayoutProblem({ homeDir: absent, configExplicit: false, homeExplicit: false }, tmp())).toBeNull();
  });
});

describe('the database names come from the data home', () => {
  it('two homes get two containers, projects and ports; the same home gets the same', () => {
    const a = dbDefaultsOf('/tmp/home-one');
    expect(dbDefaultsOf('/tmp/home-one')).toEqual(a);
    expect(dbDefaultsOf('/tmp/home-two')).not.toEqual(a);
    expect(a.container).toMatch(/^dragsilk-db-[0-9a-f]{6}$/);
    expect(a.boltPort).toBeGreaterThanOrEqual(19000);
    expect(parseEnv({ DRAGSILK_HOME: '/tmp/home-one' }).neo4jUri).toBe(`bolt://127.0.0.1:${a.boltPort}`);
  });
});

describe('the move script compares by content and mode', () => {
  it('equal trees pass; a changed byte, a missing file and a changed mode are named; the lock is left out', () => {
    const a = tmp();
    const b = tmp();
    for (const d of [a, b]) {
      mkdirSync(join(d, '.secrets'));
      mkdirSync(join(d, 'data', '.lock'), { recursive: true });
      writeFileSync(join(d, 'dragsilk.config.json'), '{}');
      writeFileSync(join(d, '.secrets', 'k'), 'x');
      chmodSync(join(d, '.secrets', 'k'), 0o600);
    }
    writeFileSync(join(a, 'data', '.lock', 'l'), 'only in a');
    expect(compare(a, b)).toEqual([]);
    writeFileSync(join(b, 'dragsilk.config.json'), '{ }');
    chmodSync(join(b, '.secrets', 'k'), 0o644);
    mkdirSync(join(a, 'data', 'items'));
    writeFileSync(join(a, 'data', 'items', 'i'), '1');
    const p = compare(a, b).join('\n');
    expect(p).toMatch(/dragsilk\.config\.json: content differs/);
    expect(p).toMatch(/\.secrets\/k: mode 600 became 644/);
    expect(p).toMatch(/data\/items: missing in the data home/);
    expect(statSync(join(a, 'data', 'items')).isDirectory()).toBe(true);
  });
});
