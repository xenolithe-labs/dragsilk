// The doctor's list keys come in the order they had before the lists moved into one file per owner (bugs and the commit
// contract first, in their old positions, then the registry, round 5 and facts lists in the order they register).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { buildDoctor } from '../src/graph/doctor.ts';
import { cleanup, startTestServer, type TestServer } from './helpers.ts';
import { scratchRepo } from './git-fixture.ts';

// The first 12 keys are the order of `makers()` in the unchanged doctor.ts (read from main before the move); the rest are the
// `registerDoctorList` lists in their import order, which the move did not touch. Lists with no lines are not in the answer.
const PINNED: string[] = [
  'work-no-commits',
  'merged-no-work',
  'fixed-no-fix-commit',
  'commits-not-seen',
  'malformed-trailers',
  'rule-start-problem',
  'refused-paths',
  'no-picture',
  'bulk-fix',
  'fix-other-files',
  'commit-date-out-of-range',
  'bulk-bug-import',
  'bugs-folder-missing',
  'model-unknown',
  'no-summary',
  'summary-rules',
  'decision-context-parts',
  'work-slug-invalid',
  'work-from-commit',
  'stubs-over-cap',
  'summary-replaced',
  'work-merged-stage-behind',
  'work-idle',
  'work-stale-words',
  'release-tag-not-closed',
  'item-all-work-done',
  'work-will-release',
  'owner-comment-unanswered',
  // run-checks (proved checks and the checks a stage owes)
  'check-proof-lost',
  'checks-owed',
  'owed-check-claimed',
  // run format 1 (3e)
  'runs-folder-unread',
  'runs-unknown-tier',
  'run-files-refused',
  'run-cause-missing',
  'run-commit-unknown',
  'runs-inbox-stale',
  'run-cause-orphan',
  'run-project-missing',
  'runs-rebuild-unfinished',
  'runs-rebuild-loss',
  'run-raw-damaged',
  'run-raw-missing',
  'run-raw-over-limit',
  'run-raw-none',
  'run-archive-damaged',
];

let g: Graph;
let S: TestServer | null = null;
beforeAll(() => {
  g = openGraph();
});
afterAll(async () => {
  await g.close();
  cleanup();
});
afterEach(async () => {
  await S?.close();
  S = null;
});
beforeEach(async () => {
  await reset(g.driver, 140);
});

const keysWith = async (config: Record<string, unknown>, noRepo = false): Promise<string[]> => {
  S = await startTestServer({ config });
  await S.srv.jobs.syncNow();
  // the settings file needs a `repo`, so the no-repo case swaps it on the running app's config
  const app = noRepo ? { ...S.srv.app, config: { ...S.srv.app.config, repo: '' } } : S.srv.app;
  return (await buildDoctor(app)).lists.map((l) => l.key);
};

describe('the doctor list order', () => {
  it('is the old order with a repository configured', async () => {
    const R = scratchRepo({ 'README.md': 'root\n' }, 'chore: root');
    expect(await keysWith({ repo: R.dir, repos: [{ name: 'acme-app', path: R.dir }], code_reference: 'main' })).toEqual(PINNED);
  });

  it('has no bug lists and the same order otherwise when no `repo` is set', async () => {
    const R = scratchRepo({ 'README.md': 'root\\n' }, 'chore: root');
    const bugKeys = ['fixed-no-fix-commit', 'no-picture', 'bulk-fix', 'fix-other-files', 'bulk-bug-import', 'bugs-folder-missing'];
    expect(await keysWith({ repo: R.dir, repos: [{ name: 'acme-app', path: R.dir }], code_reference: 'main' }, true)).toEqual(PINNED.filter((k) => !bugKeys.includes(k)));
  });
});
