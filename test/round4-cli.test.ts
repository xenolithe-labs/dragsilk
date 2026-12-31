// Round 4, slice 1: `dragsilk exists`, `dragsilk sync --quiet`, `dragsilk doctor` and the exit codes of the contract (P10), the
// server's single flight of syncs, and the GraphQL stub. Every call sets DRAGSILK_URL (a port nothing listens on = the tracker is down).
import { performance } from 'node:perf_hooks';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sendMutation } from '../src/cli/client.ts';
import { singleFlight, syncIdle, syncRuns } from '../src/sync/run.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { must, releases } from './graph/kit.ts';
import { cleanup, startTestServer, TEST_PORTS, track, trackEnv, type Env, type TestServer } from './helpers.ts';

let g: Graph;
let S: TestServer;
let down: Env;
const BUG = 'BUG-20261203-in-the-graph';

beforeAll(async () => {
  g = openGraph();
  S = await startTestServer();
  down = { ...S, url: `http://127.0.0.1:${TEST_PORTS.down}` }; // nothing listens there
});
afterAll(async () => {
  await S.close();
  await g.close();
  cleanup();
});
// `dragsilk sync --quiet` answers at once and the sync it requested goes on in the server; the next test's reset (MATCH (n) DETACH DELETE n)
// would then wait on the locks of that sync (a Neo4j lock wait that fails the test). Let the flight end before the next test starts.
afterEach(async () => {
  await syncIdle(S.srv.app);
});
beforeEach(async () => {
  await reset(g.driver);
  await releases(g);
  await must(g, 'newWork', { id: 'slice-one', title: 'One', release: '0.8.0' }, 'orchestrator');
  await must(g, 'newWork', { id: 'old-one', title: 'Old', release: '0.8.0' }, 'orchestrator');
  await must(g, 'archive', { id: 'old-one' }, 'orchestrator');
  await g.cypher(`CREATE (:Bug:Record {id: $id, uid: 'bug:' + $id, title: 't', severity: 'minor', effectiveSeverity: 'minor', severityPending: false, status: 'open', gone: false})`, { id: BUG });
  await g.cypher(`CREATE (:Bug:Record {id: 'BUG-20261203-left', uid: 'bug:BUG-20261203-left', title: 't', severity: 'minor', effectiveSeverity: 'minor', severityPending: false, status: 'open', gone: true})`);
});

describe('dragsilk exists (contract P10, P12)', () => {
  it('0 for a known work slug and a known bug, 3 for one the tracker does not know', async () => {
    const w = await track(S, 'exists', 'slice-one');
    expect({ code: w.code, err: w.err }).toEqual({ code: 0, err: '' });
    expect(w.out).toMatch(/^slice-one: known \(work\)/);
    expect((await track(S, 'exists', BUG)).code).toBe(0);
    const no = await track(S, 'exists', 'no-such-work');
    expect(no.code).toBe(3);
    expect(no.out).toContain('not known');
    expect((await track(S, 'exists', 'BUG-20261203-no-such-bug')).code).toBe(3);
  });

  it('an archived work item and a bug whose file is gone are known, and --json says so', async () => {
    const a = await track(S, 'exists', 'old-one', '--json');
    expect(a.code).toBe(0);
    expect(JSON.parse(a.out)).toEqual({ id: 'old-one', kind: 'work', known: true, archived: true });
    const gone = await track(S, 'exists', 'BUG-20261203-left', '--json');
    expect(gone.code).toBe(0);
    expect(JSON.parse(gone.out)).toEqual({ id: 'BUG-20261203-left', kind: 'bug', known: true, gone: true });
    expect(JSON.parse((await track(S, 'exists', 'nope', '--json')).out)).toEqual({ id: 'nope', kind: 'work', known: false });
  });

  it('64 for an id that is neither a work slug nor a bug id (P12 patterns, verbatim), and for no id', async () => {
    for (const id of ['Slice-One', 'BUG-2026-x', 'BUG-20261203-', 'BUG-20261203-Upper', '-x', 'a b', 'a/b', 'x'.repeat(201)]) {
      const r = await track(S, 'exists', id);
      expect(r.code, id).toBe(64);
      if (!id.startsWith('-')) expect(r.err, id).toMatch(/neither a work slug/); // '-x' is an unknown option: also 64
    }
    expect((await track(S, 'exists')).code).toBe(64);
    expect((await track(S, 'exists', 'a', 'b')).code).toBe(64);
    expect((await track(S, 'exists', 'a', '--bogus')).code).toBe(64);
  });

  it('4 when the tracker is not reachable', async () => {
    const r = await track(down, 'exists', 'slice-one');
    expect(r.code).toBe(4);
    expect(r.err).toMatch(/not reachable/);
  });
});

describe('dragsilk sync (contract P3, P10)', () => {
  it('without --quiet: the bug sync runs and exits 0; the tracker down is 4; a wrong command line is 64', async () => {
    const r = await track(S, 'sync');
    expect({ code: r.code, err: r.err }).toEqual({ code: 0, err: '' });
    expect(r.out).toMatch(/no docs\/bugs folder|bug sync/);
    const d = await track(down, 'sync');
    expect(d.code).toBe(4);
    expect(d.err).toMatch(/not reachable/);
    for (const args of [['--bogus'], ['extra'], ['--since', 'nothex'], ['--since', 'abc'], ['--since']]) expect((await track(S, 'sync', ...args)).code, args.join(' ')).toBe(64);
  });

  it('--quiet answers "requested" at once with exit 0 and nothing on stderr', async () => {
    const t0 = performance.now();
    const r = await track(S, 'sync', '--quiet');
    expect({ code: r.code, err: r.err, out: r.out }).toEqual({ code: 0, err: '', out: 'requested\n' });
    expect(performance.now() - t0).toBeLessThan(10_000); // node start-up dominates; the 2 s budget is checked below
  });

  it('--quiet with the tracker down: exit 0, one line on stderr, nothing queued, inside the budget', async () => {
    const t0 = performance.now();
    const r = await track(down, 'sync', '--quiet');
    expect(r.code).toBe(0);
    expect(r.out).toBe('');
    expect(r.err.trimEnd().split('\n')).toHaveLength(1);
    expect(r.err).toMatch(/^dragsilk: sync skipped \(.+\); the next sync catches up\n$/);
    expect(performance.now() - t0).toBeLessThan(5000);
    // nothing in the outbox
    expect((await track(down, 'outbox')).out).toContain('nothing waiting');
  });

  it('--quiet with a DRAGSILK_URL the environment check refuses: exit 0 and one line (a hook never fails)', async () => {
    const t0 = performance.now();
    const r = await trackEnv(down, { DRAGSILK_URL: '' }, 'sync', '--quiet');
    expect(r.code).toBe(0);
    expect(r.err.trimEnd().split('\n')).toHaveLength(1);
    expect(performance.now() - t0).toBeLessThan(5000);
  });

  it('--quiet is exit 0 whatever is wrong with the settings or the environment, and 64 only for the command line', async () => {
    const badEnv = await trackEnv(S, { DRAGSILK_URL: 'http://example.com:80' }, 'sync', '--quiet');
    expect(badEnv.code).toBe(0);
    expect(badEnv.err.trimEnd().split('\n')).toHaveLength(1);
    expect(badEnv.err).toMatch(/sync skipped/);
    const badCfg = await trackEnv(S, { DRAGSILK_CONFIG: '/nonexistent/dragsilk.config.json' }, 'sync', '--quiet');
    expect(badCfg.code).toBe(0);
    expect(badCfg.err).toMatch(/sync skipped \(no installation was found/);
    expect((await trackEnv(S, { DRAGSILK_URL: 'http://example.com:80' }, 'sync', '--quiet', '--bogus')).code).toBe(64);
    expect((await track(S, 'sync', '--quiet', '--since', 'zz')).code).toBe(64);
    // the hook's own command line parses; a folder the server does not know as a worktree of a configured repository is refused, and that is still exit 0
    const hook = await track(S, 'sync', '--quiet', '--repo', S.home);
    expect(hook.code).toBe(0);
    expect(hook.err.trimEnd().split('\n')).toHaveLength(1);
    expect(hook.err).toMatch(/sync skipped \(.*not a worktree of a repository the tracker reads/);
    // a --repo that is not a folder: exit 0 under --quiet, one line, no request made
    const nofolder = await track(S, 'sync', '--quiet', '--repo', '/nonexistent/folder');
    expect(nofolder.code).toBe(0);
    expect(nofolder.err).toMatch(/is not a folder/);
    expect((await track(S, 'sync', '--repo', '/nonexistent/folder')).code).toBe(1);
  });

  it('50 requests at once cost at most two runs, and every one is seen: the flight, gated', async () => {
    let started = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const flight = singleFlight(async () => {
      started++;
      if (started === 1) await gate; // the first run is slow: all the others arrive while it runs
      return started;
    });
    const all = Array.from({ length: 50 }, () => flight.request());
    expect(flight.running()).toBe(true);
    release();
    const answers = await Promise.all(all);
    expect(started).toBe(2);
    expect(new Set(answers)).toEqual(new Set([2])); // everyone gets the answer of the last run, which started after the last request
    expect(flight.running()).toBe(false);
    await flight.request();
    expect(started).toBe(3); // idle again: the next request starts a new flight
  });

  it('the server: 45 requests straight at it and 5 through the command are all answered "requested"; the runs they cause are counted', async () => {
    const before = syncRuns(S.srv.app);
    const direct = Array.from({ length: 45 }, () => sendMutation(S.url, 'syncNow', { quiet: true }, { by: 'bug sync', clientKey: `k-${Math.random().toString(36).slice(2)}` }, 5000));
    const viaCli = Array.from({ length: 5 }, () => track(S, 'sync', '--quiet'));
    for (const o of await Promise.all(direct)) expect(o).toMatchObject({ kind: 'ok', done: { message: 'requested' } });
    for (const c of await Promise.all(viaCli)) expect({ code: c.code, out: c.out }).toEqual({ code: 0, out: 'requested\n' });
    await S.srv.jobs.syncNow(); // joins the flight: when it returns, nothing runs
    expect(syncRuns(S.srv.app) - before).toBeGreaterThanOrEqual(1);
  });
});

describe('dragsilk doctor (contract P10)', () => {
  it('0 and "nothing to act on" on an empty graph; --json is the answer; 4 down; 64 for an argument', async () => {
    const r = await track(S, 'doctor');
    expect({ code: r.code, err: r.err }).toEqual({ code: 0, err: '' });
    expect(r.out).toContain('doctor: nothing to act on');
    expect(JSON.parse((await track(S, 'doctor', '--json')).out)).toMatchObject({ exitCode: 0, total: 0, ruleStart: null });
    expect((await track(down, 'doctor')).code).toBe(4);
    expect((await track(S, 'doctor', 'x')).code).toBe(64);
  });
});

describe('dragsilk code, bug-file and claim --print-item', () => {
  it('code reads a bug and a work item (empty until the git sync has run), --json is the answer, an unknown id is 1, a wrong shape 64', async () => {
    const r = await track(S, 'code', BUG);
    expect({ code: r.code, err: r.err }).toEqual({ code: 0, err: '' });
    expect(r.out).toMatch(new RegExp(`^${BUG}\\n.*no code links`, 's'));
    expect(JSON.parse((await track(S, 'code', BUG, '--json')).out)).toMatchObject({ id: BUG, links: [], linesChanged: 0 });
    expect((await track(S, 'code', 'slice-one')).out).toMatch(/^slice-one \(work\): 0 files in 0 commits/);
    expect((await track(S, 'code', 'BUG-20261203-nope')).code).toBe(1);
    expect((await track(S, 'code', 'Not An Id')).code).toBe(64);
    expect((await track(S, 'code')).code).toBe(64);
    expect((await track(down, 'code', BUG)).code).toBe(1);
  });

  it('bug-file checks its arguments before it sends anything (64 for a wrong command line, 1 for a path that is not a file key); the tracker decides the rest', async () => {
    for (const args of [[BUG], [BUG, 'src/a.ts', 'extra'], [BUG, 'src/a.ts', '--lines', '9-3'], [BUG, 'src/a.ts', '--lines', 'x'], [BUG, 'src/a.ts', '--lines', '1-2', '--symbol', 'f'], [BUG, 'src/a.ts', '--at', 'XYZ'], [BUG, 'src/a.ts', '--remove', '--confirmed'], [BUG, 'src/a.ts', '--symbol', 'a b'], [BUG, 'src/a.ts', '--repo', 'Bad Repo']]) {
      expect((await track(S, 'bug-file', ...args)).code, args.join(' ')).toBe(64);
    }
    for (const path of ['/etc/passwd', '../x', 'a/../b', 'a\\b', '.git/config', 'a//b']) {
      const r = await track(S, 'bug-file', BUG, path);
      expect(r.code, path).toBe(1);
      expect(r.err, path).toMatch(/path ".*" (is absolute|has a \.\. part|has a backslash|is inside \.git|has an empty part)/);
    }
    expect((await track(S, 'bug-file', 'not-a-bug', 'src/a.ts')).code).toBe(1);
    // a well-formed call reaches the tracker, which decides (the judgement code is slice 1 part 2's): refused with its words, exit 1
    const r = await track(S, 'bug-file', BUG, 'src/a.ts', '--lines', '120-140', '--confirmed');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^dragsilk: \S/);
  });

  it('claim --print-item prints only the slug', async () => {
    const r = await track(S, 'claim', 'slice-one', '--agent', 'builder-1', '--print-item');
    expect({ code: r.code, out: r.out }).toEqual({ code: 0, out: 'slice-one\n' });
    expect((await track(S, 'claim', 'slice-one', '--agent', 'builder-1')).out).toMatch(/claimed by builder-1/);
  });
});

describe('the other commands keep exit 1 when the tracker is down, and every usage error is 64', () => {
  it('stage down is 1; an unknown command is 64', async () => {
    expect((await track(down, 'list', 'bugs')).code).toBe(1);
    expect((await track(S, 'nonsense')).code).toBe(64);
  });
});
