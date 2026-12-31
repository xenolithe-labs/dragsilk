import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openGraph, reset, type Graph } from './helper.ts';
import { bugFile, call, changes, checkouts, must, refused, releases, syncBugs } from './kit.ts';

let g: Graph;
beforeAll(() => {
  g = openGraph();
});
beforeEach(async () => {
  await reset(g.driver);
  await releases(g);
});
afterAll(async () => g.close());

describe('clientKey', () => {
  it('a repeated call is a no-op that answers like the first (also for a created id)', async () => {
    const first = await must(g, 'addItem', { title: 'Once', release: '0.8.0' }, 'owner', 'key-1');
    const events = g.events.count;
    const second = await must(g, 'addItem', { title: 'Once', release: '0.8.0' }, 'owner', 'key-1');
    expect(second).toEqual(first);
    expect(g.events.count).toBe(events);
    expect((await g.cypher(`MATCH (i:Item) RETURN count(i) AS n`))[0]!['n']).toBe(1);
    expect((await changes(g)).length).toBe(1);
    expect((await g.cypher(`MATCH (c:Change {clientKey: 'key-1'}) RETURN count(c) AS n`))[0]!['n']).toBe(1);
  });

  it('a different key is a new call; a refused call does not use up its key', async () => {
    await refused(g, 'addItem', { title: '', release: '0.8.0' }, /must not be empty/);
    const r = await call(g, 'addItem', { title: '', release: '0.8.0' }, 'owner', 'key-2');
    expect(r.errors.length).toBe(1);
    const ok = await must(g, 'addItem', { title: 'Fine', release: '0.8.0' }, 'owner', 'key-2');
    expect(ok.id).toBe('I-001');
  });

  it('refuses a missing or untidy caller', async () => {
    await refused(g, 'addItem', { title: 'x', release: '0.8.0' }, '"caller.by" must say who is calling', '  ');
    await refused(g, 'addItem', { title: 'x', release: '0.8.0' }, '"caller.by": the agent name may use printable ASCII characters only (U+0020 to U+007E); character 2 is U+000A', 'a\nb');
  });
});

describe('numbering', () => {
  it('twenty owner changes in parallel get twenty distinct consecutive numbers and one unbroken NEXT chain', async () => {
    await must(g, 'addItem', { title: 'Base', release: '0.8.0' });
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => call(g, 'comment', { id: 'I-001', text: `parallel ${i}` })));
    expect(results.map((r) => r.errors)).toEqual(Array.from({ length: 20 }, () => []));
    const ns = results.map((r) => r.done!.change!.n).sort((a, b) => a - b);
    expect(ns).toEqual(Array.from({ length: 20 }, (_, i) => i + 2));
    const owners = results.map((r) => r.done!.change!.ownerN).sort((a, b) => a! - b!);
    expect(owners).toEqual(Array.from({ length: 20 }, (_, i) => i + 2));
    const chain = await g.cypher(`MATCH p = (:Change {n: 1})-[:NEXT*]->(:Change {n: 21}) RETURN length(p) AS len`);
    expect(chain).toEqual([{ len: 20 }]);
    const heads = await g.cypher(`MATCH (c:Change) WHERE NOT ()-[:NEXT]->(c) RETURN count(c) AS n`);
    expect(heads[0]!['n']).toBe(1);
    const tails = await g.cypher(`MATCH (c:Change) WHERE NOT (c)-[:NEXT]->() RETURN c.n AS n`);
    expect(tails).toEqual([{ n: 21 }]);
    expect((await g.cypher(`MATCH (c:Counter {id: 'change'}) RETURN c.value AS v`))[0]!['v']).toBe(21);
  });

  it('owner and agent changes share the one sequence; only the owner ones carry an owner number', async () => {
    await must(g, 'addItem', { title: 'A', release: '0.8.0' });
    await must(g, 'newWork', { id: 'slice-a', title: 'A', release: '0.8.0' }, 'orchestrator');
    await must(g, 'addItem', { title: 'B', release: '0.8.0' });
    expect((await changes(g)).map((c) => [c['n'], c['kind'], c['ownerN']])).toEqual([[1, 'owner', 1], [2, 'agent', null], [3, 'owner', 2]]);
  });
});

describe('undo', () => {
  it('records itself as a change that UNDOES the first, leaves both unacknowledged for the agent (review 1), and cannot be repeated', async () => {
    const d = await must(g, 'addItem', { title: 'Mistake', release: '0.8.0' });
    const u = await must(g, 'undo', { ownerN: d.change!.ownerN });
    expect(u.change!.summary).toBe('owner undid change 1: owner added I-001 "Mistake" to 0.8.0');
    const link = await g.cypher(`MATCH (u:Change {id: $u})-[:UNDOES]->(o:Change {id: $o}) RETURN o.undone AS undone, o.pickedUpAt IS NOT NULL AS picked, u.pickedUpAt IS NOT NULL AS uPicked, u.ownerN AS ownerN`, { u: u.change!.id, o: d.change!.id });
    expect(link).toEqual([{ undone: true, picked: false, uPicked: false, ownerN: 2 }]);
    expect((await g.cypher(`MATCH (i:Item {id: 'I-001'}) RETURN i.status AS s`))[0]!['s']).toBe('dropped');
    await refused(g, 'undo', { ownerN: d.change!.ownerN }, 'change 1 has already been picked up (or undone), so it cannot be undone here. Make the change again instead.');
    await refused(g, 'undo', { ownerN: 2 }, 'an undo cannot be undone. Make the change again instead.');
    await refused(g, 'undo', { ownerN: 99 }, 'there is no change number 99');
    await refused(g, 'undo', { ownerN: 0 }, '"ownerN" must be the number of a change');
  });

  it('is refused for a change the orchestrator has picked up', async () => {
    const d = await must(g, 'addItem', { title: 'Seen', release: '0.8.0' });
    await must(g, 'acknowledge', { ownerNs: [d.change!.ownerN] }, 'orchestrator');
    await refused(g, 'undo', { ownerN: d.change!.ownerN }, /has already been picked up/);
  });

  it('an agent change has no undo, and an owner change made by an agent through the same mutation neither', async () => {
    const d = await must(g, 'addItem', { title: 'By agent', release: '0.8.0' }, 'orchestrator');
    expect(d.change!.ownerN).toBeNull();
    await refused(g, 'undo', { ownerN: 1 }, 'there is no change number 1');
  });
});

describe('the feed: ownerChanges, acknowledge, history, link, health', () => {
  it('lists owner changes not picked up, oldest first; acknowledge by number or all; all=true lists everything', async () => {
    await must(g, 'addItem', { title: 'One', release: '0.8.0' });
    await must(g, 'addItem', { title: 'Two', release: '0.8.0' });
    await must(g, 'addItem', { title: 'Three', release: '0.8.0' });
    await must(g, 'newWork', { id: 'slice-a', title: 'A', release: '0.8.0' }, 'orchestrator');
    const list = await g.gql('{ ownerChanges { ownerN summary action pickedUpAt undone madeBy { __typename ... on Owner { id } } changed { __typename ... on Item { id title } } } }');
    expect(list.errors).toBeUndefined();
    const rows = list.data!['ownerChanges'] as { ownerN: number; madeBy: { __typename: string }[]; changed: { __typename: string; id?: string }[] }[];
    expect(rows.map((r) => r.ownerN)).toEqual([1, 2, 3]);
    expect(rows[0]!.madeBy).toEqual([{ __typename: 'Owner', id: 'owner' }]);
    expect(rows[0]!.changed.map((c) => c.__typename).sort()).toEqual(['Item', 'Release']);
    const one = await must(g, 'acknowledge', { ownerNs: [1], note: 'seen' }, 'orchestrator');
    expect(one.message).toBe('acknowledged 1 change');
    const rest = (await g.gql('{ ownerChanges { ownerN } }')).data!['ownerChanges'] as { ownerN: number }[];
    expect(rest.map((r) => r.ownerN)).toEqual([2, 3]);
    const none = await must(g, 'acknowledge', { ownerNs: [1] }, 'orchestrator');
    expect(none.change).toBeNull();
    expect(none.message).toBe('acknowledged 0 changes');
    await refused(g, 'acknowledge', { ownerNs: [77] }, 'no change numbered "77"', 'orchestrator');
    await refused(g, 'acknowledge', {}, 'give change numbers or all', 'orchestrator');
    const all = await must(g, 'acknowledge', { all: true }, 'orchestrator');
    expect(all.message).toBe('acknowledged 2 changes');
    expect(((await g.gql('{ ownerChanges { ownerN } }')).data!['ownerChanges'] as unknown[]).length).toBe(0);
    expect(((await g.gql('{ ownerChanges(all: true) { ownerN pickedUpBy pickedUpNote } }')).data!['ownerChanges'] as { ownerN: number; pickedUpBy: string; pickedUpNote: string }[])[0]).toEqual({ ownerN: 1, pickedUpBy: 'orchestrator', pickedUpNote: 'seen' });
  });

  it('one acknowledgement is at most one page of the feed (mcp_feed_max, default 20): a long list of guessed numbers is refused and nothing is picked up', async () => {
    await must(g, 'addItem', { title: 'One', release: '0.8.0' });
    const code = await refused(g, 'acknowledge', { ownerNs: Array.from({ length: 21 }, (_, i) => i + 1) }, /^acknowledge at most 20 changes in one call \(the setting mcp_feed_max\)/, 'orchestrator');
    expect(code).toBe('REFUSED');
    expect(((await g.gql('{ ownerChanges { ownerN } }')).data!['ownerChanges'] as unknown[]).length).toBeGreaterThan(0);
    // twenty is within the cap: it gets past it, and only then meets the numbers that do not exist
    await refused(g, 'acknowledge', { ownerNs: Array.from({ length: 20 }, (_, i) => i + 1) }, 'no change numbered "2"', 'orchestrator');
  });

  it('history of one record is every change that touched it, newest first, also by its release or work slug', async () => {
    await must(g, 'addItem', { title: 'One', release: '0.8.0' });
    await must(g, 'editItem', { id: 'I-001', status: 'in-progress' });
    await must(g, 'comment', { id: 'I-001', text: 'hello' });
    const h = await g.gql('{ history(id: "I-001") { n action summary } }');
    expect(h.errors).toBeUndefined();
    expect((h.data!['history'] as { n: number; action: string }[]).map((c) => [c.n, c.action])).toEqual([[3, 'comment'], [2, 'item.edit'], [1, 'item.add']]);
    const limited = await g.gql('{ history(id: "I-001", limit: 1) { n } }');
    expect(limited.data!['history']).toEqual([{ n: 3 }]);
    const rel = await g.gql('{ history(id: "0.8.0") { n } }');
    expect((rel.data!['history'] as unknown[]).length).toBe(1);
    const bad = await g.gql('{ history(id: "I-404") { n } }');
    expect(bad.errors![0]!.message).toBe('unknown item "I-404"');
    expect(bad.errors![0]!.extensions!['code']).toBe('NOT_FOUND');
  });

  it('link gives the stable link of a record', async () => {
    await must(g, 'addItem', { title: 'One', release: '0.8.0' });
    await must(g, 'newWork', { id: 'slice-a', title: 'A', release: '0.8.0' }, 'orchestrator');
    await checkouts(g);
    await syncBugs(g, [bugFile('BUG-20261203-a')]);
    const links = await g.gql('{ a: link(id: "I-001") b: link(id: "slice-a") c: link(id: "BUG-20261203-a") d: link(id: "0.8.0") }');
    expect(links.data).toEqual({ a: '#/item/I-001', b: '#/work/slice-a', c: '#/bug/BUG-20261203-a', d: '#/release/0.8.0' });
  });

  it('health says the database is up, its version, counts and the last change', async () => {
    const empty = await g.gql('{ health { database version nodeCount lastChangeAt lastExportAt lastBackupAt backupMounted bugSyncAt bugSyncProblems exportProblem backupProblem outboxPending outboxRefused } }');
    expect(empty.errors).toBeUndefined();
    expect(empty.data!['health']).toMatchObject({ database: true, lastChangeAt: null, bugSyncAt: null, bugSyncProblems: [], backupMounted: expect.any(Boolean), outboxPending: 0, outboxRefused: 0, exportProblem: null, backupProblem: null });
    await must(g, 'addItem', { title: 'One', release: '0.8.0' });
    const h = (await g.gql('{ health { version nodeCount lastChangeAt } }')).data!['health'] as { version: string; nodeCount: number; lastChangeAt: string };
    expect(h.version).toMatch(/^5\./);
    expect(h.nodeCount).toBeGreaterThan(10);
    expect(new Date(h.lastChangeAt).getTime()).toBeGreaterThan(Date.now() - 60000);
  });
});
