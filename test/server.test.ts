// The server: /graphql and its refusals, uploads, /files, the live events, the page, and the database being down.
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { createConnection, createServer as netServer, type Server, type Socket } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { startServer, type Running } from '../src/server/server.ts';
import { repoRoot } from '../src/env.ts';
import { TEST_CONFIG, openGraph, reset, testNeo, type Graph } from './graph/helper.ts';
import { must, releases } from './graph/kit.ts';
import { TEST_OWNER_TOKEN, TEST_PORTS, freeServer, holdRangePorts, pageHeaders } from './helpers.ts';
import { TEST_BOLT } from './global-setup.ts';

let g: Graph;
let srv: Running;
let data: string;
const made: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'tracker-server-'));
  made.push(d);
  return d;
};

beforeAll(async () => {
  g = openGraph();
  data = tmp();
  const neo = testNeo();
  srv = await freeServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: neo, dataDir: data, config: TEST_CONFIG, webDist: join(tmp(), 'no-dist'), maxUploadBytes: 1024 * 1024 });
});
beforeEach(async () => {
  await reset(g.driver);
  await releases(g);
});
afterAll(async () => {
  await srv.close();
  await g.close();
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

interface Out {
  status: number;
  text: string;
  headers: IncomingMessage['headers'];
  json: () => any; // eslint-disable-line @typescript-eslint/no-explicit-any -- test helper: the shape differs per call
}
function http(server: Running, method: string, path: string, opts: { headers?: Record<string, string>; body?: string | Buffer } = {}): Promise<Out> {
  return new Promise((ok, bad) => {
    const req = httpRequest({ host: '127.0.0.1', port: server.port, method, path, headers: { host: `127.0.0.1:${server.port}`, ...opts.headers } }, (res) => {
      const c: Buffer[] = [];
      res.on('data', (d: Buffer) => c.push(d));
      res.on('end', () => {
        const text = Buffer.concat(c).toString('utf8');
        ok({ status: res.statusCode ?? 0, text, headers: res.headers, json: () => JSON.parse(text) });
      });
    });
    req.on('error', bad);
    req.end(opts.body);
  });
}
/** What the owner's page sends: the browser adds Sec-Fetch-Site itself. */
const gql = (server: Running, query: string, variables?: Record<string, unknown>, headers: Record<string, string> = pageHeaders(server.port)): Promise<Out> =>
  http(server, 'POST', '/graphql', { headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ query, variables }) });

describe('ports and the page', () => {
  it('binds 127.0.0.1 in 4601..4610 and falls forward when the port is taken', async () => {
    // the one test that needs the server's own range: two neighbouring ports, locked across test runs (test/ports.ts)
    const range = await holdRangePorts(1);
    const [first] = range.ports as [number, number];
    const open: Running[] = [];
    try {
      const one = await startServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: testNeo(), dataDir: tmp(), config: TEST_CONFIG, port: first, webDist: join(tmp(), 'x') });
      open.push(one);
      expect(one.port).toBe(first);
      expect(one.url).toBe(`http://127.0.0.1:${first}`);
      const second = await startServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: testNeo(), dataDir: tmp(), config: TEST_CONFIG, port: first, webDist: join(tmp(), 'x') });
      open.push(second);
      expect(second.port).toBeGreaterThan(first); // fell forward (an unlocked server of another run may hold `next` too)
      expect(second.port).toBeLessThanOrEqual(4610);
      expect((second.server.address() as { address: string }).address).toBe('127.0.0.1');
    } finally {
      for (const s of open) await s.close();
      range.release();
    }
    await expect(startServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: testNeo(), dataDir: tmp(), config: TEST_CONFIG, port: 80 })).rejects.toThrow(/between 4600 and 4610/);
  });

  it('the example settings file is within the allowed ports and parses', () => {
    const c = loadConfig(join(repoRoot, 'dragsilk.config.example.json'));
    expect(c.port).toBeGreaterThanOrEqual(4600);
    expect(c.port).toBeLessThanOrEqual(4610);
    expect(c.reference_checkouts).toEqual([]);
    expect(c.next_w).toBeGreaterThan(0);
  });

  it('serves a plain page when web/dist is missing and static files when it exists', async () => {
    const r = await http(srv, 'GET', '/');
    expect(r.status).toBe(200);
    expect(r.text).toContain('not built yet');
    const dist = tmp();
    mkdirSync(join(dist, 'assets'));
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title>page</title>');
    writeFileSync(join(dist, 'assets', 'a.js'), 'export {}');
    const withPage = await freeServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: testNeo(), dataDir: tmp(), config: TEST_CONFIG, webDist: dist });
    expect((await http(withPage, 'GET', '/assets/a.js')).headers['content-type']).toContain('javascript');
    expect((await http(withPage, 'GET', '/some/route')).text).toContain('<title>page</title>');
    expect((await http(withPage, 'GET', '/..%2f..%2fetc/passwd')).status).toBe(400);
    await withPage.close();
  });
});

describe('/graphql and its refusals', () => {
  it('GET answers one plain line that points at the schema; there is no playground', async () => {
    const r = await http(srv, 'GET', '/graphql');
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toContain('text/plain');
    expect(r.text.trim().split('\n')).toHaveLength(1);
    expect(r.text).toContain('/api/info');
    expect(r.text.toLowerCase()).not.toContain('<html');
  });

  it('refuses a wrong Host, a POST without X-Dragsilk: 1, and a cross-site request (reads and writes)', async () => {
    const body = JSON.stringify({ query: '{ health { database } }' });
    const wrongHost = await http(srv, 'POST', '/graphql', { headers: { host: 'evil.example:4601', 'x-dragsilk': '1' }, body });
    expect(wrongHost.status).toBe(403);
    expect((await http(srv, 'POST', '/graphql', { headers: { host: `127.0.0.1:${srv.port + 1}`, 'x-dragsilk': '1' }, body })).status).toBe(403);
    expect((await http(srv, 'POST', '/graphql', { body })).status).toBe(403);
    expect((await http(srv, 'POST', '/graphql', { headers: { 'x-dragsilk': '0' }, body })).status).toBe(403);
    expect((await http(srv, 'POST', '/graphql', { headers: { 'x-dragsilk': '1', 'sec-fetch-site': 'cross-site' }, body })).status).toBe(403);
    expect((await http(srv, 'GET', '/graphql', { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect((await http(srv, 'GET', '/files/x.png', { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect((await http(srv, 'PUT', '/graphql', { headers: { 'x-dragsilk': '1' } })).status).toBe(405);
    for (const v of ['same-origin', 'none', 'same-site']) expect((await gql(srv, '{ health { database } }', undefined, { 'x-dragsilk': '1', 'sec-fetch-site': v })).status).toBe(200);
    // nothing was written by the refused ones
    expect((await g.cypher(`MATCH (c:Change) RETURN count(c) AS n`))[0]!['n']).toBe(0);
  });

  it('answers a query and a mutation, and says what is wrong with a bad request', async () => {
    const q = await gql(srv, '{ health { database version } }');
    expect(q.status).toBe(200);
    expect(q.json().data.health).toMatchObject({ database: true });
    const m = await gql(srv, 'mutation($t: String!) { addItem(title: $t, release: "0.8.0", summary: "A test item with a line that says what it is.", caller: {by: "owner"}) { ok id change { n ownerN summary } } }', { t: 'From HTTP' });
    expect(m.json().data.addItem).toMatchObject({ ok: true, id: 'I-001', change: { n: 1, ownerN: 1 } });
    const refused = await gql(srv, 'mutation { addItem(title: "x", release: "9.9", summary: "A test item with a line that says what it is.", caller: {by: "owner"}) { ok } }');
    expect(refused.status).toBe(200);
    expect(refused.json().errors[0]).toMatchObject({ message: 'unknown release "9.9"', extensions: { code: 'NOT_FOUND', status: 404 } });
    expect((await http(srv, 'POST', '/graphql', { headers: { 'x-dragsilk': '1' }, body: 'not json' })).status).toBe(400);
    expect((await http(srv, 'POST', '/graphql', { headers: { 'x-dragsilk': '1' }, body: '{"nothing":1}' })).status).toBe(400);
    const unknownField = await gql(srv, '{ nothing }');
    expect(unknownField.status).toBe(400);
    expect(unknownField.json().errors[0].message).toContain('Cannot query field "nothing"');
    const small = await freeServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: testNeo(), dataDir: tmp(), config: TEST_CONFIG, webDist: join(tmp(), 'x'), maxGraphqlBytes: 2048 });
    const tooBig = await http(small, 'POST', '/graphql', { headers: { 'x-dragsilk': '1' }, body: Buffer.alloc(6000, 32) });
    expect(tooBig.status).toBe(413);
    expect(tooBig.json().error).toBe('request body too large');
    await small.close();
  });

  it('the old REST endpoints are gone', async () => {
    for (const [m, p] of [['GET', '/api/state'], ['GET', '/api/record/I-001'], ['POST', '/api/edit'], ['POST', '/api/rescan']] as const) {
      const r = await http(srv, m, p, { headers: { 'x-dragsilk': '1' } });
      expect(r.status, `${m} ${p}`).toBe(404);
    }
  });
});

describe('uploads and /files', () => {
  const upload = (qs: string, body: Buffer | string): Promise<Out> => http(srv, 'POST', `/api/evidence?${qs}`, { headers: pageHeaders(srv.port), body });
  const filesDir = (): string => join(data, 'evidence', 'files');
  const stored = (): string[] => (existsSync(filesDir()) ? readdirSync(filesDir()) : []);

  it('stores the file, records it with addEvidence, serves it with ranges and a sandbox policy', async () => {
    await must(g, 'newWork', { id: 'slice8', title: 'S', release: '0.8.0' }, 'orchestrator');
    const r = await upload('name=My%20shot.png&links=slice8&title=The%20board', Buffer.from('0123456789'));
    expect(r.status).toBe(200);
    const out = r.json();
    expect(out).toMatchObject({ ok: true, evidence: { id: 'E-0001', kind: 'picture', title: 'The board', bytes: 10 }, change: { ownerN: 1 } });
    expect(out.evidence.file).toMatch(/^u[0-9a-f]{10}-My_shot\.png$/);
    expect(stored()).toEqual([out.evidence.file]);
    const row = (await g.cypher(`MATCH (e:Evidence {id: 'E-0001'})-[:SHOWS]->(t) RETURN e.file AS file, e.addedBy AS by, t.uid AS uid`))[0]!;
    expect(row).toEqual({ file: out.evidence.file, by: 'owner', uid: 'work:slice8' });
    const full = await http(srv, 'GET', `/files/${out.evidence.file}`);
    expect(full.text).toBe('0123456789');
    expect(full.headers['content-type']).toBe('image/png');
    expect(full.headers['content-security-policy']).toContain('sandbox');
    expect(full.headers['x-content-type-options']).toBe('nosniff');
    const part = await http(srv, 'GET', `/files/${out.evidence.file}`, { headers: { range: 'bytes=2-4' } });
    expect(part.status).toBe(206);
    expect(part.text).toBe('234');
    expect(part.headers['content-range']).toBe('bytes 2-4/10');
    expect((await http(srv, 'GET', `/files/${out.evidence.file}`, { headers: { range: 'bytes=50-60' } })).status).toBe(416);
  });

  it('records an option picture for a decision', async () => {
    const d = await must(g, 'ask', { title: 'Which?', options: [{ key: 'a', text: 'A' }] }, 'designer');
    const r = await upload(`name=a.png&links=${d.id}&option=a`, 'png');
    expect(r.status).toBe(200);
    expect((await g.cypher(`MATCH (:Evidence {id: $id})-[:SHOWS]->(t) RETURN t.uid AS u ORDER BY u`, { id: r.json().evidence.id })).map((x) => x['u'])).toEqual([`decision:${d.id}`, `option:${d.id}/a`]);
  });

  it('refuses a role that is not before or after, and a role on a picture that shows no bug, and keeps nothing', async () => {
    await must(g, 'newWork', { id: 'slice9', title: 'S', release: '0.8.0' }, 'orchestrator');
    const before = stored();
    const bad = await upload('name=a.png&links=slice9&role=sideways', 'png');
    expect(bad.status).toBe(400);
    expect(bad.json().error).toMatch(/role/);
    const notBug = await upload('name=a.png&links=slice9&role=before', 'png');
    expect(notBug.status).toBe(400);
    expect(notBug.json().error).toMatch(/role/);
    expect(stored()).toEqual(before);
    expect((await g.cypher(`MATCH (e:Evidence) RETURN count(e) AS n`))[0]!['n']).toBe(0);
  });

  it('keeps nothing when the record is refused: a ../ link (400), an unknown link (404), a missing name, a file over the cap (413)', async () => {
    const before = stored();
    const traversal = await upload(`name=a.png&links=${encodeURIComponent('../../etc/passwd')}`, 'x');
    expect(traversal.status).toBe(400);
    expect(traversal.json().error).toMatch(/is not a record id/);
    expect((await upload('name=a.png&links=I-404', 'x')).status).toBe(404);
    expect((await upload('name=&links=', 'x')).status).toBe(400);
    const big = await upload('name=big.bin', Buffer.alloc(1024 * 1024 + 10));
    expect(big.status).toBe(413);
    expect(stored()).toEqual(before);
    expect((await g.cypher(`MATCH (e:Evidence) RETURN count(e) AS n`))[0]!['n']).toBe(0);
    expect(readdirSync(data).sort()).toEqual(['evidence']);
  });

  it('refuses a path traversal in /files and does not follow a link out of the folder', async () => {
    mkdirSync(filesDir(), { recursive: true });
    writeFileSync(join(data, 'secret.txt'), 'secret');
    for (const p of ['/files/..%2fsecret.txt', '/files/%2e%2e%2fsecret.txt', '/files/.hidden', '/files/a%5cb', '/files/a%00b']) {
      const r = await http(srv, 'GET', p);
      expect([400, 404], p).toContain(r.status);
      expect(r.text).not.toContain('secret');
    }
    expect((await http(srv, 'GET', '/files/nothing.png')).status).toBe(404);
    const { symlinkSync } = await import('node:fs');
    symlinkSync(join(data, 'secret.txt'), join(filesDir(), 'link.txt'));
    const viaLink = await http(srv, 'GET', '/files/link.txt');
    expect(viaLink.status).toBe(400);
    expect(viaLink.text).not.toContain('secret');
  });
});

describe('live events', () => {
  it('sends "changed" after a mutation committed, and not after one that was refused', async () => {
    const events: string[] = [];
    const req = httpRequest({ host: '127.0.0.1', port: srv.port, path: '/api/events', headers: { host: `127.0.0.1:${srv.port}` } }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (c: string) => events.push(c));
    });
    req.end();
    await new Promise((r) => setTimeout(r, 300));
    expect(events.join('')).toContain('event: hello');
    await gql(srv, 'mutation { addItem(title: "", release: "0.8.0", summary: "A test item with a line that says what it is.", caller: {by: "owner"}) { ok } }');
    await new Promise((r) => setTimeout(r, 300));
    expect(events.join('')).not.toContain('event: changed');
    await gql(srv, 'mutation { addItem(title: "Live", release: "0.8.0", summary: "A test item with a line that says what it is.", caller: {by: "owner"}) { ok } }');
    for (let i = 0; i < 40 && !events.join('').includes('event: changed'); i++) await new Promise((r) => setTimeout(r, 100));
    expect(events.join('')).toContain('event: changed');
    req.destroy();
  });
});

describe('the database is not reachable', () => {
  const DOWN = { errors: [{ message: "The tracker's database is not reachable. Start it with: pnpm db:up", extensions: { code: 'DB_DOWN' } }] };

  it('answers 503 DB_DOWN with the exact body, keeps serving the rest, and answers again when the database is back', async () => {
    // a closed port first
    const closed = await freeServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: { uri: `bolt://127.0.0.1:${TEST_PORTS.down}`, user: 'neo4j', password: 'x' }, dataDir: tmp(), config: TEST_CONFIG, webDist: join(tmp(), 'x') });
    const q = await gql(closed, '{ health { database } }');
    expect(q.status).toBe(503);
    expect(q.json()).toEqual(DOWN);
    const m = await gql(closed, 'mutation { addItem(title: "x", release: "0.8.0", summary: "A test item with a line that says what it is.", caller: {by: "owner"}) { ok } }');
    expect(m.status).toBe(503);
    expect(m.json()).toEqual(DOWN);
    const generated = await gql(closed, '{ items { id } }');
    expect(generated.status).toBe(503);
    expect(generated.json()).toEqual(DOWN);
    expect((await http(closed, 'GET', '/graphql')).status).toBe(200);
    expect((await http(closed, 'GET', '/')).status).toBe(200);
    expect((await upload503(closed)).status).toBe(503);
    await closed.close();

    // then a database that goes away and comes back: a small forwarder on DRAGSILK_TEST_FORWARD_PORT in front of the test database
    const neo = testNeo();
    const sockets = new Set<Socket>();
    let fwd: Server | null = null;
    const start = (): Promise<void> =>
      new Promise((ok) => {
        fwd = netServer((c) => {
          sockets.add(c);
          const up = createConnection({ host: '127.0.0.1', port: TEST_BOLT });
          sockets.add(up);
          c.pipe(up);
          up.pipe(c);
          const drop = (): void => void (c.destroy(), up.destroy());
          c.on('error', drop);
          up.on('error', drop);
          c.on('close', drop);
        }).listen(TEST_PORTS.forward, '127.0.0.1', () => ok());
      });
    const stop = (): Promise<void> =>
      new Promise((ok) => {
        for (const s of sockets) s.destroy();
        sockets.clear();
        fwd!.close(() => ok());
      });
    await start();
    const viaFwd = await freeServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: { ...neo, uri: `bolt://127.0.0.1:${TEST_PORTS.forward}` }, dataDir: tmp(), config: TEST_CONFIG, webDist: join(tmp(), 'x') });
    expect((await gql(viaFwd, '{ health { database } }')).status).toBe(200);
    await stop();
    const down = await gql(viaFwd, '{ health { database } }');
    expect(down.status).toBe(503);
    expect(down.json()).toEqual(DOWN);
    await start();
    const back = await gql(viaFwd, '{ health { database } }');
    expect(back.status).toBe(200);
    expect(back.json().data.health.database).toBe(true);
    await stop();
    await viaFwd.close();
  });

  async function upload503(s: Running): Promise<Out> {
    return http(s, 'POST', '/api/evidence?name=a.png&links=', { headers: pageHeaders(s.port), body: 'x' });
  }

  it('says so when the password is wrong, with its own code', async () => {
    const wrong = await freeServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: { ...testNeo(), password: 'not-the-password' }, dataDir: tmp(), config: TEST_CONFIG, webDist: join(tmp(), 'x') });
    const r = await gql(wrong, '{ health { database } }');
    expect(r.status).toBe(503);
    expect(r.json().errors[0].extensions.code).toBe('DB_AUTH');
    expect(JSON.stringify(r.json())).not.toContain('not-the-password');
    await wrong.close();
  });
});
