// Whose turn it is (item comment-turns), the seams: `dragsilk list decisions` (turn column, --turn), `dragsilk list queue`, `dragsilk show`, the doctor line,
// `dragsilk wait --for comment`, and the page's own words/count. Real server, real database, the real command as a child process.
import { spawn, type ChildProcess } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildDoctor } from '../src/graph/doctor.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { releases } from './graph/kit.ts';
import { DEAD_DB_URI, pageHeaders, TRACK, cleanup, startTestServer, track, type Env, type Run, type TestServer } from './helpers.ts';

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
function gql(query: string): Promise<string> {
  const port = S.srv.port;
  return new Promise((ok, bad) => {
    const req = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: '/graphql', headers: { host: `127.0.0.1:${port}`, ...pageHeaders(port), 'content-type': 'application/json' } }, (res) => {
      const c: Buffer[] = [];
      res.on('data', (d: Buffer) => c.push(d));
      res.on('end', () => ok(Buffer.concat(c).toString('utf8')));
    });
    req.on('error', bad);
    req.end(JSON.stringify({ query }));
  });
}
/** The owner comments in the page: an owner change that is NOT picked up (a feed entry). */
const ownerComments = async (id: string, text: string): Promise<void> => {
  const r = await gql(`mutation { comment(id: ${JSON.stringify(id)}, text: ${JSON.stringify(text)}, caller: {by: "owner"}) { ok } }`);
  expect(r).toContain('"ok":true');
};
const ask = async (q: string): Promise<string> => {
  const r = await track(S, 'ask', q, '--option', 'a=First', '--option', 'b=Second');
  expect(r.code).toBe(0);
  return r.out.trim();
};
const json = <T>(r: Run): T => JSON.parse(r.out) as T;

describe('dragsilk list decisions: the turn column and --turn', () => {
  it('shows owner for a question nobody commented on, agent after the owner commented, owner again after the reply, - once answered', async () => {
    const w1 = await ask('First question?');
    const w2 = await ask('Second question?');
    await ownerComments(w2, 'Why this option?');
    const list = await track(S, 'list', 'decisions');
    expect(list.code).toBe(0);
    expect(list.out).toMatch(new RegExp(`${w1}\\s+open\\s+-\\s+owner turn\\s+First question`));
    expect(list.out).toMatch(new RegExp(`${w2}\\s+open\\s+-\\s+agent turn\\s+Second question`));
    expect((await track(S, 'comment', w2, 'Because it is smaller.')).code).toBe(0);
    expect((await track(S, 'list', 'decisions')).out).toMatch(new RegExp(`${w2}\\s+open\\s+-\\s+owner turn`));
    expect((await gql(`mutation { answerDecision(id: "${w1}", answer: "a", caller: {by: "owner"}) { ok } }`))).toContain('"ok":true');
    expect((await track(S, 'list', 'decisions')).out).toMatch(new RegExp(`${w1}\\s+answered\\s+-\\s+-\\s+First question`));
  });
  it('--turn agent lists only the agent\'s, --turn owner only the owner\'s; --json carries turn and its time; a bad value is a usage error', async () => {
    const w1 = await ask('Q one?');
    const w2 = await ask('Q two?');
    await ownerComments(w2, 'question from me');
    const agent = json<{ id: string; turn: string; turn_since: string | null; turn_comment: string | null }[]>(await track(S, 'list', 'decisions', '--turn', 'agent', '--json'));
    expect(agent.map((x) => [x.id, x.turn])).toEqual([[w2, 'agent']]);
    expect(agent[0]!.turn_since).not.toBeNull();
    expect(agent[0]!.turn_comment).toMatch(/^CM-\d+$/);
    const owner = json<{ id: string }[]>(await track(S, 'list', 'decisions', '--turn', 'owner', '--json'));
    expect(owner.map((x) => x.id)).toEqual([w1]);
    const bad = await track(S, 'list', 'decisions', '--turn', 'nobody');
    expect(bad.code).not.toBe(0);
    expect(bad.err).toMatch(/--turn/);
  });
});

describe('dragsilk list queue and dragsilk show', () => {
  it('queue lists the records whose turn is the agent\'s, after the queue itself; the queue\'s own json rows are unchanged', async () => {
    const w1 = await ask('Waiting for the agent?');
    await ownerComments(w1, 'please explain');
    const text = await track(S, 'list', 'queue');
    expect(text.code).toBe(0);
    expect(text.out).toMatch(/Agent's turn/);
    expect(text.out).toMatch(new RegExp(`${w1}\\s+decision\\s+\\S+ \\S+\\s+Waiting for the agent`));
    const rows = json<{ place: number | null; id: string; turn?: string }[]>(await track(S, 'list', 'queue', '--json'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ place: null, id: w1, turn: 'agent' });
    await track(S, 'comment', w1, 'answered it');
    expect((await track(S, 'list', 'queue')).out).not.toMatch(/Agent's turn/);
  });
  it('show prints the turn of a decision and of a work item waiting on the owner, with the typed waiting_on kept', async () => {
    const w1 = await ask('Show me?');
    expect((await track(S, 'show', w1)).out).toMatch(/turn: "?owner: waiting for the owner/);
    await ownerComments(w1, 'a question');
    expect((await track(S, 'show', w1)).out).toMatch(/turn: "?agent: replying to the owner's comment/);
    expect((await track(S, 'new', 'work', 'turn-work', '--title', 'A slice', '--release', '0.8.0')).code).toBe(0);
    await track(S, 'claim', 'turn-work', '--agent', 'builder-1', '--model', 'sonnet', '--branch', 'b', '--worktree', 'w');
    await track(S, 'stage', 'turn-work', 'build', '--state', 'waiting', '--on', 'owner', '--note', 'needs your word');
    await ownerComments('turn-work', 'what do you need?');
    const out = (await track(S, 'show', 'turn-work')).out;
    expect(out).toMatch(/waiting_on: owner/);
    expect(out).toMatch(/waiting_on_effective: agent/);
    expect(out).toMatch(/replying to the owner's comment/);
  });
});

describe('the doctor line: owner comments with no reply for more than N hours', () => {
  it('lists an old owner comment for information (never exit 5), names `dragsilk comment`, and clears on a reply', async () => {
    const w1 = await ask('Old question?');
    await ownerComments(w1, 'is this still planned?');
    const fresh = (await buildDoctor(g.app)).lists.find((l) => l.key === 'owner-comment-unanswered');
    expect(fresh?.count ?? 0).toBe(0);
    await g.cypher(`MATCH (c:Comment)-[:COMMENT_ON]->(:Decision {id: $id}) SET c.at = datetime() - duration('PT30H')`, { id: w1 });
    const d = await buildDoctor(g.app);
    const l = d.lists.find((x) => x.key === 'owner-comment-unanswered')!;
    expect(l.information).toBe(true);
    expect(l.title).toBe('Owner comments with no reply for more than 24 hours');
    expect(l.lines.map((x) => x.id)).toEqual([w1]);
    expect(l.lines[0]!.command).toBe(`dragsilk comment ${w1} "<your reply>"`);
    expect(d.exitCode).toBe(0);
    await track(S, 'comment', w1, 'yes, in 0.8.0');
    expect((await buildDoctor(g.app)).lists.find((x) => x.key === 'owner-comment-unanswered')!.count).toBe(0);
  });
});

interface Running {
  child: ChildProcess;
  out: () => string;
  done: Promise<Run>;
}
function startWait(env: Env, args: string[]): Running {
  const child = spawn(process.execPath, [TRACK, 'wait', ...args], {
    env: { PATH: process.env['PATH'] ?? '', DRAGSILK_URL: env.url, DRAGSILK_CONFIG: env.config, DRAGSILK_DATA: env.data, DRAGSILK_HOME: env.home, DRAGSILK_NO_GIT: '1', DRAGSILK_NEO4J_URI: DEAD_DB_URI },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  child.stdout!.setEncoding('utf8').on('data', (d: string) => (out += d));
  child.stderr!.setEncoding('utf8').on('data', (d: string) => (err += d));
  const done = new Promise<Run>((ok) => child.on('close', (code, signal) => ok({ code: code ?? (signal ? -1 : 0), out, err })));
  return { child, out: () => out, done };
}
const later = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('dragsilk wait --for comment: an owner comment wakes the agent', () => {
  const live: Running[] = [];
  afterAll(() => {
    for (const w of live) w.child.kill('SIGKILL');
  });
  const wait = (...args: string[]): Running => {
    const w = startWait(S, args);
    live.push(w);
    return w;
  };
  it('an owner comment made in the page while it waits ends it (exit 0) and prints the feed entry; --for any and --for feed wake too', async () => {
    const w1 = await ask('Wake me?');
    const byComment = wait('--for', 'comment');
    const byAny = wait('--for', 'any');
    const byFeed = wait('--for', 'feed');
    await later(1500);
    await ownerComments(w1, 'a question that needs a reply');
    for (const w of [byComment, byAny, byFeed]) {
      const r = await w.done;
      expect(r.code).toBe(0);
      expect(r.out).toMatch(/comment W\d+/);
      expect(r.out).toContain('a question that needs a reply');
    }
  });
  it('--for comment is not woken by a change that is not a comment (an answer), and times out with exit 2', async () => {
    const w1 = await ask('Answer me?');
    const w = wait('--for', 'comment', '--timeout', '3');
    await later(1500);
    expect(await gql(`mutation { answerDecision(id: "${w1}", answer: "a", caller: {by: "owner"}) { ok } }`)).toContain('"ok":true');
    expect((await w.done).code).toBe(2);
  });
  it('an owner comment already there when the command starts ends it at once, and an agent comment alone does not', async () => {
    const w1 = await ask('Already there?');
    await track(S, 'comment', w1, 'an agent speaks');
    expect((await wait('--for', 'comment', '--timeout', '2').done).code).toBe(2);
    await ownerComments(w1, 'the owner speaks');
    expect((await wait('--for', 'comment', '--timeout', '5').done).code).toBe(0);
  });
  it('a word that is not decision, feed, comment or any is a usage error that lists the four', async () => {
    const r = await wait('--for', 'nothing').done;
    expect(r.code).toBe(64);
    expect(r.err).toMatch(/decision, feed, comment or any/);
  });
});
