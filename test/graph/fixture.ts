// The legacy records of a small project, imported the way the migration will, for the tests that need a full graph.
import { must, checkouts, syncBugs, bugFile } from './kit.ts';
import type { Graph } from './helper.ts';

export const imp = (g: Graph, kind: string, rec: unknown) => must(g, 'importLegacy', { kind, json: JSON.stringify(rec) }, 'migrate');

export const WORK_BODY = `## Brief
Boards in docs/

## Plan
Step 1, step 2

## Deviations for the owner
Owner, please look at the colours

## Next step
Review

## Reports
*2026-12-24 18:55 builder-9*

Report one

*2026-12-24 19:10 builder-9, hand back*

Report two

## Comments
- 2026-12-24 18:55 owner: Looks fine

## Log
- 2026-12-24 18:00 builder-9: claimed
- 2026-12-24 18:30 builder-9: stage build, running
`;

export async function importEverything(g: Graph): Promise<void> {
  for (const [i, r] of [['0.7.1', 'released'], ['0.8.0', 'in-progress'], ['backlog', 'planned'], ['later', 'planned']].entries()) {
    await imp(g, 'release', { id: r[0], title: `Release ${r[0]}`, status: r[1], note: '', position: i + 1 });
  }
  await checkouts(g);
  await syncBugs(g, [bugFile('BUG-20261203-a', { severity: 'blocker' })], 'r1', false);
  await imp(g, 'item', { id: 'I-001', title: 'Peek', release: '0.8.0', group: 'View system', status: 'in-progress', created: '2026-12-20T10:00:00.000Z', bugs: ['BUG-20261203-a'], decisions: ['W140'], archived_flag: null, body: 'Why we build it' });
  await imp(g, 'item', { id: 'I-002', title: 'Idea', release: 'backlog', group: '', status: 'planned', created: '2026-12-21', bugs: [], decisions: [], archived_flag: null, body: '' });
  await imp(g, 'work', {
    id: 'slice8', title: 'Slice 8', release: '0.8.0', item: 'I-001', stage: 'build', state: 'waiting', waiting_on: 'owner', waiting_note: 'W140', branch: 'feat/slice8', worktree: 'wt-8',
    agent: 'builder-9', model: 'opus', updated: '2026-12-24T19:10:00.000Z',
    checks: [{ name: 'gates', result: 'pass', note: 'rc=0', at: '2026-12-24T18:40:00.000Z' }, { name: 'e2e', result: 'not-run', note: '', at: '' }],
    reviews: [{ kind: 'design', verdict: 'ok', file: '', at: '2026-12-24T18:50:00.000Z' }], bugs: ['BUG-20261203-a'], archived_flag: null, body: WORK_BODY,
  });
  await imp(g, 'decision', {
    id: 'W140', title: 'Peek: which design?', status: 'answered', about: ['slice8', 'I-001'], release: '0.8.0',
    options: [{ key: 'a', text: 'Small' }, { key: 'b', text: 'Large' }], recommendation: 'b', answer: 'a', answer_note: 'smaller', answered_at: '2026-12-24T20:00:00.000Z', d: 'D672', archived_flag: null,
    body: 'Context of the question\n\n## History\n- earlier wording\n\n## Comments\n- 2026-12-24 20:05 owner: ok',
  });
  await imp(g, 'bug-overlay', { id: 'BUG-20261203-a', severity: 'minor', reason: 'rare', at: '2026-12-24T21:00:00.000Z', comments: [{ at: '2026-12-24T21:01:00.000Z', by: 'owner', text: 'seen it' }] });
  await imp(g, 'bug-overlay', { id: 'BUG-20261203-zzz', severity: 'major', reason: '', at: '2026-12-24T21:02:00.000Z', comments: [] });
  await imp(g, 'order', { queue: ['I-001', 'BUG-20261203-a'], backlog: ['I-002', 'BUG-20261203-a'], roadmap: { '0.8.0': ['I-001'] } });
  await imp(g, 'evidence', { id: 'E-0003', file: 'E-0003-shot.png', kind: 'picture', title: 'Board', links: ['W140', 'slice8'], options: [{ decision: 'W140', option: 'a' }], added_by: 'owner', at: '2026-12-24T22:00:00.000Z', bytes: 99 });
  await imp(g, 'change', { n: 1, at: '2026-12-24T18:00:00.000Z', by: 'owner', action: 'queue.add', target: 'I-001', summary: 'owner pulled I-001 into the end of the queue', from: null, to: 1 });
  await imp(g, 'change', { n: 2, at: '2026-12-24T18:05:00.000Z', by: 'owner', action: 'item.edit', target: 'I-001', summary: 'owner changed status of I-001', from: { status: 'planned' }, to: { status: 'in-progress' } });
  await imp(g, 'change', { n: 3, at: '2026-12-24T18:06:00.000Z', by: 'owner', action: 'undo', target: 'I-001', summary: 'owner undid change 2', from: 2, to: null });
  await imp(g, 'change', { n: 5, at: '2026-12-24T18:07:00.000Z', by: 'owner, by comment', action: 'decision.answer', target: 'W140', summary: 'owner, by comment answered W140', from: null, to: 'a' });
  await imp(g, 'ack', { n: 1, at: '2026-12-24T19:00:00.000Z', by: 'orchestrator', note: 'seen' });
  await imp(g, 'activity', { n: 1, at: '2026-12-24T18:00:00.000Z', by: 'builder-9', cmd: 'claim', target: 'slice8', summary: 'builder-9 claimed slice8' });
}

