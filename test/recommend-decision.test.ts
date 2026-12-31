// A decision's recommendation changes in the open (item I-132, feature 5): `dragsilk decision <W> --rec <option> --why "<reason>"`. Only on an open
// decision; the old option, the date, who and the reason are kept on the decision; the page and `dragsilk show` say it beside the options; the owner,
// who reads the decision's own thread, gets an entry there (a comment) so what he is reading never changes silently.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseRecChanges, recChangeWords } from '../src/lib/decision-rec.ts';
import { read } from '../src/graph/core.ts';
import { loadTurns } from '../src/graph/turns.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { changes, must, refused, releases } from './graph/kit.ts';
import { cleanup, startTestServer, track, type TestServer } from './helpers.ts';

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
  await reset(g.driver, 140);
  await releases(g);
});

const AGENT = 'designer-1';
const ask = async (rec: string | null = 'a'): Promise<string> =>
  (await must(g, 'ask', { title: 'Which design?', options: [{ key: 'a', text: 'Small' }, { key: 'b', text: 'Large' }, { key: 'c', text: 'Tall' }], ...(rec ? { recommendation: rec } : {}) }, AGENT)).id!;
const row = async (id: string) =>
  (await g.cypher(`MATCH (d:Decision {id: $id}) OPTIONAL MATCH (d)-[:RECOMMENDS]->(r:Option) RETURN r.key AS rec, d.recChanges AS log, d.history AS history, d.status AS status`, { id }))[0]!;

describe('the mutation', () => {
  it('changes the recommended option and keeps the old one, the date, who and the reason', async () => {
    const id = await ask('a');
    const done = await must(g, 'recommendDecision', { id, option: 'b', why: 'the owner prefers the large one in W139' }, AGENT);
    expect(done.change!.summary).toBe(`${AGENT} changed the recommendation of ${id} from a to b: the owner prefers the large one in W139`);
    const r = await row(id);
    expect(r['rec']).toBe('b');
    const log = parseRecChanges(String(r['log']));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ from: 'a', to: 'b', by: AGENT, why: 'the owner prefers the large one in W139' });
    expect(Number.isNaN(Date.parse(log[0]!.at))).toBe(false);
    expect(String(r['history'])).toMatch(/recommendation changed from a to b on \d+ \w{3}: the owner prefers the large one in W139/);
  });

  it('keeps every change, oldest first, and says "set" when there was no recommendation', async () => {
    const id = await ask(null);
    await must(g, 'recommendDecision', { id, option: 'a', why: 'first view' }, AGENT);
    await must(g, 'recommendDecision', { id, option: 'c', why: 'second view' }, 'builder-2');
    const log = parseRecChanges(String((await row(id))['log']));
    expect(log.map((c) => [c.from, c.to, c.by])).toEqual([['', 'a', AGENT], ['a', 'c', 'builder-2']]);
    expect(recChangeWords(log[0]!)).toMatch(/^Recommendation set to a on \d+ \w{3}: first view$/);
    expect(recChangeWords(log[1]!)).toMatch(/^Recommendation changed from a to c on \d+ \w{3}: second view$/);
  });

  it('is refused on an answered decision, for an option that does not exist, for the option it already recommends, and without a reason', async () => {
    const id = await ask('a');
    await refused(g, 'recommendDecision', { id, option: 'z', why: 'x' }, /"z" is not an option of W140 \(options: a, b, c\)/, AGENT);
    await refused(g, 'recommendDecision', { id, option: 'a', why: 'x' }, /W140 already recommends a/, AGENT);
    await refused(g, 'recommendDecision', { id, option: 'b', why: '   ' }, /why/, AGENT);
    await must(g, 'answerDecision', { id, answer: 'a' });
    await refused(g, 'recommendDecision', { id, option: 'b', why: 'too late' }, /W140 is already answered: the recommendation of an answered decision does not change/, AGENT);
    expect((await row(id))['rec']).toBe('a');
    expect((await row(id))['log']).toBeNull();
  });

  it('gives the owner an entry: a comment on the decision by the agent, and a change in the log', async () => {
    const id = await ask('a');
    await must(g, 'recommendDecision', { id, option: 'b', why: 'new facts' }, AGENT);
    const cs = await g.cypher(`MATCH (c:Comment)-[:COMMENT_ON]->(:Decision {id: $id}) RETURN c.text AS text, c.by AS by`, { id });
    expect(cs).toHaveLength(1);
    expect(cs[0]!['by']).toBe(AGENT);
    expect(String(cs[0]!['text'])).toMatch(/^Recommendation changed from a to b on \d+ \w{3}: new facts$/);
    expect((await changes(g)).filter((c) => c['action'] === 'decision.recommend')).toHaveLength(1);
  });

  it('is in the GraphQL decision as `recChanges`', async () => {
    const id = await ask('a');
    await must(g, 'recommendDecision', { id, option: 'c', why: 'because' }, AGENT);
    const r = await g.gql(`{ decisions { id recChanges recommends { key } } }`);
    expect(r.errors).toBeUndefined();
    const d = (r.data as { decisions: { recChanges: string; recommends: { key: string }[] }[] }).decisions[0]!;
    expect(d.recommends[0]!.key).toBe('c');
    expect(parseRecChanges(d.recChanges)[0]).toMatchObject({ from: 'a', to: 'c' });
  });
});

describe('M4: the entry for the owner is not a reply', () => {
  const turn = async (id: string) => (await read(g.app, (tx) => loadTurns(tx))).find((t) => t.id === id) ?? null;
  it('an owner comment nobody answered stays the agent\'s turn after a recommendation change (agent queue and the doctor line)', async () => {
    const id = await ask('a');
    const c = (await must(g, 'comment', { id, text: 'why not c?' }, 'owner')) as { id: string };
    expect(await turn(id)).toMatchObject({ who: 'agent', cause: 'owner-comment', commentId: c.id });
    await must(g, 'recommendDecision', { id, option: 'b', why: 'new facts' }, AGENT);
    await must(g, 'recommendDecision', { id, option: 'c', why: 'more facts' }, 'builder-2');
    expect(await turn(id)).toMatchObject({ who: 'agent', cause: 'owner-comment', commentId: c.id });
    // the entry is still in the thread
    const cs = await g.cypher(`MATCH (c:Comment)-[:COMMENT_ON]->(:Decision {id: $id}) RETURN c.text AS text ORDER BY c.at`, { id });
    expect(cs).toHaveLength(3);
    // a real reply still hands the turn back
    await must(g, 'comment', { id, text: 'because of the new facts' }, AGENT);
    expect(await turn(id)).toMatchObject({ who: 'owner', cause: 'agent-reply' });
  });
});

describe('the words', () => {
  it('"Recommendation changed from a to b on <date>: <reason>" (the UTC day), and a log that does not parse is empty', () => {
    expect(recChangeWords({ from: 'a', to: 'b', at: '2026-12-29T10:00:00.000Z', by: 'x', why: 'new facts' })).toBe('Recommendation changed from a to b on 29 Dec: new facts');
    expect(recChangeWords({ from: '', to: 'b', at: '2026-12-29T10:00:00.000Z', by: 'x', why: 'first' })).toBe('Recommendation set to b on 29 Dec: first');
    expect(parseRecChanges('not json')).toEqual([]);
    expect(parseRecChanges(null)).toEqual([]);
    expect(parseRecChanges('[{"from":1}]')).toEqual([]);
  });
});

describe('M3: the old edit path never changes the recommendation silently', () => {
  it('editDecision refuses a changed recommendation (open or reopened) and says how; an unchanged one is fine', async () => {
    const id = await ask('a');
    await refused(g, 'editDecision', { id, recommendation: 'b', context: 'new words' }, /change the recommendation on its own with --rec and --why/, AGENT);
    await refused(g, 'editDecision', { id, recommendation: '' , title: 'x' }, /change the recommendation on its own with --rec and --why/, AGENT);
    expect((await row(id))['rec']).toBe('a');
    await must(g, 'editDecision', { id, recommendation: 'a', context: 'new words' }, AGENT);
    await must(g, 'answerDecision', { id, answer: 'a' });
    await refused(g, 'editDecision', { id, reopen: true, recommendation: 'c' }, /change the recommendation on its own with --rec and --why/, AGENT);
  });
  it('through the command: --rec with --context is refused by the server', async () => {
    const id = await ask('a');
    const r = await track(S, 'decision', id, '--rec', 'b', '--context', 'more');
    expect(r.code).not.toBe(0);
    expect(r.err + r.out).toMatch(/change the recommendation on its own with --rec and --why/);
    expect((await row(id))['rec']).toBe('a');
  });
});

describe('dragsilk decision --rec --why', () => {
  it('changes it, prints one line, and `dragsilk show` prints the history', async () => {
    const id = await ask('a');
    const r = await track(S, 'decision', id, '--rec', 'b', '--why', 'the large one fits the screen');
    expect(r.code).toBe(0);
    expect(r.out).toBe(`${id}: recommendation changed from a to b\n`);
    const show = await track(S, 'show', id);
    expect(show.out).toMatch(/^recommendation: b$/m);
    expect(show.out).toMatch(/^recommendation_changes:\n {2}- "Recommendation changed from a to b on \d+ \w{3}: the large one fits the screen"$/m);
    const json = JSON.parse((await track(S, 'show', id, '--json')).out) as { recommendation_changes: { from: string; to: string; why: string }[] };
    expect(json.recommendation_changes).toMatchObject([{ from: 'a', to: 'b', why: 'the large one fits the screen' }]);
  });

  it('--rec alone is refused (a reason is needed), and an answered decision is refused', async () => {
    const id = await ask('a');
    const noWhy = await track(S, 'decision', id, '--rec', 'b');
    expect(noWhy.code).not.toBe(0);
    expect(noWhy.err + noWhy.out).toMatch(/--why/);
    await must(g, 'answerDecision', { id, answer: 'a' });
    const late = await track(S, 'decision', id, '--rec', 'b', '--why', 'late');
    expect(late.code).not.toBe(0);
    expect(late.err + late.out).toMatch(/already answered/);
  });

  it('--option alone still edits the options and keeps the recommendation', async () => {
    const id = await ask('a');
    const r = await track(S, 'decision', id, '--option', 'd=A fourth');
    expect(r.code).toBe(0);
    expect((await row(id))['rec']).toBe('a');
  });
});
