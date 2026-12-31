// An answered decision flips the work that waited on it (item I-132, feature 2): a work item typed `waiting` on the owner whose waiting note or
// ABOUT link names W-numbers is shown as waiting on the agent's next step once every one of them is answered (and none is still open). Derived on
// read in src/graph/turns.ts; the typed `waitingOn` stays `owner`. Real database, the real command for `dragsilk show`.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadTurns, effectiveWaitingOn } from '../src/graph/turns.ts';
import { read } from '../src/graph/core.ts';
import { answeredWords, turnChipLabel, turnReason } from '../src/lib/turns.ts';
import { agentReplyWord } from '../web/src/derive.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { must, releases } from './graph/kit.ts';
import { cleanup, startTestServer, track, type TestServer } from './helpers.ts';

let g: Graph;
let S: TestServer | null = null;
beforeAll(() => {
  g = openGraph();
});
afterAll(async () => {
  await S?.close();
  await g.close();
  cleanup();
});
beforeEach(async () => {
  await reset(g.driver, 140);
  await releases(g);
});

const AGENT = 'builder-1';
const turnOfId = async (id: string) => (await read(g.app, (tx) => loadTurns(tx))).find((t) => t.id === id) ?? null;
const ask = async (about?: string): Promise<string> => (await must(g, 'ask', { title: 'Which way?', options: [{ key: 'a', text: 'First' }, { key: 'b', text: 'Second' }], ...(about ? { about: [about] } : {}) }, AGENT)).id!;
const waits = async (slug: string, note: string): Promise<void> => {
  await must(g, 'newWork', { id: slug, title: 'A slice', release: '0.8.0' }, AGENT);
  await must(g, 'claimWork', { id: slug, agent: AGENT }, AGENT);
  await must(g, 'setStage', { id: slug, stage: 'build', state: 'waiting', on: 'owner', note }, AGENT);
};
const answer = (id: string): Promise<unknown> => must(g, 'answerDecision', { id, answer: 'a' });
const typedOf = async (id: string): Promise<{ state: string; on: string }> => {
  const r = (await g.cypher(`MATCH (w:Work {id: $id}) RETURN w.state AS state, w.waitingOn AS on`, { id }))[0]!;
  return { state: String(r['state']), on: String(r['on']) };
};

describe('one W answered', () => {
  it('flips the work to the agent\'s next step; the typed value stays owner; the date is the answer\'s', async () => {
    const d = await ask();
    await waits('slice-1', `waiting for ${d}`);
    expect(await turnOfId('slice-1')).toMatchObject({ who: 'owner', cause: 'typed' });
    await answer(d);
    const t = (await turnOfId('slice-1'))!;
    expect(t).toMatchObject({ kind: 'work', who: 'agent', cause: 'decision-answered', typedWaitingOn: 'owner', answeredIds: [d], commentId: null });
    const answeredAt = String((await g.cypher(`MATCH (d:Decision {id: $d}) RETURN toString(d.answeredAt) AS at`, { d }))[0]!['at']);
    expect(Date.parse(t.since!)).toBe(Date.parse(answeredAt));
    expect(effectiveWaitingOn('owner', t)).toBe('agent');
    expect(await typedOf('slice-1')).toEqual({ state: 'waiting', on: 'owner' }); // as typed, never overwritten
  });

  it('a decision that is ABOUT the work counts without the note naming it', async () => {
    await waits('slice-2', 'needs your word');
    const d = await ask('slice-2');
    expect((await turnOfId('slice-2'))!.who).toBe('owner');
    await answer(d);
    expect(await turnOfId('slice-2')).toMatchObject({ who: 'agent', cause: 'decision-answered', answeredIds: [d] });
  });

  it('reopening the decision gives the turn back to the owner', async () => {
    const d = await ask();
    await waits('slice-3', `waiting for ${d}`);
    await answer(d);
    expect((await turnOfId('slice-3'))!.who).toBe('agent');
    await g.cypher(`MATCH (d:Decision {id: $d}) SET d.status = 'open'`, { d });
    expect(await turnOfId('slice-3')).toMatchObject({ who: 'owner', cause: 'typed' });
  });

  it('the work that waits on an agent, or has no W in the note, is not touched', async () => {
    const d = await ask();
    await answer(d);
    await waits('plain', 'a quiet note');
    expect(await turnOfId('plain')).toMatchObject({ who: 'owner', cause: 'typed' });
    await must(g, 'newWork', { id: 'on-agent', title: 'B', release: '0.8.0' }, AGENT);
    await must(g, 'setStage', { id: 'on-agent', stage: 'build', state: 'waiting', on: 'agent', note: `after ${d}` }, AGENT);
    expect(await turnOfId('on-agent')).toBeNull();
  });
});

describe('two W, one still open', () => {
  it('stays the owner\'s until both are answered; then flips, naming both, dated by the later answer', async () => {
    const first = await ask();
    const second = await ask();
    await waits('slice-4', `waiting for ${first} and ${second}`);
    await answer(first);
    expect(await turnOfId('slice-4')).toMatchObject({ who: 'owner', cause: 'typed' });
    await answer(second);
    const t = (await turnOfId('slice-4'))!;
    expect(t).toMatchObject({ who: 'agent', cause: 'decision-answered', answeredIds: [first, second] });
    expect(answeredWords(t)).toMatch(new RegExp(`^${first} and ${second} were answered, the last on \\d+ \\w{3}: next step is the agent's$`));
  });

  it('an open decision ABOUT the work that the note does not name also holds it', async () => {
    const named = await ask();
    await waits('slice-5', `waiting for ${named}`);
    await ask('slice-5');
    await answer(named);
    expect(await turnOfId('slice-5')).toMatchObject({ who: 'owner', cause: 'typed' });
  });
});

describe('a W named in the note but answered before the work started waiting', () => {
  it('is history, not something it waits for: it does not flip the work, and does not hold it either', async () => {
    const old = await ask();
    await answer(old);
    await waits('slice-6', `${old} was settled earlier; now a review is needed`);
    expect(await turnOfId('slice-6')).toMatchObject({ who: 'owner', cause: 'typed' }); // nothing it waits on is answered
    const fresh = await ask();
    await must(g, 'setStage', { id: 'slice-6', stage: 'build', state: 'waiting', on: 'owner', note: `${old} was settled; waiting for ${fresh}` }, AGENT);
    expect((await turnOfId('slice-6'))!.who).toBe('owner'); // fresh is open
    await answer(fresh);
    expect(await turnOfId('slice-6')).toMatchObject({ who: 'agent', cause: 'decision-answered', answeredIds: [fresh] });
  });
});

describe('a W-number inside a URL or after # is not a decision the work waits on', () => {
  it('does not flip on W12 in a link, flips on a plain W12', async () => {
    const d = await ask();
    await waits('slice-9', `context at https://example.invalid/page?id=${d} and #${d}, still waiting for a review`);
    await answer(d);
    expect(await turnOfId('slice-9')).toMatchObject({ who: 'owner', cause: 'typed' });
    await must(g, 'setStage', { id: 'slice-9', stage: 'build', state: 'waiting', on: 'owner', note: `see https://example.invalid/${d}; waiting for the answer to ${d}` }, AGENT);
    // re-staged after the answer: the answer is now history (the work was set to waiting later)
    expect(await turnOfId('slice-9')).toMatchObject({ who: 'owner', cause: 'typed' });
    const e = await ask();
    await must(g, 'setStage', { id: 'slice-9', stage: 'build', state: 'waiting', on: 'owner', note: `see https://example.invalid/${e}; waiting for ${e}` }, AGENT);
    await answer(e);
    expect(await turnOfId('slice-9')).toMatchObject({ who: 'agent', cause: 'decision-answered', answeredIds: [e] });
  });
});

describe('a comment after the answer', () => {
  it('a later agent comment on the work hands the turn back to the owner (the latest comment decides)', async () => {
    const d = await ask();
    await waits('slice-7', `waiting for ${d}`);
    await answer(d);
    await must(g, 'comment', { id: 'slice-7', text: 'one more thing' }, AGENT);
    expect(await turnOfId('slice-7')).toMatchObject({ who: 'owner', cause: 'agent-reply' });
  });
});

describe('the words', () => {
  it('the sentence, the chip and the reason', () => {
    const t = { cause: 'decision-answered' as const, who: 'agent' as const, since: '2026-12-29T10:00:00.000Z', answeredIds: ['W140'] };
    expect(answeredWords(t)).toBe("W140 was answered on 29 Dec: next step is the agent's");
    expect(turnReason(t, '14:06')).toBe("W140 was answered on 29 Dec: next step is the agent's");
    expect(turnChipLabel(t, '14:06')).toBe("Agent's turn: your answer 14:06");
    expect(agentReplyWord({ state: 'waiting', waiting_on: 'owner', waiting_on_effective: 'agent', turn: t })).toBe("Answered, the agent's next step");
  });
});

describe('dragsilk show', () => {
  it('prints the typed value, the effective one and the sentence', async () => {
    const d = await ask();
    await waits('slice-8', `waiting for ${d}`);
    await answer(d);
    S = await startTestServer();
    const r = await track(S, 'show', 'slice-8');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/waiting_on: owner/);
    expect(r.out).toMatch(/waiting_on_effective: agent/);
    expect(r.out).toMatch(new RegExp(`turn: "agent: ${d} was answered on \\d+ \\w{3}: next step is the agent's"`));
  });
});
