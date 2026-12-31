// The owner-only commands sit behind src/lib/private-module.ts. With DRAGSILK_PUBLIC_BUILD=1 the build behaves as if private/ were
// absent: the help does not list them, and running one says so (exit 1) without touching anything.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hasPrivate, loadPrivate, notInThisBuild } from '../src/lib/private-module.ts';

const bin = join(import.meta.dirname, '..', 'bin', 'dragsilk.ts');
const track = (pub: boolean, ...args: string[]) =>
  spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, ...(pub ? { DRAGSILK_PUBLIC_BUILD: '1' } : {}) } });

describe('the private module boundary', () => {
  it('is absent when the public-build switch is on, even where the folder exists', async () => {
    expect(hasPrivate({ DRAGSILK_PUBLIC_BUILD: '1' })).toBe(false);
    expect(await loadPrivate({ DRAGSILK_PUBLIC_BUILD: '1' })).toBeNull();
  });
  it('loads the owner module in the owner checkout, with the shape the boundary types say', async () => {
    const m = await loadPrivate({});
    if (m === null) return; // a tree cut without private/ has no owner module: nothing to check
    expect(m.round5.steps).toContain('projects');
    expect(typeof m.importSeed).toBe('function');
  });
  it('hides the owner-only commands from the public help and keeps the rest', () => {
    const pub = track(true, 'help').stdout;
    expect(pub).not.toMatch(/\bmigrate|import-seed/);
    expect(pub).toContain('restore-graph');
    expect(pub).toMatch(/^ {2}verify\n {2}snapshot$/m); // the import-seed line between them is gone, its neighbours stay (one command per line)
  });
  it('says "not in this build" for each owner-only command, exit 1', () => {
    for (const c of ['migrate', 'migrate-round3', 'migrate-round4', 'migrate-round5', 'import-seed']) {
      const r = track(true, c);
      expect(r.status, c).toBe(1);
      expect(r.stderr, c).toContain(notInThisBuild(c));
    }
  });
});
