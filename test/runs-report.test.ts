// `dragsilk tests report` over a small set of run format 1 records: with a profile tier table the report has a SIZE table, with none it shows the runs
// and says there is no tier table. Synthetic records only (test/runs-fixtures.ts); no repository, so git lines and file counts say "not computed".
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { reportText } from '../src/cli/runs-format.ts';
import { setRunCause } from '../src/graph/runs.ts';
import { importRuns } from '../src/runs/import.ts';
import { testsReport } from '../src/runs/report.ts';
import { NO_TIER_TABLE } from '../src/runs/tiers.ts';
import { openGraph, type Graph } from './graph/helper.ts';
import { cleanup, tmp } from './helpers.ts';
import { appOf as appFor, freshGraph, profileWithTiers, putRun, runRecord } from './runs-fixtures.ts';

let g: Graph;
beforeAll(() => {
  g = openGraph();
});
afterAll(async () => {
  await g.close();
  cleanup();
});
beforeEach(() => freshGraph(g));

const passingUnit = (ran: number, durationMs: number, flaky = 0): unknown => ({ stage: 'unit', tier: 'unit', status: 'passed', duration_ms: durationMs, counts: { ran, passed: ran, failed: 0, skipped: 0, flaky } });

/** Three runs: a red merge run, a green merge run, a green batch run that had one flaky test. */
function threeRuns(): string {
  const inbox = tmp('runs-inbox-');
  putRun(inbox, 'main', 'run-001', runRecord('run-001'));
  putRun(inbox, 'main', 'run-002', runRecord('run-002', { started_at: '2026-12-30T11:00:00.000Z', commit: 'c'.repeat(40), result: 'passed', failed_stage: null, failures: [], stages: [passingUnit(5, 4000), { stage: 'lint', tier: 'lint', status: 'passed', duration_ms: 500 }] }));
  putRun(inbox, 'lane', 'run-003', runRecord('run-003', {
    started_at: '2026-12-30T12:00:00.000Z', level: 'batch', commit: 'd'.repeat(40), result: 'passed', failed_stage: null, stages: [passingUnit(4, 3000, 1)],
    failures: [{ stage: 'unit', tier: 'unit', file: 'src/b.test.ts', title: 'sorts', outcome: 'flaky', error_line: 'timed out once', attempt: 1 }],
  }));
  return inbox;
}
const tiers = [{ name: 'unit', level: 'slice', test: true, paths: ['**/*.test.ts'] }, { name: 'lint', level: 'slice', test: false }];

describe('the report with a profile tier table', () => {
  it('has a SIZE table with the cases, the time and the last whole green run of each tier, and counts the runs by level', async () => {
    const app = { ...appFor(g, threeRuns()), profiles: [profileWithTiers(tiers)] };
    await importRuns(app);
    const r = await testsReport(app, { since: null });
    expect(r.windowRuns).toBe(3);
    expect(r.runs).toEqual([
      expect.objectContaining({ level: 'batch', runs: 1, green: 1, red: 0 }),
      expect.objectContaining({ level: 'merge', runs: 2, green: 1, red: 1 }),
    ]);
    expect(r.sizeNote).not.toContain(NO_TIER_TABLE);
    const unit = r.size.find((t) => t.tier === 'unit')!;
    expect(unit).toMatchObject({ test: true, cases: 4, seconds: 3, files: null, lastRunStatus: 'passed' });
    expect(unit.lastWholeGreen).toMatchObject({ runId: 'run-003', machine: 'lane' });
    expect(r.size.find((t) => t.tier === 'lint')).toMatchObject({ test: false, cases: null });
    expect(r.causes).toMatchObject({ redOrKilled: 1, notClassified: 1 });
    expect(r.failsMost.map((f) => [f.file, f.runs])).toEqual([['src/a.test.ts', 1], ['src/b.test.ts', 1]]);
    expect(r.flaky).toEqual([{ file: 'src/b.test.ts', title: 'sorts', project: '', count: 1 }]);
    const text = reportText(r);
    expect(text).toContain('SIZE');
    expect(text).toMatch(/\n {2}unit +-/);
    expect(text).toContain('CAUSES  of 1 red or killed runs: not classified 1');
    expect(text).toContain('GIT\n  not computed: no repository in the settings');
  });

  it('a tier of the table that no run names is left out, never shown as zeros', async () => {
    const app = { ...appFor(g, threeRuns()), profiles: [profileWithTiers([...tiers, { name: 'e2e', level: 'merge', test: true }])] };
    await importRuns(app);
    expect((await testsReport(app, { since: null })).size.map((t) => t.tier)).not.toContain('e2e');
  });

  it('a run a person voided is in no table but CAUSES, and the report says how many it left out', async () => {
    const app = { ...appFor(g, threeRuns()), profiles: [profileWithTiers(tiers)] };
    await importRuns(app);
    await setRunCause(app, { machine: 'main', runId: 'run-001', class: 'voided', note: 'the tree changed after it', caller: { by: 'owner' } });
    const r = await testsReport(app, { since: null });
    expect(r).toMatchObject({ windowRuns: 2, voided: 1 });
    expect(r.causes.byClass['voided']).toBe(1);
    expect(r.failsMost.map((f) => f.file)).toEqual(['src/b.test.ts']);
    expect(reportText(r)).toContain('1 voided runs are left out of every table below but CAUSES');
  });
});

describe('the report with no tier table', () => {
  it('shows the same runs and says there is no tier table in the profile', async () => {
    const app = appFor(g, threeRuns());
    await importRuns(app);
    const r = await testsReport(app, { since: null });
    expect(r.windowRuns).toBe(3);
    expect(r.size).toEqual([]);
    expect(r.sizeNote).toContain(NO_TIER_TABLE);
    expect(r.runs.map((l) => [l.level, l.runs])).toEqual([['batch', 1], ['merge', 2]]);
    const text = reportText(r);
    expect(text).toContain(`SIZE   ${NO_TIER_TABLE}`);
    expect(text).toContain('  nothing to show');
    expect(text).toContain('CAUSES  of 1 red or killed runs');
  });

  it('with no run at all it says so and prints no number it does not know', async () => {
    const r = await testsReport({ ...g.app, config: { ...g.app.config } }, { since: null });
    expect(r.message).toContain('no runs have been imported yet');
    expect(reportText(r)).toContain('RUNS\n  no runs');
  });
});
