// The per-worktree names and ports of the test databases (scripts/testenv.ts, item I-084).
import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import { BOLT_BASE, HTTP_BASE, SLOTS, TEST_ENV, assertPortsFree, deriveTestEnv } from '../scripts/testenv.ts';

const A = '/Users/someone/work/dragsilk-a';
const B = '/Users/someone/work/dragsilk-b';

describe('deriveTestEnv', () => {
  it('gives the same worktree the same names and ports on every call', () => {
    expect(deriveTestEnv(A, {})).toEqual(deriveTestEnv(A, {}));
  });

  it('gives two worktrees different names and ports', () => {
    const a = deriveTestEnv(A, {});
    const b = deriveTestEnv(B, {});
    expect(a.suffix).not.toBe(b.suffix);
    expect(a.unit.container).not.toBe(b.unit.container);
    expect(a.unit.bolt).not.toBe(b.unit.bolt);
    expect(a.e2e.http).not.toBe(b.e2e.http);
  });

  it('names containers dragsilk-test-<kind>-<suffix> and keeps the three databases of one worktree apart', () => {
    const e = deriveTestEnv(A, {});
    expect(e.unit.container).toBe(`dragsilk-test-s1-${e.suffix}`);
    expect(e.restore.container).toBe(`dragsilk-test-restore-${e.suffix}`);
    expect(e.e2e.container).toBe(`dragsilk-test-p1-${e.suffix}`);
    const ports = [e.unit, e.restore, e.e2e].flatMap((d) => [d.bolt, d.http]);
    expect(new Set(ports).size).toBe(6);
    for (const d of [e.unit, e.restore, e.e2e]) expect(d.container).toMatch(/^dragsilk-[a-z0-9-]+$/);
  });

  it('keeps every derived port in the documented range, away from the live database and the old fixed test ports', () => {
    for (let i = 0; i < 200; i++) {
      const e = deriveTestEnv(`/w/tree-${i}`, {});
      expect(e.slot).toBeGreaterThanOrEqual(0);
      expect(e.slot).toBeLessThan(SLOTS);
      for (const d of [e.unit, e.restore, e.e2e]) {
        expect(d.bolt).toBeGreaterThanOrEqual(BOLT_BASE);
        expect(d.bolt).toBeLessThan(BOLT_BASE + SLOTS * 3);
        expect(d.http).toBeGreaterThanOrEqual(HTTP_BASE);
        expect(d.http).toBeLessThan(HTTP_BASE + SLOTS * 3);
      }
    }
  });

  it('lets an environment variable win over each derived value', () => {
    const e = deriveTestEnv(A, {
      DRAGSILK_TEST_SUFFIX: 'mine',
      DRAGSILK_TEST_BOLT_PORT: '19001',
      DRAGSILK_TEST_HTTP_PORT: '19002',
      DRAGSILK_TEST_RESTORE_BOLT_PORT: '19003',
      DRAGSILK_TEST_RESTORE_HTTP_PORT: '19004',
      DRAGSILK_TEST_E2E_BOLT_PORT: '19005',
      DRAGSILK_TEST_E2E_HTTP_PORT: '19006',
    });
    expect(e.suffix).toBe('mine');
    expect(e.unit).toMatchObject({ container: 'dragsilk-test-s1-mine', bolt: 19001, http: 19002 });
    expect(e.restore).toMatchObject({ container: 'dragsilk-test-restore-mine', bolt: 19003, http: 19004 });
    expect(e.e2e).toMatchObject({ container: 'dragsilk-test-p1-mine', bolt: 19005, http: 19006 });
    // an override of one value leaves the others derived
    const one = deriveTestEnv(A, { DRAGSILK_TEST_BOLT_PORT: '19001' });
    expect(one.unit.bolt).toBe(19001);
    expect(one.unit.http).toBe(deriveTestEnv(A, {}).unit.http);
  });

  it('refuses a bad override with the variable named', () => {
    expect(() => deriveTestEnv(A, { DRAGSILK_TEST_BOLT_PORT: '80' })).toThrow(/DRAGSILK_TEST_BOLT_PORT must be a port from 1024 to 65535/);
    expect(() => deriveTestEnv(A, { DRAGSILK_TEST_E2E_HTTP_PORT: 'x' })).toThrow(/DRAGSILK_TEST_E2E_HTTP_PORT/);
    expect(() => deriveTestEnv(A, { DRAGSILK_TEST_SUFFIX: 'Bad Name' })).toThrow(/DRAGSILK_TEST_SUFFIX/);
  });

  it('is the environment of this very worktree, derived from its path', () => {
    expect(TEST_ENV.worktree).toBe(deriveTestEnv(TEST_ENV.worktree, {}).worktree);
  });
});

describe('assertPortsFree', () => {
  it('passes for free ports and names the override when a port is held', async () => {
    const holder = createServer();
    const held = await new Promise<number>((ok) => holder.listen(0, '127.0.0.1', () => ok((holder.address() as { port: number }).port)));
    try {
      const db = { container: 'dragsilk-test-s1-x', bolt: held, http: held === 65535 ? 65534 : held + 1, boltVar: 'DRAGSILK_TEST_BOLT_PORT', httpVar: 'DRAGSILK_TEST_HTTP_PORT' };
      await expect(assertPortsFree(db)).rejects.toThrow(new RegExp(`port ${held} on this computer is in use.*DRAGSILK_TEST_BOLT_PORT=<port>`));
    } finally {
      await new Promise<void>((ok) => holder.close(() => ok()));
    }
    const probe = createServer();
    const free = await new Promise<number>((ok) => probe.listen(0, '127.0.0.1', () => ok((probe.address() as { port: number }).port)));
    await new Promise<void>((ok) => probe.close(() => ok()));
    await expect(assertPortsFree({ container: 'dragsilk-test-s1-x', bolt: free, http: free, boltVar: 'a', httpVar: 'b' })).resolves.toBeUndefined();
  });
});
