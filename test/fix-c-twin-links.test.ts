// A bug reaches a file while at least one of its links to that file remains: removing one of two links to a file (keyed by path
// and lines) must not take the bug off the feature rows, the domain count, the view total, the feature page or the bug's Features line.
// Needs the test database.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runQuery, sendMutation } from '../src/cli/client.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { releases } from './graph/kit.ts';
import { bugText, cleanup, startTestServer, type TestServer } from './helpers.ts';
import { scratchRepo } from './git-fixture.ts';
import { MANIFEST_PATH, manifestOf } from './registry-fixture.ts';

const BUG = 'BUG-20261201-twin-links';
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
  await reset(g.driver, 146);
  await releases(g);
});

const FEATURES = manifestOf([{ id: 'gr.walk', area: 'gr', package: 'src/gr', exercisedBy: ['src/gr/graph.ts'] }]);
const lines = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n') + '\n';

interface View {
  featureList: { openBugs: number; domains: { name: string; openBugs: number; rows: { id: string; openBugs: number; bugReach: { direct: number } }[] }[] };
  featurePage: { bugs: { id: string }[] };
  recordFeatures: { direct: { id: string; files: number }[] };
}
const read = async (): Promise<View> =>
  runQuery<View>(
    S!.url,
    `query($b: ID!, $f: ID!) {
      featureList { openBugs domains { name openBugs rows { id openBugs bugReach { direct } } } }
      featurePage(id: $f) { bugs { id } }
      recordFeatures(id: $b) { direct { id files } }
    }`,
    { b: BUG, f: 'gr.walk' },
  );

describe('two links to one file, one removed', () => {
  it('the bug still reaches the file on every reader; removing the second link takes it off every reader', async () => {
    const r = scratchRepo({ 'README.md': 'x\n' }, 'chore: root');
    r.git('checkout', '-q', '-b', 'integrate/0.8.0');
    r.commit('code', { [MANIFEST_PATH]: FEATURES, 'src/gr/graph.ts': lines(30) });
    r.commit('chore: log the bug', { [`docs/bugs/${BUG}.md`]: bugText(BUG).replace('Something.', 'Breaks in `src/gr/graph.ts:10-14` and in `src/gr/graph.ts:1-3`.') });
    S = await startTestServer({ config: { repo: r.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: r.dir }], code_reference: 'integrate/0.8.0' } });
    await S.srv.jobs.syncNow();
    const unlink = (l: string) => sendMutation(S!.url, 'unlinkBugFile', { id: BUG, path: 'src/gr/graph.ts', lines: l }, { by: 'builder' });
    const agree = (v: View, n: number): void => {
      const row = v.featureList.domains.find((d) => d.name === 'gr')!.rows[0]!;
      expect(row.bugReach.direct).toBe(n);
      expect(row.openBugs).toBe(n);
      expect(v.featureList.domains.find((d) => d.name === 'gr')!.openBugs).toBe(n);
      expect(v.featureList.openBugs).toBe(n);
      expect(v.featurePage.bugs.map((b) => b.id)).toEqual(n === 1 ? [BUG] : []);
      expect(v.recordFeatures.direct.map((d) => d.id)).toEqual(n === 1 ? ['gr.walk'] : []);
    };
    agree(await read(), 1);
    expect((await unlink('1-3')).kind).toBe('ok');
    agree(await read(), 1); // the 10-14 link remains
    expect((await unlink('10-14')).kind).toBe('ok');
    agree(await read(), 0); // no link remains
  }, 120_000);
});
