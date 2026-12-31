// What the run import refuses or cuts (run format 1), and how it says so: a link is never followed, a record that names another run than its folder,
// a record or a folder over its size setting, failures over the cap of 200 per stage, hostile text in a record, and the budget of one pass.
// Synthetic records only (test/runs-fixtures.ts).
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { buildDoctor } from '../src/graph/doctor.ts';
import { listInbox } from '../src/runs/files.ts';
import { importRuns, rebuildObservations } from '../src/runs/import.ts';
import { FAILURE_CAP, RUN_RECORD_FILE } from '../src/runs/record.ts';
import { openGraph, type Graph } from './graph/helper.ts';
import { cleanup, tmp } from './helpers.ts';
import { appOf as appFor, freshGraph, inboxWith, observations, putRun, runCount, runRecord } from './runs-fixtures.ts';

let g: Graph;
beforeAll(() => {
  g = openGraph();
});
afterAll(async () => {
  await g.close();
  cleanup();
});
beforeEach(() => freshGraph(g));

const appOf = (inbox: string, over: Record<string, unknown> = {}): Graph['app'] => appFor(g, inbox, over);
const refusedList = async (app: Graph['app']): Promise<{ count: number; text: string }> => {
  const l = (await buildDoctor(app)).lists.find((x) => x.key === 'run-files-refused')!;
  return { count: l.count, text: l.lines.map((x) => x.text).join('\n') };
};
const failureList = (n: number, stage = 'unit'): unknown[] => Array.from({ length: n }, (_, i) => ({ stage, tier: 'unit', file: `src/${stage}-f${i}.test.ts`, title: `t${i}`, outcome: 'failed', error_line: 'boom', attempt: 1 }));
/** Control, escape and direction characters: none of them may reach a stored text or a doctor line. */
const UNCLEAN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

describe('a link is never followed', () => {
  it('a run folder and a machine folder that are links are refused and listed, not skipped; what they point at is not read', async () => {
    const inbox = inboxWith([['main', 'run-001']]);
    const outside = tmp('outside-');
    putRun(outside, 'x', 'run-009');
    symlinkSync(join(outside, 'x', 'run-009'), join(inbox, 'main', 'linked'));
    symlinkSync(join(outside, 'x'), join(inbox, 'lane'));
    expect(listInbox(inbox).folders.filter((f) => f.bad !== null).map((f) => `${f.machine}/${f.folder}`).sort()).toEqual(['lane/(machine folder)', 'main/linked']);
    const app = appOf(inbox);
    const s = await importRuns(app);
    expect(s.imported).toBe(1);
    expect(s.refused.map((r) => r.reason).sort()).toEqual(['a machine folder that is a symbolic link is not followed', 'a run folder that is a symbolic link is not followed']);
    expect(await g.cypher(`MATCH (r:Run) RETURN r.id AS id`)).toEqual([{ id: 'main/run-001' }]);
    expect((await refusedList(app)).count).toBe(2);
  });

  it('a record that is a link is refused', async () => {
    const real = putRun(tmp('outside-'), 'main', 'run-001');
    const inbox = tmp('runs-inbox-');
    mkdirSync(join(inbox, 'main', 'run-001'), { recursive: true });
    symlinkSync(join(real, RUN_RECORD_FILE), join(inbox, 'main', 'run-001', RUN_RECORD_FILE));
    const s = await importRuns(appOf(inbox));
    expect(s.refused.map((r) => r.reason)).toEqual(['dragsilk-run.json is not a plain file']);
    expect(await runCount(g)).toBe(0);
  });

  it('an attachment that is a link refuses the whole folder, and the file it points at is archived nowhere', async () => {
    const secret = join(tmp('secret-'), 'secret.txt');
    writeFileSync(secret, 'synthetic secret text');
    const inbox = inboxWith([['main', 'run-001']]);
    const dir = join(inbox, 'main', 'run-001');
    rmSync(join(dir, 'out.log'));
    symlinkSync(secret, join(dir, 'out.log'));
    const app = appOf(inbox);
    expect((await importRuns(app)).refused.map((r) => r.reason)).toEqual(['out.log is not a plain file']);
    expect(await runCount(g)).toBe(0);
    expect(existsSync(app.runsDir!) ? readdirSync(app.runsDir!) : []).toEqual([]);
  });
});

describe('a record that names another run than its folder', () => {
  it('is refused with a plain reason and the run imported before stays; the live graph and a rebuild agree', async () => {
    const inbox = inboxWith([['main', 'run-001']]);
    const app = appOf(inbox);
    await importRuns(app);
    putRun(inbox, 'main', 'run-001', runRecord('run-two'));
    const s = await importRuns(app, { force: true });
    expect(s.refused.map((r) => r.reason)).toEqual(['run_id run-two is not the folder name (run-001)']);
    expect(await g.cypher(`MATCH (r:Run) RETURN r.runId AS id`)).toEqual([{ id: 'run-001' }]);
    expect((await refusedList(app)).text).toContain('main/run-001: run_id run-two is not the folder name (run-001)');
    const live = await observations(g);
    await rebuildObservations(app, { by: 'owner' });
    expect((await observations(g)).filter((l) => !l.startsWith('RunFile'))).toEqual(live.filter((l) => !l.startsWith('RunFile')));
  });

  it('a folder that names the machine of another folder is refused too', async () => {
    const inbox = tmp('runs-inbox-');
    putRun(inbox, 'main', 'run-001', runRecord('run-001', { machine: 'lane' }));
    expect((await importRuns(appOf(inbox))).refused.map((r) => r.reason)).toEqual(['machine lane is not the machine folder (main)']);
  });
});

describe('the size settings', () => {
  it('a record over runs_max_file_mb is refused naming the setting, and the doctor lists the folder', async () => {
    const inbox = tmp('runs-inbox-');
    const dir = putRun(inbox, 'main', 'run-001');
    writeFileSync(join(dir, RUN_RECORD_FILE), JSON.stringify(runRecord('run-001')).padEnd(1_500_000, ' '));
    const app = appOf(inbox, { runs_max_file_mb: 1 });
    expect((await importRuns(app)).refused.map((r) => r.reason)).toEqual(['dragsilk-run.json is larger than 1 MB (setting runs_max_file_mb)']);
    expect(await runCount(g)).toBe(0);
    expect((await refusedList(app)).text).toContain('main/run-001: dragsilk-run.json is larger than 1 MB');
  });

  it('an attachment over runs_max_file_mb and a folder over runs_max_folder_mb are each refused naming their setting', async () => {
    const inbox = tmp('runs-inbox-');
    putRun(inbox, 'main', 'run-001', runRecord('run-001'), { 'out.log': Buffer.alloc(1_500_000, 97) });
    const two = tmp('runs-inbox-');
    putRun(two, 'main', 'run-002', runRecord('run-002', { attachments: [{ name: 'a.log', kind: 'log' }, { name: 'b.log', kind: 'log' }] }), { 'a.log': Buffer.alloc(700_000, 97), 'b.log': Buffer.alloc(700_000, 98) });
    expect((await importRuns(appOf(inbox, { runs_max_file_mb: 1 }))).refused.map((r) => r.reason)).toEqual(['out.log is larger than 1 MB (setting runs_max_file_mb)']);
    expect((await importRuns(appOf(two, { runs_max_file_mb: 1, runs_max_folder_mb: 1 }))).refused.map((r) => r.reason)).toEqual(['the folder is larger than 1 MB (setting runs_max_folder_mb)']);
    expect(await runCount(g)).toBe(0);
  });

  it('the settings are checked when the settings are read: 0 is refused, and so is a value over the highest', () => {
    const file = (extra: Record<string, unknown>): string => {
      const p = join(tmp('cfg-'), 'dragsilk.config.json');
      writeFileSync(p, JSON.stringify({ next_w: 1, port: 4601, ...extra }));
      return p;
    };
    for (const [key, bad] of [['runs_max_file_mb', 0], ['runs_max_folder_mb', 0], ['runs_tick_max_mb', 0], ['runs_tick_budget_seconds', 0], ['runs_tick_budget_seconds', 3601]] as const) {
      expect(() => loadConfig(file({ [key]: bad })), `${key} ${bad}`).toThrow(key);
    }
    expect(loadConfig(file({ runs_max_file_mb: 8, runs_tick_budget_seconds: 30 }))).toMatchObject({ runs_max_file_mb: 8, runs_tick_budget_seconds: 30 });
  });
});

describe('the budget of one pass', () => {
  /** Three valid runs whose records carry 1.2 MB of padding (still valid JSON): over a budget of 1 MB after the first. */
  function paddedInbox(): string {
    const inbox = tmp('runs-inbox-');
    for (const id of ['run-a', 'run-b', 'run-c']) {
      const dir = putRun(inbox, 'main', id);
      writeFileSync(join(dir, RUN_RECORD_FILE), `${JSON.stringify(runRecord(id))}${' '.repeat(1_200_000)}`);
    }
    return inbox;
  }
  it('a pass that has read its size budget leaves the rest for the next pass and says so', async () => {
    const app = appOf(paddedInbox(), { runs_tick_max_mb: 1 });
    const first = await importRuns(app);
    expect(first).toMatchObject({ seen: 1, imported: 1, left: 2 });
    expect(first.message).toContain('2 more folders wait for the next pass');
    expect(await importRuns(app)).toMatchObject({ imported: 1, unchanged: 1, left: 1 });
    expect(await importRuns(app)).toMatchObject({ imported: 1, unchanged: 2, left: 0 });
    expect(await runCount(g)).toBe(3);
  });
  it('a person asking (force) has no budget', async () => {
    const app = appOf(paddedInbox(), { runs_tick_max_mb: 1 });
    expect(await importRuns(app, { force: true })).toMatchObject({ imported: 3, left: 0 });
  });
});

describe('failures over the cap of 200 per stage', () => {
  it('200 are stored and the rest are counted, per stage; the record in the archive still holds every one it was given', async () => {
    const inbox = tmp('runs-inbox-');
    putRun(inbox, 'main', 'run-001', runRecord('run-001', {
      stages: [{ stage: 'unit', tier: 'unit', status: 'failed' }, { stage: 'e2e', tier: 'e2e', status: 'failed' }],
      failures: [...failureList(250, 'unit'), ...failureList(201, 'e2e'), ...failureList(3, 'unit').map((f) => ({ ...(f as object), file: 'src/late.test.ts' }))],
      failures_capped: 4,
    }));
    const app = appOf(inbox);
    await importRuns(app);
    expect(FAILURE_CAP).toBe(200);
    expect(await g.cypher(`MATCH (f:Failure) RETURN f.stage AS stage, count(f) AS n ORDER BY stage`)).toEqual([{ stage: 'e2e', n: 200 }, { stage: 'unit', n: 200 }]);
    // 4 the writer said it cut + 50 + 1 + 3 over the cap of the unit stage that came after its 250th
    expect(await g.cypher(`MATCH (r:Run) RETURN r.failuresCapped AS c`)).toEqual([{ c: 4 + 53 + 1 }]);
    const archived = JSON.parse(gunzipSync(readFileSync(join(app.runsDir!, 'main', 'run-001', 'dragsilk-run.json.gz'))).toString()) as { failures: unknown[] };
    expect(archived.failures).toHaveLength(454);
    const before = await observations(g);
    await rebuildObservations(app, { by: 'owner' });
    expect(await observations(g)).toEqual(before);
  });

  it('a stage at the cap exactly loses nothing', async () => {
    const inbox = tmp('runs-inbox-');
    putRun(inbox, 'main', 'run-001', runRecord('run-001', { failures: failureList(200) }));
    await importRuns(appOf(inbox));
    expect(await g.cypher(`MATCH (r:Run) RETURN r.failuresCapped AS c`)).toEqual([{ c: 0 }]);
    expect(await g.cypher(`MATCH (f:Failure) RETURN count(f) AS n`)).toEqual([{ n: 200 }]);
  });
});

describe('hostile text in a record', () => {
  const hostile = {
    title: 'adds\u001b[31m red\u0000 \u202eevil\u2028 end',
    error_line: 'connect to postgres://admin:hunter2pass@db.example.com/x failed; Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345; at /Users/someone/work/a.ts:3 token=abc123def456\nsecond line',
  };
  it('is cleaned before it is stored: no control or direction character, no secret, no home folder', async () => {
    const inbox = tmp('runs-inbox-');
    putRun(inbox, 'main', 'run-001', runRecord('run-001', { failures: [{ stage: 'unit', tier: 'unit', file: 'src/a.test.ts', outcome: 'failed', attempt: 1, ...hostile }] }));
    const app = appOf(inbox);
    expect(await importRuns(app)).toMatchObject({ imported: 1, refused: [] });
    const [f] = await g.cypher(`MATCH (f:Failure) RETURN f.title AS title, f.errorLine AS line`);
    expect(f!['title']).toBe('adds red evil end');
    const line = String(f!['line']);
    expect(line).not.toMatch(UNCLEAN);
    expect(line).not.toContain('\n');
    for (const secret of ['hunter2pass', 'abcdefghijklmnopqrstuvwxyz012345', 'abc123def456', '/Users/someone']) expect(line, secret).not.toContain(secret);
    expect(line).toContain('/Users/<user>/work/a.ts:3');
    // and no doctor line of any list carries any of it
    const all = JSON.stringify((await buildDoctor(app)).lists.map((l) => l.lines));
    for (const secret of ['hunter2pass', 'abcdefghijklmnopqrstuvwxyz012345', 'abc123def456']) expect(all, secret).not.toContain(secret);
  });

  it('a refused record says why in one clean line: the hostile text in the reason and in the doctor line has no control or direction character', async () => {
    const inbox = tmp('runs-inbox-');
    const bad = 'evil\u202e\u001b[2J\u0000\nnext';
    putRun(inbox, 'main', 'run-001', runRecord('run-001', { run_id: bad }));
    putRun(inbox, 'main', 'run-002', runRecord('run-002', { [`odd${bad}`]: 1 }));
    putRun(inbox, 'main', 'run-003', runRecord('run-003', { failures: [{ stage: 'unit', tier: 'unit', file: `../../${bad}`, title: 't', outcome: 'failed', error_line: 'x', attempt: 1 }] }));
    putRun(inbox, 'main', 'run-004', runRecord('run-004', { stages: [{ stage: 'unit', tier: 'unit', status: bad }] }));
    const app = appOf(inbox);
    const s = await importRuns(app);
    expect(s).toMatchObject({ imported: 0 });
    expect(s.refused).toHaveLength(4);
    for (const r of s.refused) {
      expect(r.reason, r.folder).not.toMatch(UNCLEAN);
      expect(r.reason, r.folder).not.toContain('\n');
    }
    const doctor = await refusedList(app);
    expect(doctor.count).toBe(4);
    expect(doctor.text.split('\n')).toHaveLength(4);
    expect(doctor.text).not.toMatch(UNCLEAN);
    expect(await runCount(g)).toBe(0);
  });

  it('a field that fails the shape is named, never quoted: a secret-looking value in it does not reach the reason or the doctor line', async () => {
    const inbox = tmp('runs-inbox-');
    putRun(inbox, 'main', 'run-001', runRecord('run-001', { run_id: 'token=abcdef0123456789abcdef0123456789' }));
    const app = appOf(inbox);
    const s = await importRuns(app);
    expect(s.refused[0]!.reason).toContain('run_id');
    expect(s.refused[0]!.reason).not.toContain('abcdef0123456789');
    expect((await refusedList(app)).text).not.toContain('abcdef0123456789');
  });

  // A refusal that quotes the record's own text (a run_id that is a valid id but not the folder name, a failure file path with a `..` part) redacts it
  // as an error line is redacted (errorLine), so a secret-looking value never reaches the reason or the doctor line.
  it('a secret-looking failure file path of a refused record is not echoed in the doctor line', async () => {
    const inbox = tmp('runs-inbox-');
    const failure = { stage: 'unit', tier: 'unit', file: '../token=abcdef0123456789abcdef0123456789', title: 't', outcome: 'failed', error_line: 'x', attempt: 1 };
    putRun(inbox, 'main', 'run-001', runRecord('run-001', { failures: [failure] }));
    const app = appOf(inbox);
    await importRuns(app);
    expect((await refusedList(app)).text).not.toContain('abcdef0123456789');
  });

  it('writer-owned x- keys are dropped before the shape is checked, wherever they are', async () => {
    const inbox = tmp('runs-inbox-');
    putRun(inbox, 'main', 'run-001', runRecord('run-001', { 'x-note': { deep: ['a'] }, stages: [{ stage: 'unit', tier: 'unit', status: 'passed', 'x-why': 'because' }], failures: [] }));
    expect(await importRuns(appOf(inbox))).toMatchObject({ imported: 1, refused: [] });
  });
});
