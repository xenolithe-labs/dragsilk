// The rename to Dragsilk (W204 A + B), the parts that live in the code: the variables, the settings file, the keys, the names.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDbEnv } from '../scripts/dbenv.ts';
import { oldConfigProblem, oldNameProblem, parseEnv, repoRoot } from '../src/env.ts';
import { TRACK } from './helpers.ts';

const run = (env: Record<string, string>, ...args: string[]): { code: number; out: string; err: string } => {
  try {
    const out = execFileSync(process.execPath, [TRACK, ...args], { env: { PATH: process.env['PATH'] ?? '', ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, out, err: '' };
  } catch (e) {
    const x = e as { status: number; stdout: string; stderr: string };
    return { code: x.status, out: x.stdout, err: x.stderr };
  }
};

describe('an old TRACKER_ variable', () => {
  it('is refused in one line that names the new variable; nothing is read under the old name', () => {
    expect(oldNameProblem({ TRACKER_URL: 'http://127.0.0.1:4600' })).toBe('TRACKER_URL is no longer read: the variables were renamed. Use DRAGSILK_URL instead.');
    expect(oldNameProblem({ TRACKER_NETWORK: '0', TRACKER_BY: 'x' })).toBe('TRACKER_BY is no longer read: the variables were renamed. Use DRAGSILK_BY instead (also: TRACKER_NETWORK).');
    expect(oldNameProblem({ DRAGSILK_URL: 'http://127.0.0.1:4600', PATH: '/bin' })).toBeNull();
    expect(() => parseEnv({ TRACKER_DATA: '/x' })).toThrow(/TRACKER_DATA is no longer read: .* Use DRAGSILK_DATA instead\./);
    expect(() => parseDbEnv({ TRACKER_DB_CONTAINER: 'acme-tracker-x' })).toThrow(/Use DRAGSILK_DB_CONTAINER instead/);
    expect(parseEnv({ DRAGSILK_URL: 'http://127.0.0.1:4601' }).url).toBe('http://127.0.0.1:4601');
  });
  it('track says it in one line and exits 1', () => {
    const r = run({ TRACKER_URL: 'http://127.0.0.1:4601' }, 'list', 'work');
    expect(r.code).toBe(1);
    expect(r.err.trim().split('\n')).toHaveLength(1);
    expect(r.err).toContain('TRACKER_URL is no longer read');
    expect(r.err).toContain('Use DRAGSILK_URL instead');
  });
});

describe('the settings file', () => {
  it('dragsilk.config.json is the name; a tracker.config.json beside nothing is one clear line', () => {
    const d = mkdtempSync(join(tmpdir(), 'cfg-'));
    writeFileSync(join(d, 'tracker.config.json'), '{}');
    expect(oldConfigProblem(join(d, 'dragsilk.config.json'), false)).toContain('was renamed: move it to');
    expect(oldConfigProblem(join(d, 'dragsilk.config.json'), true)).toBeNull();
    writeFileSync(join(d, 'dragsilk.config.json'), '{}');
    expect(oldConfigProblem(join(d, 'dragsilk.config.json'), false)).toBeNull();
    expect(parseEnv({ DRAGSILK_HOME: d }).configPath).toBe(join(d, 'dragsilk.config.json'));
  });
});

describe('the names', () => {
  it('the package, the hello string, the header, the cookie and the browser keys carry the new name', () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { name: string };
    expect(pkg.name).toBe('dragsilk');
    const src = (p: string): string => readFileSync(join(repoRoot, p), 'utf8');
    expect(src('src/server/server.ts')).toContain("const HELLO = 'dragsilk'");
    expect(src('src/server/info.ts')).toContain("DRAGSILK_HEADER = 'X-Dragsilk'");
    expect(src('src/server/pairing.ts')).toContain('dragsilk_device');
    expect(src('web/src/theme.ts')).toContain("'dragsilk-theme'");
    expect(src('web/src/store.tsx')).toContain("'dragsilk-mine'");
    expect(src('web/index.html')).toContain('<title>Dragsilk</title>');
    expect(src('src/db/driver.ts')).toContain("userAgent: 'dragsilk'");
  });
});
