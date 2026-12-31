// The synthetic records of the end-to-end run: an old-format data folder (the file store `track migrate --from` reads) and the bug
// files of a made-up project, "acme-app". Everything is generated from the lists below, the same every time, with no random
// numbers and no date from the clock. No record here is a real one.
//
//   node test/fixtures/synthetic/make-data.ts <data folder> [<repository folder>]
//
// From a test or the e2e: `import { writeSyntheticData, writeSyntheticBugs } from '.../make-data.ts'`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { stringify } from 'yaml';

export const PROJECT = 'acme-app';
/** The work item the e2e's decisions are about. */
export const WORK_MAIN = 'acme-tracker';
/** The next W number the settings must hold (the data holds W140 to W152). */
export const NEXT_W = 153;

/** The reference checkouts of the made-up repository, as the settings name them. */
export const CHECKOUTS = [
  { name: 'integrate/0.7.1', path: '.claude/worktrees/integrate-071', release: '0.7.1' },
  { name: 'integrate/0.8.0', path: '.claude/worktrees/integrate-080', release: '0.8.0' },
  { name: 'main', path: '.', release: '' },
];

const GROUPS = ['Editor', 'Views', 'Export', 'Process', 'Connections'];
const NOUNS = ['outline', 'legend', 'toolbar', 'timeline', 'minimap', 'inspector', 'palette', 'search box', 'status line', 'side panel', 'tooltip', 'ruler', 'zoom control', 'export dialog', 'theme switch'];
const VERBS = ['Rework', 'Add', 'Speed up', 'Simplify', 'Document', 'Test', 'Polish', 'Split'];

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
const doc = (fm: Record<string, unknown>, body: string): string => `---\n${stringify(fm)}---\n\n${body}\n`;
const jl = (xs: unknown[]): string => xs.map((x) => JSON.stringify(x)).join('\n') + '\n';
const pad = (n: number, w = 3): string => String(n).padStart(w, '0');
const day = (n: number): string => `2026-12-${pad(1 + (n % 24), 2)}T${pad(8 + (n % 10), 2)}:${pad((n * 7) % 60, 2)}:00.000Z`;

/** The 66 items: [release, status] by position, the same spread as a small real project (a few done, a long planned list). */
const ITEM_PLAN: [string, string][] = [
  ...Array.from({ length: 6 }, (): [string, string] => ['0.7.1', 'done']),
  ['0.7.1', 'in-progress'], ['0.7.1', 'in-progress'], ['0.7.1', 'planned'],
  ['0.8.0', 'done'], ['0.8.0', 'done'], ['0.8.0', 'done'],
  ['0.8.0', 'in-progress'], ['0.8.0', 'in-progress'], ['0.8.0', 'in-progress'],
  ...Array.from({ length: 25 }, (): [string, string] => ['0.8.0', 'planned']),
  ...Array.from({ length: 9 }, (): [string, string] => ['0.9.0', 'planned']),
  ['after-0.9.0', 'planned'], ['after-0.9.0', 'planned'], ['1.0.0', 'planned'],
  ...Array.from({ length: 4 }, (): [string, string] => ['later', 'planned']),
  ...Array.from({ length: 10 }, (): [string, string] => ['backlog', 'planned']),
];

/** The ids of the judged bugs (a severity set by the owner) and of the bugs the owner only commented on. */
export const JUDGED = Array.from({ length: 12 }, (_, i) => bugId(i + 1));
export const COMMENTED = [bugId(13), bugId(14), bugId(15)];

export function bugId(n: number): string {
  const slug = `${NOUNS[n % NOUNS.length]!.replace(/ /g, '-')}-misbehaves-${n}`;
  return `BUG-202612${pad(1 + (n % 24), 2)}-${slug}`;
}
const bugTitle = (n: number): string => `The ${NOUNS[n % NOUNS.length]} misbehaves in case ${n}`;

/** A synthetic old-format data folder: config, releases, order, 66 items, 12 work items, 7 decisions, bug judgements, evidence, the feed. */
export function writeSyntheticData(dir: string): void {
  put(join(dir, 'config.json'), JSON.stringify({ repo: '', reference_checkouts: [], next_w: NEXT_W, port: 4600 }));
  put(
    join(dir, 'releases.json'),
    JSON.stringify([
      { id: '0.7.1', title: 'What is built', status: 'in-progress', note: 'Finished and released. Local only: integrate/0.7.1.' },
      { id: '0.8.0', title: 'The rest of the view system', status: 'in-progress', note: 'Local only: integrate/0.8.0.' },
      { id: '0.9.0', title: 'Process and code structure', status: 'planned', note: '' },
      { id: 'after-0.9.0', title: 'After 0.9.0', status: 'planned', note: '' },
      { id: '1.0.0', title: 'First stable release', status: 'planned', note: '' },
      { id: 'backlog', title: 'Backlog', status: 'planned', note: '' },
      { id: 'later', title: 'Later', status: 'planned', note: '' },
    ]),
  );
  const ids: { id: string; release: string; status: string }[] = [];
  ITEM_PLAN.forEach(([release, status], i) => {
    const id = `I-${pad(i + 1)}`;
    ids.push({ id, release, status });
    const title = `${VERBS[i % VERBS.length]} the ${NOUNS[i % NOUNS.length]}`;
    const bugs = i === 8 ? [bugId(1), bugId(2)] : [];
    put(join(dir, 'items', `${id}.md`), doc({ id, title, release, group: GROUPS[i % GROUPS.length], status, created: day(i), bugs, decisions: i >= 8 && i <= 10 ? [0, 1, 2, 3, 4, 5, 6].filter((n) => n % 3 === i - 8).map((n) => `W${140 + n}`) : [] }, i % 4 === 0 ? `Why: the ${NOUNS[i % NOUNS.length]} is hard to use today.` : ''));
  });
  const of = (release: string): string[] => ids.filter((x) => x.release === release).map((x) => x.id);
  put(
    join(dir, 'order.json'),
    JSON.stringify({ queue: [ids[8]!.id, ids[9]!.id, bugId(3)], backlog: [...of('backlog'), bugId(4), bugId(5)], roadmap: Object.fromEntries(['0.7.1', '0.8.0', '0.9.0', 'after-0.9.0', '1.0.0', 'later'].map((r) => [r, of(r)])) }),
  );

  const stages: [string, string, string][] = [
    ['merged', 'done', ''], ['merged', 'done', ''], ['merged', 'done', ''], ['merged', 'done', ''], ['merged', 'done', ''], ['merged', 'done', ''],
    ['proof', 'done', ''], ['proof', 'done', ''], ['brief', 'waiting', 'owner'], ['brief', 'blocked', ''], ['design', 'waiting', 'owner'],
    ['design-review', 'waiting', 'agent'], ['review', 'waiting', 'agent'], ['combined-check', 'waiting', 'owner'], ['owner-word', 'waiting', 'owner'],
    ['build', 'running', ''], ['proof', 'running', ''], ['merged', 'running', ''],
  ];
  const workIds = [WORK_MAIN, ...Array.from({ length: stages.length - 1 }, (_, i) => `slice-${pad(i + 1, 2)}`)];
  workIds.forEach((id, i) => {
    const [stage, state, on] = stages[i]!;
    const item = i === 0 ? ids[8]!.id : '';
    const release = i < 8 ? '0.7.1' : '0.8.0';
    put(
      join(dir, 'work', `${id}.md`),
      doc(
        {
          id, title: i === 0 ? 'The tracker itself' : `Slice ${i}: ${VERBS[i % VERBS.length]} the ${NOUNS[i % NOUNS.length]}`, release, item, stage, state,
          waiting_on: on, waiting_note: on === 'owner' ? `W${140 + (i % 7)}` : '', branch: `feat/${id}`, worktree: id, agent: `builder-${i}`, model: i % 2 ? 'sonnet' : 'opus',
          updated: day(i + 30),
          checks: [{ name: 'gates', result: state === 'done' ? 'pass' : 'not-run', note: state === 'done' ? 'rc=0' : '', at: state === 'done' ? day(i + 30) : '' }],
          reviews: state === 'done' ? [{ kind: 'design', verdict: 'ok', file: '', at: day(i + 31) }] : [],
          bugs: i === 3 ? [bugId(6)] : [],
        },
        `Brief of ${id}.\n\n## Done when\n\n- the check passes`,
      ),
    );
  });

  for (let n = 0; n < 7; n++) {
    const id = `W${140 + n}`;
    const answered = n < 5;
    put(
      join(dir, 'decisions', `${id}.md`),
      doc(
        {
          id, title: `Which way for the ${NOUNS[n % NOUNS.length]}?`, status: answered ? 'answered' : 'open', about: [workIds[n % workIds.length]!, ids[8 + (n % 3)]!.id], release: '0.8.0',
          options: [{ key: 'a', text: 'The small way' }, { key: 'b', text: 'The large way' }, { key: 'c', text: 'Leave it' }], recommendation: n % 2 ? 'a' : 'b',
          ...(answered ? { answer: n % 2 ? 'a' : 'b', answer_note: 'agreed', answered_at: day(n + 40) } : {}), d: `D${700 + n}`,
        },
        `Context of the question ${id}.\n\n## History\n\n- earlier wording`,
      ),
    );
  }

  JUDGED.forEach((id, i) =>
    put(join(dir, 'bugs', `${id}.json`), JSON.stringify({ id, severity: i % 3 === 0 ? 'major' : 'minor', reason: 'seen twice', at: day(i + 50), comments: [] })),
  );
  COMMENTED.forEach((id, i) => put(join(dir, 'bugs', `${id}.json`), JSON.stringify({ id, at: day(i + 60), comments: [{ at: day(i + 61), by: 'owner', text: 'not yet judged' }] })));

  mkdirSync(join(dir, 'evidence', 'files'), { recursive: true });
  for (let n = 1; n <= 10; n++) {
    const id = `E-${pad(n, 4)}`;
    put(
      join(dir, 'evidence', `${id}.json`),
      JSON.stringify({ id, file: `${id}-shot.png`, kind: 'picture', title: `Board ${n}`, links: [workIds[n % workIds.length], `W${140 + (n % 7)}`], added_by: 'owner', at: day(n + 70), bytes: 99 }),
    );
  }
  put(
    join(dir, 'feed', 'changes.jsonl'),
    jl([
      { n: 1, at: day(80), by: 'owner', action: 'queue.add', target: ids[8]!.id, summary: `owner pulled ${ids[8]!.id} into the end of the queue`, from: null, to: 1, undo: { t: 'queue', id: ids[8]!.id } },
      { n: 2, at: day(81), by: 'owner', action: 'comment', target: workIds[0], summary: `owner commented on ${workIds[0]}: hello`, from: null, to: 'hello', undo: { t: 'comment' } },
    ]),
  );
  put(join(dir, 'feed', 'acks.jsonl'), jl([{ n: 1, at: day(82), by: 'orchestrator', note: 'seen' }]));
  put(join(dir, 'feed', 'activity.jsonl'), jl([{ n: 1, at: day(83), by: 'builder-1', cmd: 'claim', target: workIds[1], summary: `builder-1 claimed ${workIds[1]}` }]));
}

const bugFile = (id: string, n: number, o: { severity: string; status: string; fixedIn?: string }): string =>
  `---\nid: ${id}\ntitle: ${bugTitle(n)}\nseverity: ${o.severity}\nstatus: ${o.status}\nkind: product\narea: ${n % 5 === 0 ? 'stories' : 'app'}\nfound: 2026-12-${pad(1 + (n % 24), 2)}\nsource: e2e\nfixed_in:${o.fixedIn ?? ''}\n---\n\n## What happens\n\nThe ${NOUNS[n % NOUNS.length]} does the wrong thing in case ${n}.\n\n## How to see it\n\nOpen the ${NOUNS[n % NOUNS.length]}.\n`;

/**
 * The bug files of the made-up repository: the 0.7.1 checkout holds bugs 1 to 20 (the commented, unjudged ones among them, open, so they
 * hold 0.7.1), the 0.8.0 checkout the same 20 and bugs 21 to 45 (every third one fixed), main two more.
 */
export function writeSyntheticBugs(repo: string): void {
  const at = (where: string, n: number, o: { severity: string; status: string; fixedIn?: string }): void => put(join(repo, where, 'docs', 'bugs', `${bugId(n)}.md`), bugFile(bugId(n), n, o));
  const sev = (n: number): string => (n <= 12 ? (n % 3 === 1 ? 'major' : 'minor') : 'unknown');
  for (let n = 1; n <= 20; n++) {
    const fixed = n <= 12 && n % 4 === 0;
    const o = { severity: sev(n), status: fixed ? 'fixed' : 'open', ...(fixed ? { fixedIn: ' abc1234' } : {}) };
    at('.claude/worktrees/integrate-071', n, o);
    at('.claude/worktrees/integrate-080', n, o);
  }
  for (let n = 21; n <= 45; n++) at('.claude/worktrees/integrate-080', n, n % 3 === 0 ? { severity: 'minor', status: 'fixed', fixedIn: ' def5678' } : { severity: 'unknown', status: 'open' });
  for (const n of [46, 47]) at('.', n, { severity: 'unknown', status: 'open' });
}

if (import.meta.main) {
  const [dataDir, repoDir] = process.argv.slice(2);
  if (!dataDir) {
    process.stderr.write('usage: node test/fixtures/synthetic/make-data.ts <data folder> [<repository folder>]\n');
    process.exit(2);
  }
  writeSyntheticData(resolve(dataDir));
  if (repoDir) writeSyntheticBugs(resolve(repoDir));
  process.stdout.write(`wrote the synthetic records of ${PROJECT} to ${resolve(dataDir)}\n`);
}
