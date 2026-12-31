// The run import from hand-written, synthetic `dragsilk-run.json` files (brief 3e): a record imports, a rebuild from the archive gives the same
// runs, the doctor lists folders with no record and tiers the profile does not know, and a report with no tier table says so.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildDoctor } from '../src/graph/doctor.ts';
import { importRuns, rebuildObservations } from '../src/runs/import.ts';
import { RUN_RECORD_FILE } from '../src/runs/record.ts';
import { testsReport } from '../src/runs/report.ts';
import { NO_TIER_TABLE } from '../src/runs/tiers.ts';
import type { LoadedProfile } from '../src/profile/types.ts';
import { openGraph, reset, TEST_CONFIG, type Graph } from './graph/helper.ts';
import { cleanup, tmp } from './helpers.ts';

let g: Graph;
beforeAll(() => {
  g = openGraph();
});
afterAll(async () => {
  await g.close();
  cleanup();
});
beforeEach(async () => {
  await reset(g.driver);
  await g.cypher(`CREATE (:Project {id: 'acme-app', title: 'acme-app', status: 'active', position: 1})`);
});

const record = (id: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  format: 1,
  run_id: id,
  tool: 'ci',
  level: 'merge',
  commit: 'b'.repeat(40),
  started_at: '2026-12-30T10:00:00.000Z',
  result: 'failed',
  failed_stage: 'unit',
  stages: [
    { stage: 'unit', tier: 'unit', status: 'failed', duration_ms: 5000, counts: { ran: 3, passed: 2, failed: 1, skipped: 0, flaky: 0 } },
    { stage: 'lint', tier: 'mystery', status: 'passed' },
  ],
  failures: [{ stage: 'unit', tier: 'unit', file: 'src/a.test.ts', title: 'adds', outcome: 'failed', error_line: 'expected 2, got 3', attempt: 1 }],
  attachments: [{ name: 'out.log', kind: 'log' }],
  ...over,
});
function put(inbox: string, machine: string, id: string, rec: Record<string, unknown> = record(id)): void {
  const dir = join(inbox, machine, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, RUN_RECORD_FILE), JSON.stringify(rec));
  writeFileSync(join(dir, 'out.log'), 'log text\n');
}
const appOf = (inbox: string, profiles?: readonly LoadedProfile[]): Graph['app'] => ({ ...g.app, config: { ...TEST_CONFIG, runs_inbox: inbox }, ...(profiles ? { profiles } : {}), runsDir: join(tmp('runs-archive-'), 'runs') });
const counts = async (): Promise<unknown> => g.cypher(`MATCH (r:Run) OPTIONAL MATCH (s:StageResult)-[:PART_OF]->(r) OPTIONAL MATCH (f:Failure {runKey: r.id}) RETURN r.id AS id, r.tool AS tool, count(DISTINCT s) AS stages, count(DISTINCT f) AS failures ORDER BY id`);

describe('the import of format 1 records', () => {
  it('a hand-written record imports; a second read changes nothing; a rebuild from the archive gives the same runs', async () => {
    const inbox = tmp('runs-inbox-');
    put(inbox, 'main', 'run-001');
    put(inbox, 'lane', 'run-002', record('run-002', { tool: 'my-runner', result: 'passed', failures: [], failed_stage: null }));
    const app = appOf(inbox);
    expect(await importRuns(app)).toMatchObject({ seen: 2, imported: 2, refused: [] });
    expect(await counts()).toEqual([
      { id: 'lane/run-002', tool: 'my-runner', stages: 2, failures: 0 },
      { id: 'main/run-001', tool: 'ci', stages: 2, failures: 1 },
    ]);
    expect(await importRuns(app)).toMatchObject({ imported: 0, unchanged: 2 });
    const before = await counts();
    await rebuildObservations(app, { by: 'owner' });
    expect(await counts()).toEqual(before);
  });
  it('a record with 250 failures in one stage stores 200 and says 50 more', async () => {
    const inbox = tmp('runs-inbox-');
    const failures = Array.from({ length: 250 }, (_, i) => ({ stage: 'unit', tier: 'unit', file: `src/f${i}.test.ts`, title: `t${i}`, outcome: 'failed', error_line: 'boom', attempt: 1 }));
    put(inbox, 'main', 'run-big', record('run-big', { failures }));
    await importRuns(appOf(inbox));
    expect(await g.cypher(`MATCH (f:Failure) RETURN count(f) AS n`)).toEqual([{ n: 200 }]);
    expect(await g.cypher(`MATCH (r:Run) RETURN r.failuresCapped AS c`)).toEqual([{ c: 50 }]);
  });
  it('a wrong run_id, a bad result word and format 2 are each refused with one line, and nothing is imported', async () => {
    const inbox = tmp('runs-inbox-');
    put(inbox, 'main', 'a-wrong-id', record('other'));
    put(inbox, 'main', 'b-bad-result', record('b-bad-result', { result: 'great' }));
    put(inbox, 'main', 'c-format-2', record('c-format-2', { format: 2 }));
    const s = await importRuns(appOf(inbox));
    expect(s.imported).toBe(0);
    expect(s.refused.map((r) => [r.folder, r.reason.includes('\n')])).toEqual([['a-wrong-id', false], ['b-bad-result', false], ['c-format-2', false]]);
    expect(s.refused[0]!.reason).toBe('run_id other is not the folder name (a-wrong-id)');
    expect(s.refused[2]!.reason).toBe('dragsilk-run.json has format 2; this tracker reads run format 1 only');
    expect(await g.cypher(`MATCH (r:Run) RETURN count(r) AS n`)).toEqual([{ n: 0 }]);
  });
  it('a record over runs_max_file_mb is refused naming the setting', async () => {
    const inbox = tmp('runs-inbox-');
    put(inbox, 'main', 'run-001', record('run-001', { line: 'x' }));
    writeFileSync(join(inbox, 'main', 'run-001', RUN_RECORD_FILE), JSON.stringify(record('run-001')).padEnd(1_500_000, ' '));
    const app = { ...appOf(inbox), config: { ...appOf(inbox).config, runs_max_file_mb: 1 } };
    expect((await importRuns(app)).refused[0]!.reason).toBe('dragsilk-run.json is larger than 1 MB (setting runs_max_file_mb)');
  });
});

describe('the doctor lists of the run inbox', () => {
  it('runs-folder-unread lists a folder that has files but no record; an empty folder and a folder with a record are not listed', async () => {
    const inbox = tmp('runs-inbox-');
    put(inbox, 'main', 'run-001');
    mkdirSync(join(inbox, 'main', 'old-layout'), { recursive: true });
    writeFileSync(join(inbox, 'main', 'old-layout', 'run.json'), '{}');
    mkdirSync(join(inbox, 'main', 'empty'), { recursive: true });
    const app = appOf(inbox);
    await importRuns(app);
    const list = (await buildDoctor(app)).lists.find((l) => l.key === 'runs-folder-unread')!;
    expect(list.lines.map((l) => l.text)).toEqual(['main/old-layout holds files but no dragsilk-run.json: no run is read from it']);
    expect(list.information).toBe(false);
  });
  it('runs-unknown-tier is for information: it lists tier names the profile does not have, and is quiet with no tier table', async () => {
    const inbox = tmp('runs-inbox-');
    put(inbox, 'main', 'run-001');
    const profile: LoadedProfile = {
      id: 'acme-app', dir: '/x', file: '/x/project.json', sha256: '0'.repeat(64),
      profile: { format: 1, id: 'acme-app', repos: [], commit: {}, sources: { runs: { tiers: [{ name: 'unit', level: 'slice', test: true }] } } } as unknown as LoadedProfile['profile'],
    };
    const app = appOf(inbox, [profile]);
    await importRuns(app);
    const list = (await buildDoctor(app)).lists.find((l) => l.key === 'runs-unknown-tier')!;
    expect(list.information).toBe(true);
    expect(list.lines.map((l) => l.text)).toEqual(['tier mystery (in 1 run) is not in sources.runs.tiers']);
    expect((await buildDoctor(appOf(inbox))).lists.find((l) => l.key === 'runs-unknown-tier')!.count).toBe(0);
    // the tier of the run that the profile lists got a level; the unknown one is stored as written
    expect(await g.cypher(`MATCH (t:Tier) RETURN t.name AS n, t.levelGuess AS l ORDER BY n`)).toEqual([{ n: 'mystery', l: 'unknown' }, { n: 'unit', l: 'slice' }]);
  });
});

describe('the report with no tier table', () => {
  it('shows the runs and says there is no tier table in the profile', async () => {
    const inbox = tmp('runs-inbox-');
    put(inbox, 'main', 'run-001');
    const app = appOf(inbox);
    await importRuns(app);
    const r = await testsReport(app, { since: null });
    expect(r.windowRuns).toBe(1);
    expect(r.size).toEqual([]);
    expect(r.sizeNote).toContain(NO_TIER_TABLE);
  });
});
