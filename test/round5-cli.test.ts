// Round 5: which project `dragsilk` means (--project, DRAGSILK_PROJECT, the folder, default_project) and what it does with it.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { findProjectHint, projectOfFolder, qualifyRelease } from '../src/cli/project-hint.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { cleanup, startTestServer, track, trackEnv, type TestServer } from './helpers.ts';
import { scratchRepo } from './git-fixture.ts';

let g: Graph;
let S: TestServer;
beforeAll(async () => {
  g = openGraph();
  S = await startTestServer();
});
afterAll(async () => {
  await S.close();
  await g.close();
  cleanup();
});
beforeEach(async () => {
  await reset(g.driver);
  await g.cypher(`UNWIND [['acme-app', 1], ['beta-app', 2]] AS p CREATE (:Project {id: p[0], title: p[0], status: 'active', position: p[1]})`);
  await g.cypher(
    `UNWIND [['acme-app', '0.8.0', 'release', 1], ['beta-app', '0.1.0', 'release', 2], ['beta-app', '0.8.0', 'release', 3]] AS r
     MATCH (p:Project {id: r[0]})
     CREATE (:Release:Record {id: r[0] + '@' + r[1], uid: 'release:' + r[0] + '@' + r[1], version: r[1], title: r[1], status: 'in-progress', kind: r[2], position: toFloat(r[3])})-[:OF_PROJECT]->(p)`,
  );
});

describe('the rules of the hint', () => {
  const repos = [{ name: 'a', path: '/nope', project: 'acme-app' }];
  const base = { flag: null, env: null, cwd: '/nope', repos, defaultProject: null, noGit: true };
  it('--project first, then the environment, then the settings; "all" means no project', () => {
    expect(findProjectHint({ ...base, flag: 'beta-app', env: 'acme-app', defaultProject: 'acme-app' })).toEqual({ project: 'beta-app', why: 'from --project' });
    expect(findProjectHint({ ...base, flag: 'all', env: 'beta-app' })).toBeNull();
    expect(findProjectHint({ ...base, env: 'beta-app', defaultProject: 'acme-app' })?.why).toBe('from DRAGSILK_PROJECT');
    expect(findProjectHint({ ...base, defaultProject: 'acme-app' })).toEqual({ project: 'acme-app', why: 'from default_project in the settings' });
    expect(findProjectHint(base)).toBeNull();
  });
  it('a bare version gets the project, a full id stays', () => {
    expect(qualifyRelease('0.8.0', { project: 'beta-app', why: 'x' })).toBe('beta-app@0.8.0');
    expect(qualifyRelease('acme-app@0.8.0', { project: 'beta-app', why: 'x' })).toBe('acme-app@0.8.0');
    expect(qualifyRelease('0.8.0', null)).toBe('0.8.0');
  });
  it('the folder rule: a worktree of a repository has its project; another folder has none', () => {
    const a = scratchRepo();
    const b = scratchRepo();
    a.git('worktree', 'add', '-b', 'side', `${a.dir}-wt`);
    const rs = [{ name: 'a', path: a.dir, project: 'acme-app' }, { name: 'b', path: b.dir, project: 'beta-app' }];
    expect(projectOfFolder(a.dir, rs)).toBe('acme-app');
    expect(projectOfFolder(`${a.dir}-wt`, rs)).toBe('acme-app');
    expect(projectOfFolder(b.dir, rs)).toBe('beta-app');
    expect(projectOfFolder('/', rs)).toBeNull();
    expect(findProjectHint({ ...base, cwd: `${a.dir}-wt`, repos: rs, noGit: false })).toEqual({ project: 'acme-app', why: 'from the folder' });
  });
});

describe('track with a project', () => {
  it('new item takes a bare release in the project asked for; with none and two projects having it the server refuses', async () => {
    const r = await track(S, 'new', 'item', '--title', 'In beta-app', '--release', '0.8.0', '--project', 'beta-app');
    expect({ code: r.code, out: r.out.trim() }).toEqual({ code: 0, out: 'I-001' });
    expect((await g.cypher(`MATCH (:Item {id: 'I-001'})-[:IN_RELEASE]->(r) RETURN r.id AS id`))[0]!['id']).toBe('beta-app@0.8.0');
    const viaEnv = await trackEnv(S, { DRAGSILK_PROJECT: 'acme-app' }, 'new', 'item', '--title', 'In acme', '--release', '0.8.0');
    expect(viaEnv.code).toBe(0);
    expect((await g.cypher(`MATCH (:Item {id: 'I-002'})-[:IN_RELEASE]->(r) RETURN r.id AS id`))[0]!['id']).toBe('acme-app@0.8.0');
    expect(viaEnv.err).toContain('project: acme-app (from DRAGSILK_PROJECT)');
    const none = await track(S, 'new', 'item', '--title', 'Which', '--release', '0.8.0');
    expect(none.code).not.toBe(0);
    expect(none.err).toMatch(/more than one project/);
  });
  it('list items and releases show the project asked for, or all', async () => {
    await track(S, 'new', 'item', '--title', 'In beta-app', '--release', 'beta-app@0.1.0');
    await track(S, 'new', 'item', '--title', 'In acme', '--release', 'acme-app@0.8.0');
    const st = await track(S, 'list', 'items', '--project', 'beta-app');
    expect(st.out).toContain('In beta-app');
    expect(st.out).not.toContain('In acme');
    const all = await track(S, 'list', 'items', '--project', 'all');
    expect(all.out).toContain('In beta-app');
    expect(all.out).toContain('In acme');
    const rel = await track(S, 'list', 'releases', '--project', 'beta-app');
    expect(rel.out).toContain('beta-app@0.1.0');
    expect(rel.out).not.toContain('acme-app@0.8.0');
  });
  it('show takes a bare release inside a project, refuses an ambiguous one and shows a full id', async () => {
    expect((await track(S, 'show', '0.1.0')).out).toContain('beta-app@0.1.0');
    const amb = await track(S, 'show', '0.8.0');
    expect(amb.code).not.toBe(0);
    expect(amb.err).toMatch(/in more than one project: acme-app@0.8.0, beta-app@0.8.0/);
    expect((await track(S, 'show', '0.8.0', '--project', 'beta-app')).out).toContain('beta-app@0.8.0');
    expect((await track(S, 'show', 'acme-app@0.8.0')).out).toContain('acme-app@0.8.0');
  });
  it('item --release is read in the project of the item', async () => {
    await track(S, 'new', 'item', '--title', 'Moves', '--release', 'beta-app@0.1.0');
    const r = await track(S, 'item', 'I-001', '--release', '0.8.0');
    expect(r.code).toBe(0);
    expect((await g.cypher(`MATCH (:Item {id: 'I-001'})-[:IN_RELEASE]->(r) RETURN r.id AS id`))[0]!['id']).toBe('beta-app@0.8.0');
  });
});

describe('dragsilk show prints the context (W210 a)', () => {
  it('an item, a release and an initiative print their own summary and the line of each neighbour', async () => {
    await track(S, 'new', 'item', '--title', 'Context item', '--release', 'beta-app@0.1.0', '--summary', 'The line the neighbours of this item will show.');
    await track(S, 'new', 'initiative', '--title', 'Context initiative', '--summary', 'An initiative with a line of its own.', '--item', 'I-001', '--project', 'beta-app');
    const item = (await track(S, 'show', 'I-001')).out;
    expect(item).toContain('Context\n  Summary (agent): The line the neighbours of this item will show.');
    expect(item).toMatch(/-> release beta-app@0\.1\.0 \(IN_RELEASE\): 0\.1\.0  \(title only\)/);
    expect(item).toMatch(/-> initiative P-001 \(IN_INITIATIVE\): An initiative with a line of its own\. \[agent\]/);
    const rel = (await track(S, 'show', 'beta-app@0.1.0')).out;
    expect(rel).toContain('Context');
    expect(rel).toMatch(/<- item I-001 \(IN_RELEASE\): The line the neighbours of this item will show\./);
    const ini = (await track(S, 'show', 'P-001')).out;
    expect(ini).toContain('Summary (agent): An initiative with a line of its own.');
    const json = JSON.parse((await track(S, 'show', 'I-001', '--json')).out) as { context: { summary: string } };
    expect(json.context.summary).toBe('The line the neighbours of this item will show.');
  });
});

