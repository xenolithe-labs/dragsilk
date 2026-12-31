// I-117: dependencies between work items and the ready read, on a small graph made here (design/open-source/features/work-deps.md).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openGraph, reset, type Graph } from './helper.ts';
import { must, refused, releases } from './kit.ts';
import { cycleWords } from '../../src/graph/work-deps.ts';
import { isClaimed } from '../../src/graph/claim-rule.ts';
import { isFinished } from '../../src/lib/ready-rule.ts';

let g: Graph;
beforeAll(() => {
  g = openGraph();
});
beforeEach(async () => {
  await reset(g.driver);
  await releases(g);
  for (const id of ['a', 'b', 'c', 'd']) await must(g, 'newWork', { id: `slice-${id}`, title: `Slice ${id.toUpperCase()}`, release: '0.8.0' }, 'orchestrator');
});
afterAll(async () => g.close());

const ready = async (): Promise<string[]> => {
  const r = await g.gql(`{ readyWork { id dependsOn unblocks release } }`);
  expect(r.errors).toBeUndefined();
  return (r.data!['readyWork'] as { id: string }[]).map((w) => w.id);
};
const edges = async (): Promise<string[]> =>
  (await g.cypher(`MATCH (a:Work)-[:DEPENDS_ON]->(b:Work) RETURN a.id + '>' + b.id AS e ORDER BY e`)).map((r) => String(r['e']));

describe('addDependency and removeDependency', () => {
  it('records the edge once, with a change, and both reads see it', async () => {
    const d = await must(g, 'addDependency', { id: 'slice-a', on: 'slice-b' }, 'orchestrator');
    expect(d.change!.summary).toBe('slice-a depends on slice-b');
    const again = await must(g, 'addDependency', { id: 'slice-a', on: 'slice-b' }, 'orchestrator');
    expect(again.change).toBeNull();
    expect(again.message).toBe('slice-a already depends on slice-b');
    expect(await edges()).toEqual(['slice-a>slice-b']);
    const r = await g.gql(`{ works(where: { id: { eq: "slice-b" } }) { blocks { id } dependsOn { id } } }`);
    expect(r.errors).toBeUndefined();
    expect(r.data!['works']).toEqual([{ blocks: [{ id: 'slice-a' }], dependsOn: [] }]);
  });

  it('refuses a cycle, of two or of three, and a work item on itself; nothing is written', async () => {
    await must(g, 'addDependency', { id: 'slice-a', on: 'slice-b' }, 'orchestrator');
    await must(g, 'addDependency', { id: 'slice-b', on: 'slice-c' }, 'orchestrator');
    await refused(g, 'addDependency', { id: 'slice-c', on: 'slice-a' }, 'slice-c cannot depend on slice-a: it would make a cycle (slice-a depends on slice-b, which depends on slice-c)', 'orchestrator');
    await refused(g, 'addDependency', { id: 'slice-b', on: 'slice-a' }, 'slice-b cannot depend on slice-a: it would make a cycle (slice-a depends on slice-b)', 'orchestrator');
    await refused(g, 'addDependency', { id: 'slice-d', on: 'slice-d' }, 'slice-d cannot depend on itself', 'orchestrator');
    await refused(g, 'addDependency', { id: 'slice-d', on: 'nope' }, 'on: unknown work item "nope"', 'orchestrator');
    expect(await edges()).toEqual(['slice-a>slice-b', 'slice-b>slice-c']);
    // a diamond is not a cycle
    await must(g, 'addDependency', { id: 'slice-a', on: 'slice-d' }, 'orchestrator');
    await must(g, 'addDependency', { id: 'slice-d', on: 'slice-c' }, 'orchestrator');
    expect(await edges()).toEqual(['slice-a>slice-b', 'slice-a>slice-d', 'slice-b>slice-c', 'slice-d>slice-c']);
  });

  it('removes the edge; removing it again changes nothing', async () => {
    await must(g, 'addDependency', { id: 'slice-a', on: 'slice-b' }, 'orchestrator');
    expect((await must(g, 'removeDependency', { id: 'slice-a', on: 'slice-b' }, 'orchestrator')).change!.summary).toBe('slice-a no longer depends on slice-b');
    expect((await must(g, 'removeDependency', { id: 'slice-a', on: 'slice-b' }, 'orchestrator')).message).toBe('slice-a does not depend on slice-b');
    expect(await edges()).toEqual([]);
  });
});

describe('readyWork', () => {
  it('changes when a dependency finishes: done, or merged and later', async () => {
    await must(g, 'addDependency', { id: 'slice-a', on: 'slice-b' }, 'orchestrator');
    await must(g, 'addDependency', { id: 'slice-a', on: 'slice-c' }, 'orchestrator');
    expect(await ready()).toEqual(['slice-b', 'slice-c', 'slice-d']);
    await must(g, 'setStage', { id: 'slice-b', stage: 'merged' }, 'orchestrator');
    expect(await ready()).toEqual(['slice-c', 'slice-d']);
    await must(g, 'setStage', { id: 'slice-c', stage: 'build', state: 'done' }, 'orchestrator');
    expect(await ready()).toEqual(['slice-a', 'slice-d']);
    const a = ((await g.gql(`{ readyWork { id dependsOn unblocks release } }`)).data!['readyWork'] as Record<string, unknown>[]).find((w) => w['id'] === 'slice-a');
    expect(a).toEqual({ id: 'slice-a', dependsOn: ['slice-b', 'slice-c'], unblocks: 0, release: '0.8.0' });
  });

  it('a dropped dependency does not block; a removed one neither', async () => {
    await must(g, 'addDependency', { id: 'slice-a', on: 'slice-b' }, 'orchestrator');
    await must(g, 'addDependency', { id: 'slice-d', on: 'slice-c' }, 'orchestrator');
    expect(await ready()).toEqual(['slice-b', 'slice-c']);
    await must(g, 'setStage', { id: 'slice-b', stage: 'build', state: 'dropped' }, 'orchestrator');
    expect(await ready()).toEqual(['slice-a', 'slice-c']);
    await must(g, 'removeDependency', { id: 'slice-d', on: 'slice-c' }, 'orchestrator');
    expect(await ready()).toEqual(['slice-a', 'slice-c', 'slice-d']);
  });

  it('leaves out what somebody holds, what waits, is blocked or paused, and what is merged; queued is free again', async () => {
    await must(g, 'claimWork', { id: 'slice-a', agent: 'builder-1' }, 'builder-1');
    await must(g, 'setStage', { id: 'slice-b', stage: 'design', state: 'waiting', on: 'owner' }, 'orchestrator');
    await must(g, 'setStage', { id: 'slice-c', stage: 'merged' }, 'orchestrator');
    await must(g, 'setStage', { id: 'slice-d', stage: 'build', state: 'paused' }, 'orchestrator');
    expect(await ready()).toEqual([]);
    await must(g, 'setStage', { id: 'slice-a', stage: 'build', state: 'queued' }, 'orchestrator');
    expect(await ready()).toEqual(['slice-a']);
  });

  it('counts the open work a ready item unblocks', async () => {
    await must(g, 'addDependency', { id: 'slice-a', on: 'slice-d' }, 'orchestrator');
    await must(g, 'addDependency', { id: 'slice-b', on: 'slice-d' }, 'orchestrator');
    const r = (await g.gql(`{ readyWork { id unblocks } }`)).data!['readyWork'] as { id: string; unblocks: number }[];
    expect(r).toEqual([
      { id: 'slice-c', unblocks: 0 },
      { id: 'slice-d', unblocks: 2 },
    ]);
  });
});

describe('the pure rules', () => {
  it('says a cycle in words, and what claimed and finished mean', () => {
    expect(cycleWords(['b', 'c', 'a'])).toBe('b depends on c, which depends on a');
    expect(isClaimed({ claimedAt: '2026-12-30T10:00:00Z', state: 'running' })).toBe(true);
    expect(isClaimed({ claimedAt: '2026-12-30T10:00:00Z', state: 'queued' })).toBe(false);
    expect(isClaimed({ state: 'running' })).toBe(false);
    // the lease rule (src/graph/claims.ts): a live lease holds it whatever the state, a lapsed one does not, an ended one falls back to the plain claim
    const now = new Date('2026-12-30T12:00:00Z');
    const lease = { claimedAt: '2026-12-30T10:00:00Z', state: 'queued', leaseAgent: 'builder-1', leaseSession: 'S1' };
    expect(isClaimed({ ...lease, leaseUntil: '2026-12-30T12:30:00Z' }, now)).toBe(true);
    expect(isClaimed({ ...lease, state: 'running', leaseUntil: '2026-12-30T11:30:00Z' }, now)).toBe(false);
    expect(isClaimed({ ...lease, state: 'running', leaseUntil: '2026-12-30T12:30:00Z', leaseEnded: '2026-12-30T11:00:00Z' }, now)).toBe(true);
    expect(isFinished({ stage: 'fix', state: 'running' })).toBe(false);
    expect(isFinished({ stage: 'merged', state: 'running' })).toBe(true);
    expect(isFinished({ stage: 'brief', state: 'dropped' })).toBe(true);
    expect(isFinished({ stage: 'brief', state: 'running', archived: true })).toBe(true);
  });
});
