import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openGraph, reset, type Graph } from './helper.ts';
import { changes, must, refused, releases } from './kit.ts';

let g: Graph;
beforeAll(() => {
  g = openGraph();
});
beforeEach(async () => {
  await reset(g.driver);
  await releases(g);
  await must(g, 'newWork', { id: 'slice8', title: 'Slice 8', release: '0.8.0' }, 'orchestrator');
});
afterAll(async () => g.close());

const dec = async (id: string) =>
  (await g.cypher(
    `MATCH (d:Decision {id: $id}) OPTIONAL MATCH (d)-[:RECOMMENDS]->(r:Option) OPTIONAL MATCH (d)-[a:ANSWERED_WITH]->(o:Option) OPTIONAL MATCH (d)-[:CONCERNS]->(rel)
     RETURN d.status AS status, d.answer AS answer, d.answerNote AS note, d.answeredAt IS NOT NULL AS hasAt, d.history AS history, d.title AS title, d.context AS context,
            r.id AS rec, o.id AS answeredWith, a.at IS NOT NULL AS edgeAt, rel.id AS release`,
    { id },
  ))[0]!;
const options = async (id: string) => (await g.cypher(`MATCH (o:Option)-[:OF]->(:Decision {id: $id}) RETURN o.key AS key, o.text AS text, o.position AS pos, o.uid AS uid ORDER BY o.position`, { id }));

async function ask(): Promise<string> {
  const d = await must(g, 'ask', { title: 'Peek: which design?', options: [{ key: 'a', text: 'Small' }, { key: 'b', text: 'Large' }], recommendation: 'b', about: ['slice8'], context: 'Why we ask' }, 'designer');
  return d.id!;
}

describe('ask', () => {
  it('creates the decision with its options, recommendation, subject and release, numbered from the counter', async () => {
    const id = await ask();
    expect(id).toBe('W140');
    expect(await dec(id)).toMatchObject({ status: 'open', rec: 'W140/b', release: '0.8.0', title: 'Peek: which design?', context: 'Why we ask' });
    expect(await options(id)).toEqual([
      { key: 'a', text: 'Small', pos: 1, uid: 'option:W140/a' },
      { key: 'b', text: 'Large', pos: 2, uid: 'option:W140/b' },
    ]);
    expect((await g.cypher(`MATCH (:Decision {id: 'W140'})-[:ABOUT]->(w:Work) RETURN w.id AS id`))[0]!['id']).toBe('slice8');
    const next = await must(g, 'ask', { title: 'Second', options: [] }, 'designer');
    expect(next.id).toBe('W141');
    expect((await changes(g)).at(-1)).toMatchObject({ action: 'decision.ask', kind: 'agent', by: 'designer', summary: 'W141 asked: Second' });
  });

  it('refuses a recommendation that is no option, a doubled key, an unknown subject', async () => {
    await refused(g, 'ask', { title: 'x', options: [{ key: 'a', text: 'A' }], recommendation: 'z' }, '--rec "z" is not one of the option keys: a', 'designer');
    await refused(g, 'ask', { title: 'x', options: [{ key: 'a', text: 'A' }, { key: 'a', text: 'B' }] }, 'two options have the same key', 'designer');
    await refused(g, 'ask', { title: 'x', options: [], about: ['nothing-here'] }, /unknown record "nothing-here"/, 'designer');
    expect((await g.cypher(`MATCH (d:Decision) RETURN count(d) AS n`))[0]!['n']).toBe(0);
    expect((await g.cypher(`MATCH (c:Counter {id: 'decision'}) RETURN c.value AS v`))[0]!['v']).toBe(139);
  });
});

describe('answering', () => {
  it('answers with an option and a note: edge, properties, words; undo restores the question', async () => {
    const id = await ask();
    const d = await must(g, 'answerDecision', { id, answer: 'a', note: 'smaller is better' });
    expect(d.change!.summary).toBe('owner answered W140 "Peek: which design?": option a, "smaller is better"');
    expect(await dec(id)).toMatchObject({ status: 'answered', answer: 'a', note: 'smaller is better', hasAt: true, answeredWith: 'W140/a', edgeAt: true });
    await must(g, 'undo', { ownerN: d.change!.ownerN });
    expect(await dec(id)).toMatchObject({ status: 'open', answer: '', note: '', hasAt: false, answeredWith: null });
  });

  it('answers again (change of mind) and undo goes back to the earlier answer', async () => {
    const id = await ask();
    await must(g, 'answerDecision', { id, answer: 'a' });
    const second = await must(g, 'answerDecision', { id, answer: 'b', note: 'changed my mind' });
    expect(await dec(id)).toMatchObject({ answer: 'b', answeredWith: 'W140/b' });
    await must(g, 'undo', { ownerN: second.change!.ownerN });
    expect(await dec(id)).toMatchObject({ status: 'answered', answer: 'a', answeredWith: 'W140/a' });
  });

  it('a free answer needs a note; an unknown option is refused', async () => {
    const id = await ask();
    expect(await refused(g, 'answerDecision', { id, answer: '' }, 'a free answer needs a note')).toBe('BAD_INPUT');
    expect(await refused(g, 'answerDecision', { id, answer: 'z' }, '"z" is not an option of W140 (options: a, b)')).toBe('BAD_INPUT');
    const d = await must(g, 'answerDecision', { id, note: 'neither: do X' });
    expect(d.change!.summary).toBe('owner answered W140 "Peek: which design?": a free answer, "neither: do X"');
    expect(await dec(id)).toMatchObject({ status: 'answered', answer: '', answeredWith: null });
  });

  it('accepts the recommendation, with or without a note, and refuses when there is none', async () => {
    const id = await ask();
    const d = await must(g, 'acceptRecommendation', { id });
    expect(d.change!.summary).toBe('owner answered W140 "Peek: which design?": option b, "accepted the recommendation"');
    expect(await dec(id)).toMatchObject({ answer: 'b', answeredWith: 'W140/b' });
    const none = await must(g, 'ask', { title: 'No rec', options: [{ key: 'a', text: 'A' }] }, 'designer');
    expect(await refused(g, 'acceptRecommendation', { id: none.id }, `${none.id} has no recommendation to accept`)).toBe('BAD_INPUT');
  });
});

describe('editing and reopening', () => {
  it('edits an open decision: new wording and options, the old ones kept in the history, option nodes kept by key', async () => {
    const id = await ask();
    const d = await must(g, 'editDecision', { id, title: 'Peek: which design now?', options: [{ key: 'a', text: 'Small, rounded' }, { key: 'b', text: 'Large' }, { key: 'c', text: 'Tall' }], context: 'More context' }, 'designer');
    expect(d.change!.summary).toBe('designer edited title, options, context of W140 "Peek: which design now?"');
    expect(await options(id)).toEqual([
      { key: 'a', text: 'Small, rounded', pos: 1, uid: 'option:W140/a' },
      { key: 'b', text: 'Large', pos: 2, uid: 'option:W140/b' },
      { key: 'c', text: 'Tall', pos: 3, uid: 'option:W140/c' },
    ]);
    const x = await dec(id);
    expect(x).toMatchObject({ rec: 'W140/b', title: 'Peek: which design now?', context: 'More context' });
    expect(String(x['history'])).toContain('title was: Peek: which design?');
    expect(String(x['history'])).toContain('options were: a=Small; b=Large');
    expect(await refused(g, 'editDecision', { id }, 'nothing to change', 'designer')).toBe('REFUSED');
    await refused(g, 'editDecision', { id, recommendation: 'q' }, /recommendation "q" is not one of the option keys: a, b, c/, 'designer');
  });

  it('refuses to edit an answered decision unless reopened; reopening keeps the old answer in the history', async () => {
    const id = await ask();
    await must(g, 'answerDecision', { id, answer: 'a', note: 'fine' });
    expect(await refused(g, 'editDecision', { id, title: 'Changed' }, /is already answered: edit it with reopen/, 'designer')).toBe('REFUSED');
    const d = await must(g, 'editDecision', { id, title: 'Changed', reopen: true }, 'designer');
    expect(d.change!.summary).toBe('designer edited title, answer of W140 "Changed" and reopened it');
    const x = await dec(id);
    expect(x).toMatchObject({ status: 'open', answer: '', note: '', answeredWith: null, hasAt: false });
    expect(String(x['history'])).toContain('answer was: option a, "fine"');
  });

  it('logs the D-number once', async () => {
    const id = await ask();
    const d = await must(g, 'logDecision', { id, d: 'D672' }, 'orchestrator');
    expect(d.change!.summary).toBe('W140 logged as D672');
    expect((await must(g, 'logDecision', { id, d: 'D672' }, 'orchestrator')).change).toBeNull();
    await refused(g, 'logDecision', { id, d: '672' }, /is not a D-number/, 'orchestrator');
  });
});
