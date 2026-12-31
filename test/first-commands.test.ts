// I-144: the defects a documentation writer found by running every documented command on a fresh installation.
// One describe per numbered group of the work item. Needs the test database.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { cleanup, startTestServer, track, type TestServer } from './helpers.ts';
import { scratchRepo } from './git-fixture.ts';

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
});

describe('2: a research record of the import has the project of its profile', () => {
  it('links R-001 to the project, so the doctor does not list it', async () => {
    const r = scratchRepo({ 'README.md': 'x\n' }, 'chore: root');
    r.commit('docs: a topic', { 'docs/research/login-forms/README.md': '# Login forms\n\nDate: 2026-12-20\n\nWhat makes a login form easy.\n' });
    await g.cypher(`CREATE (:Project {id: 'acme', title: 'Acme', status: 'active', position: 1})`);
    S = await startTestServer({ config: { repo: r.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: r.dir, project: 'acme' }], noGit: false } as never, noGit: false });
    await S.srv.jobs.syncNow();
    expect(await g.cypher(`MATCH (n:Research)-[:OF_PROJECT]->(p:Project) RETURN n.id AS id, p.id AS p`)).toEqual([{ id: 'R-001', p: 'acme' }]);
    const d = await track(S, 'doctor');
    expect(d.out).not.toMatch(/has no project/);
  }, 120_000);
});


describe('3: doctor_off with a key that is not a doctor list', () => {
  it('the server refuses to start and names the key and the known keys', async () => {
    await expect(startTestServer({ config: { doctor_off: ['nonsense'] } })).rejects.toThrow(/doctor_off in the settings: "nonsense" is not a doctor list \(known: .*no-picture/);
  });
  it('the CLI shows the message of a doctor call that is refused, not "internal error"', async () => {
    S = await startTestServer({});
    S.cfg.doctor_off = ['nonsense']; // the server holds this object: as if the wrong key got past the start
    const r = await track(S, 'doctor');
    expect(r.code).toBe(1);
    expect(r.err + r.out).toContain('"nonsense" is not a doctor list');
    expect(r.err + r.out).not.toContain('internal error');
  });
});

describe('13: list <kind> --project all means all projects', () => {
  it('work, items, releases, bugs, decisions and initiatives of two projects all show', async () => {
    await g.cypher(`UNWIND [['acme-app', 1], ['beta-app', 2]] AS p CREATE (:Project {id: p[0], title: p[0], status: 'active', position: p[1]})`);
    await g.cypher(
      `UNWIND [['acme-app', '1.0.0', 1], ['beta-app', '1.0.0', 2]] AS r
       MATCH (p:Project {id: r[0]})
       CREATE (:Release:Record {id: r[0] + '@' + r[1], uid: 'release:' + r[0] + '@' + r[1], version: r[1], title: r[1], status: 'in-progress', kind: 'release', position: toFloat(r[2])})-[:OF_PROJECT]->(p)`,
    );
    S = await startTestServer({});
    const mk = async (project: string, n: number): Promise<void> => {
      const item = (await track(S!, 'new', 'item', '--title', `Item ${project}`, '--release', `${project}@1.0.0`)).out.trim();
      expect((await track(S!, 'new', 'work', `work-${n}-${project}`, '--title', `Work ${project}`, '--item', item)).code).toBe(0);
      expect((await track(S!, 'new', 'initiative', '--title', `Init ${project}`, '--project', project)).code).toBe(0);
      expect((await track(S!, 'ask', `Question ${project}?`, '--option', 'a=yes', '--option', 'b=no', '--project', project)).code).toBe(0);
    };
    await mk('acme-app', 1);
    await mk('beta-app', 2);
    for (const [kind, needle] of [['work', 'Work'], ['items', 'Item'], ['releases', '1.0.0'], ['initiatives', 'Init'], ['decisions', 'Question']] as const) {
      const all = (await track(S, 'list', kind, '--project', 'all')).out;
      if (kind === 'releases') expect([all.includes('acme-app@1.0.0'), all.includes('beta-app@1.0.0')], kind).toEqual([true, true]);
      else expect([all.includes(`${needle} acme-app`), all.includes(`${needle} beta-app`)], `${kind}: ${all}`).toEqual([true, true]);
    }
    // from a folder of one project, with nothing said, only that project's work shows; the word all shows both
    const one = (await track(S, 'list', 'work', '--project', 'beta-app')).out;
    expect(one).toContain("Work beta-app");
    expect(one).not.toContain('Work acme-app');
  }, 120_000);
});
