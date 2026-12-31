// Feature rows count open bugs and work by reach: direct (a pattern), owner package, shared. Needs the test database.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runQuery } from '../src/cli/client.ts';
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
  await reset(g.driver, 144);
  await releases(g);
});

const F = (o: Record<string, unknown>): Record<string, unknown> => ({ edition: 'community', status: 'shipped', description: 'd', ...o });
const FEATURES = manifestOf([F({ id: 'a.one', area: 'a', package: 'p', exercisedBy: ['p/**', 'q/**'] }), F({ id: 'b.two', area: 'b', package: 'p', exercisedBy: ['p/**'] }), F({ id: 'c.three', area: 'c', package: '@acme/c' })], { packages: [{ name: '@acme/c', folder: 'packages/c' }] });

describe('feature rows: shared reach is a separate number', () => {
  it('direct, owner package and shared are counted apart; a bug counts once, at its best reach', async () => {
    const r = scratchRepo({ 'README.md': 'x\n' }, 'chore: root');
    r.git('checkout', '-q', '-b', 'integrate/0.8.0');
    r.commit('registry', { [MANIFEST_PATH]: FEATURES, 'p/x.ts': 'x\n', 'q/y.ts': 'y\n', 'packages/c/package.json': JSON.stringify({ name: '@acme/c' }), 'packages/c/z.ts': 'z\n' });
    S = await startTestServer({ config: { repo: r.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: r.dir }], code_reference: 'integrate/0.8.0', shared_file_features: 1 } });
    await S.srv.jobs.syncNow();
    const bug = async (id: string, path: string): Promise<void> => {
      await g.cypher(`CREATE (:Bug:Record {id: $id, uid: 'bug:' + $id, title: $id, status: 'open', severity: 'major', effectiveSeverity: 'major', kind: 'product', area: 'app'})`, { id });
      await g.cypher(`MATCH (b:Bug {id: $id}) MERGE (f:File {id: 'acme-app:' + $path}) SET f.repo = 'acme-app', f.path = $path MERGE (b)-[:ABOUT_FILE {source: 'suspected'}]->(f)`, { id, path });
    };
    await bug('BUG-20261201-direct', 'q/y.ts');
    await bug('BUG-20261201-shared', 'p/x.ts');
    await bug('BUG-20261201-package', 'packages/c/z.ts');
    const q = `query { featureList { domains { rows { id openBugs work bugReach { direct ownerPackage shared } workReach { direct ownerPackage shared } } } } }`;
    const res = await runQuery<{ featureList: { domains: { rows: { id: string; openBugs: number; bugReach: Record<string, number>; workReach: Record<string, number> }[] }[] } }>(S.url, q);
    const row = (id: string) => res.featureList.domains.flatMap((d) => d.rows).find((x) => x.id === id)!;
    expect(row('a.one').bugReach).toEqual({ direct: 1, ownerPackage: 0, shared: 1 });
    expect(row('a.one').openBugs).toBe(1);
    expect(row('b.two').bugReach).toEqual({ direct: 0, ownerPackage: 0, shared: 1 });
    expect(row('c.three').bugReach).toEqual({ direct: 0, ownerPackage: 1, shared: 0 });
    expect(row('c.three').openBugs).toBe(0); // C3: reach through the owner package is its own number (bugReach.ownerPackage), never the row's open bugs
    expect(row('a.one').workReach).toEqual({ direct: 0, ownerPackage: 0, shared: 0 });
  }, 120_000);
});

describe('C3: a domain counts DISTINCT bugs, never the sum of its rows', () => {
  it('one bug on a file that four features of one domain match is one open bug for the domain and for the view; the owner package never adds', async () => {
    const r = scratchRepo({ 'README.md': 'x\n' }, 'chore: root');
    r.git('checkout', '-q', '-b', 'integrate/0.8.0');
    const feats = ['f1', 'f2', 'f3', 'f4'].map((n) => F({ id: `app.${n}`, area: 'app', package: 'src/app', exercisedBy: ['src/app/shared.ts', `src/app/${n}.ts`] }));
    const lone = F({ id: 'other.one', area: 'other', package: 'src/app', exercisedBy: ['lib/o.ts'] });
    const text = manifestOf([...feats, lone]);
    r.commit('registry', { [MANIFEST_PATH]: text, 'src/app/shared.ts': 's\n', 'src/app/f1.ts': '1\n', 'src/app/f2.ts': '2\n', 'src/app/f3.ts': '3\n', 'src/app/f4.ts': '4\n', 'src/app/unrelated.ts': 'u\n', 'lib/o.ts': 'o\n' });
    S = await startTestServer({ config: { repo: r.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: r.dir }], code_reference: 'integrate/0.8.0' } });
    await S.srv.jobs.syncNow();
    const bug = async (id: string, status: string, path: string): Promise<void> => {
      await g.cypher(`CREATE (:Bug:Record {id: $id, uid: 'bug:' + $id, title: $id, status: $status, severity: 'major', effectiveSeverity: 'major', kind: 'product', area: 'app'})`, { id, status });
      await g.cypher(`MATCH (b:Bug {id: $id}) MERGE (f:File {id: 'acme-app:' + $path}) SET f.repo = 'acme-app', f.path = $path MERGE (b)-[:ABOUT_FILE {source: 'suspected'}]->(f)`, { id, path });
    };
    await bug('BUG-20261201-one', 'open', 'src/app/shared.ts'); // matched by 4 features of the domain
    await bug('BUG-20261201-pkg', 'open', 'src/app/unrelated.ts'); // only the owner package reaches it
    await bug('BUG-20261201-done', 'fixed', 'src/app/f1.ts'); // fixed: not open
    const res = await runQuery<{ featureList: { openBugs: number; domains: { name: string; openBugs: number; rows: { id: string; openBugs: number; bugReach: { direct: number; ownerPackage: number } }[] }[] } }>(S.url, `query { featureList { openBugs domains { name openBugs rows { id openBugs bugReach { direct ownerPackage shared } } } } }`);
    const app = res.featureList.domains.find((d) => d.name === 'app')!;
    expect(app.rows.map((x) => x.openBugs)).toEqual([1, 1, 1, 1]); // each feature of the domain matches the shared file
    expect(app.openBugs).toBe(1); // the sum would say 4
    expect(res.featureList.domains.find((d) => d.name === 'other')!.openBugs).toBe(0); // reaches only through the owner package
    expect(res.featureList.domains.find((d) => d.name === 'other')!.rows[0]!.bugReach.ownerPackage).toBe(2);
    const open = Number((await g.cypher(`MATCH (b:Bug {status: 'open'}) RETURN count(b) AS n`))[0]!['n']);
    expect(res.featureList.openBugs).toBeLessThanOrEqual(open);
    expect(res.featureList.openBugs).toBe(1);
  }, 120_000);
});
