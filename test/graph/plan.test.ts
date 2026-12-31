import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openGraph, reset, type Graph } from './helper.ts';
import { bugFile, changes, checkouts, must, refused, releases, syncBugs } from './kit.ts';

let g: Graph;
beforeAll(() => {
  g = openGraph();
});
beforeEach(async () => {
  await reset(g.driver);
  await releases(g);
});
afterAll(async () => g.close());

const queueIds = async (): Promise<string[]> => (await g.cypher(`MATCH (n)-[r:QUEUED]->(:Queue) RETURN n.id AS id ORDER BY r.position, n.id`)).map((r) => String(r['id']));
const roadmap = async (rel: string): Promise<string[]> => (await g.cypher(`MATCH (i:Item)-[r:IN_RELEASE]->(:Release {id: $rel}) RETURN i.id AS id ORDER BY r.position, i.id`, { rel })).map((r) => String(r['id']));

async function threeItems(): Promise<void> {
  await must(g, 'addItem', { title: 'First', release: '0.8.0' });
  await must(g, 'addItem', { title: 'Second', release: '0.8.0' });
  await must(g, 'addItem', { title: 'Third', release: '0.8.0', description: 'Body text' });
}

describe('items and the roadmap', () => {
  it('adds an item with the next number, a Change, CHANGED, MADE_BY and an owner number', async () => {
    const d = await must(g, 'addItem', { title: '  Peek  ', release: '0.8.0', description: 'Why' });
    expect(d.id).toBe('I-001');
    expect(d.change).toMatchObject({ id: 'C-000001', n: 1, ownerN: 1, summary: 'owner added I-001 "Peek" to 0.8.0' });
    const it = (await g.cypher(`MATCH (i:Item:Record {id: 'I-001'})-[r:IN_RELEASE]->(rel:Release) RETURN i.title AS title, i.uid AS uid, i.status AS status, i.group AS grp, i.description AS d, rel.id AS rel, r.position AS pos, i.created IS NOT NULL AS created`))[0]!;
    expect(it).toMatchObject({ title: 'Peek', uid: 'item:I-001', status: 'planned', grp: '', d: 'Why', rel: '0.8.0', pos: 1, created: true });
    const c = await g.cypher(
      `MATCH (c:Change {id: 'C-000001'}) OPTIONAL MATCH (c)-[ch:CHANGED]->(t) OPTIONAL MATCH (c)-[mb:MADE_BY]->(w) RETURN c.kind AS kind, c.action AS action, collect(DISTINCT t.uid) AS touched, collect(DISTINCT labels(w)[0]) AS who, count(DISTINCT ch.at) AS dated, count(DISTINCT mb.at) AS madeAt`,
    );
    expect(c[0]).toMatchObject({ kind: 'owner', action: 'item.add', who: ['Owner'], dated: 1, madeAt: 1 });
    expect((c[0]!['touched'] as string[]).sort()).toEqual(['item:I-001', 'release:0.8.0']);
    expect(g.events.count).toBe(1);
  });

  it('refuses an empty title and an unknown release, and writes nothing', async () => {
    expect(await refused(g, 'addItem', { title: '   ', release: '0.8.0' }, '"title" must not be empty')).toBe('BAD_INPUT');
    expect(await refused(g, 'addItem', { title: 'x', release: '9.9.9' }, 'unknown release "9.9.9"')).toBe('NOT_FOUND');
    expect(await changes(g)).toEqual([]);
    expect((await g.cypher(`MATCH (i:Item) RETURN count(i) AS n`))[0]!['n']).toBe(0);
    expect((await g.cypher(`MATCH (c:Counter {id: 'item'}) RETURN c.value AS v`))[0]!['v']).toBe(0);
  });

  it('edits an item, says what changed, refuses "nothing to change", and undoes', async () => {
    await threeItems();
    const d = await must(g, 'editItem', { id: 'I-002', title: 'Second, renamed', status: 'in-progress', release: 'later' });
    expect(d.change!.summary).toBe('owner changed title, status, release of I-002 "Second, renamed" (now in-progress) (now in later)');
    expect(await roadmap('later')).toEqual(['I-002']);
    expect(await refused(g, 'editItem', { id: 'I-002', status: 'in-progress' }, 'nothing to change')).toBe('REFUSED');
    expect(await refused(g, 'editItem', { id: 'I-002', status: 'finished' }, /status "finished" is not one of: planned, in-progress, done, dropped/)).toBe('BAD_INPUT');
    await must(g, 'undo', { ownerN: d.change!.ownerN });
    const back = (await g.cypher(`MATCH (i:Item {id: 'I-002'})-[:IN_RELEASE]->(r) RETURN i.title AS t, i.status AS s, r.id AS rel`))[0]!;
    expect(back).toEqual({ t: 'Second', s: 'planned', rel: '0.8.0' });
  });

  it('moves items inside a release and between releases; undo puts them back before the item that followed', async () => {
    await threeItems();
    expect(await roadmap('0.8.0')).toEqual(['I-001', 'I-002', 'I-003']);
    const m = await must(g, 'roadmapMove', { id: 'I-003', release: '0.8.0', before: 'I-001' });
    expect(m.change!.summary).toBe('owner moved I-003 "Third" to place 1 in release 0.8.0');
    expect(await roadmap('0.8.0')).toEqual(['I-003', 'I-001', 'I-002']);
    const x = await must(g, 'roadmapMove', { id: 'I-001', release: 'backlog' });
    expect(x.change!.summary).toBe('owner moved I-001 "First" from release 0.8.0 to backlog, place 1');
    expect(await roadmap('backlog')).toEqual(['I-001']);
    await must(g, 'undo', { ownerN: x.change!.ownerN });
    expect(await roadmap('0.8.0')).toEqual(['I-003', 'I-001', 'I-002']);
    expect(await roadmap('backlog')).toEqual([]);
    await must(g, 'undo', { ownerN: m.change!.ownerN });
    expect(await roadmap('0.8.0')).toEqual(['I-001', 'I-002', 'I-003']);
    expect(await refused(g, 'roadmapMove', { id: 'I-001', release: '0.8.0', before: 'I-777' }, 'I-777 is not an entry of release 0.8.0 (a group, or an item in no initiative)')).toBe('NOT_FOUND');
  });

  it('renumbers a list when two neighbours run out of room', async () => {
    await threeItems();
    for (let i = 0; i < 30; i++) await must(g, 'roadmapMove', { id: 'I-003', release: '0.8.0', before: i % 2 === 0 ? 'I-002' : 'I-001' });
    const order = await roadmap('0.8.0');
    expect(order.sort()).toEqual(['I-001', 'I-002', 'I-003']);
    const pos = (await g.cypher(`MATCH (:Item)-[r:IN_RELEASE]->(:Release {id: '0.8.0'}) RETURN r.position AS p`)).map((r) => r['p'] as number);
    expect(new Set(pos).size).toBe(3);
  });
});

describe('the queue', () => {
  it('adds at the top or the end, moves, removes; each has its words and its undo', async () => {
    await threeItems();
    const a = await must(g, 'queueAdd', { id: 'I-001' });
    expect(a.change!.summary).toBe('owner pulled I-001 "First" into the end of the queue');
    await must(g, 'queueAdd', { id: 'I-002' });
    const top = await must(g, 'queueAdd', { id: 'I-003', position: 'top' });
    expect(top.change!.summary).toBe('owner pulled I-003 "Third" into the top of the queue');
    expect(await queueIds()).toEqual(['I-003', 'I-001', 'I-002']);
    const again = await must(g, 'queueAdd', { id: 'I-002', position: 'top' });
    expect(again.change!.summary).toBe('owner moved I-002 "Second" to the top of the queue');
    expect(await queueIds()).toEqual(['I-002', 'I-003', 'I-001']);
    const mv = await must(g, 'queueMove', { id: 'I-001', before: 'I-003' });
    expect(mv.change!.summary).toBe('owner moved I-001 "First" to place 2 in the queue');
    expect(await queueIds()).toEqual(['I-002', 'I-001', 'I-003']);
    const rm = await must(g, 'queueRemove', { id: 'I-001' });
    expect(rm.change!.summary).toBe('owner took I-001 "First" out of the queue');
    expect(await queueIds()).toEqual(['I-002', 'I-003']);
    // undo them newest first
    await must(g, 'undo', { ownerN: rm.change!.ownerN });
    expect(await queueIds()).toEqual(['I-002', 'I-001', 'I-003']);
    await must(g, 'undo', { ownerN: mv.change!.ownerN });
    expect(await queueIds()).toEqual(['I-002', 'I-003', 'I-001']);
    await must(g, 'undo', { ownerN: again.change!.ownerN });
    expect(await queueIds()).toEqual(['I-003', 'I-001', 'I-002']);
    await must(g, 'undo', { ownerN: top.change!.ownerN });
    await must(g, 'undo', { ownerN: a.change!.ownerN });
    expect(await queueIds()).toEqual(['I-002']);
    // the queue node is touched by queue changes
    const touched = await g.cypher(`MATCH (:Change {action: 'queue.add'})-[:CHANGED]->(q:Queue) RETURN count(q) AS n`);
    expect(touched[0]!['n']).toBeGreaterThan(0);
  });

  it('refuses what is not queueable or not queued', async () => {
    await threeItems();
    expect(await refused(g, 'queueAdd', { id: 'I-099' }, '"I-099" is not a bug id or an existing item')).toBe('NOT_FOUND');
    expect(await refused(g, 'queueAdd', { id: 'slice8' }, /is not a bug id or an existing item/)).toBe('NOT_FOUND');
    expect(await refused(g, 'queueAdd', { id: 'I-001', position: 'middle' }, /position "middle" is not one of: top, bottom/)).toBe('BAD_INPUT');
    expect(await refused(g, 'queueRemove', { id: 'I-001' }, 'I-001 is not in the queue')).toBe('NOT_FOUND');
    expect(await refused(g, 'queueMove', { id: 'I-001' }, 'I-001 is not in the queue')).toBe('NOT_FOUND');
    await must(g, 'queueAdd', { id: 'I-001' });
    expect(await refused(g, 'queueMove', { id: 'I-001', before: 'I-002' }, '"I-002" is not in the list (the queue)')).toBe('NOT_FOUND');
    expect(await queueIds()).toEqual(['I-001']);
  });

  it('takes a bug too, and newWork --from removes it from the queue', async () => {
    await checkouts(g);
    await syncBugs(g, [bugFile('BUG-20261203-a')]);
    await must(g, 'queueAdd', { id: 'BUG-20261203-a' });
    expect(await queueIds()).toEqual(['BUG-20261203-a']);
    await must(g, 'newWork', { id: 'fix-a', title: 'Fix a', release: '0.8.0', from: 'BUG-20261203-a' }, 'orchestrator');
    expect(await queueIds()).toEqual([]);
  });
});

describe("the owner's order (My order)", () => {
  async function bugs(): Promise<void> {
    await checkouts(g);
    await syncBugs(g, [
      bugFile('BUG-20261203-minor', { severity: 'minor', seenIn: [{ worktree: 'integrate-071', severity: 'minor', status: 'open' }] }),
      bugFile('BUG-20261203-block', { severity: 'blocker', seenIn: [{ worktree: 'integrate-071', severity: 'blocker', status: 'open' }] }),
      bugFile('BUG-20261203-major'),
    ]);
    await must(g, 'addItem', { title: 'Idea', release: 'backlog' });
  }
  const order = async (): Promise<string[]> => (await g.cypher(`MATCH (n) WHERE n.myOrder IS NOT NULL RETURN n.id AS id ORDER BY n.myOrder`)).map((r) => String(r['id']));

  it('first move numbers the list from what the page shows; later moves write one number', async () => {
    await bugs();
    const visible = ['BUG-20261203-block', 'BUG-20261203-major', 'BUG-20261203-minor', 'I-001'];
    const a = await must(g, 'myOrderMove', { id: 'I-001', before: 'BUG-20261203-block', visible });
    expect(a.change!.summary).toBe('owner moved I-001 "Idea" to place 1 in the backlog');
    expect(await order()).toEqual(['I-001', 'BUG-20261203-block', 'BUG-20261203-major', 'BUG-20261203-minor']);
    const b = await must(g, 'myOrderMove', { id: 'BUG-20261203-minor', before: 'BUG-20261203-major' });
    expect(b.change!.summary).toBe('owner moved BUG-20261203-minor to place 3 in the backlog');
    const written = await g.cypher(`MATCH (n) WHERE n.myOrder IS NOT NULL RETURN n.id AS id, n.myOrder AS o`);
    expect(written.length).toBe(4);
    expect(await order()).toEqual(['I-001', 'BUG-20261203-block', 'BUG-20261203-minor', 'BUG-20261203-major']);
    await must(g, 'undo', { ownerN: b.change!.ownerN });
    expect(await order()).toEqual(['I-001', 'BUG-20261203-block', 'BUG-20261203-major', 'BUG-20261203-minor']);
    await must(g, 'undo', { ownerN: a.change!.ownerN });
    expect(await order()).toEqual([]);
  });

  it('without a first order the default is open bugs by severity, then items', async () => {
    await bugs();
    await must(g, 'myOrderMove', { id: 'BUG-20261203-minor', before: null });
    expect(await order()).toEqual(['BUG-20261203-block', 'BUG-20261203-major', 'I-001', 'BUG-20261203-minor']);
  });

  it('refuses a bad id, an unknown before and too long a visible list', async () => {
    await bugs();
    expect(await refused(g, 'myOrderMove', { id: 'I-001', before: 'I-404' }, '"I-404" is not in the list (the backlog)')).toBe('NOT_FOUND');
    expect(await refused(g, 'myOrderMove', { id: 'I-001', visible: ['x/../y'] }, /is not a bug or item id/)).toBe('BAD_INPUT');
    expect(await refused(g, 'myOrderMove', { id: 'I-001', visible: Array.from({ length: 2001 }, () => 'I-001') }, /at most 2000/)).toBe('BAD_INPUT');
    expect(await order()).toEqual([]);
  });
});

describe('links between records, archive, restore', () => {
  it('links and unlinks an item to work, a bug and a decision; refuses a repeat; undo restores', async () => {
    await threeItems();
    await checkouts(g);
    await syncBugs(g, [bugFile('BUG-20261203-a')]);
    await must(g, 'newWork', { id: 'slice-a', title: 'Slice A', release: '0.8.0', item: 'I-002' }, 'orchestrator');
    const q = await must(g, 'ask', { title: 'Which?', options: [{ key: 'a', text: 'A' }], about: [] }, 'designer');
    const w = await must(g, 'linkItem', { id: 'I-001', target: 'slice-a' });
    expect(w.change!.summary).toBe('owner linked slice-a to I-001 "First"');
    expect((await g.cypher(`MATCH (:Work {id: 'slice-a'})-[:BUILDS]->(i) RETURN collect(i.id) AS ids`))[0]!['ids']).toEqual(['I-001']);
    const b = await must(g, 'linkItem', { id: 'I-001', target: 'BUG-20261203-a' });
    const d = await must(g, 'linkItem', { id: 'I-001', target: q.id });
    expect((await g.cypher(`MATCH (:Item {id: 'I-001'})-[:COVERS]->(b:Bug) RETURN b.id AS id`))[0]!['id']).toBe('BUG-20261203-a');
    expect((await g.cypher(`MATCH (d:Decision)-[:ABOUT]->(:Item {id: 'I-001'}) RETURN d.id AS id`))[0]!['id']).toBe(q.id);
    expect(await refused(g, 'linkItem', { id: 'I-001', target: 'BUG-20261203-a' }, 'BUG-20261203-a is already linked to I-001')).toBe('REFUSED');
    expect(await refused(g, 'unlinkItem', { id: 'I-003', target: 'slice-a' }, 'slice-a is not linked to I-003')).toBe('REFUSED');
    expect(await refused(g, 'linkItem', { id: 'I-001', target: 'I-002' }, /cannot be linked to an item: give a work slug, a BUG- id or a W id/)).toBe('BAD_INPUT');
    expect(await refused(g, 'linkItem', { id: 'I-001', target: 'nowhere' }, 'unknown record "nowhere"')).toBe('NOT_FOUND');
    await must(g, 'unlinkItem', { id: 'I-001', target: 'BUG-20261203-a' });
    expect((await g.cypher(`MATCH (:Item {id: 'I-001'})-[:COVERS]->(b) RETURN count(b) AS n`))[0]!['n']).toBe(0);
    // work moves to another item, undo gives the first one back
    const w2 = await must(g, 'linkItem', { id: 'I-003', target: 'slice-a' });
    expect((await g.cypher(`MATCH (:Work {id: 'slice-a'})-[:BUILDS]->(i) RETURN collect(i.id) AS ids`))[0]!['ids']).toEqual(['I-003']);
    await must(g, 'undo', { ownerN: w2.change!.ownerN });
    expect((await g.cypher(`MATCH (:Work {id: 'slice-a'})-[:BUILDS]->(i) RETURN collect(i.id) AS ids`))[0]!['ids']).toEqual(['I-001']);
    void b;
    void d;
  });

  const flag = async (uid: string): Promise<unknown> => (await g.cypher(`MATCH (n:Record {uid: $uid}) RETURN n.archived AS a`, { uid }))[0]!['a'] ?? null;

  it('archives by the one rule: the owner word wins over status; restore; undo puts the old flag back', async () => {
    await threeItems();
    expect(await refused(g, 'restore', { id: 'I-001' }, 'I-001 is not archived')).toBe('REFUSED');
    const a = await must(g, 'archive', { id: 'I-001' });
    expect(a.change!.summary).toBe('owner archived I-001 "First"');
    expect(await flag('item:I-001')).toBe(true);
    expect(await refused(g, 'archive', { id: 'I-001' }, 'I-001 is already archived')).toBe('REFUSED');
    await must(g, 'undo', { ownerN: a.change!.ownerN });
    expect(await flag('item:I-001')).toBe(null);
    // a done item is archived by the rule: restoring writes an explicit false and keeps it in the working list
    await must(g, 'editItem', { id: 'I-002', status: 'done' });
    expect(await refused(g, 'archive', { id: 'I-002' }, 'I-002 is already archived')).toBe('REFUSED');
    const r = await must(g, 'restore', { id: 'I-002' });
    expect(r.change!.summary).toBe('owner restored I-002 "Second"');
    expect(await flag('item:I-002')).toBe(false);
    expect(await refused(g, 'restore', { id: 'I-002' }, 'I-002 is not archived')).toBe('REFUSED');
    await must(g, 'archive', { id: 'I-002' });
    expect(await flag('item:I-002')).toBe(true);
  });

  it('refuses to archive a bug, an open decision; an answered decision is archived once its answer is picked up', async () => {
    await threeItems();
    await checkouts(g);
    await syncBugs(g, [bugFile('BUG-20261203-a')]);
    expect(await refused(g, 'archive', { id: 'BUG-20261203-a' }, /cannot be archived: only items, work items and answered decisions can/)).toBe('BAD_INPUT');
    const q = await must(g, 'ask', { title: 'Which?', options: [{ key: 'a', text: 'A' }, { key: 'b', text: 'B' }] }, 'designer');
    expect(await refused(g, 'archive', { id: q.id }, `${q.id} is still open: only an answered decision can be archived`)).toBe('REFUSED');
    const ans = await must(g, 'answerDecision', { id: q.id, answer: 'a' });
    // answered, not picked up: still in the working list, so the owner may archive it by hand
    const arch = await must(g, 'archive', { id: q.id });
    expect(await flag(`decision:${q.id}`)).toBe(true);
    await must(g, 'undo', { ownerN: arch.change!.ownerN });
    await must(g, 'acknowledge', { ownerNs: [ans.change!.ownerN] }, 'orchestrator');
    // picked up: archived by the rule, so archiving again is refused
    expect(await refused(g, 'archive', { id: q.id }, `${q.id} is already archived`)).toBe('REFUSED');
  });

  it('archives a work item by its state', async () => {
    await must(g, 'newWork', { id: 'slice-a', title: 'Slice A', release: '0.8.0' }, 'orchestrator');
    await must(g, 'archive', { id: 'slice-a' });
    expect(await flag('work:slice-a')).toBe(true);
    await must(g, 'restore', { id: 'slice-a' });
    expect(await flag('work:slice-a')).toBe(false);
  });
});

describe('setItemStatus', () => {
  it('sets a status for an agent (no owner number, no undo), and a repeat changes nothing', async () => {
    await must(g, 'addItem', { title: 'One', release: '0.8.0' });
    const d = await must(g, 'setItemStatus', { id: 'I-001', status: 'done' }, 'orchestrator');
    expect(d.change).toMatchObject({ ownerN: null, summary: 'I-001 is now done' });
    const again = await must(g, 'setItemStatus', { id: 'I-001', status: 'done' }, 'orchestrator');
    expect(again.change).toBeNull();
    expect(again.message).toBe('I-001 is already done');
    expect((await changes(g)).map((c) => c['kind'])).toEqual(['owner', 'agent']);
  });
});
