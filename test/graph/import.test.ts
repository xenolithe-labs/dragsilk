import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openGraph, reset, type Graph } from './helper.ts';
import { importEverything as fixtureImportEverything, imp as fixtureImp } from './fixture.ts';
import { bugFile, must, refused, syncBugs } from './kit.ts';

const importEverything = (): Promise<void> => fixtureImportEverything(g);

let g: Graph;
beforeAll(() => {
  g = openGraph();
});
beforeEach(async () => reset(g.driver));
afterAll(async () => g.close());

const imp = (kind: string, rec: unknown) => fixtureImp(g, kind, rec);

const census = async () => ({
  nodes: await g.cypher(`MATCH (n) RETURN labels(n)[0] AS l, count(n) AS c ORDER BY l`),
  edges: await g.cypher(`MATCH ()-[r]->() RETURN type(r) AS t, count(r) AS c ORDER BY t`),
});

describe('importLegacy', () => {
  it('creates the records with their own dates, the notes and comments of the body, the links both ways', async () => {
    await importEverything();
    const item = (await g.cypher(`MATCH (i:Item {id: 'I-001'})-[r:IN_RELEASE]->(rel) RETURN i.created AS created, i.description AS d, i.group AS grp, rel.id AS rel, r.position AS pos`))[0]!;
    expect(String(item['created'])).toMatch(/^2026-12-20T10:00:00/);
    expect(item).toMatchObject({ d: 'Why we build it', grp: 'View system', rel: '0.8.0', pos: 1 });
    expect((await g.cypher(`MATCH (:Item {id: 'I-001'})-[:COVERS]->(b) RETURN b.id AS id`))[0]!['id']).toBe('BUG-20261203-a');
    expect((await g.cypher(`MATCH (:Decision {id: 'W140'})-[:ABOUT]->(t) RETURN collect(t.id) AS ids`))[0]!['ids']).toEqual(expect.arrayContaining(['slice8', 'I-001']));
    const w = (await g.cypher(`MATCH (w:Work {id: 'slice8'}) OPTIONAL MATCH (w)-[:AT_STAGE]->(s) OPTIONAL MATCH (w)-[:BUILDS]->(i) OPTIONAL MATCH (w)-[:WORKED_BY]->(a) OPTIONAL MATCH (w)-[:ON_BRANCH]->(b) OPTIONAL MATCH (w)-[:IN_WORKTREE]->(t)
      RETURN w.brief AS brief, w.plan AS plan, w.next AS next, w.waitingOn AS on, s.id AS stage, i.id AS item, a.id AS agent, b.id AS branch, t.id AS wt, w.updated AS updated`))[0]!;
    expect(w).toMatchObject({ brief: 'Boards in docs/', plan: 'Step 1, step 2', next: 'Review', on: 'owner', stage: 'build', item: 'I-001', agent: 'builder-9', branch: 'feat/slice8', wt: 'wt-8' });
    const notes = await g.cypher(`MATCH (n:Note)-[:NOTE_ON]->(:Work {id: 'slice8'}) RETURN n.kind AS kind, n.text AS text, n.by AS by, n.at AS at ORDER BY n.id`);
    expect(notes.map((n) => `${n['kind']}:${n['text']}`).sort()).toEqual(['deviation:Owner, please look at the colours', 'log:claimed', 'log:stage build, running', 'report:Report one', 'report:Report two']);
    expect((await g.cypher(`MATCH (c:Check)-[:RAN_FOR]->(:Work {id: 'slice8'}) RETURN c.name AS n, c.result AS r ORDER BY n`))).toEqual([{ n: 'e2e', r: 'not-run' }, { n: 'gates', r: 'pass' }]);
    expect((await g.cypher(`MATCH (c:Comment)-[:COMMENT_ON]->(:Work {id: 'slice8'}) RETURN c.text AS t, c.by AS by`))).toEqual([{ t: 'Looks fine', by: 'owner' }]);
    const d = (await g.cypher(`MATCH (d:Decision {id: 'W140'}) OPTIONAL MATCH (d)-[:RECOMMENDS]->(r) OPTIONAL MATCH (d)-[:ANSWERED_WITH]->(a) OPTIONAL MATCH (d)-[:CONCERNS]->(rel) RETURN d.context AS ctx, d.history AS h, d.d AS dn, d.answeredAt AS at, r.id AS rec, a.id AS ans, rel.id AS rel`))[0]!;
    expect(d).toMatchObject({ ctx: 'Context of the question', h: '- earlier wording', dn: 'D672', rec: 'W140/b', ans: 'W140/a', rel: '0.8.0' });
    expect(String(d['at'])).toMatch(/^2026-12-24T20:00:00/);
    expect((await g.cypher(`MATCH (:Evidence {id: 'E-0003'})-[:SHOWS]->(t) RETURN collect(t.uid) AS u`))[0]!['u']).toEqual(expect.arrayContaining(['option:W140/a', 'decision:W140', 'work:slice8']));
    // the bug overlay: effective severity and HOLDS follow it; an overlay for an unread bug makes a stub the sync completes
    expect((await g.cypher(`MATCH (b:Bug {id: 'BUG-20261203-a'}) OPTIONAL MATCH (b)-[:HOLDS]->(r) RETURN b.ownerSeverity AS o, b.effectiveSeverity AS e, b.severityPending AS p, collect(r.id) AS holds`))[0]).toEqual({ o: 'minor', e: 'minor', p: true, holds: [] });
    expect((await g.cypher(`MATCH (b:Bug {id: 'BUG-20261203-zzz'}) RETURN b.stub AS stub, b.ownerSeverity AS o`))[0]).toEqual({ stub: true, o: 'major' });
    await syncBugs(g, [bugFile('BUG-20261203-a', { severity: 'blocker' }), bugFile('BUG-20261203-zzz')], 'r2');
    expect((await g.cypher(`MATCH (b:Bug {id: 'BUG-20261203-zzz'}) RETURN b.stub AS stub, b.title AS t, b.ownerSeverity AS o`))[0]).toEqual({ stub: null, t: 'Title of BUG-20261203-zzz', o: 'major' });
    // orders
    expect((await g.cypher(`MATCH (n)-[r:QUEUED]->(:Queue) RETURN n.id AS id ORDER BY r.position`)).map((r) => r['id'])).toEqual(['I-001', 'BUG-20261203-a']);
    expect((await g.cypher(`MATCH (n) WHERE n.myOrder IS NOT NULL RETURN n.id AS id ORDER BY n.myOrder`)).map((r) => r['id'])).toEqual(['I-002', 'BUG-20261203-a']);
    // counters follow the highest legacy number
    expect((await g.cypher(`MATCH (c:Counter) RETURN c.id AS id, c.value AS v ORDER BY id`)).filter((c) => ['item', 'decision', 'evidence', 'ownerChange'].includes(String(c['id'])))).toEqual([
      { id: 'decision', v: 140 }, { id: 'evidence', v: 3 }, { id: 'item', v: 2 }, { id: 'ownerChange', v: 5 },
    ]);
  });

  it('keeps the owner change numbers and their order, the undo link, the pick-ups, and the new numbers go on after them', async () => {
    await importEverything();
    const owners = await g.cypher(`MATCH (c:Change {kind: 'owner'}) RETURN c.ownerN AS ownerN, c.n AS n, c.at AS at, c.action AS action, c.undone AS undone, c.pickedUpAt IS NOT NULL AS picked, c.pickedUpBy AS by ORDER BY c.ownerN`);
    expect(owners.map((o) => [o['ownerN'], o['action'], o['undone'], o['picked']])).toEqual([
      [1, 'queue.add', false, true],
      [2, 'item.edit', true, true],
      [3, 'undo', false, true],
      [5, 'decision.answer', false, true],
    ]);
    expect(String(owners[0]!['at'])).toMatch(/^2026-12-24T18:00:00/);
    expect(owners.map((o) => o['n'] as number).every((n, i, all) => i === 0 || n > all[i - 1]!)).toBe(true);
    expect((await g.cypher(`MATCH (:Change {ownerN: 3})-[:UNDOES]->(o:Change) RETURN o.ownerN AS n`))).toEqual([{ n: 2 }]);
    expect((await g.cypher(`MATCH (c:Change {ownerN: 1}) RETURN c.pickedUpBy AS by, c.pickedUpNote AS note`))[0]).toEqual({ by: 'orchestrator', note: 'seen' });
    const act = (await g.cypher(`MATCH (c:Change {kind: 'agent'})-[:CHANGED]->(t) MATCH (c)-[:MADE_BY]->(a:Agent) RETURN c.action AS action, a.id AS by, t.uid AS uid`))[0]!;
    expect(act).toEqual({ action: 'work.claim', by: 'builder-9', uid: 'work:slice8' });
    const next = await must(g, 'comment', { id: 'I-001', text: 'after the import' });
    expect(next.change!.ownerN).toBe(6);
    // the chain of changes is one path from the first to the last
    const total = (await g.cypher(`MATCH (c:Change) RETURN count(c) AS n`))[0]!['n'] as number;
    const path = await g.cypher(`MATCH p = (:Change {n: 1})-[:NEXT*]->(:Change {n: $n}) RETURN length(p) AS len`, { n: total });
    expect(path).toEqual([{ len: total - 1 }]);
  });

  it('is idempotent: a second run of everything gives the same counts', async () => {
    await importEverything();
    const first = await census();
    await importEverything();
    expect(await census()).toEqual(first);
  });

  it('never overwrites what the owner changed after the import', async () => {
    await importEverything();
    await must(g, 'editItem', { id: 'I-001', title: 'Peek, renamed' });
    await imp('item', { id: 'I-001', title: 'Peek', release: '0.8.0', group: 'View system', status: 'in-progress', created: '2026-12-20', bugs: [], decisions: [], archived_flag: null, body: '' });
    expect((await g.cypher(`MATCH (i:Item {id: 'I-001'}) RETURN i.title AS t`))[0]!['t']).toBe('Peek, renamed');
  });

  it('refuses a bad kind, bad JSON, a wrong shape and an unknown release, writing nothing', async () => {
    await refused(g, 'importLegacy', { kind: 'story', json: '{}' }, /kind "story" is not one of: release, item/, 'migrate');
    await refused(g, 'importLegacy', { kind: 'item', json: '{nope' }, '"json" is not valid JSON', 'migrate');
    await refused(g, 'importLegacy', { kind: 'item', json: '{"id":"I-001"}' }, /^item: /, 'migrate');
    await refused(g, 'importLegacy', { kind: 'work', json: JSON.stringify({ id: '../x', title: 't', release: '0.8.0', stage: 'build', state: 'running' }) }, /work: id/, 'migrate');
    await refused(g, 'importLegacy', { kind: 'item', json: JSON.stringify({ id: 'I-001', title: 't', release: '9.9', status: 'planned' }) }, 'item I-001: unknown release "9.9" (import the releases first)', 'migrate');
    expect((await g.cypher(`MATCH (n:Item) RETURN count(n) AS n`))[0]!['n']).toBe(0);
  });
});
