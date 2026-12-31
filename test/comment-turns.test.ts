// Whose turn it is (item comment-turns): a comment moves the turn. Every row of the rule in src/graph/turns.ts, against the throwaway database.
// The pure rule is also tested without a database (computeTurns).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { computeTurns } from '../src/graph/turns.ts';
import { effectiveWaitingOn, loadTurns } from '../src/graph/turns.ts';
import { read } from '../src/graph/core.ts';
import { turnChipLabel, turnReason, turnTime } from '../src/lib/turns.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { must, releases } from './graph/kit.ts';

let g: Graph;
beforeAll(() => {
  g = openGraph();
});
afterAll(async () => {
  await g.close();
});
beforeEach(async () => {
  await reset(g.driver, 140);
  await releases(g);
});

const AGENT = 'builder-1';
const turns = async () => read(g.app, (tx) => loadTurns(tx));
const turnOfId = async (id: string) => (await turns()).find((t) => t.id === id) ?? null;
const ask = async (): Promise<string> => (await must(g, 'ask', { title: 'Which way?', options: [{ key: 'a', text: 'First' }, { key: 'b', text: 'Second' }] }, AGENT)).id!;
const waitingWork = async (slug = 'slice-1', on = 'owner'): Promise<string> => {
  await must(g, 'newWork', { id: slug, title: 'A slice', release: '0.8.0' }, AGENT);
  await must(g, 'claimWork', { id: slug, agent: AGENT }, AGENT);
  await must(g, 'setStage', { id: slug, stage: 'build', state: 'waiting', on, note: 'needs your word' }, AGENT);
  return slug;
};
const say = (id: string, by: string, text = 'a comment'): Promise<unknown> => must(g, 'comment', { id, text }, by);

describe('decision: the latest comment decides', () => {
  it('no comment: the turn is the owner\'s, since the question was asked', async () => {
    const d = await ask();
    const t = await turnOfId(d);
    expect(t).toMatchObject({ kind: 'decision', who: 'owner', cause: 'no-comment', commentId: null });
    expect(t!.since).not.toBeNull();
  });
  it('the owner commented last: the agent\'s turn, with the comment that caused it', async () => {
    const d = await ask();
    const c = await say(d, 'owner', 'Why not option c?');
    const t = await turnOfId(d);
    expect(t).toMatchObject({ who: 'agent', cause: 'owner-comment', by: 'owner' });
    expect(t!.commentId).toBe((c as { id: string }).id);
  });
  it('an agent commented last: back to the owner', async () => {
    const d = await ask();
    await say(d, 'owner', 'a question');
    await say(d, AGENT, 'the answer to it');
    expect(await turnOfId(d)).toMatchObject({ who: 'owner', cause: 'agent-reply', by: AGENT });
  });
  it('two owner comments in a row stay the agent\'s turn, and since is the LATEST one', async () => {
    const d = await ask();
    await say(d, 'owner', 'first');
    const first = (await turnOfId(d))!;
    const second = (await say(d, 'owner', 'second')) as { id: string };
    const t = (await turnOfId(d))!;
    expect(t.who).toBe('agent');
    expect(t.commentId).toBe(second.id);
    expect(t.commentId).not.toBe(first.commentId);
  });
  it('the orchestrator\'s "owner, by comment" is the owner (the same rule as the feed)', async () => {
    const d = await ask();
    await must(g, 'comment', { id: d, text: 'relayed word' }, 'owner, by comment');
    expect(await turnOfId(d)).toMatchObject({ who: 'agent', by: 'owner, by comment' });
  });
  it('answered: no turn, and an owner comment that comes with the answer hands nothing over', async () => {
    const d = await ask();
    await say(d, 'owner', 'I choose a, because it is smaller');
    await must(g, 'answerDecision', { id: d, answer: 'a' });
    expect(await turnOfId(d)).toBeNull();
  });
  it('reopened: the comment that came with the old answer does not count; the turn is the owner\'s again', async () => {
    const d = await ask();
    await say(d, 'owner', 'a, because it is smaller');
    await must(g, 'answerDecision', { id: d, answer: 'a' });
    await must(g, 'editDecision', { id: d, reopen: true, context: 'More context' }, AGENT);
    expect(await turnOfId(d)).toMatchObject({ who: 'owner', cause: 'no-comment' });
    await say(d, 'owner', 'new question after the reopen');
    expect(await turnOfId(d)).toMatchObject({ who: 'agent', cause: 'owner-comment' });
  });
  it('a comment that is removed gives the turn back to the one before it', async () => {
    const d = await ask();
    await say(d, 'owner', 'q');
    await say(d, AGENT, 'a');
    const last = (await say(d, 'owner', 'another')) as { id: string };
    expect((await turnOfId(d))!.who).toBe('agent');
    // no command removes a comment (no delete verb exists), so the graph is edited directly, as a restore of an older export would
    await g.cypher(`MATCH (c:Comment {id: $id}) DETACH DELETE c`, { id: last.id });
    expect(await turnOfId(d)).toMatchObject({ who: 'owner', cause: 'agent-reply' });
  });
  it('a comment that only MENTIONS the decision (also about) does not move it', async () => {
    const d = await ask();
    const other = await ask();
    await must(g, 'comment', { id: other, text: `see ${d}` }, 'owner');
    expect((await turnOfId(d))!.who).toBe('owner');
  });
});

describe('work waiting on the owner: the typed waitingOn is the base, never overwritten', () => {
  it('no comment: effective owner, typed owner, since the work was set to waiting', async () => {
    const w = await waitingWork();
    expect(await turnOfId(w)).toMatchObject({ kind: 'work', who: 'owner', cause: 'typed', typedWaitingOn: 'owner' });
  });
  it('an owner comment on the work: effective agent; the agent\'s reply: owner again; the typed value never changes', async () => {
    const w = await waitingWork();
    await say(w, 'owner', 'what do you need exactly?');
    expect(await turnOfId(w)).toMatchObject({ who: 'agent', cause: 'owner-comment' });
    await say(w, AGENT, 'a yes or no on W-x');
    expect(await turnOfId(w)).toMatchObject({ who: 'owner', cause: 'agent-reply' });
    const typed = await g.cypher(`MATCH (w:Work {id: $id}) RETURN w.waitingOn AS on, w.state AS state`, { id: w });
    expect(typed).toEqual([{ on: 'owner', state: 'waiting' }]);
  });
  it('removing the comments restores what was typed', async () => {
    const w = await waitingWork();
    const c = (await say(w, 'owner', 'q')) as { id: string };
    expect((await turnOfId(w))!.who).toBe('agent');
    await g.cypher(`MATCH (c:Comment {id: $id}) DETACH DELETE c`, { id: c.id });
    expect(await turnOfId(w)).toMatchObject({ who: 'owner', cause: 'typed' });
  });
  it('an owner comment on an open decision that is ABOUT the work hands the work to the agent; the reply on the decision hands it back', async () => {
    const w = await waitingWork();
    const d = (await must(g, 'ask', { title: 'About the slice', options: [{ key: 'a', text: 'A' }], about: [w] }, AGENT)).id!;
    expect((await turnOfId(w))!.who).toBe('owner');
    await say(d, 'owner', 'why?');
    expect(await turnOfId(w)).toMatchObject({ who: 'agent', cause: 'owner-comment' });
    expect((await turnOfId(d))!.who).toBe('agent');
    await say(d, AGENT, 'because');
    expect(await turnOfId(w)).toMatchObject({ who: 'owner', cause: 'agent-reply' });
  });
  it('once the decision about it is answered its comments no longer move the work', async () => {
    const w = await waitingWork();
    const d = (await must(g, 'ask', { title: 'About the slice', options: [{ key: 'a', text: 'A' }], about: [w] }, AGENT)).id!;
    await say(d, 'owner', 'a, because it is simple');
    expect((await turnOfId(w))!.who).toBe('agent');
    await must(g, 'answerDecision', { id: d, answer: 'a' });
    // answering it moves the turn to the agent for another reason: see test/answered-decision-turns.test.ts
    expect(await turnOfId(w)).toMatchObject({ who: 'agent', cause: 'decision-answered', answeredIds: [d] });
  });
  it('a comment written BEFORE the work was set to waiting does not move it', async () => {
    await must(g, 'newWork', { id: 'older', title: 'Older', release: '0.8.0' }, AGENT);
    await must(g, 'claimWork', { id: 'older', agent: AGENT }, AGENT);
    await say('older', 'owner', 'an old remark');
    await must(g, 'setStage', { id: 'older', stage: 'build', state: 'waiting', on: 'owner', note: 'your word' }, AGENT);
    expect(await turnOfId('older')).toMatchObject({ who: 'owner', cause: 'typed' });
  });
  it('work waiting on an agent or a machine is not moved by an owner comment; running work has no turn', async () => {
    const a = await waitingWork('wa', 'agent');
    await say(a, 'owner', 'hello');
    expect(await turnOfId(a)).toBeNull();
    await must(g, 'newWork', { id: 'running-one', title: 'R', release: '0.8.0' }, AGENT);
    expect(await turnOfId('running-one')).toBeNull();
  });
  it('effectiveWaitingOn: the typed value, moved only by the turn', () => {
    expect(effectiveWaitingOn('owner', { id: 'x', kind: 'work', who: 'agent', cause: 'owner-comment', since: null, commentId: null, by: null, typedWaitingOn: 'owner', answeredIds: [] })).toBe('agent');
    expect(effectiveWaitingOn('machine', undefined)).toBe('machine');
    expect(effectiveWaitingOn(null, undefined)).toBeNull();
  });
});

describe('bug: an open bug that has comments', () => {
  const bug = (id: string) => ({ id, status: 'open', gone: false });
  it('no comment: no turn; the owner last: the agent; an agent last: the owner; fixed: none', () => {
    const owner = { id: 'c1', by: 'owner', mark: { at: 1000, n: 1 } };
    const agent = { id: 'c2', by: AGENT, mark: { at: 2000, n: 2 } };
    const rows = computeTurns({ decisions: [], work: [], bugs: [{ ...bug('B1'), comments: [] }, { ...bug('B2'), comments: [owner] }, { ...bug('B3'), comments: [owner, agent] }, { id: 'B4', status: 'fixed', gone: false, comments: [owner] }] });
    expect(rows.map((r) => [r.id, r.who])).toEqual([['B2', 'agent'], ['B3', 'owner']]);
  });
});

describe('GraphQL: the turn as fields, additive, typed waitingOn untouched', () => {
  it('Decision.turn, Work.turn, Work.effectiveWaitingOn and Query.turns agree', async () => {
    const d = await ask();
    const w = await waitingWork();
    await say(d, 'owner', 'q');
    await say(w, 'owner', 'q');
    const r = await g.gql(`{ decisions { id status turn { who cause since commentId by } } works { id waitingOn effectiveWaitingOn turn { who cause } } turns { replyHours rows { id kind who cause } } }`);
    expect(r.errors).toBeUndefined();
    const data = r.data as { decisions: { id: string; turn: { who: string; cause: string } | null }[]; works: { id: string; waitingOn: string; effectiveWaitingOn: string; turn: { who: string } }[]; turns: { replyHours: number; rows: { id: string; who: string }[] } };
    expect(data.decisions.find((x) => x.id === d)!.turn).toMatchObject({ who: 'agent', cause: 'owner-comment' });
    expect(data.works.find((x) => x.id === w)).toMatchObject({ waitingOn: 'owner', effectiveWaitingOn: 'agent', turn: { who: 'agent' } });
    expect(data.turns.replyHours).toBe(24);
    expect(data.turns.rows.map((x) => [x.id, x.who]).sort()).toEqual([[d, 'agent'], [w, 'agent']].sort());
  });
  it('an answered decision has a null turn; running work has a null effectiveWaitingOn', async () => {
    const d = await ask();
    await must(g, 'answerDecision', { id: d, answer: 'a' });
    await must(g, 'newWork', { id: 'plain', title: 'P', release: '0.8.0' }, AGENT);
    const r = await g.gql(`{ decisions { id turn { who } } works { id effectiveWaitingOn } }`);
    const data = r.data as { decisions: { turn: unknown }[]; works: { effectiveWaitingOn: unknown }[] };
    expect(data.decisions[0]!.turn).toBeNull();
    expect(data.works[0]!.effectiveWaitingOn).toBeNull();
  });
});

describe('words', () => {
  it('the two labels', () => {
    const t = '2026-12-29T14:06:00.000Z';
    const time = turnTime(t, new Date(t));
    expect(time).toMatch(/^\d\d:\d\d$/);
    expect(turnChipLabel({ who: 'agent', cause: 'owner-comment' }, time)).toBe(`Agent's turn: replying to your comment ${time}`);
    expect(turnChipLabel({ who: 'owner', cause: 'no-comment' }, time)).toBe('Your turn');
    expect(turnChipLabel({ who: 'owner', cause: 'agent-reply' }, time)).toBe(`Your turn: the agent replied ${time}`);
    expect(turnReason({ cause: 'owner-comment' }, time)).toBe(`you commented ${time}`);
    expect(turnReason({ cause: 'typed' }, time)).toBeNull();
  });
});
