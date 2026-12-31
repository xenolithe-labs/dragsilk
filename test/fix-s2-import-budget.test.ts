// SEC2 fix round: the import runs on the server's sync timer, so a bad registry at the tip must be one doctor line, never a
// throw or a crash loop. Needs the test database.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { importIfChanged } from '../src/registry/import.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { releases } from './graph/kit.ts';
import { cleanup, startTestServer, track, type TestServer } from './helpers.ts';
import { scratchRepo } from './git-fixture.ts';
import { MANIFEST_PATH, manifestOf } from './registry-fixture.ts';

let g: Graph;
let S: TestServer | null = null;
beforeAll(() => {
  g = openGraph();
});
afterAll(async () => {
  await g.close();
  cleanup();
});
afterEach(async () => {
  await S?.close();
  S = null;
});
beforeEach(async () => {
  await reset(g.driver, 141);
  await releases(g);
});

describe('the import has a time budget and never throws', () => {
  it('a budget already spent gives one answer line and one doctor line, and the next import with time works', async () => {
    const r = scratchRepo({ 'README.md': 'x\n' }, 'chore: root');
    r.git('checkout', '-q', '-b', 'integrate/0.8.0');
    r.commit('chore: registry', { [MANIFEST_PATH]: manifestOf([{ id: 'a.one', area: 'a', package: 'p', edition: 'community', status: 'shipped', description: 'd', exercisedBy: ['x/**'] }]), 'x/y.ts': 'y\n' });
    S = await startTestServer({ config: { repo: r.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: r.dir }], code_reference: 'integrate/0.8.0' } });
    const line = await importIfChanged(S.srv.app, -1);
    expect(line).toMatch(/^registry import failed: .*time budget/);
    const d = await track(S, 'doctor');
    expect(d.out).toMatch(/registry import failed/);
    expect(await importIfChanged(S.srv.app)).toMatch(/^registry import from /);
  }, 120_000);
});
