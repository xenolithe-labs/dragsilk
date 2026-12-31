// The run record reader (brief 3e, FORMATS.md section 4): hand-written, synthetic `dragsilk-run.json` files, no project's tools, no database.
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { limitsOf, readRunFolder } from '../src/runs/files.ts';
import { attachmentNames, FAILURE_CAP, identitySha, readRunRecord, reduceFiles, RUN_RECORD_FILE, RUN_RECORD_SOURCE } from '../src/runs/record.ts';
import { classOfPath, NO_RUNS_PROFILE, tierOfTestFile, tiersWithPathRule, type RunsProfile } from '../src/runs/tiers.ts';
import { signatureOf } from '../src/runs/text.ts';
import { Refused } from '../src/runs/types.ts';
import { cleanup, tmp } from './helpers.ts';

afterAll(cleanup);

const CTX = { machine: 'main', folder: 'run-001', repo: 'acme-app' };
const SHA = 'a'.repeat(40);
type Rec = Record<string, unknown>;
const base = (over: Rec = {}): Rec => ({
  format: 1,
  run_id: 'run-001',
  tool: 'ci',
  level: 'merge',
  commit: SHA,
  started_at: '2026-12-30T10:00:00Z',
  finished_at: '2026-12-30T10:05:00Z',
  result: 'failed',
  failed_stage: 'unit',
  stages: [{ stage: 'unit', tier: 'unit', status: 'failed', duration_ms: 61000, counts: { ran: 10, passed: 9, failed: 1, skipped: 0, flaky: 0 } }],
  failures: [{ stage: 'unit', tier: 'unit', file: 'src/a.test.ts', title: 'adds', outcome: 'failed', error_line: 'expected 2, got 3', attempt: 1 }],
  ...over,
});
const files = (rec: unknown): Map<string, Buffer> => new Map([[RUN_RECORD_FILE, Buffer.from(typeof rec === 'string' ? rec : JSON.stringify(rec))]]);
const refusal = (rec: unknown, ctx = CTX): string => {
  try {
    readRunRecord(files(rec), ctx);
  } catch (e) {
    if (e instanceof Refused) return e.message;
    throw e;
  }
  return 'NOT REFUSED';
};

describe('readRunRecord', () => {
  it('reads a hand-written record into a run, with the positions, the signature and the 0-based attempt', () => {
    const r = readRunRecord(files(base()), CTX);
    expect(r).toMatchObject({ machine: 'main', runId: 'run-001', repo: 'acme-app', tool: 'ci', level: 'merge', result: 'failed', commit: SHA, tree: null, dirty: null, failedStage: 'unit', source: RUN_RECORD_SOURCE, schema: 1, failuresCapped: 0 });
    expect(r.startedAt).toBe('2026-12-30T10:00:00.000Z');
    expect(r.stages).toEqual([expect.objectContaining({ stage: 'unit', tier: 'unit', position: 0, durationMs: 61000, label: '', counts: { ran: 10, passed: 9, failed: 1, skipped: 0, flaky: 0, heldFailing: null } })]);
    expect(r.failures[0]).toMatchObject({ file: 'src/a.test.ts', attempt: 0, signature: signatureOf('src/a.test.ts', 'expected 2, got 3'), project: '', label: '' });
  });
  it('the tool is a free word, not one of three', () => {
    expect(readRunRecord(files(base({ tool: 'my-own-runner' })), CTX).tool).toBe('my-own-runner');
  });
  it('250 failures in one stage store 200 and count the other 50; a stage of its own is counted by itself', () => {
    const failures = Array.from({ length: 250 }, (_, i) => ({ stage: 'unit', tier: 'unit', file: `src/f${i}.test.ts`, title: `t${i}`, outcome: 'failed', error_line: 'boom', attempt: 1 }));
    const r = readRunRecord(files(base({ failures })), CTX);
    expect(FAILURE_CAP).toBe(200);
    expect(r.failures).toHaveLength(200);
    expect(r.failuresCapped).toBe(50);
    const two = readRunRecord(files(base({ stages: [{ stage: 'unit', tier: 'unit', status: 'failed' }, { stage: 'e2e', tier: 'e2e', status: 'failed' }], failures: [...failures, { ...failures[0], stage: 'e2e' }], failures_capped: 5 })), CTX);
    expect(two.failuresCapped).toBe(55);
    expect(two.failures.filter((f) => f.stage === 'e2e')).toHaveLength(1);
  });
  it('a wrong run_id, a bad result word, format 2 and a wrong machine are each refused with one plain line', () => {
    const lines = [
      refusal(base({ run_id: 'another' })),
      refusal(base({ result: 'great' })),
      refusal(base({ format: 2 })),
      refusal(base({ machine: 'lane' })),
      refusal(base({ stages: 'none' })),
      refusal('{nope'),
    ];
    expect(lines).toEqual([
      'run_id another is not the folder name (run-001)',
      expect.stringContaining('dragsilk-run.json is not in the expected shape: result:'),
      'dragsilk-run.json has format 2; this tracker reads run format 1 only',
      'machine lane is not the machine folder (main)',
      expect.stringContaining('is not in the expected shape: stages:'),
      expect.stringContaining('dragsilk-run.json is not valid JSON'),
    ]);
    for (const l of lines) expect(String(l)).not.toContain('\n');
  });
  it('a path above the repository in a failure is refused; an unknown key is refused; an x- key is ignored anywhere', () => {
    expect(refusal(base({ failures: [{ ...(base()['failures'] as Rec[])[0], file: '../etc/passwd' }] }))).toContain('a failure file');
    expect(refusal(base({ colour: 'red' }))).toContain('is not in the expected shape');
    const r = readRunRecord(files(base({ 'x-note': { a: 1 }, stages: [{ stage: 'unit', tier: 'unit', status: 'passed', 'x-why': 'because' }], failures: [] })), CTX);
    expect(r.stages[0]!.status).toBe('passed');
  });
  it('text is cleaned: a control character and a secret in an error line do not reach the run', () => {
    const rec = base({ failures: [{ stage: 'unit', tier: 'unit', file: 'a.test.ts', title: 'a\u001b[31mred\u0000', outcome: 'failed', error_line: `Authorization: Bearer ${'k'.repeat(30)}`, attempt: 1 }] });
    const f = readRunRecord(files(rec), CTX).failures[0]!;
    expect(f.title).toBe('ared');
    expect(f.errorLine).not.toContain('kkkkkkkk');
  });
  it('the identity is the hash of the record; the archive keeps the record only', () => {
    const f = files(base());
    expect(identitySha(f)).toMatch(/^[0-9a-f]{64}$/);
    f.set('a.log', Buffer.from('x'));
    expect([...reduceFiles(f).keys()]).toEqual([RUN_RECORD_FILE]);
    expect(attachmentNames(Buffer.from(JSON.stringify({ attachments: [{ name: 'a.log' }, { name: '../x' }, { name: 'sub/y' }, { name: 'a.log' }, { name: RUN_RECORD_FILE }] })))).toEqual(['a.log']);
  });
});

describe('readRunFolder', () => {
  it('reads the record and the attachments it names, never a file it does not name', () => {
    const dir = join(tmp('rec-'), 'run-001');
    mkdirSync(dir);
    writeFileSync(join(dir, RUN_RECORD_FILE), JSON.stringify(base({ attachments: [{ name: 'report.json', kind: 'report' }, { name: 'gone.log', kind: 'log' }] })));
    writeFileSync(join(dir, 'report.json'), '{}');
    writeFileSync(join(dir, 'other.log'), 'x');
    expect([...readRunFolder(dir, limitsOf({})).keys()].sort()).toEqual(['dragsilk-run.json', 'report.json']);
  });
  it('a record over the size setting, a folder with no record and a record that is a link are each refused with one line', () => {
    const root = tmp('rec-');
    const dir = join(root, 'run-001');
    mkdirSync(dir);
    writeFileSync(join(dir, RUN_RECORD_FILE), JSON.stringify(base({ line: 'x'.repeat(250) })).padEnd(2 * 1024 * 1024, ' '));
    const msg = (d: string, l = limitsOf({ runs_max_file_mb: 1 })): string => {
      try {
        readRunFolder(d, l);
      } catch (e) {
        return (e as Error).message;
      }
      return 'NOT REFUSED';
    };
    expect(msg(dir)).toBe('dragsilk-run.json is larger than 1 MB (setting runs_max_file_mb)');
    const empty = join(root, 'empty');
    mkdirSync(empty);
    expect(msg(empty)).toBe('the folder holds no dragsilk-run.json');
    const linked = join(root, 'linked');
    mkdirSync(linked);
    symlinkSync(join(dir, RUN_RECORD_FILE), join(linked, RUN_RECORD_FILE));
    expect(msg(linked)).toBe('dragsilk-run.json is not a plain file');
  });
});

describe('the tier table and the path rules come from the profile', () => {
  const rp: RunsProfile = {
    tiers: [
      { name: 'unit', level: 'slice', test: true, paths: ['**/*.test.ts'] },
      { name: 'e2e', level: 'merge', test: true, paths: ['e2e/*.spec.ts'] },
      { name: 'lint', level: 'slice', test: false },
    ],
    pathClasses: { baseline: ['shots/**/*.png'], other: ['notes/**'] },
  };
  it('classes a test file by the first tier whose glob matches, and counts only tiers with a rule', () => {
    expect(tierOfTestFile('src/a.test.ts', rp.tiers)).toBe('unit');
    expect(tierOfTestFile('e2e/login.spec.ts', rp.tiers)).toBe('e2e');
    expect(tierOfTestFile('src/a.ts', rp.tiers)).toBeNull();
    expect(tiersWithPathRule(rp.tiers)).toEqual(['unit', 'e2e']);
  });
  it('classes a path as test, baseline, product or other', () => {
    expect(classOfPath('shots/start/a.png', rp)).toBe('baseline');
    expect(classOfPath('src/a.test.ts', rp)).toBe('test');
    expect(classOfPath('e2e/login.spec.ts', rp)).toBe('test');
    expect(classOfPath('notes/x.txt', rp)).toBe('other');
    expect(classOfPath('docs/guide.md', rp)).toBe('other');
    expect(classOfPath('src/a.ts', rp)).toBe('product');
  });
  it('with no tier table nothing is a tier and the neutral conventions still hold', () => {
    expect(tierOfTestFile('src/a.test.ts', NO_RUNS_PROFILE.tiers)).toBeNull();
    expect(classOfPath('src/a.test.ts', NO_RUNS_PROFILE)).toBe('test');
    expect(classOfPath('src/a.ts', NO_RUNS_PROFILE)).toBe('product');
  });
});
