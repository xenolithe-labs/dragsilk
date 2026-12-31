// I-145 number 3: Health on a tidy installation. The process rules (merged work still at an earlier stage, an item still open while its work
// is done) are for information unless `doctor_strict` names them; the sample's made-up bug never fails a real project's Health; the shelves of a
// new project have a summary; the settings refuse a wrong `doctor_strict` key.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PROCESS_LISTS, doctorStrictProblem } from '../src/graph/doctor.ts';
import { ensureProject } from '../src/install/project.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { must, releases } from './graph/kit.ts';
import { cleanup, startTestServer, track, type TestServer } from './helpers.ts';
import { msg, scratchRepo, type Scratch } from './git-fixture.ts';

let g: Graph;
let S: TestServer | null = null;
let R: Scratch;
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
  await reset(g.driver, 141);
  await releases(g);
  R = scratchRepo({ 'README.md': 'root\n' }, 'chore: root');
});

type Doctor = { exitCode: number; total: number; lists: { key: string; information: boolean; count: number; lines: { id: string | null; text: string; command: string | null }[] }[] };
async function start(over: Record<string, unknown> = {}): Promise<TestServer> {
  S = await startTestServer({ config: { repo: R.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: R.dir }], code_reference: 'main', ...over } });
  return S;
}
const doctor = async (): Promise<Doctor> => {
  await S!.srv.jobs.syncNow();
  return JSON.parse((await track(S!, 'doctor', '--json')).out) as Doctor;
};

describe('process lists', () => {
  it('doctorStrictProblem names the key and the allowed ones', () => {
    expect(doctorStrictProblem(undefined)).toBeNull();
    expect(doctorStrictProblem(['work-merged-stage-behind'])).toBeNull();
    expect(doctorStrictProblem(['work-idle'])).toBe(`doctor_strict in the settings: "work-idle" is not a process list (allowed: ${PROCESS_LISTS.join(', ')})`);
  });

  it('merged work at an earlier stage is for information, exit 0; with doctor_strict it counts, exit 5', async () => {
    await must(g, 'newWork', { id: 'login-page', title: 'Login page', release: '0.8.0' }, 'orchestrator');
    await must(g, 'claimWork', { id: 'login-page', agent: 'walker' }, 'walker');
    R.git('checkout', '-q', '-b', 'feat-login');
    R.commit(msg('feat(login): sign in', 'Work: login-page'), { 'login.js': 'x\n' });
    R.git('checkout', '-q', 'main');
    R.merge('feat-login', 'merge: feat-login');
    await start();
    let d = await doctor();
    const l = d.lists.find((x) => x.key === 'work-merged-stage-behind')!;
    expect(l.count).toBe(1);
    expect(l.information).toBe(true);
    expect(l.lines[0]!.command).toContain('dragsilk stage login-page merged');
    expect(d.exitCode).toBe(0);
    await S!.close();
    await start({ doctor_strict: ['work-merged-stage-behind'] });
    d = await doctor();
    expect(d.lists.find((x) => x.key === 'work-merged-stage-behind')!.information).toBe(false);
    expect(d.exitCode).toBe(5);
  });

  it('the server refuses a doctor_strict key that is not a process list', async () => {
    await expect(startTestServer({ config: { doctor_strict: ['nonsense'] } })).rejects.toThrow(/doctor_strict in the settings: "nonsense" is not a process list \(allowed: work-merged-stage-behind, item-all-work-done\)/);
  });
});

describe('the sample and the shelves', () => {
  it('a commit of the sample repository that names its made-up bug is not listed when the bug is not read', async () => {
    // the sample repository is read, its commit names a bug nobody has a file for
    const sample = scratchRepo({ 'README.md': 's\n' }, 'chore: root');
    sample.commit(msg('feat(cart): x', 'Bug: BUG-20260101-sample-cart-total-rounding'), { 'a.js': '1\n' });
    await start({ repos: [{ name: 'acme-app', path: R.dir }, { name: 'sample', path: sample.dir }] });
    const d = await doctor();
    expect(d.lists.find((x) => x.key === 'commits-not-seen')?.count ?? 0).toBe(0);
    // the same bug named by a commit of any other repository is a real line
    R.commit(msg('feat(x): y', 'Bug: BUG-20260101-sample-cart-total-rounding'), { 'b.js': '1\n' });
    const d2 = await doctor();
    expect(d2.lists.find((x) => x.key === 'commits-not-seen')?.count).toBe(1);
  });

  it('the shelves ensureProject makes have a summary, so the doctor has nothing to say about them', async () => {
    await ensureProject(g.driver, 'acme-app', 'Acme App');
    const rows = await g.cypher(`MATCH (r:Release) WHERE r.id STARTS WITH 'acme-app@' RETURN r.id AS id, r.summary AS s, r.summarySource AS src ORDER BY r.id`);
    expect(rows.map((r) => [r['id'], typeof r['s'] === 'string' && (r['s'] as string).length > 10, r['src']])).toEqual([['acme-app@backlog', true, 'rule'], ['acme-app@later', true, 'rule']]);
  });
});
