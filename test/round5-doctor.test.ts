// The doctor lists of round 5: the model, projects, summaries.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { must } from './graph/kit.ts';

let g: Graph;
beforeAll(() => {
  g = openGraph();
});
afterAll(async () => g.close());
beforeEach(async () => reset(g.driver));

interface List { key: string; information: boolean; count: number; lines: { id: string | null; text: string }[] }
const doctor = async (): Promise<{ exitCode: number; lists: Record<string, List> }> => {
  const r = await g.gql(`{ doctor { exitCode lists { key information count lines { id text } } } }`);
  expect(r.errors).toBeUndefined();
  const d = r.data!['doctor'] as { exitCode: number; lists: List[] };
  return { exitCode: d.exitCode, lists: Object.fromEntries(d.lists.map((l) => [l.key, l])) };
};

describe('model-unknown', () => {
  it('is empty on a clean graph and lists a stray label and a stray property', async () => {
    expect((await doctor()).lists['model-unknown']!.count).toBe(0);
    await g.cypher(`CREATE (:Gadget {id: 'g'})`);
    await g.cypher(`MATCH (c:Counter {id: 'item'}) SET c.mood = 'x'`);
    const d = await doctor();
    expect(d.lists['model-unknown']!.lines.map((l) => l.text).join('\n')).toMatch(/label Gadget[\s\S]*Counter nodes carry the property mood/);
    expect(d.exitCode).toBe(5);
  });
});

describe('project-rules', () => {
  it('does not exist before the projects do; then lists a record with no project and a rule broken', async () => {
    expect((await doctor()).lists['project-rules']).toBeUndefined();
    await g.cypher(`CREATE (:Project {id: 'a', title: 'A', status: 'active', position: 1}), (:Project {id: 'b', title: 'B', status: 'active', position: 2})`);
    await g.cypher(`MATCH (p:Project) CREATE (r:Release:Record {id: p.id + '@1.0.0', uid: 'release:' + p.id + '@1.0.0', version: '1.0.0', status: 'planned', kind: 'release', position: 1.0})-[:OF_PROJECT]->(p)`);
    await g.cypher(`MATCH (p:Project) UNWIND ['backlog', 'later'] AS v CREATE (r:Release:Record {id: p.id + '@' + v, uid: 'release:' + p.id + '@' + v, version: v, status: 'planned', kind: 'shelf', position: 5.0})-[:OF_PROJECT]->(p)`);
    const i = await must(g, 'addItem', { title: 'x', release: 'a@1.0.0', summary: 'An item that is used to test rule 1.' });
    const t = (await doctor()).lists['project-rules']!;
    expect(t.lines).toEqual([]);
    await g.cypher(`CREATE (:Decision:Record {id: 'W900', uid: 'decision:W900', title: 'orphan', status: 'open'})`);
    await g.cypher(`CREATE (p:Initiative:Record {id: 'P-009', uid: 'initiative:P-009', title: 'Other project', status: 'active', position: 1.0}) WITH p MATCH (b:Project {id: 'b'}) CREATE (p)-[:OF_PROJECT]->(b) WITH p MATCH (i:Item {id: $i}) CREATE (i)-[:IN_INITIATIVE {position: 1.0}]->(p)`, { i: i.id });
    const lines = (await doctor()).lists['project-rules']!.lines.map((l) => l.text).join('\n');
    expect(lines).toContain('decision W900 has no project');
    expect(lines).toContain(`rule 1: ${i.id} is in initiative P-009 of another project than its release`);
  });
});

describe('summaries', () => {
  it('lists records with no summary (information) and summaries that break the rules (action)', async () => {
    await g.cypher(`CREATE (:Release:Record {id: 'r1', uid: 'release:r1', status: 'planned', kind: 'release', position: 1.0})`);
    await g.cypher(`CREATE (:Item:Record {id: 'I-001', uid: 'item:I-001', title: 'Plain item', status: 'planned'})`);
    await g.cypher(`CREATE (:Item:Record {id: 'I-002', uid: 'item:I-002', title: 'Repeats the title', status: 'planned', summary: 'Repeats the title', summarySource: 'person'})`);
    await g.cypher(`CREATE (:Item:Record {id: 'I-003', uid: 'item:I-003', title: 'Bad context', status: 'planned', summary: 'Says something the title does not say.', summarySource: 'agent', context: 'Because.'})`);
    const d = await doctor();
    expect(d.lists['no-summary']!.information).toBe(true);
    expect(d.lists['no-summary']!.lines.map((l) => l.id)).toEqual(expect.arrayContaining(['I-001', 'r1']));
    const bad = d.lists['summary-rules']!.lines.map((l) => l.text).join('\n');
    expect(bad).toMatch(/item I-002: a summary must say more than the title does/);
    expect(bad).toMatch(/item I-003: a context has two parts/);
    expect(d.exitCode).toBe(5);
  });
});
