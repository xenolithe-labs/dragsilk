// SEC2 fix round, L3 (a README cannot supersede itself or form a two-step cycle) and L4 (no record squats a topic folder).
// Needs the test database.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sendMutation } from '../src/cli/client.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { releases } from './graph/kit.ts';
import { cleanup, startTestServer, type TestServer } from './helpers.ts';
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
  await reset(g.driver, 143);
  await releases(g);
});

const FEATURES = manifestOf([{ id: 'a.one', area: 'a', package: 'p', edition: 'community', status: 'shipped', description: 'd' }]);
const readme = (title: string, sup: string): string => `---\nsuperseded_by: ${sup}\n---\n# ${title}\n\nText.\n`;

describe('L3 and L4', () => {
  it('a README that names itself or two that name each other stay current; a plain replacement still works; a location under docs/research is refused', async () => {
    const r = scratchRepo({ 'README.md': 'x\n' }, 'chore: root');
    r.git('checkout', '-q', '-b', 'integrate/0.8.0');
    r.commit('docs', {
      [MANIFEST_PATH]: FEATURES,
      'docs/research/self/README.md': readme('Self', 'docs/research/self'),
      'docs/research/ping/README.md': readme('Ping', 'docs/research/pong'),
      'docs/research/pong/README.md': readme('Pong', 'docs/research/ping'),
      'docs/research/old/README.md': readme('Old', 'docs/research/new'),
      'docs/research/new/README.md': '# New\n\nText.\n',
    });
    S = await startTestServer({ config: { repo: r.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: r.dir }], code_reference: 'integrate/0.8.0' } });
    await S.srv.jobs.syncNow();
    const st = Object.fromEntries((await g.cypher(`MATCH (r:Research) RETURN r.title AS t, r.state AS s`)).map((x) => [x['t'], x['s']]));
    expect(st).toMatchObject({ Self: 'current', Ping: 'current', Pong: 'current', Old: 'superseded', New: 'current' });
    const res = await sendMutation(S.url, 'addResearch', { title: 'Squat', location: 'docs/research/future-topic' }, { by: 'builder' });
    expect(res.kind).not.toBe('ok');
    expect(JSON.stringify(res)).toMatch(/import creates/);
  }, 120_000);
});
