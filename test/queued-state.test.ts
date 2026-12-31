// A state for "nobody assigned" (item I-132, feature 3): `queued` is a work state of its own (it was `paused` with the words "not started").
// Valid in `dragsilk stage`, in the API, shown with its own glyph and word, counted in its own group on the Work page, never "idle", and named by the
// doctor among the commands that clear a stale work item. A record is never migrated.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setFactsClock } from '../src/graph/work-facts.ts';
import { STATES } from '../src/lib/types.ts';
import type { StateResponse, WorkRow } from '../src/lib/types.ts';
import { workGroups } from '../web/src/derive.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { must, releases } from './graph/kit.ts';
import { cleanup, startTestServer, track, type TestServer } from './helpers.ts';

let g: Graph;
let S: TestServer;
beforeAll(async () => {
  g = openGraph();
  S = await startTestServer();
});
afterAll(async () => {
  setFactsClock();
  await S.close();
  await g.close();
  cleanup();
});
beforeEach(async () => {
  await reset(g.driver, 140);
  await releases(g);
});

const mk = async (id: string): Promise<void> => {
  await must(g, 'newWork', { id, title: `Work ${id}`, release: '0.8.0' }, 'orchestrator');
};

describe('the state', () => {
  it('is one of the states, in the API enum and in the command line', () => {
    expect(STATES).toContain('queued');
  });

  it('`dragsilk stage <slug> <stage> --state queued` sets it; `dragsilk show` and `dragsilk list work` say queued; a bad state names it among the valid ones', async () => {
    await mk('later-one');
    const r = await track(S, 'stage', 'later-one', 'brief', '--state', 'queued', '--note', 'nobody has this yet');
    expect(r.code).toBe(0);
    expect((await track(S, 'show', 'later-one')).out).toMatch(/^state: queued$/m);
    expect((await track(S, 'list', 'work')).out).toMatch(/later-one .*\bqueued\b/);
    const bad = await track(S, 'stage', 'later-one', 'brief', '--state', 'nobody');
    expect(bad.code).not.toBe(0);
    expect(bad.err + bad.out).toMatch(/queued/);
    const typed = (await g.cypher(`MATCH (w:Work {id: 'later-one'}) RETURN w.state AS s, w.waitingOn AS on`))[0]!;
    expect(typed).toEqual({ s: 'queued', on: null });
  });

  it('the API accepts it and the work query returns it', async () => {
    await mk('api-one');
    await must(g, 'setStage', { id: 'api-one', stage: 'brief', state: 'queued' }, 'orchestrator');
    const r = await g.gql(`{ works(where: { state: { eq: "queued" } }) { id state } }`);
    expect(r.errors).toBeUndefined();
    expect((r.data as { works: { id: string; state: string }[] }).works).toEqual([{ id: 'api-one', state: 'queued' }]);
  });

  it('claiming a queued item sets it running again; a stage call without --state leaves it queued', async () => {
    await mk('claim-me');
    await must(g, 'setStage', { id: 'claim-me', stage: 'brief', state: 'queued' }, 'orchestrator');
    await must(g, 'setStage', { id: 'claim-me', stage: 'design' }, 'orchestrator');
    expect((await g.cypher(`MATCH (w:Work {id: 'claim-me'}) RETURN w.state AS s`))[0]!['s']).toBe('queued');
    await must(g, 'claimWork', { id: 'claim-me', agent: 'builder-1' }, 'builder-1');
    expect((await g.cypher(`MATCH (w:Work {id: 'claim-me'}) RETURN w.state AS s`))[0]!['s']).toBe('running');
  });
});

describe('handback', () => {
  it('is unchanged: it marks the work waiting on an agent for the orchestrator, and never sets queued itself (a queued item that is handed back is waiting on an agent)', async () => {
    await mk('hand-me');
    await must(g, 'setStage', { id: 'hand-me', stage: 'brief', state: 'queued' }, 'orchestrator');
    await must(g, 'handBack', { id: 'hand-me', summary: 'nothing done' }, 'builder-1');
    const r = (await g.cypher(`MATCH (w:Work {id: 'hand-me'}) RETURN w.state AS s, w.waitingOn AS on`))[0]!;
    expect(r).toEqual({ s: 'waiting', on: 'agent' });
  });
});

describe('the doctor', () => {
  it('never calls a queued item idle (nobody is meant to be on it), and names queued among the commands that clear a stale one', async () => {
    await mk('queued-old');
    await mk('running-old');
    await must(g, 'claimWork', { id: 'running-old', agent: 'builder-1' }, 'builder-1');
    await must(g, 'setStage', { id: 'queued-old', stage: 'brief', state: 'queued' }, 'orchestrator');
    setFactsClock(() => Date.now() + 10 * 24 * 3_600_000);
    const d = JSON.parse((await track(S, 'doctor', '--json')).out) as { lists: { key: string; lines: { id: string | null; command: string | null }[] }[] };
    const idle = d.lists.find((l) => l.key === 'work-idle')!;
    expect(idle.lines.map((x) => x.id)).toEqual(['running-old']);
    expect(idle.lines[0]!.command).toMatch(/--state queued/);
    setFactsClock();
  });
});

describe('the page', () => {
  const row = (over: Partial<WorkRow>): WorkRow => ({ id: 'w', title: 'W', stage: 'brief', state: 'running', waiting_on: '', waiting_note: '', release: '0.8.0', updated: '2026-12-29T10:00:00Z', checks: [], reviews: [], sections: [], ...over }) as unknown as WorkRow;
  const s = { work: [], decisions: [], pending: [], releases: [{ id: '0.8.0' }] } as unknown as StateResponse;

  it('the Work page counts queued work in a group of its own, apart from paused', () => {
    const rows = [row({ id: 'a', state: 'queued' }), row({ id: 'b', state: 'queued' }), row({ id: 'c', state: 'paused' }), row({ id: 'd', state: 'running' })];
    const groups = workGroups(s, rows);
    const by = (k: string) => groups.find((x) => x.key === k)?.rows.map((r) => r.id);
    expect(groups.find((x) => x.key === 'queued')!.title).toBe('Queued, nobody assigned');
    expect(by('queued')).toEqual(['a', 'b']);
    expect(by('stuck')).toEqual(['c']);
    expect(by('run')).toEqual(['d']);
  });
});
