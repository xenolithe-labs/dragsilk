// Agent sessions as records (I-120) and exclusive claims with a lease (I-121), on a synthetic graph.
// The clock is injected through app.clock: nothing sleeps. design/open-source/features/sessions-leases.md
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { claimNow, claimOf } from '../../src/graph/claims.ts';
import { read } from '../../src/graph/core.ts';
import { openGraph, reset, type Graph } from './helper.ts';
import { lit, must, releases } from './kit.ts';

let g: Graph;
let clock = Date.parse('2026-12-30T12:00:00.000Z');
const at = (iso: string): void => {
  clock = Date.parse(iso);
};

beforeAll(() => {
  g = openGraph();
  g.app.clock = () => new Date(clock);
});
beforeEach(async () => {
  at('2026-12-30T12:00:00.000Z');
  await reset(g.driver);
  await releases(g);
  await must(g, 'newWork', { id: 'slice-a', title: 'A', release: '0.8.0' }, 'orchestrator');
});
afterAll(async () => {
  delete g.app.clock;
  await g.close();
});

/** A mutation whose caller carries a session (kit.ts `call` sends only by and clientKey). */
async function as(by: string, session: string | null, name: string, args: Record<string, unknown>): Promise<{ message: string | null; errors: string[] }> {
  const caller = session ? { by, session } : { by };
  const argText = Object.entries({ ...args, caller }).map(([k, v]) => `${k}: ${lit(v)}`).join(', ');
  const r = await g.gql(`mutation { ${name}(${argText}) { ok message } }`, undefined, false);
  return { message: ((r.data?.[name] as { message: string | null } | null) ?? null)?.message ?? null, errors: (r.errors ?? []).map((e) => e.message) };
}
const ok = async (...a: Parameters<typeof as>): Promise<string | null> => {
  const r = await as(...a);
  expect(r.errors, `${a[2]} by ${a[0]}`).toEqual([]);
  return r.message;
};
const lease = async () => (await g.cypher(`MATCH (w:Work {id: 'slice-a'}) RETURN w.leaseAgent AS agent, w.leaseSession AS session, w.leaseMinutes AS minutes, toString(w.leaseUntil) AS until, w.leaseEnded IS NOT NULL AS ended`))[0]!;
const claim = () => read(g.app, (tx) => claimNow(tx, 'slice-a', clock));

describe('exclusive claims with a lease', () => {
  it('refuses a second claim while the lease holds, and accepts it after expiry; nothing of the first claim is deleted', async () => {
    const msg = await ok('builder-1', 'S1', 'claimWork', { id: 'slice-a', agent: 'builder-1', model: 'opus' });
    expect(msg).toContain('lease until 2026-12-30T13:00:00Z (60 minutes');
    expect(await lease()).toEqual({ agent: 'builder-1', session: 'S1', minutes: 60, until: '2026-12-30T13:00:00Z', ended: false });
    expect(await claim()).toMatchObject({ kind: 'lease', claimed: true, agent: 'builder-1', session: 'S1', minutesLeft: 60 });

    at('2026-12-30T12:18:00.000Z');
    const changesBefore = (await g.cypher(`MATCH (c:Change) RETURN count(c) AS n`))[0]!['n'];
    for (const [by, session] of [['builder-2', 'S2'], ['builder-2', null]] as const) {
      const r = await as(by, session, 'claimWork', { id: 'slice-a', agent: by });
      expect(r.errors).toEqual([
        'slice-a is claimed by builder-1 (session S1) until 2026-12-30T13:00:00Z (lease; 42 minutes left). Nothing was changed. Wait for the lease to lapse, or ask the holder to hand back (dragsilk handback slice-a).',
      ]);
    }
    expect((await g.cypher(`MATCH (c:Change) RETURN count(c) AS n`))[0]!['n']).toBe(changesBefore);
    expect((await g.cypher(`MATCH (s:Session {id: 'S2'}) RETURN s`))).toEqual([]);

    at('2026-12-30T13:00:00.001Z');
    expect(await claim()).toMatchObject({ kind: 'lapsed', claimed: false, agent: 'builder-1', until: '2026-12-30T13:00:00Z' });
    await ok('builder-2', 'S2', 'claimWork', { id: 'slice-a', agent: 'builder-2' });
    expect(await lease()).toMatchObject({ agent: 'builder-2', session: 'S2', until: '2026-12-30T14:00:00.001Z', ended: false });
    const agents = await g.cypher(`MATCH (:Work {id: 'slice-a'})-[:WORKED_BY]->(a) RETURN a.id AS id ORDER BY id`);
    expect(agents).toEqual([{ id: 'builder-1' }, { id: 'builder-2' }]);
    const notes = await g.cypher(`MATCH (n:Note)-[:NOTE_ON]->(:Work {id: 'slice-a'}) RETURN n.text AS text ORDER BY n.id`);
    expect(notes.map((n) => n['text'])).toEqual(['claimed', 'claimed; took over from builder-1 (lease lapsed at 2026-12-30T13:00:00Z)']);
    expect((await g.cypher(`MATCH (s:Session {id: 'S1'}) RETURN s.agent AS agent`))).toEqual([{ agent: 'builder-1' }]);
  });

  it('any write of the holding session renews the lease, and so does renewLease; nobody else may renew', async () => {
    await ok('builder-1', 'S1', 'claimWork', { id: 'slice-a', agent: 'builder-1', lease: 30 });
    expect((await lease())['until']).toBe('2026-12-30T12:30:00Z');

    at('2026-12-30T12:25:00.000Z');
    await ok('builder-1', 'S1', 'addNote', { id: 'slice-a', section: 'log', text: 'still here' });
    expect((await lease())['until']).toBe('2026-12-30T12:55:00Z');

    // a write without the session (or by another session) renews nothing
    at('2026-12-30T12:40:00.000Z');
    await ok('builder-1', null, 'recordCheck', { id: 'slice-a', name: 'gates', result: 'pass' });
    expect((await lease())['until']).toBe('2026-12-30T12:55:00Z');

    at('2026-12-30T12:50:00.000Z');
    expect((await as('builder-2', 'S2', 'renewLease', { id: 'slice-a' })).errors[0]).toMatch(/^slice-a is claimed by builder-1 \(session S1\) until 2026-12-30T12:55:00Z/);
    await ok('builder-1', 'S1', 'renewLease', { id: 'slice-a', minutes: 120 });
    expect(await lease()).toMatchObject({ minutes: 120, until: '2026-12-30T14:50:00Z' });

    // after a lapse nobody took it: the holder's next write renews it again
    at('2026-12-30T15:00:00.000Z');
    expect((await claim())!.kind).toBe('lapsed');
    await ok('builder-1', 'S1', 'setStage', { id: 'slice-a', stage: 'build' });
    expect((await lease())['until']).toBe('2026-12-30T17:00:00Z');
  });

  it("today's claim keeps working: no session, no lease, not exclusive; --lease without a session is held by the agent name", async () => {
    await ok('builder-1', null, 'claimWork', { id: 'slice-a', agent: 'builder-1' });
    expect(await lease()).toEqual({ agent: null, session: null, minutes: null, until: null, ended: false });
    expect(await claim()).toMatchObject({ kind: 'open', claimed: true, agent: 'builder-1' });
    await ok('builder-2', null, 'claimWork', { id: 'slice-a', agent: 'builder-2' });

    await ok('builder-2', null, 'claimWork', { id: 'slice-a', agent: 'builder-2', lease: 10 });
    expect(await lease()).toMatchObject({ agent: 'builder-2', session: null, until: '2026-12-30T12:10:00Z' });
    expect((await as('builder-3', null, 'claimWork', { id: 'slice-a', agent: 'builder-3' })).errors[0]).toMatch(/^slice-a is claimed by builder-2 until/);
    // the holder claims again without asking: the lease is kept and renewed
    at('2026-12-30T12:05:00.000Z');
    await ok('builder-2', null, 'claimWork', { id: 'slice-a', agent: 'builder-2' });
    expect((await lease())['until']).toBe('2026-12-30T12:15:00Z');
  });

  it('hand back ends the lease (kept, with its end) and the work is claimable at once', async () => {
    await ok('builder-1', 'S1', 'claimWork', { id: 'slice-a', agent: 'builder-1' });
    await ok('builder-1', 'S1', 'handBack', { id: 'slice-a', summary: 'done' });
    expect(await lease()).toMatchObject({ agent: 'builder-1', session: 'S1', until: '2026-12-30T13:00:00Z', ended: true });
    expect((await claim())!.kind).toBe('none');
    await ok('builder-2', 'S2', 'claimWork', { id: 'slice-a', agent: 'builder-2' });
    expect(await lease()).toMatchObject({ agent: 'builder-2', ended: false });
  });

  it('claimOf is a pure function of the facts and the time', () => {
    const f = { work: 'w', state: 'running', claimed: true, leaseAgent: 'a', leaseSession: null, leaseUntil: '2026-12-30T13:00:00Z', untilMs: Date.parse('2026-12-30T13:00:00Z'), ended: false, openAgent: 'a' };
    expect(claimOf(f, '2026-12-30T12:59:01Z')).toMatchObject({ kind: 'lease', claimed: true, minutesLeft: 1 });
    expect(claimOf(f, '2026-12-30T13:00:00Z')).toMatchObject({ kind: 'lapsed', claimed: false, minutesLeft: 0 });
    expect(claimOf({ ...f, ended: true }, 0)).toMatchObject({ kind: 'open', claimed: true });
    expect(claimOf({ ...f, ended: true, state: 'waiting' }, 0)).toMatchObject({ kind: 'none', claimed: false });
  });
});

describe('agent sessions as records', () => {
  it('a session links to its writes, records agent, model, start and last seen, and derives the work it touched', async () => {
    await must(g, 'newWork', { id: 'slice-b', title: 'B', release: '0.8.0' }, 'orchestrator');
    await ok('builder-1', 'S1', 'claimWork', { id: 'slice-a', agent: 'builder-1', model: 'opus' });
    at('2026-12-30T12:10:00.000Z');
    await ok('builder-1', 'S1', 'recordCheck', { id: 'slice-b', name: 'gates', result: 'pass' });
    await ok('builder-1', null, 'addNote', { id: 'slice-a', section: 'log', text: 'no session' });

    const linked = await g.cypher(`MATCH (c:Change)-[:IN_SESSION]->(:Session {id: 'S1'}) MATCH (c)-[:CHANGED]->(w:Work) RETURN c.action AS action, w.id AS work ORDER BY c.n`);
    expect(linked).toEqual([{ action: 'work.claim', work: 'slice-a' }, { action: 'work.check', work: 'slice-b' }]);
    expect((await g.cypher(`MATCH (s:Session {id: 'S1'})-[:SESSION_OF]->(a:Agent) RETURN s.agent AS agent, s.model AS model, toString(s.startedAt) AS started, toString(s.lastSeen) AS last, a.id AS of`))).toEqual([
      { agent: 'builder-1', model: 'opus', started: '2026-12-30T12:00:00Z', last: '2026-12-30T12:10:00Z', of: 'builder-1' },
    ]);
    const r = await g.gql(`{ agentSession(id: "S1") { id agent model changes work } workClaim(id: "slice-a") { kind agent session minutesLeft } }`);
    expect(r.errors).toBeUndefined();
    expect(r.data).toEqual({
      agentSession: { id: 'S1', agent: 'builder-1', model: 'opus', changes: 2, work: ['slice-a', 'slice-b'] },
      // the session's check on slice-b at 12:10 renewed its lease on slice-a too: 60 minutes from 12:10
      workClaim: { kind: 'lease', agent: 'builder-1', session: 'S1', minutesLeft: 60 },
    });
  });

  it('refuses a session id that is a path, and a session another agent owns', async () => {
    expect((await as('builder-1', '/Users/x/wt', 'addNote', { id: 'slice-a', section: 'log', text: 'x' })).errors).toEqual(['"caller.session" must be 1 to 128 letters, digits and . _ : - (a session id, never a path)']);
    await ok('builder-1', 'S1', 'addNote', { id: 'slice-a', section: 'log', text: 'x' });
    expect((await as('builder-2', 'S1', 'addNote', { id: 'slice-a', section: 'log', text: 'y' })).errors).toEqual(['session "S1" belongs to agent builder-1, not builder-2. Nothing was changed. Give each agent its own DRAGSILK_SESSION.']);
  });
});
