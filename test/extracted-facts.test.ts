// Extracted facts (I-133, D723): a fact an agent's model wrote from text is stored apart, labelled "extracted", shown only through
// `extractedFacts` (and the page section that reads it), and counted in nothing typed. A synthetic graph built here; a throwaway database.
// The proof of the hard rule: every saved query of the page that is not the change log answers byte for byte the same before and after
// facts are added, confirmed and dismissed about the very records those queries show.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setFactsClock } from '../src/graph/work-facts.ts';
import { exportText } from '../src/ops/export.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { bugFile, call, must, refused, releases, syncBugs } from './graph/kit.ts';
import { cleanup, startTestServer, trackEnv, type TestServer } from './helpers.ts';

const QUERIES = join(import.meta.dirname, '..', 'graphql', 'queries');
const AGENT = 'extractor-1';
const MODEL = 'test-model-1';
const BUG = 'BUG-20261230-extracted';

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
  setFactsClock();
  await S?.close();
  S = null;
});
beforeEach(async () => {
  await reset(g.driver, 140);
  setFactsClock(() => Date.parse('2026-12-30T12:00:00Z'));
});

/** A small project: a release line, an initiative with an item, work that builds it, a decision about the work, a bug, comments. */
async function synthetic(): Promise<{ item: string; item2: string; initiative: string; decision: string; comment: string }> {
  await releases(g);
  const item = (await must(g, 'addItem', { title: 'Import the wombat layout', release: '0.8.0' })).id!;
  const item2 = (await must(g, 'addItem', { title: 'Show the burrow map', release: '0.8.0' })).id!;
  const initiative = (await must(g, 'newInitiative', { title: 'Wombat views', goal: 'See the burrows', items: [item, item2] }, 'planner')).id!;
  await must(g, 'newWork', { id: 'wombat-import', title: 'Build the import', item }, 'orchestrator');
  await must(g, 'claimWork', { id: 'wombat-import', agent: 'builder-1' }, 'builder-1');
  await must(g, 'setStage', { id: 'wombat-import', stage: 'build', state: 'waiting', on: 'owner' }, 'builder-1');
  const decision = (await must(g, 'ask', { title: 'Which file format first?', options: [{ key: 'a', text: 'CSV' }, { key: 'b', text: 'JSON' }], recommendation: 'a', about: ['wombat-import'] }, 'builder-1')).id!;
  await syncBugs(g, [bugFile(BUG)]);
  const comment = (await must(g, 'comment', { id: item, text: 'The import must keep the burrow depth; the map needs it to draw the levels.' })).id!;
  await must(g, 'comment', { id: 'wombat-import', text: 'Started on the CSV reader.' }, 'builder-1');
  return { item, item2, initiative, decision, comment };
}

/** Everything a typed read of the page answers. Left out: the change log (history.graphql, owner-changes-pending.graphql) and health (node count, last change), where every write shows. */
async function typedReads(ids: { item: string; item2: string; initiative: string; decision: string }): Promise<string> {
  const runs: [string, Record<string, unknown>][] = [
    ['archive.graphql', {}], ['bug-code.graphql', { id: BUG }], ['bugs-held-by-release.graphql', {}], ['bugs-my-order.graphql', {}], ['bugs-open.graphql', {}],
    ['bugs-owner-comments.graphql', {}], ['bugs-queue.graphql', {}], ['checkouts.graphql', {}], ['comments.graphql', {}], ['comments.graphql', { about: ids.item }],
    ['decisions.graphql', {}], ['doctor.graphql', {}], ['evidence.graphql', {}], ['find.graphql', { q: 'wombat' }], ['initiative-map.graphql', {}],
    ['initiative.graphql', { id: ids.initiative }], ['initiatives.graphql', {}], ['record-code.graphql', { id: ids.item }], ['record-features.graphql', { id: ids.item }],
    ['record.graphql', { id: ids.item }], ['record.graphql', { id: 'wombat-import' }], ['record.graphql', { id: ids.decision }], ['record.graphql', { id: BUG }], ['record.graphql', { id: '0.8.0' }],
    ['releases.graphql', {}], ['research-list.graphql', {}], ['research.graphql', { id: ids.item }], ['roadmap-entries.graphql', {}], ['roadmap.graphql', {}],
    ['turns.graphql', {}], ['work-facts.graphql', {}], ['work-in-flight.graphql', {}], ['work-release.graphql', {}],
  ];
  const out: Record<string, unknown> = {};
  for (const [file, vars] of runs) {
    const r = await g.gql(readFileSync(join(QUERIES, file), 'utf8'), vars);
    expect(r.errors, `${file} ${JSON.stringify(vars)}`).toBeUndefined();
    out[`${file} ${JSON.stringify(vars)}`] = r.data;
  }
  for (const [name, q] of [
    ['contextBundle', `query($id: ID!) { contextBundle(id: $id) { summary summarySource context hub inboundTotal neighbours { id kind line titleOnly source via direction project } inbound { kind via count newest { id line titleOnly } } } }`],
    ['projectOf', `query($id: ID!) { projectOf(id: $id) }`],
  ] as const) {
    // the bundle `dragsilk show` prints, for every record a fact is about or was read from
    for (const id of [ids.item, ids.item2, ids.initiative, ids.decision, 'wombat-import', BUG]) {
      const r = await g.gql(q, { id });
      expect(r.errors, `${name} ${id}`).toBeUndefined();
      out[`${name} ${id}`] = r.data;
    }
  }
  // `asOf` is the time of the read, not the graph
  return JSON.stringify(out, (k, v: unknown) => (k === 'asOf' ? '<read time>' : v));
}

const add = (subject: string, statement: string, more: Record<string, unknown> = {}, by = AGENT) => call(g, 'addExtractedFact', { subject, statement, model: MODEL, ...more }, by, undefined, false);
const facts = async (about?: string, state?: string): Promise<{ id: string; label: string; statement: string; state: string; quote: string | null; quoteSeen: boolean | null; withheld: string | null; subject: { id: string; kind: string }; source: { id: string; kind: string }; object: { id: string } | null }[]> => {
  const r = await g.gql(`query($a: ID, $s: String) { extractedFacts(about: $a, state: $s) { id label statement state quote quoteSeen withheld subject { id kind } source { id kind } object { id } } }`, { a: about ?? null, s: state ?? null });
  expect(r.errors).toBeUndefined();
  return (r.data as { extractedFacts: never[] }).extractedFacts;
};

describe('extracted facts are kept apart from the typed graph', () => {
  it('a typed read answers byte for byte the same with and without extracted facts about the records it shows', async () => {
    const ids = await synthetic();
    const before = await typedReads(ids);
    const x1 = await add(ids.item, 'The import keeps the burrow depth', { source: ids.comment, quote: 'The import must keep the burrow depth', object: ids.item2 });
    expect(x1.errors).toEqual([]);
    const x2 = await add('wombat-import', 'The work waits on the file format decision', { source: ids.decision, lines: '1' });
    const x3 = await add(ids.decision, 'CSV is the likely answer', { source: ids.decision, quote: 'CSV' });
    const x4 = await add(BUG, 'The bug is in the importer', { source: ids.comment, quote: 'import' });
    const x5 = await add(ids.initiative, 'The wombat initiative is about maps', { source: ids.item2, quote: 'burrow map' });
    for (const x of [x2, x3, x4, x5]) expect(x.errors).toEqual([]);
    await must(g, 'confirmExtractedFact', { id: x1.done!.id, note: 'Right.' });
    await must(g, 'dismissExtractedFact', { id: x3.done!.id }, AGENT);
    await must(g, 'dismissExtractedFact', { id: x4.done!.id, note: 'No.' });
    expect((await facts(undefined, 'all')).length).toBe(5);
    const after = await typedReads(ids);
    expect(after).toBe(before);
    // and the facts are really there, beside the records
    const onItem = await facts(ids.item);
    expect(onItem.map((f) => [f.id, f.label, f.state, f.quoteSeen])).toEqual([[x1.done!.id, 'extracted', 'confirmed', true]]);
    expect(onItem[0]!.object).toEqual({ id: ids.item2 });
    // read from the comment as a source: the dismissed one only with state all
    expect((await facts(ids.comment)).map((f) => f.id)).toEqual([x1.done!.id]);
    expect((await facts(ids.comment, 'all')).map((f) => f.id).sort()).toEqual([x1.done!.id, x4.done!.id].sort());
  });

  it('no record history, record kind or Record label: the node is its own class and touches nothing', async () => {
    const ids = await synthetic();
    const x = await add(ids.item, 'The import keeps the burrow depth', { source: ids.comment, quote: 'burrow depth' });
    const id = x.done!.id!;
    expect(await g.cypher(`MATCH (n:Extracted {id: $id}) RETURN labels(n) AS l, n.uid AS uid`, { id })).toEqual([{ l: ['Extracted'], uid: null }]);
    expect(await g.cypher(`MATCH (n:Extracted)-[r]-() RETURN count(r) AS c`)).toEqual([{ c: 0 }]);
    expect(await g.cypher(`MATCH (c:Change {resultId: $id})-[r:CHANGED]->() RETURN count(r) AS c`, { id })).toEqual([{ c: 0 }]);
    // the export keeps it (it is data with an author), under its own label
    const line = (await exportText(g.driver)).text.split('\n').find((l) => l.includes(`"id":"${id}"`) && l.includes('"Extracted"'));
    expect(line, 'the export holds the fact').toBeDefined();
  });

  it('only agents write a fact, with a model and a place in the source; the same fact twice is one', async () => {
    const ids = await synthetic();
    expect(await refused(g, 'addExtractedFact', { subject: ids.item, statement: 'x', source: ids.comment, quote: 'burrow', model: MODEL }, /for agents, not for the owner/)).toBe('REFUSED');
    expect((await add(ids.item, 'A fact', { source: ids.comment })).errors[0]!.message).toMatch(/give "quote".*or "lines"/);
    expect((await add(ids.item, 'A fact', { source: ids.comment, lines: '9-3' })).errors[0]!.message).toMatch(/does not run backwards/);
    expect((await add(ids.item, 'A fact', { source: 'I-999', quote: 'x' })).errors[0]!.code).toBe('NOT_FOUND');
    expect((await add(ids.item, 'A fact', { source: 'CM-99999', quote: 'x' })).errors[0]!.code).toBe('NOT_FOUND');
    expect((await add(ids.item, 'Two\nlines', { source: ids.comment, quote: 'x' })).errors[0]!.message).toMatch(/one line/);
    const a = await add(ids.item, 'A fact', { source: ids.comment, quote: 'not in the comment at all' });
    const b = await add(ids.item, 'A fact', { source: ids.comment, quote: 'not in the comment at all' });
    expect(b.done!.id).toBe(a.done!.id);
    expect(b.done!.change).toBeNull();
    expect((await facts(ids.item))[0]!.quoteSeen).toBe(false);
  });

  it('a statement or quote that looks like a secret is refused, naming the rule and never the value', async () => {
    const ids = await synthetic();
    const value = 'Zq8vTr2LmX9pw';
    for (const more of [{ statement: `The database password: ${value}`, quote: 'burrow' }, { statement: 'The database has a login', quote: `password = ${value}` }]) {
      const r = await call(g, 'addExtractedFact', { subject: ids.item, source: ids.comment, model: MODEL, ...more }, AGENT, undefined, false);
      expect(r.errors[0]!.message).toMatch(/looks like it holds a secret \(rule [a-z-]+, line \d+\)/);
      expect(r.errors[0]!.message).not.toContain(value);
    }
    expect(await facts(undefined, 'all')).toEqual([]);
    // a text an older gate let in is withheld on the way out
    await g.cypher(`CREATE (:Extracted {id: 'X-900', statement: $s, subject: 'item:' + $i, source: 'item:' + $i, by: $by, model: $m, at: datetime(), state: 'extracted', quote: 'q'})`, { s: `token: ${value}`, i: ids.item, by: AGENT, m: MODEL });
    const [row] = await facts(ids.item);
    expect(row!.withheld).not.toBeNull();
    expect(row!.statement).not.toContain(value);
    expect(row!.quote).toBeNull();
  });

  it('the owner confirms or dismisses; an agent dismisses only its own unjudged fact and never confirms', async () => {
    const ids = await synthetic();
    const id = (await add(ids.item, 'A fact', { source: ids.comment, quote: 'burrow' })).done!.id!;
    expect(await refused(g, 'confirmExtractedFact', { id }, /only the owner can confirm/, AGENT)).toBe('REFUSED');
    expect(await refused(g, 'dismissExtractedFact', { id }, /only the owner or the agent that wrote/, 'someone-else')).toBe('REFUSED');
    await must(g, 'confirmExtractedFact', { id });
    expect(await refused(g, 'dismissExtractedFact', { id }, /is confirmed by owner: only the owner can change it/, AGENT)).toBe('REFUSED');
    expect((await must(g, 'confirmExtractedFact', { id })).change).toBeNull();
    await must(g, 'dismissExtractedFact', { id });
    expect((await facts(ids.item, 'dismissed')).map((f) => f.id)).toEqual([id]);
    expect(await facts(ids.item)).toEqual([]);
    expect(await refused(g, 'confirmExtractedFact', { id: 'X-777' }, /unknown extracted fact/)).toBe('NOT_FOUND');
  });

  it('dragsilk extracted add, list, confirm and dismiss', async () => {
    const ids = await synthetic();
    S = await startTestServer();
    const run = (...a: string[]) => trackEnv(S!, { DRAGSILK_BY: AGENT }, 'extracted', ...a);
    const added = await run('add', ids.item, '--statement', 'The import keeps the burrow depth', '--source', ids.comment, '--quote', 'keep the burrow depth', '--model', MODEL);
    expect(added.err).toBe('');
    expect(added.code).toBe(0);
    const id = added.out.trim();
    expect(id).toMatch(/^X-\d{3}$/);
    const listed = await run('list', '--about', ids.item);
    expect(listed.code).toBe(0);
    expect(listed.out).toContain(`${id}  extracted  ${ids.item}  The import keeps the burrow depth`);
    expect(listed.out).toContain(`from ${ids.comment}: "keep the burrow depth"`);
    expect(listed.out).toContain('1 extracted fact (not typed');
    const json = JSON.parse((await run('list', '--json')).out) as { id: string; label: string; by: string; model: string }[];
    expect(json.map((r) => [r.id, r.label, r.by, r.model])).toEqual([[id, 'extracted', AGENT, MODEL]]);
    const confirm = await run('confirm', id);
    expect(confirm.code).toBe(1);
    expect(confirm.err).toMatch(/only the owner can confirm/);
    expect((await run('add', ids.item, '--statement', 'x', '--source', ids.comment, '--model', MODEL)).code).toBe(64);
    const dismissed = await run('dismiss', id, '--note', 'I misread the comment');
    expect(dismissed.code).toBe(0);
    expect((await run('dismiss', id)).out).toContain(`${id} is already dismissed`);
    expect((await run('list', '--about', ids.item)).out).toContain('0 extracted facts');
    expect((await run('list', '--about', ids.item, '--state', 'dismissed')).out).toContain(`${id}  extracted, dismissed`);
  });
});
