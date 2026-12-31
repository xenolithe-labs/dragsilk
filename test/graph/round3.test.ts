// Round 3 at the graph: initiatives and their groups, bulk moves, releases you can change, closing, and the rules of
// BUILD-SPEC section 2 (every rule has a test that fails without it).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openGraph, reset, type Graph } from './helper.ts';
import { call, changes, checkouts, must, refused, releases, syncBugs, bugFile } from './kit.ts';

let g: Graph;
beforeAll(() => {
  g = openGraph();
});
beforeEach(async () => {
  await reset(g.driver);
  await releases(g);
});
afterAll(async () => g.close());

const AGENT = 'builder-1';
const asAgent = (name: string, args: Record<string, unknown>) => call(g, name, args, AGENT, undefined, false);
const ASK = /ask the owner: dragsilk ask …$/;

/** The release's entries in order: P-… for a group, I-… for a loose item. */
const entries = async (rel: string): Promise<string[]> =>
  (
    await g.cypher(
      `MATCH (i:Item)-[r:IN_RELEASE]->(:Release {id: $r}) WHERE NOT (i)-[:IN_INITIATIVE]->() RETURN i.id AS id, r.position AS pos
       UNION ALL MATCH (p:Initiative)-[x:GROUP_IN]->(:Release {id: $r}) RETURN p.id AS id, x.position AS pos`,
      { r: rel },
    )
  )
    .sort((a, b) => Number(a['pos']) - Number(b['pos']))
    .map((r) => String(r['id']));
const steps = async (p: string): Promise<string[]> => (await g.cypher(`MATCH (i:Item)-[r:IN_INITIATIVE]->(:Initiative {id: $p}) RETURN i.id AS id ORDER BY r.position`, { p })).map((r) => String(r['id']));
const relOf = async (i: string): Promise<string> => String((await g.cypher(`MATCH (:Item {id: $i})-[:IN_RELEASE]->(r) RETURN r.id AS r`, { i }))[0]!['r']);
const items = async (n: number, release = '0.8.0'): Promise<void> => {
  for (let k = 1; k <= n; k++) await must(g, 'addItem', { title: `Item ${k}`, release });
};
const setStatus = (id: string, status: string) => g.cypher(`MATCH (r:Release {id: $id}) SET r.status = $s`, { id, s: status });
const expectOf = async (ids: string[]): Promise<{ id: string; release: string }[]> => Promise.all(ids.map(async (id) => ({ id, release: await relOf(id) })));
const edge = async (changeId: string, item: string) =>
  (await g.cypher(`MATCH (:Change {id: $c})-[r:CHANGED]->(:Item {id: $i}) RETURN r.fromRelease AS fromRelease, r.toRelease AS toRelease, r.fromPosition AS fromPosition, r.toPosition AS toPosition, r.fromInitiative AS fromInitiative, r.toInitiative AS toInitiative`, { c: changeId, i: item }))[0]!;

describe('initiatives and their groups', () => {
  it('creates P-001 with items at the end of its steps; one group per release, at the end of that release', async () => {
    await items(3);
    await items(1, 'backlog');
    const d = await must(g, 'newInitiative', { title: 'View system', goal: 'One layout', items: ['I-001', 'I-003', 'I-004'] });
    expect(d.id).toBe('P-001');
    expect(await steps('P-001')).toEqual(['I-001', 'I-003', 'I-004']);
    expect(await entries('0.8.0')).toEqual(['I-002', 'P-001']);
    expect(await entries('backlog')).toEqual(['P-001']);
    const p = (await g.cypher(`MATCH (p:Initiative:Record {id: 'P-001'}) RETURN p.uid AS uid, p.status AS status, p.goal AS goal, p.position AS pos, p.created IS NOT NULL AS created`))[0]!;
    expect(p).toEqual({ uid: 'initiative:P-001', status: 'active', goal: 'One layout', pos: 1, created: true });
    expect(d.change!.summary).toBe('owner created initiative P-001 "View system" with 3 items');
    expect(await must(g, 'newInitiative', { title: 'Second' }).then((x) => x.id)).toBe('P-002');
  });

  it('titles are unique, case-insensitively, also when editing; agents may create and edit', async () => {
    await must(g, 'newInitiative', { title: 'View system' });
    await refused(g, 'newInitiative', { title: 'view SYSTEM' }, 'initiative title "view SYSTEM" is already used by P-001');
    const a = await asAgent('newInitiative', { title: 'Agent tools', goal: 'g' });
    expect(a.errors).toEqual([]);
    await refused(g, 'editInitiative', { id: 'P-002', title: 'VIEW system' }, /already used by P-001/);
    const e = await asAgent('editInitiative', { id: 'P-002', status: 'paused', goal: 'new goal' });
    expect(e.errors).toEqual([]);
    expect((await g.cypher(`MATCH (p:Initiative {id: 'P-002'}) RETURN p.status AS s, p.goal AS g`))[0]).toEqual({ s: 'paused', g: 'new goal' });
    await refused(g, 'editInitiative', { id: 'P-002', status: 'finished' }, /Value "finished" does not exist in "InitiativeStatus" enum/);
    await refused(g, 'editInitiative', { id: 'P-002', status: 'paused' }, 'nothing to change');
    await refused(g, 'editInitiative', { id: 'P-009', status: 'done' }, /unknown initiative "P-009"/);
  });

  it('an item is in at most one initiative: joining another leaves the first, and its group goes when the last item leaves', async () => {
    await items(2);
    await items(1, 'later');
    await must(g, 'newInitiative', { title: 'A', items: ['I-001', 'I-003'] });
    await must(g, 'newInitiative', { title: 'B', items: ['I-002'] });
    expect(await entries('later')).toEqual(['P-001']);
    await must(g, 'setItemInitiative', { id: 'I-003', initiative: 'P-002' });
    expect(await steps('P-001')).toEqual(['I-001']);
    expect(await steps('P-002')).toEqual(['I-002', 'I-003']);
    expect(await entries('later')).toEqual(['P-002']);
    await must(g, 'setItemInitiative', { id: 'I-003', initiative: null });
    expect(await entries('later')).toEqual(['I-003']);
    expect(await entries('0.8.0')).toEqual(['P-001', 'P-002']);
    expect((await g.cypher(`MATCH (:Item {id: 'I-003'})-[r:IN_INITIATIVE]->() RETURN count(r) AS n`))[0]!['n']).toBe(0);
  });

  it('the item joins before a given step; a repeat is a no-op; an agent may not reorder steps', async () => {
    await items(3);
    await must(g, 'newInitiative', { title: 'A', items: ['I-001', 'I-002'] });
    await must(g, 'setItemInitiative', { id: 'I-003', initiative: 'P-001', before: 'I-001' });
    expect(await steps('P-001')).toEqual(['I-003', 'I-001', 'I-002']);
    const again = await must(g, 'setItemInitiative', { id: 'I-003', initiative: 'P-001' });
    expect(again.change).toBeNull();
    expect((await asAgent('setItemInitiative', { id: 'I-003', initiative: 'P-001', before: 'I-002' })).errors[0]!.message).toMatch(ASK);
    await refused(g, 'setItemInitiative', { id: 'I-003', initiative: 'P-001', before: 'I-009' }, /is not a step of P-001/);
  });

  it('refuses the old group argument and says what to use', async () => {
    await refused(g, 'addItem', { title: 'x', release: '0.8.0', group: 'View system' }, 'group is gone: use --initiative P-… (dragsilk list initiatives)');
    await items(1);
    await refused(g, 'editItem', { id: 'I-001', group: 'G' }, 'group is gone: use --initiative P-… (dragsilk list initiatives)');
  });

  it('the Change of a placement keeps each item\'s from and to on its CHANGED edge', async () => {
    await items(2);
    const d = await must(g, 'newInitiative', { title: 'A', items: ['I-001', 'I-002'] });
    expect(await edge(d.change!.id, 'I-001')).toMatchObject({ fromRelease: '0.8.0', toRelease: '0.8.0', fromInitiative: null, toInitiative: 'P-001' });
  });
});

describe('the order of a release: groups and loose items in one number space', () => {
  async function seed(): Promise<void> {
    await items(5); // I-001..I-005 in 0.8.0
    await must(g, 'newInitiative', { title: 'A', items: ['I-002', 'I-003'] });
  }

  it('is groups and loose items by position; inside a group the steps decide', async () => {
    await seed();
    expect(await entries('0.8.0')).toEqual(['I-001', 'I-004', 'I-005', 'P-001']);
    await must(g, 'releaseGroupMove', { release: '0.8.0', entry: 'P-001', before: 'I-004' });
    expect(await entries('0.8.0')).toEqual(['I-001', 'P-001', 'I-004', 'I-005']);
    await must(g, 'initiativeStepMove', { id: 'I-003', before: 'I-002' });
    expect(await steps('P-001')).toEqual(['I-003', 'I-002']);
    const r = await g.gql(`{ roadmapBoard { release { id } entries { kind id items { id step } } } }`);
    expect(r.errors).toBeUndefined();
    const rm = (r.data as { roadmapBoard: { release: { id: string }; entries: { kind: string; id: string; items: { id: string }[] }[] }[] }).roadmapBoard.find((x) => x.release.id === '0.8.0')!;
    expect(rm.entries.map((e) => `${e.kind}:${e.id}`)).toEqual(['item:I-001', 'group:P-001', 'item:I-004', 'item:I-005']);
    expect(rm.entries[1]!.items.map((i) => i.id)).toEqual(['I-003', 'I-002']);
  });

  it('a move across releases appends the item\'s group to the end of the target; the other items stay', async () => {
    await seed();
    await must(g, 'moveItems', { ids: ['I-002'], release: 'later', expect: await expectOf(['I-002']) });
    expect(await entries('0.8.0')).toEqual(['I-001', 'I-004', 'I-005', 'P-001']);
    expect(await entries('later')).toEqual(['P-001']);
    await must(g, 'moveItems', { ids: ['I-003'], release: 'later', expect: await expectOf(['I-003']) });
    expect(await entries('0.8.0')).toEqual(['I-001', 'I-004', 'I-005']);
    expect(await steps('P-001')).toEqual(['I-002', 'I-003']);
  });

  it('moveItems puts loose items before a named entry, in the order given, and a group where it is told', async () => {
    await seed();
    await items(2, 'later'); // I-006, I-007
    await must(g, 'moveItems', { ids: ['I-007', 'I-006'], release: '0.8.0', before: 'I-004', expect: await expectOf(['I-007', 'I-006']) });
    expect(await entries('0.8.0')).toEqual(['I-001', 'I-007', 'I-006', 'I-004', 'I-005', 'P-001']);
    await must(g, 'moveItems', { ids: ['I-002', 'I-003'], release: 'backlog', expect: await expectOf(['I-002', 'I-003']) });
    expect(await entries('backlog')).toEqual(['P-001']);
    await must(g, 'moveItems', { ids: ['I-002'], release: '0.8.0', before: 'I-001', expect: await expectOf(['I-002']) });
    expect(await entries('0.8.0')).toEqual(['P-001', 'I-001', 'I-007', 'I-006', 'I-004', 'I-005']);
  });

  it('moves through the old roadmapMove keep the structure (an item of a group moves its group)', async () => {
    await seed();
    await must(g, 'roadmapMove', { id: 'I-002', release: 'later', before: null });
    expect(await entries('later')).toEqual(['P-001']);
    await refused(g, 'roadmapMove', { id: 'I-003', release: 'later', before: 'I-009' }, /is not in the list|not an entry|unknown/);
  });
});

describe('moveItems', () => {
  it('is one Change with each item\'s from and to as edge properties, and the summary says what moved', async () => {
    await items(3);
    const d = await must(g, 'moveItems', { ids: ['I-001', 'I-002'], release: 'later', expect: await expectOf(['I-001', 'I-002']) });
    expect(d.change!.summary).toBe('owner moved 2 items (I-001, I-002) from 0.8.0 to later');
    expect((await changes(g)).length).toBe(4);
    expect(await edge(d.change!.id, 'I-001')).toMatchObject({ fromRelease: '0.8.0', toRelease: 'later', fromPosition: 1, toPosition: 1 });
    expect(await edge(d.change!.id, 'I-002')).toMatchObject({ fromRelease: '0.8.0', toRelease: 'later', fromPosition: 2, toPosition: 2 });
    expect(await entries('0.8.0')).toEqual(['I-003']);
  });

  it('rule 6: refuses a stale dialog, and a call that does not say where it saw every item', async () => {
    await items(2);
    const ex = await expectOf(['I-001', 'I-002']);
    await must(g, 'moveItems', { ids: ['I-001'], release: 'later', expect: [ex[0]!] });
    const n = (await changes(g)).length;
    await refused(g, 'moveItems', { ids: ['I-001', 'I-002'], release: 'backlog', expect: ex }, 'Changed since you opened this. Look again.');
    await refused(g, 'moveItems', { ids: ['I-002'], release: 'backlog', expect: [] }, /"expect" has no entry for I-002/);
    expect((await changes(g)).length).toBe(n);
    expect(await relOf('I-002')).toBe('0.8.0');
  });

  it('refuses a move that changes nothing, an unknown item, a repeated item, an unknown release', async () => {
    await items(1);
    await refused(g, 'moveItems', { ids: ['I-001'], release: '0.8.0', expect: await expectOf(['I-001']) }, /nothing to change/);
    await refused(g, 'moveItems', { ids: ['I-009'], release: '0.8.0', expect: [{ id: 'I-009', release: 'x' }] }, 'unknown item I-009');
    await refused(g, 'moveItems', { ids: ['I-001', 'I-001'], release: 'later', expect: await expectOf(['I-001']) }, 'I-001 is listed twice');
    await refused(g, 'moveItems', { ids: ['I-001'], release: '9.9.9', expect: await expectOf(['I-001']) }, 'unknown release "9.9.9"');
  });
});

describe('rule 1: nothing is added to or moved into a released release, by any path', () => {
  const MSG = '0.7.1 is released and takes no new work.';
  beforeEach(async () => {
    await items(1); // I-001 in 0.8.0
    await setStatus('0.7.1', 'released');
  });

  it('addItem, editItem --release, roadmapMove, moveItems, closeRelease moves, newWork, for the owner and for agents', async () => {
    await refused(g, 'addItem', { title: 'x', release: '0.7.1' }, MSG);
    await refused(g, 'addItem', { title: 'x', release: '0.7.1' }, MSG, 'orchestrator');
    await refused(g, 'editItem', { id: 'I-001', release: '0.7.1' }, MSG);
    await refused(g, 'editItem', { id: 'I-001', release: '0.7.1' }, MSG, 'orchestrator');
    await refused(g, 'roadmapMove', { id: 'I-001', release: '0.7.1' }, MSG);
    await refused(g, 'moveItems', { ids: ['I-001'], release: '0.7.1', expect: await expectOf(['I-001']) }, MSG);
    await refused(g, 'newWork', { id: 'w1', title: 'W', release: '0.7.1' }, MSG, 'orchestrator');
    await refused(g, 'closeRelease', { id: '0.8.0', moves: [{ id: 'I-001', release: '0.7.1' }], expect: await expectOf(['I-001']) }, MSG);
    expect(await relOf('I-001')).toBe('0.8.0');
    expect((await g.cypher(`MATCH (w:Work) RETURN count(w) AS n`))[0]!['n']).toBe(0);
  });

  it('newWork for an item that sits in a released release is refused too (the work would be that release\'s new work)', async () => {
    await g.cypher(`MATCH (i:Item {id: 'I-001'})-[r:IN_RELEASE]->() DELETE r WITH i MATCH (x:Release {id: '0.7.1'}) CREATE (i)-[:IN_RELEASE {position: 1.0}]->(x)`);
    await refused(g, 'newWork', { id: 'w1', title: 'W', item: 'I-001' }, MSG, 'orchestrator');
  });

  it('undo of a move does not put an item back into a release marked released since; it says so', async () => {
    await setStatus('0.7.1', 'in-progress');
    await must(g, 'moveItems', { ids: ['I-001'], release: '0.7.1', expect: await expectOf(['I-001']) });
    const d = await must(g, 'moveItems', { ids: ['I-001'], release: 'later', expect: await expectOf(['I-001']) });
    await setStatus('0.7.1', 'released');
    const r = await call(g, 'undo', { ownerN: d.change!.ownerN });
    expect(r.errors[0]!.message).toMatch(/nothing was moved back: I-001: 0.7.1 is released and takes no new work/);
    expect(await relOf('I-001')).toBe('later');
  });
});

describe('rule 2 and 3: who may do what', () => {
  const OWNER_ONLY: [string, () => Promise<Record<string, unknown>>][] = [
    ['moveItems', async () => ({ ids: ['I-001'], release: 'later', expect: await expectOf(['I-001']) })],
    ['releaseGroupMove', async () => ({ release: '0.8.0', entry: 'I-001' })],
    ['initiativeStepMove', async () => ({ id: 'I-001' })],
    ['initiativeOrderMove', async () => ({ id: 'P-001' })],
    ['addRelease', async () => ({ id: '0.8.1' })],
    ['editRelease', async () => ({ id: '0.8.0', title: 'x' })],
    ['releaseOrderMove', async () => ({ id: '0.8.0' })],
    ['closeRelease', async () => ({ id: '0.8.0', expect: [] })],
    ['roadmapMove', async () => ({ id: 'I-001', release: 'later' })],
  ];
  beforeEach(async () => {
    await items(1);
    await must(g, 'newInitiative', { title: 'A', items: ['I-001'] });
  });

  it('every owner-only mutation is refused to an agent, with the words that say where to go', async () => {
    for (const [name, args] of OWNER_ONLY) {
      const r = await asAgent(name, await args());
      expect(r.errors.map((e) => e.message), name).toEqual([expect.stringMatching(/^only the owner can .*; ask the owner: dragsilk ask …$/)]);
    }
  });

  it('rule 3: "owner, by comment" from outside the page cannot call any owner-only mutation; the page may', async () => {
    const before = (await changes(g)).length;
    for (const [name, args] of OWNER_ONLY) {
      const r = await call(g, name, await args(), 'owner, by comment', undefined, false);
      expect(r.errors.map((e) => e.message), name).toEqual([expect.stringMatching(/^the name "owner, by comment" is only for an answer the owner gave in a comment/)]);
    }
    expect((await changes(g)).length).toBe(before);
    // the three it is for still work
    await must(g, 'ask', { title: 'Which?', options: [{ key: 'a', text: 'A' }], recommendation: 'a' }, 'designer');
    const ok = await call(g, 'answerDecision', { id: 'W140', answer: 'a' }, 'owner, by comment', undefined, false);
    expect(ok.errors).toEqual([]);
    expect((await call(g, 'comment', { id: 'W140', text: 'x' }, 'owner, by comment', undefined, false)).errors).toEqual([]);
  });

  it('agents may do the rest: newInitiative, editInitiative, setItemInitiative, editItem --release, newWork', async () => {
    expect((await asAgent('newInitiative', { title: 'B' })).errors).toEqual([]);
    expect((await asAgent('editInitiative', { id: 'P-002', goal: 'g' })).errors).toEqual([]);
    expect((await asAgent('setItemInitiative', { id: 'I-001', initiative: 'P-002' })).errors).toEqual([]);
    expect((await asAgent('editItem', { id: 'I-001', release: 'later' })).errors).toEqual([]);
    expect((await asAgent('newWork', { id: 'w1', title: 'W', item: 'I-001' })).errors).toEqual([]);
  });
});

describe('releases you can change', () => {
  it('addRelease: a version number, not another record\'s id, after the last release and before the shelves', async () => {
    const d = await must(g, 'addRelease', { id: '0.8.1', title: 'Point release', note: 'n' });
    expect(d.message).toBe('No checkout carries 0.8.1 yet, so bugs cannot hold it. Add a checkout for it to the profile (repos[].checkouts) when its release branch exists.');
    const order = (await g.cypher(`MATCH (r:Release) RETURN r.id AS id, r.kind AS kind, r.status AS status ORDER BY r.position`)).map((r) => `${r['id']}:${r['kind'] ?? '-'}:${r['status']}`);
    expect(order).toEqual(['0.7.1:-:in-progress', '0.8.0:-:in-progress', '0.8.1:release:planned', 'backlog:-:planned', 'later:-:planned']);
    for (const bad of ['I-123', 'W12', 'E-0001', 'P-001', 'v1', '0..1', '1.0.lock', '0.8.0.1', 'Backlog']) {
      await refused(g, 'addRelease', { id: bad }, 'Use a version number, for example 0.8.1.');
    }
    await refused(g, 'addRelease', { id: '0.8.1' }, /already the id of another record/);
    await refused(g, 'addRelease', { id: '0.9.0', after: 'backlog' }, /is a shelf: a release goes before the shelves/);
    await refused(g, 'addRelease', { id: '0.9.0', status: 'released' }, /status "released" is not one of: planned, in-progress/);
    await must(g, 'addRelease', { id: '0.7.2-rc1', after: '0.7.1' });
    expect((await g.cypher(`MATCH (r:Release) RETURN r.id AS id ORDER BY r.position`)).map((r) => r['id'])).toEqual(['0.7.1', '0.7.2-rc1', '0.8.0', '0.8.1', 'backlog', 'later']);
  });

  it('a work slug that equals a release id is refused, and a release id equal to a work slug', async () => {
    await refused(g, 'newWork', { id: 'backlog', title: 'W', release: '0.8.0' }, /is a release id/, 'orchestrator');
    await must(g, 'newWork', { id: 'v081', title: 'W', release: '0.8.0' }, 'orchestrator');
    await g.cypher(`MATCH (w:Work {id: 'v081'}) SET w.id = '0.8.2'`);
    await refused(g, 'addRelease', { id: '0.8.2' }, /already the id of another record/);
  });

  it('editRelease: title, note, status; the id never changes; a shelf has no status; released only through closeRelease', async () => {
    const d = await must(g, 'editRelease', { id: '0.8.0', title: 'Eight', note: 'the note', status: 'planned' });
    expect(d.change!.summary).toBe('owner changed title, note, status of release 0.8.0 (now planned)');
    expect((await g.cypher(`MATCH (r:Release {id: '0.8.0'}) RETURN r.title AS t, r.note AS n, r.status AS s, r.uid AS uid`))[0]).toEqual({ t: 'Eight', n: 'the note', s: 'planned', uid: 'release:0.8.0' });
    await refused(g, 'editRelease', { id: '0.8.0', status: 'released' }, /marked released with closeRelease/);
    await refused(g, 'editRelease', { id: 'backlog', status: 'planned' }, /is a shelf/);
    await refused(g, 'editRelease', { id: '0.8.0', title: 'Eight' }, 'nothing to change');
    await refused(g, 'editRelease', { id: '0.8.0', title: '   ' }, '"title" must not be empty');
    const u = await must(g, 'undo', { ownerN: d.change!.ownerN });
    expect(u.ok).toBe(true);
    expect((await g.cypher(`MATCH (r:Release {id: '0.8.0'}) RETURN r.title AS t, r.status AS s`))[0]).toEqual({ t: 'Release 0.8.0', s: 'in-progress' });
  });

  it('releaseOrderMove: a release stays before the shelves, a shelf after the releases', async () => {
    await must(g, 'addRelease', { id: '0.9.0' });
    await must(g, 'releaseOrderMove', { id: '0.9.0', before: '0.7.1' });
    const ids = async () => (await g.cypher(`MATCH (r:Release) RETURN r.id AS id ORDER BY r.position`)).map((r) => String(r['id']));
    expect(await ids()).toEqual(['0.9.0', '0.7.1', '0.8.0', 'backlog', 'later']);
    await must(g, 'releaseOrderMove', { id: '0.9.0', before: 'later' });
    expect(await ids()).toEqual(['0.7.1', '0.8.0', '0.9.0', 'backlog', 'later']);
    await refused(g, 'releaseOrderMove', { id: 'later', before: '0.7.1' }, /is a shelf: it stays after the releases/);
    await must(g, 'releaseOrderMove', { id: 'later', before: 'backlog' });
    expect(await ids()).toEqual(['0.7.1', '0.8.0', '0.9.0', 'later', 'backlog']);
  });

  it('shelves read as shelves when the data has no kind (before the migration)', async () => {
    const r = await g.gql(`{ releaseBoard { id kind } }`);
    expect((r.data as { releaseBoard: { id: string; kind: string }[] }).releaseBoard.map((x) => `${x.id}:${x.kind}`)).toEqual(['0.7.1:release', '0.8.0:release', 'backlog:shelf', 'later:shelf']);
  });
});

describe('closing a release', () => {
  beforeEach(async () => {
    await checkouts(g);
    await items(4); // I-001..I-004 in 0.8.0 -> use 0.7.1 for the closing tests
    await g.cypher(`MATCH (i:Item)-[r:IN_RELEASE]->() DELETE r WITH i MATCH (x:Release {id: '0.7.1'}) CREATE (i)-[:IN_RELEASE {position: 1.0}]->(x)`);
    await must(g, 'newInitiative', { title: 'A', items: ['I-001', 'I-002'] });
  });
  const ex = () => expectOf(['I-001', 'I-002', 'I-003', 'I-004']);

  it('marks the release released, ships items marked done, moves the rest, ends HOLDS, and tells the agent what to set', async () => {
    const d = await must(g, 'closeRelease', { id: '0.7.1', ship: ['I-003', 'I-004'], moves: [{ id: 'I-001', release: '0.8.0' }, { id: 'I-002', release: '0.8.0' }], expect: await ex() });
    expect(d.change!.summary).toBe('owner marked 0.7.1 released: 2 items ship with it (2 marked done), 2 move to 0.8.0. Orchestrator: set work at merged and later for 0.7.1 to released.');
    expect((await g.cypher(`MATCH (r:Release {id: '0.7.1'}) RETURN r.status AS s`))[0]!['s']).toBe('released');
    expect((await g.cypher(`MATCH (i:Item) RETURN i.id AS id, i.status AS s ORDER BY i.id`)).map((r) => `${r['id']}:${r['s']}`)).toEqual(['I-001:planned', 'I-002:planned', 'I-003:done', 'I-004:done']);
    expect(await relOf('I-003')).toBe('0.7.1');
    expect(await entries('0.8.0')).toEqual(['P-001']);
    expect(await edge(d.change!.id, 'I-001')).toMatchObject({ fromRelease: '0.7.1', toRelease: '0.8.0' });
  });

  it('review 2: refuses only an item chosen to move whose work is at merged or later; running work is not a refusal', async () => {
    await must(g, 'newWork', { id: 'early', title: 'E', item: 'I-001' }, 'orchestrator');
    await must(g, 'newWork', { id: 'late', title: 'L', item: 'I-003' }, 'orchestrator');
    await must(g, 'setStage', { id: 'late', stage: 'merged' }, 'orchestrator');
    await g.cypher(`MATCH (r:Release {id: '0.7.1'}) SET r.status = 'in-progress'`);
    await refused(g, 'closeRelease', { id: '0.7.1', moves: [{ id: 'I-003', release: '0.8.0' }], expect: await ex() }, /I-003 has work late at merged: that work is already in 0.7.1, so it ships with the release/);
    expect(await relOf('I-003')).toBe('0.7.1');
    const ok = await call(g, 'closeRelease', { id: '0.7.1', ship: ['I-003'], moves: [{ id: 'I-001', release: '0.8.0' }], expect: await ex() });
    expect(ok.errors).toEqual([]);
  });

  it('review 3: bugs that hold the release must be listed, and need "anyway"; afterwards they hold nothing', async () => {
    await syncBugs(g, [bugFile('BUG-20261203-a', { severity: 'blocker' })], 'r1', true);
    expect((await g.cypher(`MATCH (:Bug)-[:HOLDS]->(r:Release) RETURN r.id AS r`)).map((x) => x['r'])).toEqual(['0.7.1']);
    await refused(g, 'closeRelease', { id: '0.7.1', ship: ['I-003'], expect: await ex() }, /^1 bug hold 0.7.1: BUG-20261203-a\. Mark released anyway/);
    const d = await must(g, 'closeRelease', { id: '0.7.1', ship: ['I-003'], anyway: true, expect: await ex() });
    expect(d.change!.summary).toMatch(/anyway: 1 bug hold it/);
    expect(await g.cypher(`MATCH (:Bug)-[:HOLDS]->(:Release) RETURN 1 AS x`)).toEqual([]);
    // a later sync does not make a released release held again
    await syncBugs(g, [bugFile('BUG-20261203-a', { severity: 'blocker' })], 'r2', true);
    expect(await g.cypher(`MATCH (:Bug)-[:HOLDS]->(:Release) RETURN 1 AS x`)).toEqual([]);
  });

  it('refuses a stale dialog, an item that is not in the release, a shelf, a release already released, and ship+move together', async () => {
    await refused(g, 'closeRelease', { id: '0.7.1', ship: ['I-003'], expect: [{ id: 'I-003', release: '0.8.0' }] }, 'Changed since you opened this. Look again.');
    await refused(g, 'closeRelease', { id: 'later', expect: [] }, /is a shelf/);
    await refused(g, 'closeRelease', { id: '0.7.1', ship: ['I-003'], moves: [{ id: 'I-003', release: '0.8.0' }], expect: await ex() }, /in both ship and moves/);
    await must(g, 'closeRelease', { id: '0.7.1', ship: ['I-003'], expect: await ex() });
    await refused(g, 'closeRelease', { id: '0.7.1', expect: [] }, '0.7.1 is already released');
    await must(g, 'moveItems', { ids: ['I-001'], release: '0.8.0', expect: [{ id: 'I-001', release: '0.7.1' }] }).catch(() => undefined);
  });
});

describe('rule 5: undo', () => {
  beforeEach(async () => {
    await items(3);
    await must(g, 'newInitiative', { title: 'A', items: ['I-001'] });
  });
  const feedNs = async (): Promise<number[]> => (await g.cypher(`MATCH (c:Change {kind: 'owner'}) WHERE c.pickedUpAt IS NULL RETURN c.ownerN AS n ORDER BY c.ownerN`)).map((r) => Number(r['n']));

  it('puts moved items back before the item that followed them, and does not acknowledge anything for the agent', async () => {
    const before = await entries('0.8.0');
    const m = await must(g, 'moveItems', { ids: ['I-002'], release: 'later', expect: await expectOf(['I-002']) });
    const n = m.change!.ownerN!;
    expect(await feedNs()).toEqual([...Array(n).keys()].map((k) => k + 1));
    const u = await must(g, 'undo', { ownerN: n });
    expect(await entries('0.8.0')).toEqual(before);
    expect(await feedNs()).toEqual([...Array(n + 1).keys()].map((k) => k + 1));
    expect((await g.cypher(`MATCH (c:Change {ownerN: $n}) RETURN c.undone AS undone, c.pickedUpAt IS NULL AS open`, { n }))[0]).toEqual({ undone: true, open: true });
    expect(u.change!.ownerN).toBe(n + 1);
  });

  it('after the agent acknowledged a change it cannot be undone; the ack of an undone change says to revert', async () => {
    const m = await must(g, 'moveItems', { ids: ['I-002'], release: 'later', expect: await expectOf(['I-002']) });
    await must(g, 'undo', { ownerN: m.change!.ownerN });
    const a = await must(g, 'acknowledge', { ownerNs: [m.change!.ownerN] }, 'orchestrator');
    expect(a.message).toMatch(new RegExp(`^acknowledged 1 change\\n#${m.change!.ownerN} was undone by the owner at \\d\\d:\\d\\d: revert what you did for it$`));
    const m2 = await must(g, 'moveItems', { ids: ['I-003'], release: 'later', expect: await expectOf(['I-003']) });
    await must(g, 'acknowledge', { ownerNs: [m2.change!.ownerN] }, 'orchestrator');
    await refused(g, 'undo', { ownerN: m2.change!.ownerN }, /has already been picked up/);
  });

  it('skips an item that is no longer where the move put it, and says which; refuses when nothing can go back', async () => {
    const m = await must(g, 'moveItems', { ids: ['I-002', 'I-003'], release: 'later', expect: await expectOf(['I-002', 'I-003']) });
    await asAgent('editItem', { id: 'I-002', release: 'backlog' });
    const u = await must(g, 'undo', { ownerN: m.change!.ownerN });
    expect(u.message).toBe('not moved back: I-002 is now in backlog, not in later');
    expect(await relOf('I-002')).toBe('backlog');
    expect(await relOf('I-003')).toBe('0.8.0');
    const m2 = await must(g, 'moveItems', { ids: ['I-003'], release: 'later', expect: await expectOf(['I-003']) });
    await asAgent('editItem', { id: 'I-003', release: 'backlog' });
    await refused(g, 'undo', { ownerN: m2.change!.ownerN }, /nothing was moved back: I-003 is now in backlog, not in later/);
  });

  it('is refused while a later change that is not acknowledged touches the same items, until that one is undone first', async () => {
    const a = await must(g, 'moveItems', { ids: ['I-002'], release: 'later', expect: await expectOf(['I-002']) });
    const b = await must(g, 'moveItems', { ids: ['I-002'], release: 'backlog', expect: await expectOf(['I-002']) });
    await refused(g, 'undo', { ownerN: a.change!.ownerN }, new RegExp(`later change that is not acknowledged touches the same records: undo change ${b.change!.ownerN}`));
    await must(g, 'undo', { ownerN: b.change!.ownerN });
    await must(g, 'undo', { ownerN: a.change!.ownerN });
    expect(await relOf('I-002')).toBe('0.8.0');
    // a later change about other items does not get in the way
    const c = await must(g, 'moveItems', { ids: ['I-002'], release: 'later', expect: await expectOf(['I-002']) });
    await must(g, 'moveItems', { ids: ['I-003'], release: 'later', expect: await expectOf(['I-003']) });
    expect((await call(g, 'undo', { ownerN: c.change!.ownerN })).errors).toEqual([]);
  });

  it('undo of addRelease is refused while the release holds items', async () => {
    const a = await must(g, 'addRelease', { id: '0.9.0' });
    await must(g, 'moveItems', { ids: ['I-002'], release: '0.9.0', expect: await expectOf(['I-002']) });
    await refused(g, 'undo', { ownerN: a.change!.ownerN }, 'release 0.9.0 holds 1 item: move them out first');
    const empty = await must(g, 'addRelease', { id: '0.9.1' });
    await must(g, 'undo', { ownerN: empty.change!.ownerN });
    expect(await g.cypher(`MATCH (r:Release {id: '0.9.1'}) RETURN 1 AS x`)).toEqual([]);
    // a release that holds items by an agent's hand (no owner change in the way) is refused for that reason
    const h = await must(g, 'addRelease', { id: '0.9.2' });
    await asAgent('editItem', { id: 'I-003', release: '0.9.2' });
    await refused(g, 'undo', { ownerN: h.change!.ownerN }, 'release 0.9.2 holds 1 item: move them out first');
  });

  it('undoes an initiative creation, an initiative edit, an item placement, a step move, the tab order, a group move, a close', async () => {
    const e = await must(g, 'editInitiative', { id: 'P-001', title: 'Renamed', status: 'paused' });
    await must(g, 'undo', { ownerN: e.change!.ownerN });
    expect((await g.cypher(`MATCH (p:Initiative {id: 'P-001'}) RETURN p.title AS t, p.status AS s`))[0]).toEqual({ t: 'A', s: 'active' });
    const s = await must(g, 'setItemInitiative', { id: 'I-002', initiative: 'P-001' });
    expect(await steps('P-001')).toEqual(['I-001', 'I-002']);
    const mv = await must(g, 'initiativeStepMove', { id: 'I-002', before: 'I-001' });
    expect(await steps('P-001')).toEqual(['I-002', 'I-001']);
    await must(g, 'undo', { ownerN: mv.change!.ownerN });
    expect(await steps('P-001')).toEqual(['I-001', 'I-002']);
    await must(g, 'undo', { ownerN: s.change!.ownerN });
    expect(await steps('P-001')).toEqual(['I-001']);
    expect(await entries('0.8.0')).toEqual(['I-002', 'I-003', 'P-001']);
    const o = await must(g, 'newInitiative', { title: 'B', items: ['I-003'] });
    await must(g, 'initiativeOrderMove', { id: 'P-002', before: 'P-001' });
    await must(g, 'undo', { ownerN: o.change!.ownerN! + 1 });
    expect((await g.cypher(`MATCH (p:Initiative) RETURN p.id AS id ORDER BY p.position`)).map((r) => r['id'])).toEqual(['P-001', 'P-002']);
    const gm = await must(g, 'releaseGroupMove', { release: '0.8.0', entry: 'P-001', before: 'I-002' });
    expect(await entries('0.8.0')).toEqual(['P-001', 'I-002', 'P-002']);
    await must(g, 'undo', { ownerN: gm.change!.ownerN });
    expect(await entries('0.8.0')).toEqual(['I-002', 'P-001', 'P-002']);
    await must(g, 'undo', { ownerN: o.change!.ownerN });
    expect(await steps('P-002')).toEqual([]);
    expect((await g.cypher(`MATCH (p:Initiative {id: 'P-002'}) RETURN p.status AS s`))[0]!['s']).toBe('dropped');
    expect(await entries('0.8.0')).toEqual(['I-002', 'I-003', 'P-001']);
  });

  it('undoes a close: status, done marks, moves, and holds come back', async () => {
    await g.cypher(`MATCH (i:Item {id: 'I-003'})-[r:IN_RELEASE]->() DELETE r WITH i MATCH (x:Release {id: '0.7.1'}) CREATE (i)-[:IN_RELEASE {position: 1.0}]->(x)`);
    const c = await must(g, 'closeRelease', { id: '0.7.1', ship: ['I-003'], expect: await expectOf(['I-003']) });
    expect((await g.cypher(`MATCH (i:Item {id: 'I-003'}) RETURN i.status AS s`))[0]!['s']).toBe('done');
    await must(g, 'undo', { ownerN: c.change!.ownerN });
    expect((await g.cypher(`MATCH (i:Item {id: 'I-003'}), (r:Release {id: '0.7.1'}) RETURN i.status AS s, r.status AS rs`))[0]).toEqual({ s: 'planned', rs: 'in-progress' });
  });
});

describe('work and its release', () => {
  beforeEach(async () => {
    await items(2);
  });

  it('the work\'s release is the release of the item it builds; the stored one only when it builds no item', async () => {
    await must(g, 'newWork', { id: 'w1', title: 'W', release: '0.8.0', item: 'I-001' }, 'orchestrator');
    await must(g, 'newWork', { id: 'orphan', title: 'O', release: 'later' }, 'orchestrator');
    await must(g, 'moveItems', { ids: ['I-001'], release: 'backlog', expect: await expectOf(['I-001']) });
    const rel = async (id: string) => (await g.cypher(`MATCH (w:Work {id: $id}) RETURN w.id AS id`, { id }), null);
    void rel;
    const r = await g.gql(`{ works { id inRelease { id } release { id } } }`);
    expect(r.errors).toBeUndefined();
    const rows = (r.data as { works: { id: string; inRelease: { id: string }[]; release: { id: string }[] }[] }).works;
    expect(rows.find((w) => w.id === 'w1')).toMatchObject({ inRelease: [{ id: 'backlog' }], release: [{ id: '0.8.0' }] });
    expect(rows.find((w) => w.id === 'orphan')).toMatchObject({ inRelease: [{ id: 'later' }], release: [{ id: 'later' }] });
  });

  it('a question about a work concerns the derived release', async () => {
    await must(g, 'newWork', { id: 'w1', title: 'W', item: 'I-001' }, 'orchestrator');
    await must(g, 'moveItems', { ids: ['I-001'], release: 'backlog', expect: await expectOf(['I-001']) });
    await must(g, 'ask', { title: 'Which?', options: [{ key: 'a', text: 'A' }], about: ['w1'] }, 'designer');
    expect((await g.cypher(`MATCH (:Decision {id: 'W140'})-[:CONCERNS]->(r) RETURN r.id AS r`))[0]!['r']).toBe('backlog');
  });

  it('review 10: --from BUG uses the item that covers the bug; none says how to attach it; --release without an item warns', async () => {
    await syncBugs(g, [bugFile('BUG-20261203-a'), bugFile('BUG-20261203-b')], 'r1', true);
    await must(g, 'linkItem', { id: 'I-002', target: 'BUG-20261203-a' });
    const d = await must(g, 'newWork', { id: 'fix-a', title: 'Fix', from: 'BUG-20261203-a' }, 'orchestrator');
    expect((await g.cypher(`MATCH (:Work {id: 'fix-a'})-[:BUILDS]->(i) RETURN i.id AS id`))[0]!['id']).toBe('I-002');
    expect(d.change!.summary).toBe('new work fix-a from BUG-20261203-a (builds I-002)');
    await refused(g, 'newWork', { id: 'fix-b', title: 'Fix', from: 'BUG-20261203-b' }, 'BUG-20261203-b is covered by no item. Attach it first: dragsilk link I-… BUG-20261203-b, or give --item', 'orchestrator');
    await refused(g, 'newWork', { id: 'fix-c', title: 'Fix' }, /work builds an item: give --item/, 'orchestrator');
    const o = await must(g, 'newWork', { id: 'fix-d', title: 'Fix', release: '0.8.0' }, 'orchestrator');
    expect(o.message).toMatch(/^warning: fix-d builds no item, so its release 0.8.0 is the stored one/);
  });
});

describe('read models', () => {
  it('initiativeBoard: counts leave dropped items out of K; an empty initiative has k 0; loose items by release', async () => {
    await items(4);
    await must(g, 'newInitiative', { title: 'A', items: ['I-001', 'I-002', 'I-003'] });
    await must(g, 'newInitiative', { title: 'Empty' });
    await must(g, 'editItem', { id: 'I-001', status: 'done' });
    await must(g, 'editItem', { id: 'I-002', status: 'dropped' });
    const r = await g.gql(`{ initiativeBoard { initiatives { id counts { planned done dropped total k } releases { release count } } loose { release items { id } } } }`);
    expect(r.errors).toBeUndefined();
    const b = (r.data as { initiativeBoard: { initiatives: { id: string; counts: Record<string, number>; releases: unknown[] }[]; loose: { release: string; items: { id: string }[] }[] } }).initiativeBoard;
    expect(b.initiatives[0]).toMatchObject({ id: 'P-001', counts: { planned: 1, done: 1, dropped: 1, total: 3, k: 2 }, releases: [{ release: '0.8.0', count: 3 }] });
    expect(b.initiatives[1]).toMatchObject({ id: 'P-002', counts: { total: 0, k: 0 }, releases: [] });
    expect(b.loose).toEqual([{ release: '0.8.0', items: [{ id: 'I-004' }] }]);
  });

  it('ownerHistory: every owner change, the moves filter, the structured from/to, acknowledged and undone, canUndo', async () => {
    await items(2);
    const m = await must(g, 'moveItems', { ids: ['I-001'], release: 'later', expect: await expectOf(['I-001']) });
    await must(g, 'comment', { id: 'I-002', text: 'hi' });
    const doc = `query($moves: Boolean) { ownerHistory(moves: $moves) { ownerN action acknowledged undone isUndo isMove canUndo moves { item fromRelease toRelease } } }`;
    const all = (await g.gql(doc, { moves: false })).data as { ownerHistory: { ownerN: number; action: string; isMove: boolean; canUndo: boolean; acknowledged: boolean; moves: unknown[] }[] };
    expect(all.ownerHistory.map((h) => h.action)).toEqual(['comment', 'items.move', 'item.add', 'item.add']);
    expect(all.ownerHistory[1]).toMatchObject({ isMove: true, canUndo: true, moves: [{ item: 'I-001', fromRelease: '0.8.0', toRelease: 'later' }] });
    expect(all.ownerHistory[0]).toMatchObject({ canUndo: false });
    const moves = (await g.gql(doc, { moves: true })).data as { ownerHistory: { action: string }[] };
    expect(moves.ownerHistory.map((h) => h.action)).toEqual(['items.move']);
    await must(g, 'acknowledge', { ownerNs: [m.change!.ownerN] }, 'orchestrator');
    const after = (await g.gql(doc, { moves: true })).data as { ownerHistory: { acknowledged: boolean; canUndo: boolean }[] };
    expect(after.ownerHistory[0]).toMatchObject({ acknowledged: true, canUndo: false });
  });

  it('releaseBoard and initiativeDetail answer for the page and track', async () => {
    await checkouts(g);
    await items(2);
    await must(g, 'newInitiative', { title: 'A', items: ['I-001', 'I-002'] });
    await must(g, 'newWork', { id: 'w1', title: 'W', item: 'I-001' }, 'orchestrator');
    const r = await g.gql(`{ releaseBoard { id kind status counts { total } carriedBy heldBugCount workCount } initiativeDetail(id: "P-001") { initiative { id } steps { release items { id } } work { id stage release item } covers { id } decisions { id } history { action } } }`);
    expect(r.errors).toBeUndefined();
    const d = r.data as { releaseBoard: { id: string; counts: { total: number }; carriedBy: string[]; workCount: number }[]; initiativeDetail: { steps: unknown[]; work: unknown[]; history: { action: string }[] } };
    expect(d.releaseBoard.find((x) => x.id === '0.8.0')).toMatchObject({ counts: { total: 2 }, carriedBy: ['integrate-080'], workCount: 1 });
    expect(d.initiativeDetail.steps).toEqual([{ release: '0.8.0', items: [{ id: 'I-001' }, { id: 'I-002' }] }]);
    expect(d.initiativeDetail.work).toEqual([{ id: 'w1', stage: 'brief', release: '0.8.0', item: 'I-001' }]);
    expect(d.initiativeDetail.history.map((h) => h.action)).toContain('initiative.new');
  });
});

describe('the query documents of round 3 (graphql/queries) run against a graph that has everything', () => {
  const DIR = join(import.meta.dirname, '..', '..', 'graphql', 'queries');
  const run = async (file: string, variables: Record<string, unknown> = {}): Promise<Record<string, any>> => {
    const r = await g.gql(readFileSync(join(DIR, file), 'utf8'), variables);
    expect(r.errors, file).toBeUndefined();
    return r.data as Record<string, any>;
  };

  it('initiatives, initiative, releases, roadmap-entries, history and work-release answer', async () => {
    await checkouts(g);
    await items(3);
    await must(g, 'newInitiative', { title: 'A', goal: 'g', items: ['I-001', 'I-002'] });
    await must(g, 'newWork', { id: 'w1', title: 'W', item: 'I-001' }, 'orchestrator');
    await must(g, 'moveItems', { ids: ['I-002'], release: 'later', expect: await expectOf(['I-002']) });
    const board = await run('initiatives.graphql');
    expect(board['initiativeBoard'].initiatives[0]).toMatchObject({ id: 'P-001', counts: { total: 2, k: 2 }, releases: [{ release: '0.8.0', count: 1 }, { release: 'later', count: 1 }] });
    expect(board['initiativeBoard'].loose).toEqual([{ release: '0.8.0', items: [expect.objectContaining({ id: 'I-003' })] }]);
    const one = await run('initiative.graphql', { id: 'P-001' });
    expect(one['initiativeDetail'].steps.map((x: { release: string }) => x.release)).toEqual(['0.8.0', 'later']);
    expect((await run('releases.graphql'))['releaseBoard'].map((r: { id: string; kind: string }) => `${r.id}:${r.kind}`)).toEqual(['0.7.1:release', '0.8.0:release', 'backlog:shelf', 'later:shelf']);
    const road = await run('roadmap-entries.graphql');
    expect(road['roadmapBoard'][1].entries.map((e: { kind: string; id: string }) => `${e.kind}:${e.id}`)).toEqual(['item:I-003', 'group:P-001']);
    const hist = await run('history.graphql', { moves: true, limit: 10 });
    expect(hist['ownerHistory'].map((h: { action: string }) => h.action)).toEqual(['items.move', 'initiative.new']);
    expect((await run('work-release.graphql'))['works'][0]).toMatchObject({ id: 'w1', inRelease: [{ id: '0.8.0' }], builds: [{ id: 'I-001', initiative: [{ id: 'P-001' }] }] });
  });

  it('roadmap.graphql lists a work under the release of its item, not under its stored release; also after the stored release is gone (retire)', async () => {
    await items(2);
    await must(g, 'newWork', { id: 'w1', title: 'W', item: 'I-001' }, 'orchestrator');
    await must(g, 'newWork', { id: 'orphan', title: 'O', release: 'later' }, 'orchestrator');
    await must(g, 'moveItems', { ids: ['I-001'], release: 'backlog', expect: await expectOf(['I-001']) });
    const workOf = async (): Promise<Record<string, string[]>> => {
      const d = await run('roadmap.graphql');
      return Object.fromEntries(d['releases'].map((r: { id: string; work: { id: string }[] }) => [r.id, r.work.map((w) => w.id)]));
    };
    expect(await workOf()).toEqual({ '0.7.1': [], '0.8.0': [], backlog: ['w1'], later: ['orphan'] });
    await g.cypher(`MATCH (:Work {id: 'w1'})-[r:FOR_RELEASE]->() DELETE r`);
    expect((await workOf())['backlog']).toEqual(['w1']);
    const wf = await run('work-in-flight.graphql');
    expect(wf['works'].find((w: { id: string }) => w.id === 'w1').release).toEqual([{ id: 'backlog', title: 'Release backlog' }]);
  });

  it('editItem takes an empty group (the page sends one) and refuses a real one; undo of a step move through roadmapMove works', async () => {
    await items(3);
    await must(g, 'editItem', { id: 'I-001', title: 'Renamed', group: '' });
    await refused(g, 'editItem', { id: 'I-001', group: 'View system' }, 'group is gone: use --initiative P-… (dragsilk list initiatives)');
    await must(g, 'newInitiative', { title: 'A', items: ['I-001', 'I-002'] });
    const m = await must(g, 'roadmapMove', { id: 'I-002', release: '0.8.0', before: 'I-001' });
    expect(await steps('P-001')).toEqual(['I-002', 'I-001']);
    await must(g, 'undo', { ownerN: m.change!.ownerN });
    expect(await steps('P-001')).toEqual(['I-001', 'I-002']);
  });
});
