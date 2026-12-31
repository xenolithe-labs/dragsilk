// SEC2 fix round, M3: researchSupersede records who decided, refuses an agent over the owner, and the owner can undo it.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { must, refused, releases } from './graph/kit.ts';

let g: Graph;
beforeAll(() => {
  g = openGraph();
});
afterAll(async () => {
  await g.close();
});
beforeEach(async () => {
  await reset(g.driver, 142);
  await releases(g);
  for (const id of ['R-001', 'R-002', 'R-003']) await g.cypher(`CREATE (:Research:Record {id: $id, uid: 'research:' + $id, title: $id, summary: '', state: 'current', stateBy: 'import', origin: 'import', addedBy: 'import', gone: false, at: datetime()})`, { id });
});

const state = async (id: string): Promise<Record<string, unknown>> =>
  (await g.cypher(`MATCH (r:Research {id: $id}) OPTIONAL MATCH (r)-[e:SUPERSEDED_BY]->(o:Research) RETURN r.state AS state, r.stateBy AS stateBy, r.stateWho AS who, o.id AS by`, { id }))[0]!;

describe('M3: researchSupersede and the owner', () => {
  it('records who decided', async () => {
    await must(g, 'researchSupersede', { id: 'R-001', by: 'R-002' }, 'builder');
    expect(await state('R-001')).toMatchObject({ state: 'superseded', stateBy: 'person', who: 'builder', by: 'R-002' });
  });

  it('refuses an agent over the owner\'s decision, whichever way it points', async () => {
    await must(g, 'researchSupersede', { id: 'R-001', by: 'R-002' }, 'owner');
    await refused(g, 'researchSupersede', { id: 'R-001', by: null }, /owner/, 'builder');
    await refused(g, 'researchSupersede', { id: 'R-001', by: 'R-003' }, /owner/, 'builder');
    expect(await state('R-001')).toMatchObject({ state: 'superseded', who: 'owner', by: 'R-002' });
    // the owner may change it; an agent may change an agent's
    await must(g, 'researchSupersede', { id: 'R-001', by: null }, 'owner');
    await must(g, 'researchSupersede', { id: 'R-003', by: 'R-002' }, 'builder');
    await must(g, 'researchSupersede', { id: 'R-003', by: null }, 'reviewer');
  });

  it('gives the owner an undo that puts the earlier state back', async () => {
    await must(g, 'researchSupersede', { id: 'R-001', by: 'R-002' }, 'builder');
    const done = await must(g, 'researchSupersede', { id: 'R-001', by: 'R-003' }, 'owner');
    expect(done.change?.ownerN).toBeGreaterThan(0);
    await must(g, 'undo', { ownerN: done.change!.ownerN });
    expect(await state('R-001')).toMatchObject({ state: 'superseded', who: 'builder', by: 'R-002' });
    const first = await must(g, 'researchSupersede', { id: 'R-002', by: 'R-003' }, 'owner');
    await must(g, 'undo', { ownerN: first.change!.ownerN });
    expect(await state('R-002')).toMatchObject({ state: 'current', stateBy: 'import', by: null });
  });
});
