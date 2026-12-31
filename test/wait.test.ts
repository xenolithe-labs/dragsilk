// `dragsilk wait`: a command the orchestrator runs in the background; it ends when there is something to read.
// Real server, real database, the real command as a child process. The ends of the stream (a dropped connection, a server that
// goes quiet) are tested with a small server of our own against runWait, because a test must be able to make them happen.
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer as httpServer, request as httpRequest, type Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runWait, sseEvents, type WaitDeps, type WaitSettings } from '../src/cli/wait.ts';
import { NotReachable } from '../src/cli/client.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { releases } from './graph/kit.ts';
import { DEAD_DB_URI, pageHeaders, TEST_PORTS, TRACK, cleanup, startTestServer, track, type Env, type Run, type TestServer } from './helpers.ts';

let g: Graph;
let S: TestServer;

beforeAll(async () => {
  g = openGraph();
  S = await startTestServer();
});
afterAll(async () => {
  await S.close();
  await g.close();
  cleanup();
});
beforeEach(async () => {
  await reset(g.driver, 153);
  await releases(g);
});

/** A call as the owner's page makes it. */
function gql(query: string, port: number = S.srv.port): Promise<{ status: number; text: string }> {
  return new Promise((ok, bad) => {
    const req = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: '/graphql', headers: { host: `127.0.0.1:${port}`, ...pageHeaders(port), 'content-type': 'application/json' } }, (res) => {
      const c: Buffer[] = [];
      res.on('data', (d: Buffer) => c.push(d));
      res.on('end', () => ok({ status: res.statusCode ?? 0, text: Buffer.concat(c).toString('utf8') }));
    });
    req.on('error', bad);
    req.end(JSON.stringify({ query }));
  });
}
const answer = async (w: string, key = 'a', port?: number): Promise<void> => {
  const r = await gql(`mutation { answerDecision(id: "${w}", answer: "${key}", caller: {by: "owner"}) { ok } }`, port);
  expect(r.text).toContain('"ok":true');
};
const ask = async (q = 'Which one?'): Promise<string> => {
  const r = await track(S, 'ask', q, '--option', 'a=First', '--option', 'b=Second');
  expect(r.code).toBe(0);
  return r.out.trim();
};

interface Running {
  child: ChildProcess;
  out: () => string;
  err: () => string;
  /** The end of the command: its exit code and the time it ended. */
  done: Promise<Run & { at: number }>;
  exited: () => boolean;
}
/** `dragsilk wait ...` in the background, the way the orchestrator runs it. */
function startWait(env: Env, args: string[], extra: Record<string, string> = {}): Running {
  const child = spawn(process.execPath, [TRACK, 'wait', ...args], {
    env: { PATH: process.env['PATH'] ?? '', DRAGSILK_URL: env.url, DRAGSILK_CONFIG: env.config, DRAGSILK_DATA: env.data, DRAGSILK_HOME: env.home, DRAGSILK_NO_GIT: '1', DRAGSILK_NEO4J_URI: DEAD_DB_URI, ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  let over = false;
  child.stdout!.setEncoding('utf8').on('data', (d: string) => (out += d));
  child.stderr!.setEncoding('utf8').on('data', (d: string) => (err += d));
  const done = new Promise<Run & { at: number }>((ok) => {
    child.on('close', (code, signal) => {
      over = true;
      ok({ code: code ?? (signal ? -1 : 0), out, err, at: Date.now() });
    });
  });
  return { child, out: () => out, err: () => err, done, exited: () => over };
}
const later = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** The command has been up long enough to have its stream open (it needs node and the file to start). */
const STARTED = 1500;
const live: Running[] = [];
const wait = (args: string[], env: Env = S): Running => {
  const w = startWait(env, args);
  live.push(w);
  return w;
};
afterAll(() => {
  for (const w of live) if (!w.exited()) w.child.kill('SIGKILL');
});

describe('dragsilk wait: what is there already', () => {
  it('a decision answered before the command starts ends it at once, with the answer printed (exit 0)', async () => {
    const w1 = await ask();
    await answer(w1);
    const t0 = Date.now();
    const w = wait(['--about', w1]);
    const r = await w.done;
    expect(r.code).toBe(0);
    expect(r.at - t0).toBeLessThan(4000);
    expect(r.out).toMatch(new RegExp(`^#1 .* decision\\.answer ${w1}\\n    owner answered ${w1} .*option a`));
    expect(r.err).toBe('');
  });

  it('an entry of the feed ends it at once without --about; a feed that is empty does not', async () => {
    const quiet = await wait(['--timeout', '1']).done;
    expect(quiet.code).toBe(2);
    const w1 = await ask();
    await answer(w1);
    const r = await wait(['--for', 'feed']).done;
    expect(r.code).toBe(0);
    expect(r.out).toContain(w1);
  });

  it('an answer that was acknowledged long ago still counts for --about W (the decision is answered), but not for --for feed', async () => {
    const w1 = await ask();
    await answer(w1);
    expect((await track(S, 'ack', '--all')).code).toBe(0);
    const state = await wait(['--about', w1]).done;
    expect(state.code).toBe(0);
    expect(state.out).toMatch(new RegExp(`^${w1} answered \\S+: option a \\(already answered\\)\\n$`));
    const feedOnly = await wait(['--for', 'feed', '--about', w1, '--timeout', '1']).done;
    expect(feedOnly.code).toBe(2);
    // an open decision is not answered
    const w2 = await ask('Another?');
    expect((await wait(['--about', w2, '--timeout', '1']).done).code).toBe(2);
  });

  it('--json prints what `dragsilk feed --json` prints for the same entry', async () => {
    const w1 = await ask();
    await answer(w1);
    const r = await wait(['--json', '--about', w1]).done;
    expect(r.code).toBe(0);
    const feed = await track(S, 'feed', '--json');
    expect(JSON.parse(r.out)).toEqual(JSON.parse(feed.out));
    expect(JSON.parse(r.out)[0]).toMatchObject({ owner_n: 1, action: 'decision.answer', acknowledged: false, changed: [w1] });
  });
});

describe('dragsilk wait: holding the stream', () => {
  it('an answer given while it waits ends it within a second, and it printed what dragsilk feed prints', async () => {
    const w1 = await ask();
    const w = wait(['--about', w1]);
    await later(STARTED);
    expect(w.exited()).toBe(false);
    const t0 = Date.now();
    await answer(w1);
    const r = await w.done;
    expect(r.code).toBe(0);
    expect(r.at - t0).toBeLessThan(1000);
    const feed = await track(S, 'feed');
    expect(r.out).toBe(feed.out);
  });

  it('--about names the record: another decision, or an answer to the wrong one, does not end it', async () => {
    const w1 = await ask('First?');
    const w2 = await ask('Second?');
    const w = wait(['--about', w2]);
    await later(STARTED);
    await answer(w1);
    await later(1000);
    expect(w.exited()).toBe(false);
    await answer(w2);
    const r = await w.done;
    expect(r.code).toBe(0);
    expect(r.out).toContain(w2);
    // the entry of w1 is in the feed, but not what this wait was for
    expect(r.out).not.toContain(w1);
  });

  it('--about takes several ids; an id nobody answered about does not end it', async () => {
    const w1 = await ask('First?');
    const w = wait(['--about', 'nothing-here', '--about', 'I-001', '--about', w1]);
    await later(STARTED);
    await answer(w1);
    expect((await w.done).code).toBe(0);
  });

  it('--about <work slug> and --about <I-id> end on the answer to a decision that was asked about that record', async () => {
    const slug = (await track(S, 'new', 'work', 'about-me', '--title', 'About me', '--release', '0.8.0')).code;
    expect(slug).toBe(0);
    const item = (await track(S, 'new', 'item', '--title', 'An item', '--release', '0.8.0')).out.match(/I-\d+/)![0];
    const asked = async (about: string): Promise<string> => {
      const r = await track(S, 'ask', `About ${about}?`, '--option', 'a=A', '--option', 'b=B', '--about', about);
      expect(r.code).toBe(0);
      return r.out.trim();
    };
    const wSlug = await asked('about-me');
    const wItem = await asked(item);
    const bySlug = wait(['--about', 'about-me', '--timeout', '20']);
    const byItem = wait(['--about', item, '--timeout', '20']);
    await later(STARTED);
    await answer(wSlug);
    const a = await bySlug.done;
    expect(a.code).toBe(0);
    expect(a.out).toContain(wSlug);
    // the answer about the work did not end the wait about the item
    expect(byItem.exited()).toBe(false);
    await answer(wItem);
    const b = await byItem.done;
    expect(b.code).toBe(0);
    expect(b.out).toContain(wItem);
    expect(b.out).not.toContain(wSlug);
  });

  it('--for decision ignores a change that is not about a decision; --for feed does not', async () => {
    const dec = wait(['--for', 'decision', '--timeout', '3']);
    const feed = wait(['--for', 'feed', '--timeout', '8']);
    await later(STARTED);
    const add = await gql(`mutation { addItem(title: "Live", release: "0.8.0", summary: "A test item with a line that says what it is.", caller: {by: "owner"}) { ok } }`);
    expect(add.text).toContain('"ok":true');
    const f = await feed.done;
    expect(f.code).toBe(0);
    expect(f.out).toMatch(/item\.add/);
    const d = await dec.done;
    expect(d.code).toBe(2);
    expect(d.out).not.toMatch(/item\.add/);
    // and a decision answer ends --for decision
    const w1 = await ask();
    const dec2 = wait(['--for', 'decision']);
    await later(STARTED);
    await answer(w1);
    expect((await dec2.done).code).toBe(0);
  });

  it('--timeout: exit 2 with one plain line after about that long; without anything to read', async () => {
    const t0 = Date.now();
    const r = await wait(['--timeout', '2']).done;
    expect(r.code).toBe(2);
    expect(r.at - t0).toBeGreaterThanOrEqual(2000);
    expect(r.out).toBe('nothing from the owner within 2 seconds\n');
    expect(r.err).toBe('');
    const json = await wait(['--timeout', '1', '--json']).done;
    expect(json.code).toBe(2);
    expect(JSON.parse(json.out)).toEqual([]);
  });

  it('is not acknowledged by waiting: the entry is still new for dragsilk feed afterwards', async () => {
    const w1 = await ask();
    const w = wait(['--about', w1]);
    await later(STARTED);
    await answer(w1);
    expect((await w.done).code).toBe(0);
    const feed = JSON.parse((await track(S, 'feed', '--json')).out) as { acknowledged: boolean }[];
    expect(feed).toHaveLength(1);
    expect(feed[0]!.acknowledged).toBe(false);
    expect((await g.cypher(`MATCH (c:Change {kind: 'owner'}) WHERE c.pickedUpAt IS NOT NULL RETURN count(c) AS n`))[0]!['n']).toBe(0);
    // and the waiting itself wrote no change
    expect((await g.cypher(`MATCH (c:Change) WHERE c.by = 'orchestrator' OR c.action = 'ack' RETURN count(c) AS n`))[0]!['n']).toBe(0);
  });

  it('a server that is stopped and started again does not end it, and an answer afterwards does', async () => {
    const w1 = await ask();
    const w = wait(['--about', w1]);
    await later(STARTED);
    const port = S.srv.port;
    await S.close();
    await later(1500);
    expect(w.exited()).toBe(false);
    S = await startTestServer({ port, data: S.data, home: S.home });
    expect(S.srv.port).toBe(port);
    await later(2500);
    expect(w.exited()).toBe(false);
    await answer(w1, 'b', port);
    const r = await w.done;
    expect(r.code).toBe(0);
    expect(r.out).toContain(w1);
  });

  it('SIGINT ends it cleanly (130) and leaves no connection open on the server', async () => {
    const open = (): Promise<number> => new Promise((ok) => S.srv.server.getConnections((_e, n) => ok(n)));
    const before = await open();
    const w = wait([]);
    await later(STARTED);
    expect(await open()).toBeGreaterThan(before);
    const t0 = Date.now();
    w.child.kill('SIGINT');
    const r = await w.done;
    expect(r.code).toBe(130);
    expect(r.at - t0).toBeLessThan(1500);
    expect(r.err).toBe('');
    await expect.poll(open, { timeout: 3000 }).toBe(before);
  });

  it('SIGTERM ends it with 143', async () => {
    const w = wait(['--about', 'x']);
    await later(STARTED);
    w.child.kill('SIGTERM');
    expect((await w.done).code).toBe(143);
  });
});

describe('dragsilk wait: the command line and an absent tracker', () => {
  it('a tracker nobody answers: exit 4 with a plain line, at once', async () => {
    const t0 = Date.now();
    const r = await wait([], { ...S, url: `http://127.0.0.1:${TEST_PORTS.down}` }).done;
    expect(r.code).toBe(4);
    expect(r.at - t0).toBeLessThan(5000);
    expect(r.err).toMatch(/^dragsilk: the tracker is not reachable \(.*; 1 attempt\)\. Start it with: pnpm start/);
    expect(r.out).toBe('');
  });

  it('a wrong command line is 64', async () => {
    for (const args of [['--for', 'bogus'], ['--timeout', '0'], ['--timeout', 'soon'], ['--about', '../etc'], ['stray']]) {
      const r = await wait(args).done;
      expect(r.code, args.join(' ')).toBe(64);
    }
  });

  it('is in dragsilk help', async () => {
    const r = await track(S, 'help');
    expect(r.out).toMatch(/\n  wait \[--for decision\|feed\|comment\|any\] \[--about <W-id\|slug\|I-id>\]\.\.\. \[--timeout <seconds>\] \[--json\]/);
  });
});

// ---- the stream itself: runWait against the real server and against a server that misbehaves ----

const FAST: WaitSettings = { timeoutMs: 15_000, maxFailures: 3, backoffMs: () => 20, idleMs: 5000, stableMs: 10_000 };

describe('runWait: no lost wake-up', () => {
  const realCheck = (base: string, stop: AbortSignal): Promise<string | null> =>
    import('../src/cli/client.ts').then(async (c) => {
      const d = await c.runQuery<{ ownerChanges: { ownerN: number }[] }>(base, '{ ownerChanges(all: false) { ownerN } }', {}, 5000, stop);
      return d.ownerChanges.length > 0 ? `found ${d.ownerChanges.map((x) => x.ownerN).join(',')}\n` : null;
    });

  it('a commit that lands after the check has read the feed, before it returned, is found (the event came during the check)', async () => {
    const w1 = await ask();
    let calls = 0;
    const deps: WaitDeps = {
      locate: async () => S.url,
      check: async (base, stop) => {
        calls++;
        const seen = await realCheck(base, stop); // reads: nothing yet
        if (calls === 1) {
          await answer(w1); // the answer commits while this check is still "running" ...
          await later(300); // ... and the server's "changed" (50 ms after the commit) arrives before the check returns
        }
        return seen;
      },
    };
    const t0 = Date.now();
    const out = await runWait({ ...FAST, timeoutMs: 8000 }, deps, new AbortController().signal);
    expect(out).toEqual({ kind: 'found', text: 'found 1\n' });
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  it('a commit between the stream opening and the first check is found by that check', async () => {
    const w1 = await ask();
    const deps: WaitDeps = {
      locate: async () => S.url,
      check: async (base, stop) => realCheck(base, stop),
    };
    // the answer lands the moment the stream is open (before the first check can read): the check or the event finds it
    const p = runWait({ ...FAST, timeoutMs: 8000 }, deps, new AbortController().signal);
    await answer(w1);
    expect(await p).toMatchObject({ kind: 'found' });
  });

  it('an event that arrives during a check makes the check run again (a check that ignored it would run once)', async () => {
    // the same scenario as the first, against a check that never says "found" for the first state: with no change event the wait would run to its timeout
    const w1 = await ask();
    let calls = 0;
    const deps: WaitDeps = {
      locate: async () => S.url,
      check: async () => {
        calls++;
        if (calls === 1) {
          await answer(w1);
          await later(300);
        }
        return null; // a check that never finds anything
      },
    };
    const out = await runWait({ ...FAST, timeoutMs: 1500 }, deps, new AbortController().signal);
    expect(out.kind).toBe('timeout');
    // the answer made the server send "changed": the check ran again for it (twice at least) instead of waiting for nothing
    expect(calls).toBeGreaterThanOrEqual(2);
  });
});

describe('runWait: a stream that breaks', () => {
  let fake: Server;
  let port = 0;
  let mode: 'hello-then-close' | 'hello-then-silence' | 'ok-then-found' = 'hello-then-close';
  let opened = 0;
  beforeAll(async () => {
    fake = httpServer((req, res) => {
      if (req.url !== '/api/events') return void res.writeHead(404).end();
      opened++;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: hello\ndata: {}\n\n');
      if (mode === 'hello-then-close') setTimeout(() => res.end(), 5);
      if (mode === 'ok-then-found') setTimeout(() => res.write('event: changed\ndata: {}\n\n'), 50);
    });
    await new Promise<void>((ok) => fake.listen(0, '127.0.0.1', ok));
    port = (fake.address() as { port: number }).port;
  });
  afterAll(async () => {
    fake.closeAllConnections();
    await new Promise<void>((ok) => fake.close(() => ok()));
  });
  const never = (): Promise<string | null> => Promise.resolve(null);

  it('a connection that drops again and again ends in exit 4 after the stated number of attempts, with a pause between them (no spin)', async () => {
    mode = 'hello-then-close';
    opened = 0;
    const t0 = Date.now();
    const out = await runWait({ ...FAST, maxFailures: 4, backoffMs: () => 100 }, { locate: async () => `http://127.0.0.1:${port}`, check: never }, new AbortController().signal);
    expect(out).toMatchObject({ kind: 'unreachable', attempts: 4 });
    expect(opened).toBe(4);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(300); // 3 pauses of 100 ms
  });

  it('a server that goes quiet (no ping) is taken as dead after idleMs', async () => {
    mode = 'hello-then-silence';
    opened = 0;
    const t0 = Date.now();
    const out = await runWait({ ...FAST, maxFailures: 2, idleMs: 300 }, { locate: async () => `http://127.0.0.1:${port}`, check: never }, new AbortController().signal);
    expect(out).toMatchObject({ kind: 'unreachable', attempts: 2 });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(600);
    expect(out.kind === 'unreachable' && out.why).toMatch(/no sign of the server/);
  });

  it('a check that finds nothing at hello and something after "changed" ends the wait', async () => {
    mode = 'ok-then-found';
    let calls = 0;
    const out = await runWait(FAST, { locate: async () => `http://127.0.0.1:${port}`, check: async () => (++calls >= 2 ? 'x\n' : null) }, new AbortController().signal);
    expect(out).toEqual({ kind: 'found', text: 'x\n' });
  });

  it('never started once nothing answers: the first attempt that fails is the end (exit 4), not a retry', async () => {
    const out = await runWait(FAST, { locate: async () => null, check: never }, new AbortController().signal);
    expect(out).toMatchObject({ kind: 'unreachable', attempts: 1 });
  });

  it('a check that fails because the tracker does not answer after it worked is retried with a pause', async () => {
    mode = 'hello-then-silence';
    let calls = 0;
    const out = await runWait(
      { ...FAST, maxFailures: 3, idleMs: 5000 },
      {
        locate: async () => `http://127.0.0.1:${port}`,
        check: async () => {
          calls++;
          if (calls === 1) return null;
          throw new NotReachable('the tracker database is down');
        },
      },
      new AbortController().signal,
    );
    // hello each time: attempt 1 works once, the next attempts fail their check until the number of failures is reached
    expect(out).toMatchObject({ kind: 'unreachable', attempts: 3 });
    expect(calls).toBe(3);
  });
});

describe('the event parser', () => {
  it('reads event names across chunks and ignores comments', () => {
    const b = { text: 'event: hello\ndata: {}\n\n: ping\n\nevent: chan' };
    expect([...sseEvents(b)]).toEqual(['hello']);
    b.text += 'ged\ndata: {"at":"x"}\n\n';
    expect([...sseEvents(b)]).toEqual(['changed']);
    expect(b.text).toBe('');
  });
});
