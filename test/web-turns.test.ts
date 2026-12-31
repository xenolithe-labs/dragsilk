// Whose turn it is (item comment-turns), the page's side: the two labels, the "for you" counts and the small group. The labels are rendered
// from the page's own pure helpers (web/src/derive.ts, the ones the chips call); the browser walk of the pages is the e2e (test/e2e), which needs its own database container.
import { describe, expect, it } from 'vitest';
import type { DecisionRow, StateResponse, WorkRow } from '../src/lib/types.ts';
import type { TurnRowOut } from '../src/lib/turns.ts';
import { agentReplyWord, decisionAgentTurn, turnChipOf, waitingOnAgentReply, youWait } from '../web/src/derive.ts';

const turn = (over: Partial<TurnRowOut>): TurnRowOut => ({ id: 'W1', kind: 'decision', who: 'owner', cause: 'no-comment', since: '2026-12-29T14:06:00.000Z', commentId: null, by: null, typedWaitingOn: null, answeredIds: [], ...over });
const work = (over: Partial<WorkRow>): WorkRow => ({ id: 'w', state: 'waiting', waiting_on: 'owner', waiting_note: '', ...over }) as WorkRow;
const dec = (id: string, over: Partial<DecisionRow>): DecisionRow => ({ id, status: 'open', ...over }) as DecisionRow;
const stateOf = (works: WorkRow[], decisions: DecisionRow[]): StateResponse => ({ work: works, decisions, pending: [] }) as unknown as StateResponse;

describe('the two labels', () => {
  it('"Your turn" for an open decision nobody commented on', () => {
    expect(turnChipOf(turn({})).label).toBe('Your turn');
  });
  it('"Agent\'s turn: replying to your comment <time>" after the owner commented', () => {
    const label = turnChipOf(turn({ who: 'agent', cause: 'owner-comment', commentId: 'CM-5', by: 'owner' })).label;
    expect(label).toMatch(/^Agent's turn: replying to your comment (\d+ \w{3} )?\d\d:\d\d$/);
  });
  it('"Your turn: the agent replied <time>" once an agent answered the comment', () => {
    expect(turnChipOf(turn({ cause: 'agent-reply', by: 'builder-1' })).label).toMatch(/^Your turn: the agent replied /);
  });
  it('no turn from the server (an older snapshot): the old words', () => {
    expect(turnChipOf(undefined).label).toBe('Waiting on you');
  });
  it('the glyph of the agent\'s turn is the running one, the owner\'s the waiting one (no new colour)', () => {
    expect(turnChipOf(turn({ who: 'agent', cause: 'owner-comment' })).k).toBe('running');
    expect(turnChipOf(turn({})).k).toBe('waiting');
  });
  it('a work item typed waiting on you whose effective value is the agent reads "Waiting on an agent\'s reply"; the typed one is untouched', () => {
    expect(agentReplyWord({ state: 'waiting', waiting_on: 'owner', waiting_on_effective: 'agent' })).toBe("Waiting on an agent's reply");
    expect(agentReplyWord({ state: 'waiting', waiting_on: 'owner', waiting_on_effective: 'owner' })).toBeNull();
    expect(agentReplyWord({ state: 'waiting', waiting_on: 'owner' })).toBeNull();
    expect(agentReplyWord({ state: 'waiting', waiting_on: 'machine', waiting_on_effective: 'agent' })).toBeNull();
    expect(agentReplyWord({ state: 'running', waiting_on: 'owner', waiting_on_effective: 'agent' })).toBeNull();
  });
});

describe('the "for you" counts leave out what waits on an agent\'s reply', () => {
  it('Work: youWait is false for an effective agent turn, and waitingOnAgentReply is the small group', () => {
    const a = work({ id: 'a', waiting_on_effective: 'owner' });
    const b = work({ id: 'b', waiting_on_effective: 'agent' });
    const c = work({ id: 'c', waiting_on_effective: undefined });
    const s = stateOf([a, b, c], []);
    expect([a, b, c].filter((w) => youWait(s, w)).map((w) => w.id)).toEqual(['a', 'c']);
    expect([a, b, c].filter(waitingOnAgentReply).map((w) => w.id)).toEqual(['b']);
  });
  it('Decisions: the open count (the nav badge and the list heading) is the owner\'s turn only', () => {
    const ds = [dec('W1', { turn: turn({}) }), dec('W2', { turn: turn({ who: 'agent', cause: 'owner-comment' }) }), dec('W3', {}), dec('W4', { status: 'answered' })];
    expect(ds.filter((d) => d.status === 'open' && !decisionAgentTurn(d)).map((d) => d.id)).toEqual(['W1', 'W3']);
    expect(ds.filter(decisionAgentTurn).map((d) => d.id)).toEqual(['W2']);
  });
});
