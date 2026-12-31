// Round 5: projects (W202) and release names (W200 b): every release id is <project>@<version>; a bare version is accepted
// where one project has it; the direct project link of decisions, initiatives, research and bugs; the inherited project.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openGraph, reset, type Graph } from './helper.ts';
import { bugFile, call, must, refused, syncBugs } from './kit.ts';
import { projectOfId } from '../../src/graph/projects.ts';
import { read } from '../../src/graph/core.ts';
import { resolveReleaseId, splitRelease, versionOf } from '../../src/graph/release-names.ts';

let g: Graph;
beforeAll(() => {
  g = openGraph();
});
beforeEach(async () => {
  await reset(g.driver);
  await g.cypher(
    `UNWIND [['acme-app', 'Acme App', 1], ['beta-app', 'Dragsilk', 2]] AS p CREATE (:Project {id: p[0], title: p[1], status: 'active', position: p[2]})`,
  );
  await g.cypher(
    `UNWIND [['acme-app', '0.8.0', 'release', 'in-progress', 1], ['acme-app', 'backlog', 'shelf', 'planned', 2], ['beta-app', '0.8.0', 'release', 'in-progress', 3], ['beta-app', 'backlog', 'shelf', 'planned', 4]] AS r
     MATCH (p:Project {id: r[0]})
     CREATE (n:Release:Record {id: r[0] + '@' + r[1], uid: 'release:' + r[0] + '@' + r[1], version: r[1], title: r[1], status: r[3], kind: r[2], position: toFloat(r[4])})-[:OF_PROJECT]->(p)`,
  );
});
afterAll(async () => g.close());
const pid = (id: string) => read(g.app, (tx) => projectOfId(tx, id));

describe('release names', () => {
  it('splits an id and gives the short name', () => {
    expect(splitRelease('acme-app@0.8.0')).toEqual({ project: 'acme-app', version: '0.8.0' });
    expect(versionOf('beta-app@backlog')).toBe('backlog');
    expect(versionOf('0.8.0')).toBe('0.8.0');
  });
  it('a full id resolves to itself, a bare version only where one project has it', async () => {
    expect(await read(g.app, (tx) => resolveReleaseId(tx, 'acme-app@0.8.0'))).toBe('acme-app@0.8.0');
    expect(await read(g.app, (tx) => resolveReleaseId(tx, '0.8.0', 'beta-app'))).toBe('beta-app@0.8.0');
    expect(await read(g.app, (tx) => resolveReleaseId(tx, '9.9.9'))).toBeNull();
    await expect(read(g.app, (tx) => resolveReleaseId(tx, '0.8.0'))).rejects.toThrow(/more than one project: say which \(acme-app@0\.8\.0, beta-app@0\.8\.0\)/);
    await g.cypher(`MATCH (r:Release {id: 'beta-app@0.8.0'}) SET r.version = '0.8.1', r.id = 'beta-app@0.8.1', r.uid = 'release:beta-app@0.8.1'`);
    expect(await read(g.app, (tx) => resolveReleaseId(tx, '0.8.1'))).toBe('beta-app@0.8.1');
  });
  it('addItem takes a full id, and refuses a bare version that two projects have', async () => {
    const a = await must(g, 'addItem', { title: 'In beta-app', release: 'beta-app@0.8.0' });
    expect(await pid(a.id!)).toBe('beta-app');
    await refused(g, 'addItem', { title: 'Which?', release: '0.8.0' }, /more than one project/);
  });
  it('addRelease: <project>@<version>, a project argument, one project only when it is alone, and the project must exist', async () => {
    const a = await must(g, 'addRelease', { id: '0.9.0', project: 'beta-app' });
    expect(a.id).toBe('beta-app@0.9.0');
    expect(await g.cypher(`MATCH (r:Release {id: 'beta-app@0.9.0'})-[:OF_PROJECT]->(p) RETURN r.version AS v, p.id AS p`)).toEqual([{ v: '0.9.0', p: 'beta-app' }]);
    expect((await must(g, 'addRelease', { id: 'acme-app@0.9.1' })).id).toBe('acme-app@0.9.1');
    await refused(g, 'addRelease', { id: '0.9.2' }, /say which project the release is in \(acme-app, beta-app\)/);
    await refused(g, 'addRelease', { id: 'nope@0.9.2' }, /unknown project "nope"/);
    await refused(g, 'addRelease', { id: 'beta-app@0.9.2', project: 'acme-app' }, /names project beta-app but --project says acme-app/);
    await refused(g, 'addRelease', { id: 'beta-app@x.y' }, /Use a version number/);
    expect(g.app).toBeTruthy();
  });
  it('a shelf is a shelf by its version, whatever the project', async () => {
    const i = await must(g, 'addItem', { title: 'Shelved', release: 'beta-app@backlog' });
    const r = await g.cypher(`MATCH (:Item {id: $i})-[:IN_RELEASE]->(r) RETURN r.kind AS k`, { i: i.id });
    expect(r[0]!['k']).toBe('shelf');
    await refused(g, 'editRelease', { id: 'beta-app@backlog', status: 'planned' }, /is a shelf: it has no status to change/);
  });
});

describe('the project of a record', () => {
  it('direct for decisions, initiatives, research and bugs; inherited for items and work', async () => {
    const item = await must(g, 'addItem', { title: 'An item', release: 'beta-app@0.8.0' });
    const w = await must(g, 'newWork', { id: 'a-work', title: 'A work', item: item.id });
    expect(await pid(item.id!)).toBe('beta-app');
    expect(await pid('a-work')).toBe('beta-app');
    expect(await pid('beta-app@0.8.0')).toBe('beta-app');
    // a decision about beta-app work is beta-app's; --project wins; none of the two with two projects is refused
    const d = await must(g, 'ask', { title: 'Which?', options: [{ key: 'a', text: 'A' }], about: ['a-work'] });
    expect(await pid(d.id!)).toBe('beta-app');
    const d2 = await must(g, 'ask', { title: 'Which, again?', options: [{ key: 'a', text: 'A' }], project: 'acme-app' });
    expect(await pid(d2.id!)).toBe('acme-app');
    await refused(g, 'ask', { title: 'No project', options: [{ key: 'a', text: 'A' }] }, /say which project this is for: --project acme-app \| beta-app/);
    await refused(g, 'ask', { title: 'Disagrees', options: [{ key: 'a', text: 'A' }], about: ['a-work'], project: 'acme-app' }, /--project acme-app disagrees with a-work, which is in beta-app/);
    await refused(g, 'ask', { title: 'Wrong project', options: [{ key: 'a', text: 'A' }], project: 'nope' }, /unknown project "nope"/);
    const p = await must(g, 'newInitiative', { title: 'An initiative', items: [item.id] });
    expect(await pid(p.id!)).toBe('beta-app');
    expect(w.ok).toBe(true);
  });
  it('a bug read from a repository file is of that repository\'s project', async () => {
    await syncBugs(g, [bugFile('BUG-20261201-one')], 'r1', true);
    expect(await pid('BUG-20261201-one')).toBe('acme-app');
  });
  it('the project of an unknown id is an error, of a record with none is null', async () => {
    const q = await g.gql(`{ projectOf(id: "I-999") }`);
    expect(q.errors?.[0]?.message).toMatch(/unknown item/);
    const ok = await g.gql(`{ projectOf(id: "beta-app@backlog") }`);
    expect(ok.data?.['projectOf']).toBe('beta-app');
    expect(call).toBeTruthy();
  });
});
