import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openGraph, reset, type Graph } from './helper.ts';

let g: Graph;
beforeAll(() => {
  g = openGraph();
});
beforeEach(async () => reset(g.driver));
afterAll(async () => g.close());

/** The database must refuse the second write with its own constraint error. */
async function refused(cypher: string): Promise<void> {
  await expect(g.cypher(cypher)).rejects.toThrow(/already exists with label/);
}

describe('constraints', () => {
  it('refuses a second node with the same id in one node type', async () => {
    await g.cypher(`CREATE (:Item:Record {id: 'I-001', uid: 'item:I-001'})`);
    await refused(`CREATE (:Item:Record {id: 'I-001', uid: 'item:I-001-other'})`);
  });

  it('refuses the same uid on two record kinds, but lets a work slug equal a release id', async () => {
    await g.cypher(`CREATE (:Release:Record {id: 'backlog', uid: 'release:backlog'})`);
    await g.cypher(`CREATE (:Work:Record {id: 'backlog', uid: 'work:backlog'})`);
    await refused(`CREATE (:Item:Record {id: 'I-009', uid: 'release:backlog'})`);
  });

  it('refuses a second change with the same number, owner number or clientKey', async () => {
    await g.cypher(`CREATE (:Change {id: 'C-000001', n: 1, ownerN: 1, clientKey: 'k1'})`);
    await refused(`CREATE (:Change {id: 'C-000002', n: 1})`);
    await refused(`CREATE (:Change {id: 'C-000003', n: 3, ownerN: 1})`);
    await refused(`CREATE (:Change {id: 'C-000004', n: 4, clientKey: 'k1'})`);
    await refused(`CREATE (:Change {id: 'C-000001', n: 5})`);
  });

  it('keeps the fixed nodes once, however often the seed runs', async () => {
    const { seedFixedNodes } = await import('../../src/db/setup.ts');
    await seedFixedNodes(g.driver, { nextW: 999 });
    const stages = await g.cypher(`MATCH (s:Stage) RETURN s.id AS id, s.title AS title, s.position AS position ORDER BY s.position`);
    expect(stages.map((s) => s['id'])).toEqual(['brief', 'design', 'design-review', 'build', 'review', 'fix', 'merged', 'combined-check', 'proof', 'owner-word', 'released']);
    expect(stages[7]!['title']).toBe('Check of everything merged');
    const w = await g.cypher(`MATCH (c:Counter {id: 'decision'}) RETURN c.value AS v`);
    expect(w[0]!['v']).toBe(139); // the first seed wins: next W is 140
    expect((await g.cypher(`MATCH (q:Queue) RETURN count(q) AS n`))[0]!['n']).toBe(1);
    expect((await g.cypher(`MATCH (o:Owner) RETURN count(o) AS n`))[0]!['n']).toBe(1);
  });
});
