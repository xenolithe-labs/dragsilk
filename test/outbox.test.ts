// The outbox: a write command that cannot reach the tracker is kept, said plainly, and sent in order when it is back.
import { createServer as createHttp } from 'node:http';
import { createServer, type Server } from 'node:net';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homeIdOf } from '../src/env.ts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Outbox } from '../src/cli/outbox.ts';
import { openGraph, reset, testNeo, type Graph } from './graph/helper.ts';
import { must, releases } from './graph/kit.ts';
import { cleanup, DEAD_DB_URI, lines, startTestServer, TEST_PORTS, tmp, track, trackEnv, type Env, type TestServer } from './helpers.ts';

let g: Graph;
const open: TestServer[] = [];
beforeAll(() => {
  g = openGraph();
});
afterEach(async () => {
  for (const s of open.splice(0)) await s.close();
});
afterAll(async () => {
  await g.close();
  cleanup();
});

const imp = (kind: string, rec: unknown) => must(g, 'importLegacy', { kind, json: JSON.stringify(rec) }, 'migrate');
const work = (id: string, over: Record<string, unknown> = {}) => imp('work', { id, title: `Work ${id}`, release: '0.8.0', stage: 'build', state: 'running', ...over });

beforeEach(async () => {
  await reset(g.driver, 153);
  await releases(g);
});

/** An env whose tracker is not there: a port nothing listens on, with its own home (outbox) and data folder. */
function downEnv(port = TEST_PORTS.down): Env & { box: Outbox } {
  const home = tmp('tracker-home-');
  const data = join(tmp(), 'data');
  const config = join(tmp(), 'c.json');
  writeFileSync(config, JSON.stringify({ next_w: 153, port: 4601 }));
  return { url: `http://127.0.0.1:${port}`, data, home, config, box: new Outbox(join(home, 'outbox')) };
}

/** Start a tracker server for an env that was down (same home, so it finds the outbox). */
async function bringUp(e: Env, extra: Parameters<typeof startTestServer>[0] = {}): Promise<TestServer> {
  const s = await startTestServer({ home: e.home, data: e.data, ...extra });
  open.push(s);
  return s;
}

const callsOf = (e: Env): { command: string; mutation: string; by: string | null; byFromWork?: string; clientKey: string; variables: Record<string, any> }[] => lines(join(e.home, 'outbox', 'calls.jsonl')) as never; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('the tracker is not reachable', () => {
  it('a write is saved, said plainly on stderr, and answered with a QUEUED line and exit 0', async () => {
    await work('pane-host');
    const e = downEnv();
    const r = await track(e, 'stage', 'pane-host', 'review', '--state', 'waiting', '--on', 'owner', '--note', 'W153');
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/the tracker is not reachable \(nothing is listening/);
    expect(r.err).toMatch(/saved to the outbox.*1 waiting.*sent when the tracker is back/);
    expect(r.err).toMatch(/pnpm start/);
    expect(r.out).toBe('QUEUED stage pane-host review (outbox: 1 waiting, not sent yet; the tracker is not reachable)\n');
    const [c] = callsOf(e);
    expect(c).toMatchObject({ command: 'stage pane-host review', mutation: 'setStage', variables: { id: 'pane-host', stage: 'review', state: 'waiting', on: 'owner', note: 'W153' }, byFromWork: 'pane-host', by: null });
    expect(c!.clientKey).toMatch(/^track-/);
    // nothing reached the graph
    expect((await g.cypher(`MATCH (w:Work {id: 'pane-host'}) RETURN w.stage AS s`))[0]!['s']).toBe('build');
    // a read says so too, and how to start it
    const read = await track(e, 'list', 'work');
    expect(read.code).toBe(1);
    expect(read.err).toMatch(/the tracker is not reachable.*Start it with: pnpm start/);
    expect(read.out).toBe('');
  });

  it('a report that never answers does not hang track: it is saved after 5 seconds', async () => {
    const socks = new Set<import('node:net').Socket>();
    const hang: Server = createServer((sock) => {
      socks.add(sock);
      sock.on('error', () => undefined);
    });
    await new Promise<void>((ok) => hang.listen(TEST_PORTS.hang, '127.0.0.1', ok));
    try {
      const e = downEnv(TEST_PORTS.hang);
      const t0 = Date.now();
      const r = await track(e, 'check', 'pane-host', 'unit', 'pass');
      expect(Date.now() - t0).toBeLessThan(15000);
      expect(r.code).toBe(0);
      expect(r.err).toMatch(/no answer within the time allowed/);
      expect(r.out).toMatch(/^QUEUED check pane-host/);
      expect(callsOf(e)).toHaveLength(1);
    } finally {
      for (const k of socks) k.destroy();
      await new Promise<void>((ok) => hang.close(() => ok()));
    }
  }, 30000);

  it('the database being down (503 DB_DOWN) and refusing the password (503 DB_AUTH) are outages too', async () => {
    const neo = testNeo();
    const dead = await startTestServer({ neo: { ...neo, uri: `bolt://127.0.0.1:${TEST_PORTS.forward}` } });
    open.push(dead);
    const r1 = await track(dead, 'check', 'pane-host', 'unit', 'pass');
    expect(r1.code).toBe(0);
    // the server answers 503 after its own retries (up to about 6 s): track may give up first, after 5 s; either way it is saved
    expect(r1.err).toMatch(/database is not reachable|no answer within the time allowed/);
    expect(r1.out).toMatch(/^QUEUED check pane-host/);
    expect(callsOf(dead)).toHaveLength(1);
    // another user name: Neo4j locks a user out for some seconds after a few wrong passwords, and that would shut out every other test
    const wrong = await startTestServer({ neo: { ...neo, user: 'no-such-user', password: ['not', 'the', 'password'].join('-') } });
    open.push(wrong);
    const r2 = await track(wrong, 'check', 'pane-host', 'unit', 'pass');
    expect(r2.code).toBe(0);
    expect(r2.err).toMatch(/refused its password/);
    expect(callsOf(wrong)).toHaveLength(1);
    const read = await track(wrong, 'list', 'work');
    expect(read.code).toBe(1);
    expect(read.err).toMatch(/not reachable/);
  }, 60000);

  it('replays in order, once: new work then stage then check on that slug, and a second replay changes nothing', async () => {
    const e = downEnv();
    for (const a of [
      ['new', 'work', 'offline-slice', '--title', 'Made offline', '--release', '0.8.0'],
      ['claim', 'offline-slice', '--agent', 'builder-4', '--model', 'sonnet'],
      ['stage', 'offline-slice', 'review'],
      ['check', 'offline-slice', 'unit', 'pass', '--note', 'rc=0'],
    ]) {
      const r = await track(e, ...a);
      expect(r.code).toBe(0);
      expect(r.out).toMatch(/^QUEUED /);
    }
    const waiting = callsOf(e);
    expect(waiting.map((c) => c.mutation)).toEqual(['newWork', 'claimWork', 'setStage', 'recordCheck']);
    expect(waiting[1]!.by).toBe('builder-4'); // claim names its agent
    const saved = readFileSync(join(e.home, 'outbox', 'calls.jsonl'), 'utf8');

    const s = await bringUp(e);
    const list = await track(s, 'list', 'work');
    expect(list.code).toBe(0);
    expect(list.err).toMatch(/sent 4 saved calls from the outbox/);
    expect(list.out).toMatch(/offline-slice\s+0\.8\.0\s+review\s+running\s+-\s+Made offline/);
    expect(callsOf(e)).toHaveLength(0);
    const order = await g.cypher(`MATCH (c:Change) WHERE c.action STARTS WITH 'work.' RETURN c.action AS a, c.by AS by ORDER BY c.n`);
    expect(order).toEqual([{ a: 'work.new', by: 'orchestrator' }, { a: 'work.claim', by: 'builder-4' }, { a: 'work.stage', by: 'builder-4' }, { a: 'work.check', by: 'builder-4' }]);

    // a half-finished replay leaves lines behind that were already applied: sending them again changes nothing
    const before = (await g.cypher(`MATCH (c:Change) RETURN count(c) AS n`))[0]!['n'];
    writeFileSync(join(e.home, 'outbox', 'calls.jsonl'), saved);
    const again = await track(s, 'outbox', '--replay');
    expect(again.out).toBe('sent 4, set aside 0, still waiting 0\n');
    expect((await g.cypher(`MATCH (c:Change) RETURN count(c) AS n`))[0]!['n']).toBe(before);
    expect((await g.cypher(`MATCH (c:Check)-[:RAN_FOR]->(:Work {id: 'offline-slice'}) RETURN count(c) AS n`))[0]!['n']).toBe(1);
  }, 60000);

  it('a call the tracker refuses for its content is set aside with the reason, and the replay goes on', async () => {
    await work('real-one');
    const e = downEnv();
    await track(e, 'stage', 'ghost-slice', 'review');
    await track(e, 'check', 'real-one', 'unit', 'pass');
    const s = await bringUp(e);
    const r = await track(s, 'feed');
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/refused a saved call and it was set aside in outbox\/refused\.jsonl: stage ghost-slice review: unknown work item "ghost-slice"/);
    expect(r.err).toMatch(/sent 1 saved call/);
    const refused = lines(join(e.home, 'outbox', 'refused.jsonl')) as { command: string; code: string; reason: string }[];
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ command: 'stage ghost-slice review', code: 'NOT_FOUND', reason: 'unknown work item "ghost-slice"' });
    expect(callsOf(e)).toHaveLength(0);
    expect((await g.cypher(`MATCH (c:Check)-[:RAN_FOR]->(:Work {id: 'real-one'}) RETURN c.result AS r`))[0]!['r']).toBe('pass');
    const list = await track(s, 'outbox');
    expect(list.out).toMatch(/nothing waiting[\s\S]*set aside as refused \(1[\s\S]*stage ghost-slice review: unknown work item/);
  }, 60000);

  it('ask with --option-picture offline: the picture waits for the id of the question', async () => {
    const e = downEnv();
    const pic = join(tmp(), 'a.png');
    writeFileSync(pic, 'AAA');
    const r = await track(e, 'ask', 'Which?', '--option', 'a=One', '--option', 'b=Two', '--option-picture', `a=${pic}`);
    expect(r.code).toBe(0);
    expect(r.out).toBe('QUEUED ask "Which?" (outbox: 1 waiting, not sent yet; the tracker is not reachable)\n'); // one line for the command; the id is not known yet
    const calls = callsOf(e);
    expect(calls.map((c) => c.mutation)).toEqual(['ask', 'addEvidence']);
    expect(calls[1]!.variables['links']).toEqual([{ $ref: calls[0]!.clientKey }]);
    expect(readdirSync(join(e.data, 'evidence', 'files'))).toHaveLength(1); // the file is in place at once
    const s = await bringUp(e);
    const rep = await track(s, 'outbox', '--replay');
    expect(rep.err).toMatch(/sent 2 saved calls.*ask "Which\?" -> W153/);
    const shows = await g.cypher(`MATCH (e:Evidence)-[:SHOWS]->(o:Option) RETURN o.id AS o`);
    expect(shows).toEqual([{ o: 'W153/a' }]);
  }, 60000);

  it('a call that depends on a refused call is set aside too', async () => {
    const e = downEnv();
    const pic = join(tmp(), 'a.png');
    writeFileSync(pic, 'AAA');
    await track(e, 'ask', 'Which?', '--option', 'a=One', '--about', 'no-such-work', '--option-picture', `a=${pic}`);
    const s = await bringUp(e);
    await track(s, 'outbox', '--replay');
    const refused = lines(join(e.home, 'outbox', 'refused.jsonl')) as { mutation: string; code: string }[];
    expect(refused.map((r) => `${r.mutation}:${r.code}`)).toEqual(['ask:NOT_FOUND', 'addEvidence:DEPENDS']);
    expect((await g.cypher(`MATCH (e:Evidence) RETURN count(e) AS n`))[0]!['n']).toBe(0);
  }, 60000);

  it('evidence is copied into place at once and recorded when the tracker is back', async () => {
    await work('pane-host');
    const e = downEnv();
    const src = join(tmp(), 'shot.png');
    writeFileSync(src, 'png');
    const r = await track(e, 'evidence', 'pane-host', src, '--title', 'Shot');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^QUEUED evidence pane-host shot\.png/);
    const [file] = readdirSync(join(e.data, 'evidence', 'files'));
    expect(file).toMatch(/^t[0-9a-f]{10}-shot\.png$/);
    const s = await bringUp(e);
    await track(s, 'outbox', '--replay');
    expect((await g.cypher(`MATCH (e:Evidence {id: 'E-0001'})-[:SHOWS]->(w) RETURN e.file AS f, e.title AS t, w.id AS w`))[0]).toEqual({ f: file, t: 'Shot', w: 'pane-host' });
  }, 60000);

  it('the server sends what waits when it starts', async () => {
    await work('pane-host');
    const e = downEnv();
    await track(e, 'check', 'pane-host', 'unit', 'pass');
    await track(e, 'stage', 'pane-host', 'review');
    const s = await bringUp(e, { jobs: { outbox: true } });
    for (let i = 0; i < 100 && callsOf(e).length > 0; i++) await new Promise((r) => setTimeout(r, 100));
    expect(callsOf(e)).toHaveLength(0);
    expect((await g.cypher(`MATCH (w:Work {id: 'pane-host'}) RETURN w.stage AS s`))[0]!['s']).toBe('review');
    void s;
  }, 60000);

  it('by comes from the work item when the tracker is back, and from what track saw when it is not', async () => {
    await work('pane-host');
    await g.cypher(`MATCH (w:Work {id: 'pane-host'}) MERGE (a:Agent {id: 'late-agent'}) MERGE (w)-[:WORKED_BY {since: datetime()}]->(a)`);
    const e = downEnv();
    await track(e, 'check', 'pane-host', 'unit', 'pass');
    expect(callsOf(e)[0]).toMatchObject({ by: null, byFromWork: 'pane-host' });
    e.box.rememberAgent('other-slice', 'builder-2');
    await track(e, 'check', 'other-slice', 'unit', 'pass');
    expect(callsOf(e)[1]).toMatchObject({ by: 'builder-2' });
    const s = await bringUp(e);
    await track(s, 'outbox', '--replay');
    expect((await g.cypher(`MATCH (c:Change {action: 'work.check'}) RETURN c.by AS by`))[0]!['by']).toBe('late-agent');
  }, 60000);

  it('a tracker that answers with faults: the stuck call waits behind a true message, and after three faults it is set aside so the rest can go', async () => {
    // a stand-in for a tracker that fails on every request (it says it serves the data home of `e`, as a real server does: a write is never sent to one that does not, N-6)
    let homeOfE = '';
    const faulty = createHttp((req, res) => {
      if (req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/plain', 'x-dragsilk-home': homeOfE });
        return void res.end("The tracker's GraphQL API: POST /graphql");
      }
      req.resume();
      req.on('end', () => {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ errors: [{ message: 'internal error', extensions: { code: 'INTERNAL' } }] }));
      });
    });
    await new Promise<void>((ok) => faulty.listen(0, '127.0.0.1', ok));
    const faultyPort = (faulty.address() as { port: number }).port;
    try {
      const e = downEnv(faultyPort);
      homeOfE = homeIdOf(e.home);
      const line = (n: number) => ({ v: 1 as const, at: new Date().toISOString(), command: `check pane-host c${n}`, mutation: 'recordCheck', variables: { id: 'pane-host', name: `c${n}`, result: 'pass' }, by: 'a', clientKey: `track-test-${n}`, home: homeIdOf(e.home) }); // as dragsilk saves it (review 4: a line with no data home is set aside)
      await e.box.append([line(1), line(2)]);
      // the first command: the stuck head fault #1; the command itself is saved behind it and says the true reason
      const r1 = await track(e, 'check', 'pane-host', 'c3', 'pass');
      expect(r1.code).toBe(0);
      expect(r1.err).toMatch(/the tracker answers, but earlier saved calls in the outbox could not be sent yet \(the tracker answered 500: internal error\), so this one waits behind them/);
      expect(r1.err).not.toMatch(/not reachable/);
      expect(r1.out).toBe('QUEUED check pane-host "c3" pass (outbox: 3 waiting, not sent yet; queued behind earlier calls that could not be sent: the tracker answered 500: internal error)\n');
      await track(e, 'check', 'pane-host', 'c4', 'pass'); // fault #2
      const r3 = await track(e, 'check', 'pane-host', 'c5', 'pass'); // fault #3: the head is set aside, the next one meets its first fault
      expect(r3.err).toMatch(/set aside in outbox\/refused\.jsonl: check pane-host c1: the tracker failed 3 times on this call/);
      const refused = lines(join(e.home, 'outbox', 'refused.jsonl')) as { code: string; command: string }[];
      expect(refused.map((x) => `${x.code}:${x.command}`)).toEqual(['FAULT:check pane-host c1']);
      expect(callsOf(e).map((c) => c.clientKey).slice(0, 2)).toEqual(['track-test-2', expect.stringMatching(/^track-/)]);
    } finally {
      await new Promise<void>((ok) => {
        faulty.closeAllConnections();
        faulty.close(() => ok());
      });
    }
  }, 60000);

  it('six commands at the same moment all reach the outbox', async () => {
    const e = downEnv();
    const runs = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => track(e, 'check', 'pane-host', `check ${n}`, 'pass')));
    expect(runs.map((r) => r.code)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(callsOf(e).map((c) => c.variables['name']).sort()).toEqual(['check 1', 'check 2', 'check 3', 'check 4', 'check 5', 'check 6']);
  }, 60000);

  it('a refusal while the tracker is up is an error, not an outbox entry', async () => {
    const s = await startTestServer();
    open.push(s);
    const r = await track(s, 'stage', 'nope', 'build');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/unknown work item "nope"/);
    expect(existsSync(join(s.home, 'outbox', 'calls.jsonl'))).toBe(false);
  });

  it('track with DRAGSILK_URL unset finds the server on 4600 to 4610', async () => {
    await work('pane-host');
    // the one test that needs the server's own range: `dragsilk` scans 4600 to 4610 from the settings file's port, so the server takes a
    // port of that range under a lock shared with other test runs (test/ports.ts) and the settings file names it
    const s = await startTestServer({ range: true });
    open.push(s);
    const r = await trackEnv(s, { DRAGSILK_URL: '' }, 'list', 'work');
    // an empty DRAGSILK_URL is not a URL: the environment is refused, never guessed at
    expect(r.code).not.toBe(0);
    const cfg = join(tmp(), 'c.json');
    writeFileSync(cfg, JSON.stringify({ next_w: 153, port: s.srv.port }));
    const env2 = { ...s, config: cfg };
    const child = await new Promise<{ code: number; out: string }>((ok) => {
      import('node:child_process').then(({ execFile }) =>
        execFile(process.execPath, [join(import.meta.dirname, '..', 'bin', 'dragsilk.ts'), 'list', 'work'], { env: { PATH: process.env['PATH'] ?? '', DRAGSILK_CONFIG: env2.config, DRAGSILK_DATA: s.data, DRAGSILK_HOME: s.home, DRAGSILK_NEO4J_URI: DEAD_DB_URI }, encoding: 'utf8' }, (err, out) => ok({ code: err ? 1 : 0, out })),
      );
    });
    expect(child.code).toBe(0);
    expect(child.out).toMatch(/pane-host/);
  }, 60000);
});
