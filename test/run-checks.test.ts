// Checks proved by a run (I-119) and checks a stage owes (I-123): design/open-source/features/run-checks.md. A synthetic
// graph; the runs are format-1 records (test/fixtures/run-checks/<machine>/<run_id>/dragsilk-run.json) read by the run importer.
import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { must, refused } from './graph/kit.ts';
import { OwedChecksSchema, owedByProject } from '../src/graph/owed-checks.ts';
import { parseRunRef } from '../src/graph/check-runs.ts';
import { importRuns } from '../src/runs/import.ts';
import { tmp } from './helpers.ts';
import type { App } from '../src/graph/core.ts';
import { parseProfile } from '../src/profile/schema.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures', 'run-checks');
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const RUN = {
  passed: '2026-12-30T10-00-00-aaa1111',
  failed: '2026-12-30T11-00-00-bbb2222',
  running: '2026-12-30T12-00-00-ccc3333',
  dirty: '2026-12-30T13-00-00-ddd4444',
  oldCommit: '2026-12-30T14-00-00-eee5555',
};

/** The runs: the format-1 fixtures are copied into an inbox and read by the importer, the same code a start of the server runs. */
async function putRuns(g: Graph): Promise<void> {
  const inbox = tmp('run-checks-inbox-');
  cpSync(FIXTURES, inbox, { recursive: true });
  const summary = await importRuns({ ...g.app, config: { ...g.app.config, runs_inbox: inbox } });
  expect(summary).toMatchObject({ seen: 5, imported: 5, refused: [] });
  expect(await g.cypher(`MATCH (r:Run) RETURN count(r) AS n`)).toEqual([{ n: 5 }]);
}

/** A commit with the work's `Work:` trailer, as the git sync makes it. */
async function commitFor(g: Graph, work: string, sha: string, at: string): Promise<void> {
  await g.cypher(`MATCH (w:Work {id: $w}) CREATE (c:Commit {id: 'demo:' + $sha, repo: 'demo', sha: $sha, at: datetime($at), workSlug: $w})-[:FOR_WORK]->(w)`, { w: work, sha, at });
}

let g: Graph;
// parsed as the server parses them (the defaults filled in: `sources` and the rest), so every doctor list can read them
const withProfiles = (profiles: { id: string; profile: unknown }[]): void =>
  void Object.assign(g.app as App & { profiles?: unknown }, { profiles: profiles.map((p) => ({ ...p, profile: parseProfile(p.profile, 'project.json') })) });
beforeAll(() => {
  g = openGraph();
});
beforeEach(async () => {
  await reset(g.driver);
  withProfiles([]);
  await g.cypher(`CREATE (p:Project {id: 'demo', title: 'Demo', status: 'active', position: 1})
                  CREATE (:Release:Record {id: 'demo@1.0', uid: 'release:demo@1.0', version: '1.0', title: '1.0', status: 'in-progress', kind: 'release', position: 1.0})-[:OF_PROJECT]->(p)`);
  await putRuns(g);
  await must(g, 'newWork', { id: 'slice-a', title: 'Slice A', release: 'demo@1.0' }, 'orchestrator');
  await must(g, 'setStage', { id: 'slice-a', stage: 'build' }, 'builder');
  await commitFor(g, 'slice-a', A, '2026-12-30T09:00:00Z');
});
afterAll(async () => g.close());

const check = async (name: string) =>
  (await g.cypher(`MATCH (c:Check {id: $id}) RETURN c.result AS result, c.run AS run, c.runCommit AS runCommit, c.runAt = c.at AS current`, { id: `slice-a#${name}` }))[0] ?? null;
const checks = async () => Number((await g.cypher(`MATCH (c:Check) RETURN count(c) AS n`))[0]!['n']);
interface List { key: string; information: boolean; count: number; lines: { id: string | null; text: string; command: string | null }[] }
const doctor = async (): Promise<{ exitCode: number; lists: List[] }> => {
  const r = await g.gql(`{ doctor { exitCode lists { key information count lines { id text command } } } }`);
  expect(r.errors).toBeUndefined();
  return (r.data as { doctor: { exitCode: number; lists: List[] } }).doctor;
};
const list = async (key: string): Promise<List> => (await doctor()).lists.find((l) => l.key === key)!;

describe('proveCheck: a check names the run that proves it', () => {
  it('stores the full run key, its commit and runAt = at, from a bare run id', async () => {
    const d = await must(g, 'proveCheck', { id: 'slice-a', name: 'whole suite', result: 'pass', run: RUN.passed, note: 'rc=0' }, 'builder');
    expect(d.change!.summary).toBe(`slice-a: whole suite pass, proved by run main/${RUN.passed} (rc=0)`);
    expect(await check('whole suite')).toEqual({ result: 'pass', run: `main/${RUN.passed}`, runCommit: A, current: true });
    const r = await g.gql(`{ works(where: { id: { eq: "slice-a" } }) { checks { name run runCommit runAt at } } }`);
    expect(r.errors).toBeUndefined();
    const c = (r.data as { works: { checks: { name: string; run: string; runCommit: string; runAt: string; at: string }[] }[] }).works[0]!.checks[0]!;
    expect(c).toMatchObject({ name: 'whole suite', run: `main/${RUN.passed}`, runCommit: A });
    expect(c.runAt).toBe(c.at);
  });

  it('proves a fail by a failed run, given as machine/run_id', async () => {
    await must(g, 'proveCheck', { id: 'slice-a', name: 'unit', result: 'fail', run: `main/${RUN.failed}` }, 'builder');
    expect(await check('unit')).toMatchObject({ result: 'fail', run: `main/${RUN.failed}`, current: true });
  });

  it('refuses, with one line and nothing written, every run that does not prove the claim', async () => {
    const cases: [Record<string, unknown>, RegExp | string][] = [
      [{ result: 'not-run', run: RUN.passed }, 'a check that did not run names no run: leave out --run'],
      [{ result: 'pass', run: '../../etc/passwd' }, /^--run is not a run id/],
      [{ result: 'pass', run: 'main/x/y' }, /^--run is not a run id/],
      [{ result: 'pass', run: '2026-01-01T00-00-00-nope' }, /^no run with that id in the tracker/],
      [{ result: 'pass', run: RUN.running }, `run lane/${RUN.running} is still running: record the check when it has ended`],
      [{ result: 'pass', run: RUN.dirty }, /ran on a checkout with changes that were not committed/],
      [{ result: 'pass', run: RUN.failed }, `run main/${RUN.failed} failed: it does not prove "pass"`],
      [{ result: 'fail', run: RUN.passed }, `run main/${RUN.passed} passed: it does not prove "fail"`],
      [{ result: 'pass', run: RUN.oldCommit }, `run main/${RUN.oldCommit} is at bbbbbbbb, the work is at aaaaaaaa: run it on the work's newest commit`],
    ];
    for (const [args, msg] of cases) await refused(g, 'proveCheck', { id: 'slice-a', name: 'whole suite', ...args }, msg, 'builder');
    expect(await checks()).toBe(0);
  });

  it('a bad run id is not echoed back', async () => {
    const r = await g.gql(`mutation { proveCheck(id: "slice-a", name: "x", result: "pass", run: "<script>x</script>", caller: { by: "builder" }) { ok } }`);
    expect(r.errors?.[0]?.message).not.toContain('<script>');
  });

  it('refuses a work item with no commit yet', async () => {
    await must(g, 'newWork', { id: 'slice-b', title: 'Slice B', release: 'demo@1.0' }, 'orchestrator');
    await refused(g, 'proveCheck', { id: 'slice-b', name: 'whole suite', result: 'pass', run: RUN.passed }, 'the work has no commit yet: commit (or let the sync see the commit), then record the check', 'builder');
  });

  it('a later plain check of the same name leaves it claimed, not proved (one Check node)', async () => {
    await must(g, 'proveCheck', { id: 'slice-a', name: 'whole suite', result: 'pass', run: RUN.passed }, 'builder');
    await must(g, 'recordCheck', { id: 'slice-a', name: 'whole suite', result: 'pass', note: 'typed' }, 'builder');
    expect(await checks()).toBe(1);
    expect(await check('whole suite')).toMatchObject({ result: 'pass', current: false });
    expect((await list('check-proof-lost')).count).toBe(0);
  });
});

describe('the doctor re-checks proofs (check-proof-lost)', () => {
  beforeEach(async () => {
    await must(g, 'proveCheck', { id: 'slice-a', name: 'whole suite', result: 'pass', run: RUN.passed }, 'builder');
  });

  it('is empty while the proof holds', async () => {
    const l = await list('check-proof-lost');
    expect(l).toMatchObject({ information: false, count: 0 });
  });

  it('lists the check when the work has a newer commit, and not once the work is merged', async () => {
    await commitFor(g, 'slice-a', C, '2026-12-30T15:00:00Z');
    const l = await list('check-proof-lost');
    expect(l.lines).toEqual([
      {
        id: 'slice-a',
        text: `slice-a: check "whole suite" pass is no longer proved: run main/${RUN.passed} is at aaaaaaaa, the work is at cccccccc: run it on the work's newest commit`,
        command: "dragsilk check slice-a 'whole suite' pass --run <run on the newest commit>",
      },
    ]);
    expect((await doctor()).exitCode).toBe(5);
    await must(g, 'setStage', { id: 'slice-a', stage: 'merged' }, 'orchestrator');
    expect((await list('check-proof-lost')).count).toBe(0);
  });

  it('lists the check when the run is gone, or names another commit after a re-import', async () => {
    await g.cypher(`MATCH (r:Run {id: $id}) SET r.commit = $b`, { id: `main/${RUN.passed}`, b: B });
    expect((await list('check-proof-lost')).lines[0]!.text).toContain(`now names commit bbbbbbbb, not aaaaaaaa`);
    await g.cypher(`MATCH (r:Run {id: $id}) DETACH DELETE r`, { id: `main/${RUN.passed}` });
    expect((await list('check-proof-lost')).lines[0]!.text).toContain(`run main/${RUN.passed} is no longer in the tracker`);
  });
});

describe('checks a stage owes (owed_checks in the project profile)', () => {
  const PROFILE = { id: 'demo', profile: { format: 1, id: 'demo', owed_checks: { build: ['typecheck', 'whole suite'], review: ['code review'] } } };
  const owed = async () => {
    const r = await g.gql(`{ owedChecks(id: "slice-a") { work stage project checks { stage name due result proved } } }`);
    expect(r.errors).toBeUndefined();
    return (r.data as { owedChecks: { stage: string; project: string | null; checks: { stage: string; name: string; due: boolean; result: string | null; proved: boolean }[] } }).owedChecks;
  };

  it('neutral default: no profile, or a profile without the key, owes nothing and the three lists stay empty', async () => {
    await must(g, 'recordCheck', { id: 'slice-a', name: 'typecheck', result: 'pass' }, 'builder');
    await must(g, 'setStage', { id: 'slice-a', stage: 'merged' }, 'orchestrator');
    for (const profiles of [[], [{ id: 'demo', profile: { format: 1, id: 'demo' } }]]) {
      withProfiles(profiles);
      expect((await owed()).checks).toEqual([]);
      const d = await doctor();
      for (const key of ['check-proof-lost', 'checks-owed', 'owed-check-claimed']) expect(d.lists.find((l) => l.key === key)!.count, key).toBe(0);
    }
  });

  it('a stage owes its checks on the way out; the doctor lists the missing ones with the command that clears them', async () => {
    withProfiles([PROFILE]);
    expect(await owed()).toEqual({
      work: 'slice-a',
      stage: 'build',
      project: 'demo',
      checks: [
        { stage: 'build', name: 'typecheck', due: false, result: null, proved: false },
        { stage: 'build', name: 'whole suite', due: false, result: null, proved: false },
        { stage: 'review', name: 'code review', due: false, result: null, proved: false },
      ],
    });
    expect((await list('checks-owed')).count).toBe(0);

    await must(g, 'setStage', { id: 'slice-a', stage: 'review' }, 'builder');
    expect((await list('checks-owed')).lines).toEqual([
      { id: 'slice-a', text: 'slice-a is at stage review and has no passing check "typecheck", which stage build owes (not recorded)', command: "dragsilk check slice-a 'typecheck' pass --run <run>" },
      { id: 'slice-a', text: 'slice-a is at stage review and has no passing check "whole suite", which stage build owes (not recorded)', command: "dragsilk check slice-a 'whole suite' pass --run <run>" },
    ]);
    expect((await doctor()).exitCode).toBe(5);

    await must(g, 'recordCheck', { id: 'slice-a', name: 'typecheck', result: 'pass' }, 'builder');
    await must(g, 'proveCheck', { id: 'slice-a', name: 'whole suite', result: 'pass', run: RUN.passed }, 'builder');
    expect((await list('checks-owed')).count).toBe(0);
    expect((await owed()).checks.filter((c) => c.stage === 'build')).toEqual([
      { stage: 'build', name: 'typecheck', due: true, result: 'pass', proved: false },
      { stage: 'build', name: 'whole suite', due: true, result: 'pass', proved: true },
    ]);

    // merged: review's check is now due, and the claimed (typed) owed check shows for information
    await must(g, 'setStage', { id: 'slice-a', stage: 'merged' }, 'orchestrator');
    expect((await list('checks-owed')).lines.map((l) => l.text)).toEqual(['slice-a is at stage merged and has no passing check "code review", which stage review owes (not recorded)']);
    const claimed = await list('owed-check-claimed');
    expect(claimed).toMatchObject({ information: true, count: 1 });
    expect(claimed.lines[0]!.text).toBe('slice-a is merged and its owed check "typecheck" is claimed, not proved (no run)');
  });

  it('skips dropped and archived work, and work of another project', async () => {
    withProfiles([{ ...PROFILE, id: 'other' }]);
    await must(g, 'setStage', { id: 'slice-a', stage: 'review' }, 'builder');
    expect((await list('checks-owed')).count).toBe(0);
    withProfiles([PROFILE]);
    expect((await list('checks-owed')).count).toBe(2);
    await g.cypher(`MATCH (w:Work {id: 'slice-a'}) SET w.archived = true`);
    expect((await list('checks-owed')).count).toBe(0);
    await g.cypher(`MATCH (w:Work {id: 'slice-a'}) SET w.archived = false`);
    await must(g, 'setStage', { id: 'slice-a', stage: 'review', state: 'dropped' }, 'builder');
    expect((await list('checks-owed')).count).toBe(0);
  });
});

describe('pure parts', () => {
  it('OwedChecksSchema takes known stages only, and owedByProject ignores a profile without the key', () => {
    expect(OwedChecksSchema.safeParse({ build: ['typecheck'] }).success).toBe(true);
    expect(OwedChecksSchema.safeParse({ shipping: ['typecheck'] }).success).toBe(false);
    expect(OwedChecksSchema.safeParse({ build: [''] }).success).toBe(false);
    const app = { profiles: [{ id: 'a', profile: { format: 1 } }, { id: 'b', profile: { owed_checks: { build: ['x'] } } }, { id: 'c', profile: { owed_checks: {} } }] } as unknown as App;
    expect([...owedByProject(app).keys()]).toEqual(['b']);
    expect(owedByProject({} as App).size).toBe(0);
  });

  it('parseRunRef: machine/run_id or run_id, nothing else', () => {
    expect(parseRunRef('main/2026-x')).toEqual({ machine: 'main', runId: '2026-x' });
    expect(parseRunRef('2026-x')).toEqual({ machine: null, runId: '2026-x' });
    for (const bad of ['', '/x', 'a/b/c', '.hidden', 'a b', '../x']) expect(parseRunRef(bad), bad).toBeNull();
  });
});
