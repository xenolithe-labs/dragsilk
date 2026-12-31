// `pnpm project:rename` (scripts/project-rename.ts) on the throwaway database: a project with a release that holds items, work, a bug and a
// decision is renamed and renamed back (the export is the same bytes again), the dry run writes nothing, a taken id is refused, and a
// running server, a full outbox and another data home's database are refused before anything is read or written.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Driver } from 'neo4j-driver';
import { bindHome } from '../src/db/ownership.ts';
import { parseEnv, homeIdOf, realish, type Env } from '../src/env.ts';
import { exportText } from '../src/ops/export.ts';
import { loadProfiles } from '../src/profile/load.ts';
import { compileConfig } from '../src/profile/compile.ts';
import { argsProblem, rewriteWholeStrings, runRename } from '../scripts/project-rename.ts';
import { markTestDatabase, openGraph, reset, testDriver, testNeo, type Graph } from './graph/helper.ts';
import { bugFile, must, syncBugs } from './graph/kit.ts';
import { cleanup, tmp } from './helpers.ts';

let g: Graph;
let home: string;
let env: Env;
let bound: Driver;
let lines: string[] = [];
const say = (s: string): void => void lines.push(s);
let ownerN = 0;
let itemId = '';

const profile = (id: string, repoPath: string): string =>
  `${JSON.stringify({ format: 1, id, repos: [{ name: 'beta-repo', path: repoPath, reference_branch: 'main', release_branches: ['main'] }], commit: { rule_start: 'all' }, sources: {} }, null, 2)}\n`;

beforeAll(() => {
  g = openGraph();
});
afterAll(async () => {
  await bound?.close();
  await g.close();
  cleanup();
});

beforeEach(async () => {
  lines = [];
  home = tmp('rename-home-');
  const repo = tmp('rename-repo-');
  mkdirSync(join(home, 'projects', 'beta-app'), { recursive: true });
  writeFileSync(join(home, 'projects', 'beta-app', 'project.json'), profile('beta-app', repo));
  writeFileSync(join(home, 'dragsilk.config.json'), `{\n  "default_project": "beta-app",\n  "backup_dir": "${join(home, 'backup')}"\n}\n`);
  env = parseEnv({ DRAGSILK_HOME: home, DRAGSILK_NEO4J_URI: testNeo().uri });
  await bound?.close();
  bound = bindHome(testDriver(), home);
  await reset(g.driver);
  await markTestDatabase(home);
  await g.cypher(`UNWIND [['acme-app', 'Acme App', 1], ['beta-app', 'Beta App', 2]] AS p CREATE (:Project {id: p[0], title: p[1], status: 'active', position: p[2]})`);
  await g.cypher(
    `UNWIND [['acme-app', '0.8.0', 'release', 'in-progress', 1], ['acme-app', 'backlog', 'shelf', 'planned', 2], ['acme-app', 'later', 'shelf', 'planned', 3],
             ['beta-app', '0.1.0', 'release', 'in-progress', 4], ['beta-app', 'backlog', 'shelf', 'planned', 5], ['beta-app', 'later', 'shelf', 'planned', 6]] AS r
     MATCH (p:Project {id: r[0]})
     CREATE (n:Release:Record {id: r[0] + '@' + r[1], uid: 'release:' + r[0] + '@' + r[1], version: r[1], title: r[1], status: r[3], kind: r[2], position: toFloat(r[4])})-[:OF_PROJECT]->(p)`,
  );
  // a release with items, work, a bug and a decision; a move (History, an undo plan); a control item in the other project
  const it1 = await must(g, 'addItem', { title: 'The beta-app first item', release: 'beta-app@backlog' });
  itemId = it1.id!;
  const mv = await must(g, 'moveItems', { ids: [itemId], release: 'beta-app@0.1.0', expect: [{ id: itemId, release: 'beta-app@backlog' }] });
  ownerN = mv.change!.ownerN!;
  await must(g, 'addItem', { title: 'Acme item', release: 'acme-app@0.8.0' });
  await must(g, 'newWork', { id: 'beta-work', title: 'Beta work', item: itemId });
  await must(g, 'newWork', { id: 'loose-work', title: 'Work stored in the release', release: 'beta-app@0.1.0' });
  await must(g, 'ask', { title: 'Which way for beta-app?', options: [{ key: 'a', text: 'beta-app@0.1.0' }, { key: 'b', text: 'Later' }], about: ['loose-work'] });
  await syncBugs(g, [bugFile('BUG-beta-1')]);
  await g.cypher(`MATCH (b:Bug {id: 'BUG-beta-1'}) OPTIONAL MATCH (b)-[e:OF_PROJECT]->() DELETE e WITH DISTINCT b MATCH (p:Project {id: 'beta-app'}), (r:Release {id: 'beta-app@0.1.0'}) MERGE (b)-[:OF_PROJECT]->(p) MERGE (b)-[:HOLDS]->(r)`);
  // a run of the project (observation), a judgement of its cause, an extracted fact about the release
  await g.cypher(`MATCH (p:Project {id: 'beta-app'}) CREATE (:Run {id: 'run-1', project: 'beta-app', result: 'passed'})-[:OF_PROJECT]->(p)`);
  await g.cypher(`CREATE (:Judgement {id: 'J-1', kind: 'run-cause', project: 'beta-app', verdict: 'beta-app flake'})`);
  await g.cypher(`CREATE (:Extracted {id: 'X-1', statement: 'about the release', subject: 'release:beta-app@0.1.0', source: 'item:${itemId}'})`);
});

const rename = (from: string, to: string, o: { title?: string; apply?: boolean } = {}): Promise<number> =>
  runRename(env, { from, to, title: o.title ?? null, apply: o.apply === true, say, driver: bound });
const graphText = async (): Promise<string> => (await exportText(bound)).text;
const one = async (q: string, p: Record<string, unknown> = {}): Promise<unknown> => (await g.cypher(q, p))[0]?.['v'];

describe('project:rename', () => {
  it('the dry run counts what changes and writes nothing', async () => {
    const before = await graphText();
    const cfg = readFileSync(env.configPath, 'utf8');
    expect(await rename('beta-app', 'new-name')).toBe(0);
    expect(await graphText()).toBe(before);
    expect(readFileSync(env.configPath, 'utf8')).toBe(cfg);
    expect(existsSync(join(home, 'projects', 'beta-app', 'project.json'))).toBe(true);
    const text = lines.join('\n');
    expect(text).toContain('releases (3): beta-app@0.1.0 -> new-name@0.1.0, beta-app@backlog -> new-name@backlog, beta-app@later -> new-name@later');
    expect(text).toMatch(/rewritten: Project\.id 1, Release\.id 3, Release\.uid 3, .*Change\.to \d+.*Judgement\.project 1, Run\.project 1, CHANGED\.fromRelease 1, CHANGED\.toRelease 1, Change\.undo 1/);
    expect(text).toMatch(/Extracted\.subject 1/);
    expect(text).toMatch(/edges that follow their nodes \(not written\): .*CONCERNS 1.*FOR_RELEASE 2.*HOLDS 1.*IN_RELEASE 1.*OF_PROJECT \d+/);
    // an option whose text is a release id is prose: it is listed as left, never rewritten
    expect(text).toMatch(/whole values that name an old id .*Option\.text 1/);
    expect(text).toContain('dry run: nothing was written');
  });

  it('--apply renames the project, its releases and the ids in history; records stay attached; prose stays; the files follow', async () => {
    // the last change before the rename: a move whose undo plan names the old release ids
    const it3 = await must(g, 'addItem', { title: 'Moved last', release: 'beta-app@backlog' });
    const last = (await must(g, 'moveItems', { ids: [it3.id], release: 'beta-app@0.1.0', expect: [{ id: it3.id, release: 'beta-app@backlog' }] })).change!.ownerN!;
    expect(await rename('beta-app', 'new-name', { title: 'New Name', apply: true })).toBe(0);
    expect(await g.cypher(`MATCH (p:Project) RETURN p.id AS id, p.title AS t ORDER BY p.position`)).toEqual([{ id: 'acme-app', t: 'Acme App' }, { id: 'new-name', t: 'New Name' }]);
    expect((await g.cypher(`MATCH (r:Release)-[:OF_PROJECT]->(:Project {id: 'new-name'}) RETURN r.id AS id, r.uid AS uid, r.version AS v ORDER BY r.id`))).toEqual([
      { id: 'new-name@0.1.0', uid: 'release:new-name@0.1.0', v: '0.1.0' },
      { id: 'new-name@backlog', uid: 'release:new-name@backlog', v: 'backlog' },
      { id: 'new-name@later', uid: 'release:new-name@later', v: 'later' },
    ]);
    expect(await one(`MATCH (n) WHERE n.id STARTS WITH 'beta-app@' OR n.uid STARTS WITH 'release:beta-app@' RETURN count(n) AS v`)).toBe(0);
    // what hangs on the release is still there
    expect(await one(`MATCH (i:Item {id: $i})-[:IN_RELEASE]->(r) RETURN r.id AS v`, { i: itemId })).toBe('new-name@0.1.0');
    expect(await one(`MATCH (:Work {id: 'beta-work'})-[:BUILDS]->(:Item)-[:IN_RELEASE]->(r) RETURN r.id AS v`)).toBe('new-name@0.1.0');
    expect(await one(`MATCH (:Work {id: 'loose-work'})-[:FOR_RELEASE]->(r) RETURN r.id AS v`)).toBe('new-name@0.1.0');
    expect(await one(`MATCH (d:Decision)-[:CONCERNS]->(r) RETURN r.id AS v`)).toBe('new-name@0.1.0');
    expect(await one(`MATCH (d:Decision)-[:OF_PROJECT]->(p) RETURN p.id AS v`)).toBe('new-name');
    expect(await one(`MATCH (:Bug {id: 'BUG-beta-1'})-[:HOLDS]->(r) RETURN r.id AS v`)).toBe('new-name@0.1.0');
    expect(await one(`MATCH (:Bug {id: 'BUG-beta-1'})-[:OF_PROJECT]->(p) RETURN p.id AS v`)).toBe('new-name');
    // history: the moves and whole-value ids, the undo plan; the summaries (prose) keep the old name
    expect(await one(`MATCH ()-[e:CHANGED]->() WHERE e.fromRelease STARTS WITH 'beta-app@' OR e.toRelease STARTS WITH 'beta-app@' RETURN count(e) AS v`)).toBe(0);
    expect(await one(`MATCH ()-[e:CHANGED]->() WHERE e.fromRelease = 'new-name@backlog' AND e.toRelease = 'new-name@0.1.0' RETURN count(e) AS v`)).toBe(2);
    expect(await one(`MATCH (c:Change {ownerN: $n}) RETURN c.undo CONTAINS '"new-name@backlog"' AND NOT c.undo CONTAINS 'beta-app' AS v`, { n: ownerN })).toBe(true);
    expect(await one(`MATCH (c:Change) WHERE c.summary CONTAINS 'beta-app' RETURN count(c) > 0 AS v`)).toBe(true);
    expect(await one(`MATCH (c:Change) WHERE c.to IN ['beta-app', 'beta-app@0.1.0', 'beta-app@backlog'] OR c.from IN ['beta-app', 'beta-app@0.1.0', 'beta-app@backlog'] RETURN count(c) AS v`)).toBe(0);
    expect(await one(`MATCH (i:Item {id: $i}) RETURN i.title AS v`, { i: itemId })).toBe('The beta-app first item');
    expect(await one(`MATCH (o:Option {key: 'a'}) RETURN o.text AS v`)).toBe('beta-app@0.1.0');
    expect(await one(`MATCH (r:Run {id: 'run-1'})-[:OF_PROJECT]->(p) RETURN r.project + ' ' + p.id AS v`)).toBe('new-name new-name');
    expect(await one(`MATCH (j:Judgement {id: 'J-1'}) RETURN j.project + '|' + j.verdict AS v`)).toBe('new-name|beta-app flake');
    expect(await one(`MATCH (x:Extracted {id: 'X-1'}) RETURN x.subject AS v`)).toBe('release:new-name@0.1.0');
    // the files: the profile folder and its id, the settings' default_project; the repository now answers for the new project
    expect(existsSync(join(home, 'projects', 'beta-app'))).toBe(false);
    expect(JSON.parse(readFileSync(join(home, 'projects', 'new-name', 'project.json'), 'utf8')).id).toBe('new-name');
    expect(JSON.parse(readFileSync(env.configPath, 'utf8')).default_project).toBe('new-name');
    const profiles = loadProfiles(join(home, 'projects')).profiles;
    expect((compileConfig({} as never, profiles).repos ?? []).map((r) => `${r.name}:${r.project}`)).toEqual(['beta-repo:new-name']);
    // an undo made before the rename still works after it
    await must(g, 'undo', { ownerN: last });
    expect(await one(`MATCH (i:Item {id: $i})-[:IN_RELEASE]->(r) RETURN r.id AS v`, { i: it3.id })).toBe('new-name@backlog');
    // a second --apply has nothing left to do
    lines = [];
    expect(await rename('beta-app', 'new-name', { apply: true })).toBe(0);
    expect(lines.join('\n')).toContain('graph: already renamed');
  });

  it('a run that stopped after the graph finishes the files on the next --apply', async () => {
    const prof = readFileSync(join(home, 'projects', 'beta-app', 'project.json'), 'utf8');
    const cfg = readFileSync(env.configPath, 'utf8');
    expect(await rename('beta-app', 'new-name', { apply: true })).toBe(0);
    // put the files back as if the run had stopped after the transaction
    renameSync(join(home, 'projects', 'new-name'), join(home, 'projects', 'beta-app'));
    writeFileSync(join(home, 'projects', 'beta-app', 'project.json'), prof);
    writeFileSync(env.configPath, cfg);
    lines = [];
    expect(await rename('beta-app', 'new-name', { apply: true })).toBe(0);
    expect(lines.join('\n')).toContain('graph: already renamed');
    expect(JSON.parse(readFileSync(join(home, 'projects', 'new-name', 'project.json'), 'utf8')).id).toBe('new-name');
    expect(JSON.parse(readFileSync(env.configPath, 'utf8')).default_project).toBe('new-name');
  });

  it('the rename back gives the same export, profile and settings, byte for byte', async () => {
    const before = await graphText();
    const cfg = readFileSync(env.configPath, 'utf8');
    const prof = readFileSync(join(home, 'projects', 'beta-app', 'project.json'), 'utf8');
    expect(await rename('beta-app', 'new-name', { title: 'New Name', apply: true })).toBe(0);
    const mid = await graphText();
    expect(mid).not.toBe(before);
    expect(mid).not.toMatch(/"(id|uid|fromRelease|toRelease)":"(release:)?beta-app@/);
    expect(await rename('new-name', 'beta-app', { title: 'Beta App', apply: true })).toBe(0);
    expect(await graphText()).toBe(before);
    expect(readFileSync(env.configPath, 'utf8')).toBe(cfg);
    expect(readFileSync(join(home, 'projects', 'beta-app', 'project.json'), 'utf8')).toBe(prof);
  });

  it('refuses a target id that is taken, and a value the rename back would turn too; nothing changes', async () => {
    const before = await graphText();
    expect(await rename('beta-app', 'acme-app', { apply: true })).toBe(1);
    expect(lines.join('\n')).toContain('both projects exist: beta-app and acme-app');
    lines = [];
    await g.cypher(`CREATE (:Release:Record {id: 'new-name@0.1.0', uid: 'release:new-name@0.1.0', version: '0.1.0', title: 'x', status: 'planned', kind: 'release', position: 9.0})`);
    expect(await rename('beta-app', 'new-name', { apply: true })).toBe(1);
    expect(lines.join('\n')).toContain('refused: the id new-name@0.1.0 is taken (a Release has it)');
    await g.cypher(`MATCH (r:Release {id: 'new-name@0.1.0'}) DELETE r`);
    lines = [];
    await g.cypher(`CREATE (:Change {id: 'C-x', n: 999, to: 'new-name'})`);
    expect(await rename('beta-app', 'new-name', { apply: true })).toBe(1);
    expect(lines.join('\n')).toMatch(/1 Change\.to value already names new-name .*rename back would turn it too/);
    await g.cypher(`MATCH (c:Change {id: 'C-x'}) DELETE c`);
    lines = [];
    mkdirSync(join(home, 'projects', 'new-name'));
    expect(await rename('beta-app', 'new-name', { apply: true })).toBe(1);
    expect(lines.join('\n')).toContain('both profile folders exist');
    expect(lines.join('\n')).toContain('nothing was changed');
    expect(await graphText()).toBe(before);
    expect(argsProblem({ from: 'beta-app', to: 'Bad Name', title: null })).toMatch(/not a project id/);
    expect(argsProblem({ from: 'beta-app', to: 'sample', title: null })).toMatch(/sample project/);
  });

  it('refuses while the server of the data home answers, while the outbox holds calls, and on another data home\'s database', async () => {
    const before = await graphText();
    const server: Server = createServer(() => undefined);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as { port: number }).port;
    writeFileSync(join(home, '.server-port'), JSON.stringify({ port, home_id: homeIdOf(home), path: realish(home) }));
    try {
      expect(await rename('beta-app', 'new-name', { apply: true })).toBe(1);
      expect(lines.join('\n')).toContain(`something answers on 127.0.0.1:${port}`);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
    lines = [];
    mkdirSync(join(home, 'outbox'), { recursive: true });
    writeFileSync(join(home, 'outbox', 'calls.jsonl'), `${JSON.stringify({ v: 1, at: '2026-12-31T00:00:00Z', command: 'note', mutation: 'mutation { x }', variables: {}, by: null, clientKey: 'k1' })}\n`);
    expect(await rename('beta-app', 'new-name', { apply: true })).toBe(1);
    expect(lines.join('\n')).toContain('the outbox holds 1 saved call');
    writeFileSync(join(home, 'outbox', 'calls.jsonl'), '');
    // the database is marked for another data home: the bound driver refuses the first transaction
    const other = tmp('rename-other-');
    await markTestDatabase(other);
    await expect(rename('beta-app', 'new-name', { apply: true })).rejects.toThrow(/belongs to the data home/);
    await markTestDatabase(home);
    expect(await graphText()).toBe(before);
  });

  it('rewrites whole strings of an undo plan only', () => {
    const map = new Map([['beta-app@0.1.0', 'new-name@0.1.0'], ['release:beta-app@0.1.0', 'release:new-name@0.1.0']]);
    const out = rewriteWholeStrings(JSON.stringify({ items: [{ release: 'beta-app@0.1.0' }], links: ['release:beta-app@0.1.0'], note: 'moved to beta-app@0.1.0' }), map);
    expect(JSON.parse(out!)).toEqual({ items: [{ release: 'new-name@0.1.0' }], links: ['release:new-name@0.1.0'], note: 'moved to beta-app@0.1.0' });
    expect(rewriteWholeStrings('{"a":"x"}', map)).toBeNull();
    expect(rewriteWholeStrings('not json', map)).toBeNull();
  });
});
