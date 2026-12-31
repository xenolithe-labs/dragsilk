// `dragsilk` in round 3: initiatives, releases, the Roadmap's order, the feed of moves, --json, removed flags, and the
// owner-by-comment name that must not reach any owner-only mutation.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { bugFile, must, releases, syncBugs } from './graph/kit.ts';
import { cleanup, startTestServer, track, trackEnv, type Env, type TestServer } from './helpers.ts';

let g: Graph;
let S: TestServer;
const env = (): Env => S;

beforeAll(async () => {
  g = openGraph();
  S = await startTestServer({ config: { reference_checkouts: [{ name: 'integrate/0.8.0', path: '.claude/worktrees/integrate-080', release: '0.8.0' }] } });
});
afterAll(async () => {
  await S.close();
  await g.close();
  cleanup();
});
beforeEach(async () => {
  await reset(g.driver);
  await releases(g);
  for (const t of ['One', 'Two', 'Three', 'Four']) await must(g, 'addItem', { title: t, release: '0.8.0' });
});

const ok = async (...a: string[]): Promise<string> => {
  const r = await track(env(), ...a);
  expect(r.err, a.join(' ')).toBe('');
  expect(r.code, a.join(' ')).toBe(0);
  return r.out;
};
const bad = async (code: number, re: RegExp, ...a: string[]): Promise<void> => {
  const r = await track(env(), ...a);
  expect(r.code, a.join(' ')).toBe(code);
  expect(r.err).toMatch(re);
};
const exp = async (ids: string[]) => Promise.all(ids.map(async (id) => ({ id, release: String((await g.cypher(`MATCH (:Item {id: $id})-[:IN_RELEASE]->(r) RETURN r.id AS r`, { id }))[0]!['r']) })));

describe('initiatives', () => {
  it('new initiative prints P-001; initiative edits; item --initiative puts an item in and out', async () => {
    expect((await ok('new', 'initiative', '--title', 'View system', '--goal', 'One layout', '--item', 'I-001', '--item', 'I-002')).trim()).toBe('P-001');
    expect(await ok('initiative', 'P-001', '--status', 'paused', '--goal', 'Changed')).toBe('P-001: updated\n');
    expect(await ok('item', 'I-003', '--initiative', 'P-001')).toBe('I-003: in P-001\n');
    expect(await ok('item', 'I-003', '--initiative', 'none')).toBe('I-003: in no initiative\n');
    expect(await ok('item', 'I-003', '--initiative', 'none')).toBe('I-003 is in no initiative already\n');
    await bad(1, /is not an initiative id/, 'item', 'I-003', '--initiative', 'view');
    await bad(1, /already used by P-001/, 'new', 'initiative', '--title', 'view system');
    await bad(1, /unknown initiative "P-009"/, 'initiative', 'P-009', '--status', 'done');
    await bad(64, /give at least one of/, 'initiative', 'P-001');
  });

  it('list initiatives and show P-001: progress leaves dropped items out; an empty one says "No items yet"', async () => {
    await ok('new', 'initiative', '--title', 'View system', '--item', 'I-001', '--item', 'I-002');
    await ok('new', 'initiative', '--title', 'Empty');
    await ok('item', 'I-001', '--status', 'done');
    await ok('item', 'I-002', '--status', 'dropped');
    const list = await ok('list', 'initiatives');
    expect(list).toMatch(/P-001\s+active\s+1 of 1 done, 1 dropped\s+0\.8\.0:2/);
    expect(list).toMatch(/P-002\s+active\s+No items yet/);
    expect(list).toMatch(/2 items are in no initiative \(0\.8\.0:2\)/);
    const shown = await ok('show', 'P-001');
    expect(shown).toMatch(/^---\nid: P-001\ntitle: View system/);
    expect(shown).toContain('progress: 1 of 1 done, 1 dropped');
    expect(shown).toContain('### 0.8.0');
    expect(shown.trimEnd().split('\n').at(-1)).toBe('Link: #/initiative/P-001');
    const json = JSON.parse(await ok('show', 'P-001', '--json')) as { id: string; counts: { k: number }; steps: { release: string; items: { id: string }[] }[] };
    expect(json).toMatchObject({ id: 'P-001', counts: { k: 1 }, steps: [{ release: '0.8.0', items: [{ id: 'I-001' }, { id: 'I-002' }] }] });
    await bad(1, /unknown initiative P-009/, 'show', 'P-009');
  });
});

describe('lists in the Roadmap\'s order', () => {
  it('list items follows the release order with an initiative column; filters; --json', async () => {
    await ok('new', 'initiative', '--title', 'A', '--item', 'I-002', '--item', 'I-003');
    await must(g, 'releaseGroupMove', { release: '0.8.0', entry: 'P-001', before: 'I-001' });
    const out = await ok('list', 'items', '--release', '0.8.0');
    expect(out.trim().split('\n').map((l) => l.split(/\s+/).slice(0, 4).join(' '))).toEqual(['I-002 0.8.0 P-001 planned', 'I-003 0.8.0 P-001 planned', 'I-001 0.8.0 - planned', 'I-004 0.8.0 - planned']);
    expect((await ok('list', 'items', '--initiative', 'P-001')).trim().split('\n')).toHaveLength(2);
    expect((await ok('list', 'items', '--initiative', 'none')).trim().split('\n')).toHaveLength(2);
    const json = JSON.parse(await ok('list', 'items', '--json')) as { id: string; initiative: string | null }[];
    expect(json.map((i) => `${i.id}:${i.initiative}`)).toEqual(['I-002:P-001', 'I-003:P-001', 'I-001:null', 'I-004:null']);
    await bad(1, /is not an initiative id/, 'list', 'items', '--initiative', 'x');
  });

  it('list releases and show <release>: order, kind, status, counts, the checkout that carries it', async () => {
    await g.cypher(`MERGE (w:Worktree {id: 'integrate-080'}) SET w.reference = true WITH w MATCH (r:Release {id: '0.8.0'}) MERGE (w)-[:CARRIES]->(r)`);
    const out = await ok('list', 'releases');
    const rows = out.trim().split('\n').map((l) => l.split(/\s{2,}/));
    expect(rows.map((r) => r.slice(0, 4).join('|'))).toEqual(['1|0.7.1|release|in-progress', '2|0.8.0|release|in-progress', '3|backlog|shelf|planned', '4|later|shelf|planned']);
    expect(rows[1]).toContain('integrate/0.8.0');
    const json = JSON.parse(await ok('list', 'releases', '--json')) as { id: string; carriedBy: string[]; counts: { total: number } }[];
    expect(json[1]).toMatchObject({ id: '0.8.0', carriedBy: ['integrate/0.8.0'], counts: { total: 4 } });
    const shown = await ok('show', '0.8.0');
    expect(shown).toContain('kind: release');
    expect(shown).toContain('- I-001 planned One');
    expect(shown.trimEnd().split('\n').at(-1)).toBe('Link: #/release/0.8.0');
  });

  it('list work and show a work item use the release of its item', async () => {
    await ok('new', 'work', 'w1', '--title', 'W', '--item', 'I-001');
    await must(g, 'moveItems', { ids: ['I-001'], release: 'later', expect: await exp(['I-001']) });
    expect(await ok('list', 'work')).toMatch(/w1\s+later\s+brief\s+running\s+I-001\s+W/);
    expect(await ok('show', 'w1')).toMatch(/release: later\nitem: I-001/);
    expect((JSON.parse(await ok('list', 'work', '--json')) as { release: string }[])[0]!.release).toBe('later');
    expect(await ok('show', 'I-001')).toContain('release: later');
  });
});

describe('new work', () => {
  it('needs an item: --item, or --from BUG with the item that covers it; --release alone warns', async () => {
    await syncBugs(g, [bugFile('BUG-20261203-a')], 'r1', true);
    await bad(1, /work builds an item: give --item/, 'new', 'work', 'w0', '--title', 'W');
    await ok('link', 'I-002', 'BUG-20261203-a');
    expect(await ok('new', 'work', 'fix-a', '--title', 'Fix', '--from', 'BUG-20261203-a')).toBe('created work fix-a (started from BUG-20261203-a, removed from the queue)\n');
    expect((await g.cypher(`MATCH (:Work {id: 'fix-a'})-[:BUILDS]->(i) RETURN i.id AS id`))[0]!['id']).toBe('I-002');
    await syncBugs(g, [bugFile('BUG-20261203-a'), bugFile('BUG-20261203-b')], 'r2', true);
    await bad(1, /BUG-20261203-b is covered by no item. Attach it first: dragsilk link I-… BUG-20261203-b, or give --item/, 'new', 'work', 'fix-b', '--title', 'Fix', '--from', 'BUG-20261203-b');
    const r = await track(env(), 'new', 'work', 'orphan', '--title', 'O', '--release', '0.8.0');
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/warning: orphan builds no item, so its release 0.8.0 is the stored one/);
  });

  it('a release that is released takes no new work, through track too', async () => {
    await g.cypher(`MATCH (r:Release {id: '0.7.1'}) SET r.status = 'released'`);
    await bad(1, /0\.7\.1 is released and takes no new work\./, 'new', 'item', '--title', 'x', '--release', '0.7.1');
    await bad(1, /0\.7\.1 is released and takes no new work\./, 'item', 'I-001', '--release', '0.7.1');
    await bad(1, /0\.7\.1 is released and takes no new work\./, 'new', 'work', 'w', '--title', 'x', '--release', '0.7.1');
  });
});

describe('the feed', () => {
  it('prints one line per moved item and the work that follows; --json says the same; an undone change says so', async () => {
    await ok('new', 'work', 'pane-host', '--title', 'Pane host', '--item', 'I-001');
    const m = await must(g, 'moveItems', { ids: ['I-001', 'I-002'], release: 'later', expect: await exp(['I-001', 'I-002']) });
    const feed = await ok('feed');
    expect(feed).toContain('    I-001 0.8.0 → later\n      work follows: pane-host · brief · running\n    I-002 0.8.0 → later\n');
    const json = JSON.parse(await ok('feed', '--json')) as { action: string; moves: { line: string; work: string[] }[] }[];
    expect(json.find((c) => c.action === 'items.move')!.moves).toEqual([
      { item: 'I-001', line: 'I-001 0.8.0 → later', work: ['pane-host · brief · running'] },
      { item: 'I-002', line: 'I-002 0.8.0 → later', work: [] },
    ]);
    await must(g, 'undo', { ownerN: m.change!.ownerN });
    expect(await ok('feed')).toMatch(/\[UNDONE by the owner: revert what you did for it\]/);
    const ack = await ok('ack', String(m.change!.ownerN));
    expect(ack).toMatch(/was undone by the owner at \d\d:\d\d: revert what you did for it/);
  });
});

describe('what an agent cannot do', () => {
  it('answers with the way: the owner\'s moves have no verb, owner-only mutations ask the owner, removed flags name their replacement', async () => {
    await bad(64, /unknown command "move"/, 'move', 'I-001', 'later');
    await bad(1, /^dragsilk: group is gone: use --initiative P-… \(dragsilk list initiatives\)\n$/, 'item', 'I-001', '--group', 'x');
    const r = await track(env(), 'list', 'releases', '--json');
    expect(r.code).toBe(0);
  });

  it('DRAGSILK_BY="owner, by comment" cannot be used to change anything through track (owner-only or not)', async () => {
    const before = (await g.cypher(`MATCH (c:Change) RETURN count(c) AS n`))[0]!['n'];
    for (const args of [
      ['item', 'I-001', '--release', 'later'],
      ['new', 'initiative', '--title', 'x'],
      ['item', 'I-001', '--initiative', 'none'],
      ['archive', 'I-001'],
      ['ack', '--all'],
    ]) {
      const r = await trackEnv(env(), { DRAGSILK_BY: 'owner, by comment' }, ...args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.err, args.join(' ')).toMatch(/must not start with "owner"/);
    }
    expect((await g.cypher(`MATCH (c:Change) RETURN count(c) AS n`))[0]!['n']).toBe(before);
  });
});
