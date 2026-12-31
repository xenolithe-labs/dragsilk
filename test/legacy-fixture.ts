// A small old-format data folder (the file store of round one), written as text so that the reader of the migration is
// tested against files and not against the code that used to write them.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stringify } from 'yaml';
import { WORK_BODY } from './graph/fixture.ts';

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
const doc = (fm: Record<string, unknown>, body: string): string => `---\n${stringify(fm)}---\n\n${body}\n`;
const jl = (xs: unknown[]): string => xs.map((x) => JSON.stringify(x)).join('\n') + '\n';

export const FIXTURE_BUG = 'BUG-20261203-a';

export function writeLegacy(dir: string): void {
  put(join(dir, 'config.json'), JSON.stringify({ repo: '', reference_checkouts: [], next_w: 141, port: 4600 }));
  put(
    join(dir, 'releases.json'),
    JSON.stringify([
      { id: '0.7.1', title: 'What is built', status: 'released', note: 'done' },
      { id: '0.8.0', title: 'Rest of the view system', status: 'in-progress', note: '' },
      { id: 'backlog', title: 'Backlog', status: 'planned', note: '' },
      { id: 'later', title: 'Later', status: 'planned', note: '' },
    ]),
  );
  put(join(dir, 'order.json'), JSON.stringify({ queue: ['I-001', FIXTURE_BUG], backlog: ['I-002', FIXTURE_BUG], roadmap: { '0.8.0': ['I-003', 'I-001'] } }));
  put(join(dir, 'items', 'I-001.md'), doc({ id: 'I-001', title: 'Peek', release: '0.8.0', group: 'View system', status: 'in-progress', created: '2026-12-20T10:00:00.000Z', bugs: [FIXTURE_BUG], decisions: ['W140'] }, 'Why we build it'));
  put(join(dir, 'items', 'I-002.md'), doc({ id: 'I-002', title: 'Idea', release: 'backlog', group: '', status: 'planned', created: '2026-12-21T09:00:00.000Z', bugs: [], decisions: [] }, ''));
  put(join(dir, 'items', 'I-003.md'), doc({ id: 'I-003', title: 'Third', release: '0.8.0', group: 'View system', status: 'planned', created: '2026-12-22T09:00:00.000Z', bugs: [], decisions: [], archived: true }, 'Third body'));
  put(
    join(dir, 'work', 'slice8.md'),
    doc(
      {
        id: 'slice8', title: 'Slice 8', release: '0.8.0', item: 'I-001', stage: 'build', state: 'waiting', waiting_on: 'owner', waiting_note: 'W140', branch: 'feat/slice8', worktree: 'wt-8', agent: 'builder-9', model: 'opus',
        updated: '2026-12-24T19:10:00.000Z', checks: [{ name: 'gates', result: 'pass', note: 'rc=0', at: '2026-12-24T18:40:00.000Z' }, { name: 'e2e', result: 'not-run', note: '', at: '' }],
        reviews: [{ kind: 'design', verdict: 'ok', file: '', at: '2026-12-24T18:50:00.000Z' }], bugs: [FIXTURE_BUG],
      },
      WORK_BODY,
    ),
  );
  put(
    join(dir, 'decisions', 'W140.md'),
    doc(
      { id: 'W140', title: 'Peek: which design?', status: 'answered', about: ['slice8', 'I-001'], release: '0.8.0', options: [{ key: 'a', text: 'Small' }, { key: 'b', text: 'Large' }], recommendation: 'b', answer: 'a', answer_note: 'smaller', answered_at: '2026-12-24T20:00:00.000Z', d: 'D672' },
      'Context of the question\n\n## History\n\n- earlier wording\n\n## Comments\n\n- 2026-12-24 20:05 owner: ok',
    ),
  );
  put(join(dir, 'bugs', `${FIXTURE_BUG}.json`), JSON.stringify({ id: FIXTURE_BUG, severity: 'minor', reason: 'rare', at: '2026-12-24T21:00:00.000Z', comments: [{ at: '2026-12-24T21:01:00.000Z', by: 'owner', text: 'seen it' }] }));
  put(join(dir, 'evidence', 'E-0003.json'), JSON.stringify({ id: 'E-0003', file: 'E-0003-shot.png', kind: 'picture', title: 'Board', links: ['W140', 'slice8'], options: [{ decision: 'W140', option: 'a' }], added_by: 'owner', at: '2026-12-24T22:00:00.000Z', bytes: 99 }));
  put(join(dir, 'evidence', 'files', 'E-0003-shot.png'), 'png-bytes');
  put(
    join(dir, 'feed', 'changes.jsonl'),
    jl([
      { n: 1, at: '2026-12-24T18:00:00.000Z', by: 'owner', action: 'queue.add', target: 'I-001', summary: 'owner pulled I-001 into the end of the queue', from: null, to: 1, undo: { t: 'queue', id: 'I-001' } },
      { n: 2, at: '2026-12-24T18:05:00.000Z', by: 'owner', action: 'item.edit', target: 'I-001', summary: 'owner changed status of I-001', from: { status: 'planned' }, to: { status: 'in-progress' } },
      { n: 3, at: '2026-12-24T18:06:00.000Z', by: 'owner', action: 'undo', target: 'I-001', summary: 'owner undid change 2', from: 2, to: null },
      { n: 4, at: '2026-12-24T18:07:00.000Z', by: 'owner', action: 'comment', target: 'slice8', summary: 'owner commented on slice8: hello', from: null, to: 'hello', undo: { t: 'comment' } },
    ]),
  );
  put(join(dir, 'feed', 'acks.jsonl'), jl([{ n: 1, at: '2026-12-24T19:00:00.000Z', by: 'orchestrator', note: 'seen' }, { n: 2, at: '2026-12-24T19:00:01.000Z', by: 'orchestrator', note: '' }, { n: 3, at: '2026-12-24T19:00:02.000Z', by: 'orchestrator', note: '' }]));
  put(join(dir, 'feed', 'activity.jsonl'), jl([{ n: 1, at: '2026-12-24T18:00:00.000Z', by: 'builder-9', cmd: 'claim', target: 'slice8', summary: 'builder-9 claimed slice8' }, { n: 2, at: '2026-12-24T18:30:00.000Z', by: 'builder-9', cmd: 'stage', target: 'slice8', summary: 'slice8 moved to build' }]));
}
