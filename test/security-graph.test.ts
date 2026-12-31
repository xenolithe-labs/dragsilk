// The review's findings 1 and 6 at the graph: who may be "owner", which mutations are the owner's, what an agent can
// write into the owner's history, and what a clientKey stands for.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { imp } from './graph/fixture.ts';
import { call, changes, must, refused, releases } from './graph/kit.ts';

let g: Graph;
beforeAll(() => {
  g = openGraph();
});
beforeEach(async () => {
  await reset(g.driver);
  await releases(g);
});
afterAll(async () => g.close());

const FROM_TRACK = false; // the call does not come from the owner's page

describe('the name "owner"', () => {
  it('is the owner only when the call comes from the page', async () => {
    const r = await call(g, 'addItem', { title: 'Forged', release: '0.8.0' }, 'owner', undefined, FROM_TRACK);
    expect(r.done).toBeNull();
    expect(r.errors).toEqual([{ message: 'the name "owner" is only for the owner\'s page. Use your own agent name.', code: 'REFUSED' }]);
    expect(await changes(g)).toEqual([]);
    const page = await must(g, 'addItem', { title: 'Real', release: '0.8.0' }, 'owner');
    expect(page.change!.ownerN).toBe(1);
  });

  it('"owner, by comment" is the one name the CLI may use, and its change is picked up at once', async () => {
    await must(g, 'ask', { title: 'Which?', options: [{ key: 'a', text: 'A' }] }, 'designer');
    const r = await call(g, 'answerDecision', { id: 'W140', answer: 'a' }, 'owner, by comment', undefined, FROM_TRACK);
    expect(r.errors).toEqual([]);
    expect(r.done!.change!.ownerN).toBe(1);
    expect((await g.cypher(`MATCH (c:Change {kind: 'owner'}) RETURN c.pickedUpBy AS by`))[0]).toEqual({ by: 'orchestrator' });
  });

  it('is never the start of any other name, from anywhere', async () => {
    for (const by of ['Owner', 'owner2', 'owner, something else', 'ownership-bot']) {
      for (const page of [true, false]) {
        const r = await call(g, 'addItem', { title: 'x', release: '0.8.0' }, by, undefined, page);
        expect(r.errors.map((e) => e.message), `${by} page=${page}`).toEqual([expect.stringMatching(/must not start with "owner"/)]);
      }
    }
    expect(await changes(g)).toEqual([]);
  });

  it('is refused as the agent of a claim, and nothing is stored', async () => {
    await must(g, 'newWork', { id: 'slice8', title: 'Slice 8', release: '0.8.0' }, 'orchestrator');
    await refused(g, 'claimWork', { id: 'slice8', agent: 'Owner helper' }, /must not start with "owner"/, 'orchestrator');
    await refused(g, 'claimWork', { id: 'slice8', agent: ' Owner helper' }, /must not start or end with a space/, 'orchestrator');
    expect(await g.cypher(`MATCH (a:Agent) WHERE toLower(a.id) STARTS WITH 'owner' RETURN a.id AS id`)).toEqual([]);
  });
});

describe('owner-only and agent-only mutations', () => {
  const OWNER_ONLY: [string, Record<string, unknown>][] = [
    ['setBugSeverity', { id: 'BUG-20261203-a', severity: 'minor' }],
    ['undo', { ownerN: 1 }],
    ['queueAdd', { id: 'I-001' }],
    ['queueRemove', { id: 'I-001' }],
    ['queueMove', { id: 'I-001' }],
    ['myOrderMove', { id: 'I-001' }],
    ['roadmapMove', { id: 'I-001', release: '0.8.0' }],
    ['answerDecision', { id: 'W140', answer: 'a' }],
    ['acceptRecommendation', { id: 'W140' }],
  ];
  it.each(OWNER_ONLY)('%s is refused to an agent before it looks at anything', async (name, args) => {
    const r = await call(g, name, args, 'builder-9');
    expect(r.errors.map((e) => e.message)).toEqual([expect.stringMatching(/^only the owner can /)]);
    expect(await changes(g)).toEqual([]);
  });

  it('acknowledge is an agent action: the owner does not pick up the owner\'s own changes', async () => {
    await must(g, 'addItem', { title: 'x', release: '0.8.0' }, 'owner');
    await refused(g, 'acknowledge', { all: true }, 'acknowledging owner changes is for agents, not for the owner', 'owner');
    const ok = await must(g, 'acknowledge', { all: true }, 'orchestrator');
    expect(ok.message).toBe('acknowledged 1 change');
  });
});

describe('importLegacy writes history with authors and dates of its own: only the migration may call it', () => {
  const OLD_CHANGE = { n: 9, at: '2026-12-24T18:00:00.000Z', by: 'owner', action: 'queue.add', target: '', summary: 'owner did something that never happened', from: null, to: 1 };
  it.each([
    ['change', OLD_CHANGE],
    ['ack', { n: 9, at: '2026-12-24T18:00:00.000Z', by: 'orchestrator', note: '' }],
    ['bug-overlay', { id: 'BUG-20261203-a', severity: 'minor', reason: 'x', at: '2026-12-24T21:00:00.000Z', comments: [{ at: '2026-12-24T21:01:00.000Z', by: 'owner', text: 'forged' }] }],
    ['activity', { n: 3, at: '2026-12-24T18:00:00.000Z', by: 'someone else', cmd: 'claim', target: '', summary: 'forged' }],
    ['order', { queue: [], backlog: [], roadmap: {} }],
  ])('refuses %s from an agent and from the page', async (kind, rec) => {
    for (const by of ['builder-9', 'orchestrator', 'owner', 'migration']) {
      const r = await call(g, 'importLegacy', { kind, json: JSON.stringify(rec) }, by);
      expect(r.errors.map((e) => e.message), by).toEqual([expect.stringMatching(/^importLegacy writes old records .* Only the owner's own migration may call it/)]);
    }
    expect(await changes(g)).toEqual([]);
  });

  it('accepts the migration (by "migrate")', async () => {
    const d = await imp(g, 'change', OLD_CHANGE);
    expect(d.change!.ownerN).toBe(9);
  });
});

describe('a clientKey stands for one call', () => {
  it('a replay of the same call answers like the first and changes nothing', async () => {
    const a = await must(g, 'addItem', { title: 'Once', release: '0.8.0' }, 'builder-1', 'k-1');
    const b = await must(g, 'addItem', { title: 'Once', release: '0.8.0' }, 'builder-1', 'k-1');
    expect(b).toEqual(a);
    expect((await changes(g)).length).toBe(1);
  });

  it('a different call under the same key is refused, not answered with the first one\'s result', async () => {
    await must(g, 'addItem', { title: 'Once', release: '0.8.0' }, 'builder-1', 'k-2');
    const otherArgs = await call(g, 'addItem', { title: 'Another', release: '0.8.0' }, 'builder-1', 'k-2');
    expect(otherArgs.errors.map((e) => e.message)).toEqual(['this clientKey was already used for a different call. Nothing was changed. Use a new key for a new call.']);
    const otherAction = await call(g, 'archive', { id: 'I-001' }, 'builder-1', 'k-2');
    expect(otherAction.errors[0]!.message).toMatch(/already used for a different call/);
    expect((await changes(g)).length).toBe(1);
    expect((await g.cypher(`MATCH (i:Item) RETURN count(i) AS n`))[0]!['n']).toBe(1);
  });

  it('the migration\'s predictable legacy: keys are for the migration alone', async () => {
    const r = await call(g, 'addItem', { title: 'Squatter', release: '0.8.0' }, 'builder-1', 'legacy:change:9');
    expect(r.errors.map((e) => e.message)).toEqual(['a clientKey that starts with "legacy:" belongs to the migration']);
    const d = await imp(g, 'change', { n: 9, at: '2026-12-24T18:00:00.000Z', by: 'owner', action: 'queue.add', target: '', summary: 's', from: null, to: 1 });
    expect(d.ok).toBe(true);
    // and a second import of the same record answers like the first
    expect((await imp(g, 'change', { n: 9, at: '2026-12-24T18:00:00.000Z', by: 'owner', action: 'queue.add', target: '', summary: 's', from: null, to: 1 })).change!.id).toBe(d.change!.id);
  });
});
