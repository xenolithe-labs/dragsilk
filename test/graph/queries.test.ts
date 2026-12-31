// Every query document the page builder gets (graphql/queries/*.graphql) runs once against a full graph.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importEverything } from './fixture.ts';
import { openGraph, reset, type Graph } from './helper.ts';
import { must } from './kit.ts';

const DIR = join(import.meta.dirname, '..', '..', 'graphql', 'queries');
let g: Graph;
beforeAll(async () => {
  g = openGraph();
  await reset(g.driver);
  await importEverything(g);
  // live data on top of the import: an open question, a queued item, a work item at the owner's door
  await must(g, 'ask', { title: 'Open question', options: [{ key: 'a', text: 'A' }], recommendation: 'a', about: ['slice8'] }, 'designer');
  await must(g, 'queueAdd', { id: 'I-002' });
  await must(g, 'myOrderMove', { id: 'I-002', before: null });
  await must(g, 'comment', { id: 'BUG-20261203-a', text: 'a comment' });
});
afterAll(async () => g.close());

const run = async (file: string, variables: Record<string, unknown> = {}): Promise<Record<string, any>> => {
  const r = await g.gql(readFileSync(join(DIR, file), 'utf8'), variables);
  expect(r.errors, `${file} ${JSON.stringify(variables)}`).toBeUndefined();
  return r.data as Record<string, any>;
};

describe('graphql/queries', () => {
  it('has the documents the page needs, and nothing that is not run here', () => {
    expect(readdirSync(DIR).sort()).toEqual([
      'archive.graphql', 'bug-code.graphql', 'bugs-held-by-release.graphql', 'bugs-my-order.graphql', 'bugs-open.graphql', 'bugs-owner-comments.graphql', 'bugs-queue.graphql',
      'checkouts.graphql', 'comments.graphql', 'decisions.graphql', 'doctor.graphql', 'evidence.graphql', 'feature.graphql', 'features-total.graphql', 'features.graphql', 'find.graphql', 'health.graphql', 'history.graphql', 'initiative-map.graphql', 'initiative.graphql', 'initiatives.graphql', 'owner-changes-pending.graphql', 'record-code.graphql', 'record-features.graphql', 'record.graphql',
      'releases.graphql', 'research-list.graphql', 'research-page.graphql', 'research.graphql', 'roadmap-entries.graphql', 'roadmap.graphql', 'turns.graphql', 'work-facts.graphql', 'work-in-flight.graphql', 'work-release.graphql',
    ]);
  });

  it('features-total: the Shell\'s question whether a feature list exists (first-run)', async () => {
    const d = await run('features-total.graphql');
    expect(typeof d['featureList'].total).toBe('number');
  });

  it('roadmap: releases in order, items in the owner order with their links', async () => {
    const d = await run('roadmap.graphql');
    expect(d['releases'].map((r: { id: string }) => r.id)).toEqual(['0.7.1', '0.8.0', 'backlog', 'later']);
    const r080 = d['releases'][1];
    expect(r080.items.edges.map((e: { node: { id: string } }) => e.node.id)).toEqual(['I-001']);
    const item = r080.items.edges[0].node;
    expect(item).toMatchObject({ title: 'Peek', work: [{ id: 'slice8', stage: 'build' }], bugs: [{ id: 'BUG-20261203-a' }], decisions: expect.arrayContaining([{ id: 'W140', title: 'Peek: which design?', status: 'answered' }]) });
    expect(r080.decisions.map((x: { id: string }) => x.id)).toEqual(['W141']);
    expect(r080.carriedBy).toEqual([{ id: 'integrate-080', reference: true }]);
    expect(d['releases'][0].heldBy).toEqual([]);
  });

  it('turns: one read, a row for the open decision, the bug with a comment', async () => {
    const d = await run('turns.graphql');
    expect(d['turns'].rows.map((r: { id: string }) => r.id)).toEqual(expect.arrayContaining(['BUG-20261203-a']));
    expect(d['turns'].rows.every((r: { who: string }) => ['owner', 'agent'].includes(r.who))).toBe(true);
  });

  it('work in flight: stages and work with checks, notes, reviews, agents', async () => {
    const d = await run('work-in-flight.graphql');
    expect(d['stages']).toHaveLength(11);
    const w = d['works'].find((x: { id: string }) => x.id === 'slice8');
    expect(w).toMatchObject({ stage: 'build', state: 'waiting', waitingOn: 'owner', brief: 'Boards in docs/', workedBy: [{ id: 'builder-9', model: 'opus' }], release: [{ id: '0.8.0' }] });
    expect(w.checks.map((c: { name: string }) => c.name).sort()).toEqual(['e2e', 'gates']);
    expect(w.notes.length).toBe(5);
    expect(w.reviews).toHaveLength(1);
    expect(w.comments).toEqual([expect.objectContaining({ text: 'Looks fine' })]);
    expect(w.evidence.map((e: { id: string }) => e.id)).toEqual(['E-0003']);
  });

  it('bugs: open list with the owner judgement, the queue, my order, held by release', async () => {
    const open = await run('bugs-open.graphql');
    expect(open['bugs']).toHaveLength(2);
    const a = open['bugs'].find((b: { id: string }) => b.id === 'BUG-20261203-a');
    expect(a).toMatchObject({ severity: 'blocker', ownerSeverity: 'minor', effectiveSeverity: 'minor', severityPending: true, ownerReason: 'rare', holds: [] });
    expect(a.comments.length).toBe(2);
    expect(a.seenInConnection.edges[0]).toMatchObject({ properties: { severity: 'blocker', status: 'open' }, node: { id: 'integrate-071', reference: true } });
    expect(a.queuedConnection.edges).toHaveLength(1);
    const q = await run('bugs-queue.graphql');
    expect(q['queues'][0].entriesConnection.edges.map((e: { node: { __typename: string; id: string } }) => `${e.node.__typename}:${e.node.id}`)).toEqual(['Item:I-001', 'Bug:BUG-20261203-a', 'Item:I-002']);
    const mo = await run('bugs-my-order.graphql');
    expect(mo['items'].map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining(['I-002']));
    // the last move numbered the whole list (the open bugs the owner had not placed were in it)
    expect(mo['bugs'].map((x: { id: string }) => x.id)).toEqual(['BUG-20261203-a', 'BUG-20261203-zzz']);
    const held = await run('bugs-held-by-release.graphql');
    expect(held['releases'].map((r: { id: string }) => r.id)).toEqual(['0.7.1', '0.8.0', 'backlog', 'later']);
    // the unread stub the overlay import made is open and unjudged-by-file, and shows in the list after the sync filled it
    expect(held['releases'][0].heldBy).toEqual([]);
  });

  it('decisions: options with pictures, the answer, the open question, the change list for the pick-up rule', async () => {
    const d = await run('decisions.graphql');
    expect(d['decisions'].map((x: { id: string }) => x.id).sort()).toEqual(['W140', 'W141']);
    const w140 = d['decisions'].find((x: { id: string }) => x.id === 'W140');
    expect(w140).toMatchObject({ status: 'answered', answeredWith: [{ key: 'a' }], recommends: [{ key: 'b' }], d: 'D672' });
    expect(w140.options.find((o: { key: string }) => o.key === 'a').evidence.map((e: { id: string }) => e.id)).toEqual(['E-0003']);
    expect(w140.about.map((x: { id: string }) => x.id).sort()).toEqual(['I-001', 'slice8']);
    expect(w140.changes.map((c: { action: string }) => c.action)).toEqual(['decision.answer']);
  });

  it('evidence and the archive', async () => {
    const e = await run('evidence.graphql');
    expect(e['evidences']).toHaveLength(1);
    expect(e['evidences'][0].shows.map((s: { __typename: string }) => s.__typename).sort()).toEqual(['Decision', 'Option', 'Work']);
    const a = await run('archive.graphql');
    expect(a['decisions'].map((x: { id: string }) => x.id)).toEqual(['W140']);
    expect(a['items']).toEqual([]);
    expect(a['releases'].map((r: { id: string }) => r.id)).toEqual(['0.7.1']);
    expect(a['releases'][0].itemsConnection.totalCount).toBe(0);
  });

  it('checkouts: the reference ones carry a release and name their branch; bugs the owner commented on, counted', async () => {
    const c = await run('checkouts.graphql');
    const ref = (c['worktrees'] as { id: string; reference: boolean; branch: { id: string }[]; carries: { id: string }[] }[]).filter((w) => w.reference);
    expect(ref.length).toBeGreaterThan(0);
    expect(ref.some((w) => w.carries.length === 1 && w.branch.length === 1)).toBe(true);
    const o = await run('bugs-owner-comments.graphql');
    // the fixture's imported owner comment ('seen it') and the live one made above; a bug nobody commented on is not listed
    expect(o['bugs']).toEqual([{ id: 'BUG-20261203-a', commentsConnection: { totalCount: 2 } }]);
  });

  it('pending owner changes with what each touched, and health', async () => {
    const p = await run('owner-changes-pending.graphql');
    const rows = p['ownerChanges'] as { ownerN: number; changed: { __typename: string }[] }[];
    expect(rows.length).toBeGreaterThan(2);
    expect(rows.map((r) => r.ownerN)).toEqual([...rows.map((r) => r.ownerN)].sort((x, y) => x - y));
    expect(rows.at(-1)!.changed.length).toBeGreaterThan(0);
    const h = await run('health.graphql');
    expect(h['health']).toMatchObject({ database: true, bugSyncProblems: [] });
  });

  it('round 4: the new documents run, a missing record is NOT_FOUND, the doctor answers its lists', async () => {
    const bc = await run('bug-code.graphql', { id: 'BUG-20261203-a' });
    expect(bc['bugCode']).toMatchObject({ id: 'BUG-20261203-a', checking: false, links: [], linesChanged: 0, changedElsewhere: 0 });
    for (const id of ['I-001', 'slice8']) {
      const rc = await g.gql(readFileSync(join(DIR, 'record-code.graphql'), 'utf8'), { id });
      expect((rc.data as Record<string, any>)['recordCode'], id).toMatchObject({ id, files: 0, commits: 0, packages: [] });
    }
    expect(Array.isArray((await run('comments.graphql'))['commentList'])).toBe(true);
    const doc = (await run('doctor.graphql'))['doctor'];
    expect(doc).toMatchObject({ exitCode: expect.any(Number), ruleStart: null });
    expect(doc.lists.map((l: { key: string }) => l.key)).toEqual(expect.arrayContaining(['work-no-commits', 'merged-no-work', 'malformed-trailers', 'no-picture', 'fix-other-files']));
    const missing = await g.gql(readFileSync(join(DIR, 'bug-code.graphql'), 'utf8'), { id: 'BUG-20261203-nope' });
    expect(missing.errors![0]!.extensions!['code']).toBe('NOT_FOUND');
    const open = await run('bugs-open.graphql');
    expect(open['bugs'][0]).toHaveProperty('thumbnail');
    expect(open['bugs'][0]).toHaveProperty('codeMarker');
    const rec = await run('record.graphql', { id: 'BUG-20261203-a' });
    expect(rec['bugs'][0]).toHaveProperty('pictures');
    expect(rec['bugs'][0].comments[0]).toHaveProperty('also');
  });

  it('record detail for each kind of id: one entry, links both ways, history, link', async () => {
    const lists = ['items', 'works', 'bugs', 'decisions', 'evidences', 'releases'];
    const cases: [string, string, string][] = [['I-001', 'items', '#/item/I-001'], ['slice8', 'works', '#/work/slice8'], ['BUG-20261203-a', 'bugs', '#/bug/BUG-20261203-a'], ['W140', 'decisions', '#/decision/W140'], ['E-0003', 'evidences', '#/evidence/E-0003'], ['0.8.0', 'releases', '#/release/0.8.0']];
    for (const [id, list, link] of cases) {
      const d = await run('record.graphql', { id });
      expect(d['link'], id).toBe(link);
      for (const l of lists) expect(d[l], `${id} ${l}`).toHaveLength(l === list ? 1 : 0);
    }
    const item = (await run('record.graphql', { id: 'I-001' }));
    expect(item['items'][0]).toMatchObject({ work: [{ id: 'slice8' }], bugs: [{ id: 'BUG-20261203-a' }], decisions: expect.arrayContaining([{ id: 'W140', title: expect.any(String), status: 'answered' }]) });
    const bug = (await run('record.graphql', { id: 'BUG-20261203-a' }));
    expect(bug['bugs'][0]).toMatchObject({ coveredBy: [{ id: 'I-001' }], foundBy: [{ id: 'slice8' }], text: expect.stringContaining('What happens') });
    expect(bug['history'].length).toBeGreaterThan(0);
    // the record page reads the release of a decision from `concerns`: the query must carry it (an archived decision showed "no release")
    const dec = await run('record.graphql', { id: 'W140' });
    const rel = (await g.cypher(`MATCH (:Decision {id: 'W140'})-[:CONCERNS]->(r:Release) RETURN r.id AS id`)).map((r) => r['id']);
    expect(rel.length).toBeGreaterThan(0);
    expect(dec['decisions'][0].concerns.map((r: { id: string }) => r.id)).toEqual(rel);
    const unknown = await g.gql(readFileSync(join(DIR, 'record.graphql'), 'utf8'), { id: 'I-404' });
    expect(unknown.errors![0]!.extensions!['code']).toBe('NOT_FOUND');
  });

  it('keeps the derived things true after all of that: chain, authors, dates, uid, stage, severity, holds', async () => {
    const one = async (cy: string): Promise<unknown> => (await g.cypher(cy))[0]!['n'];
    // one chain: every change but the first has exactly one predecessor, and numbers are consecutive
    expect(await one(`MATCH (c:Change) WHERE c.n > 1 AND NOT EXISTS { (:Change)-[:NEXT]->(c) } RETURN count(c) AS n`)).toBe(0);
    expect(await one(`MATCH (c:Change) WITH count(c) AS k, max(c.n) AS m RETURN k = m AS n`)).toBe(true);
    // every change has one author with a date, and every CHANGED edge a date
    expect(await one(`MATCH (c:Change) WHERE size([(c)-[m:MADE_BY]->() WHERE m.at IS NOT NULL | 1]) <> 1 RETURN count(c) AS n`)).toBe(0);
    expect(await one(`MATCH ()-[r:CHANGED]->() WHERE r.at IS NULL RETURN count(r) AS n`)).toBe(0);
    // record nodes have the label Record and a uid that says what they are
    expect(await one(`MATCH (n) WHERE any(l IN labels(n) WHERE l IN ['Release','Item','Work','Bug','Decision','Option','Evidence']) AND (NOT n:Record OR n.uid IS NULL OR NOT n.uid STARTS WITH toLower(labels(n)[0]) + ':') RETURN count(n) AS n`)).toBe(0);
    // Work.stage = the AT_STAGE edge; effectiveSeverity and severityPending follow the owner's word; HOLDS only from open bugs
    expect(await one(`MATCH (w:Work) OPTIONAL MATCH (w)-[:AT_STAGE]->(s) WITH w, collect(s.id) AS st WHERE st <> [w.stage] RETURN count(w) AS n`)).toBe(0);
    expect(await one(`MATCH (b:Bug) WHERE b.effectiveSeverity <> coalesce(b.ownerSeverity, b.severity) OR b.severityPending <> (b.ownerSeverity IS NOT NULL AND b.ownerSeverity <> b.severity) RETURN count(b) AS n`)).toBe(0);
    expect(await one(`MATCH (b:Bug)-[:HOLDS]->() WHERE b.status <> 'open' OR coalesce(b.gone, false) RETURN count(b) AS n`)).toBe(0);
  });
});
