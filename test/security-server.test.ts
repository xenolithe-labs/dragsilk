// The review's findings 1 (transport), 7 (bounds of /graphql), 10 (PDF policy, no generated mutation) at the server.
import { request as httpRequest } from 'node:http';
import { createConnection } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GraphQLError } from 'graphql';
import { Refusal, toGraphQLError } from '../src/graph/errors.ts';
import { buildResolvers } from '../src/graph/resolvers.ts';
import { SCHEMA_PATH } from '../src/graph/schema.ts';
import { MAX_ALIASES, MAX_DEPTH, MAX_ROOT_FIELDS } from '../src/server/limits.ts';
import { isFromPage, ownerCookieName, readBody, rewriteFaults, startServer, type Running } from '../src/server/server.ts';
import { TEST_CONFIG, openGraph, reset, testNeo, type Graph } from './graph/helper.ts';
import { releases } from './graph/kit.ts';
import { TEST_OWNER_TOKEN, freeServer, pageHeaders } from './helpers.ts';

let g: Graph;
let srv: Running;
let data: string;
const made: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'tracker-sec-'));
  made.push(d);
  return d;
};

beforeAll(async () => {
  g = openGraph();
  data = tmp();
  srv = await freeServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: testNeo(), dataDir: data, config: TEST_CONFIG, webDist: join(tmp(), 'no-dist') });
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
  headers: Record<string, string | string[] | undefined>;
  json: () => any; // eslint-disable-line @typescript-eslint/no-explicit-any -- test helper: the shape differs per call
}
function http(server: Running, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Out> {
  return new Promise((ok, bad) => {
    const req = httpRequest({ host: '127.0.0.1', port: server.port, method, path, headers: { host: `127.0.0.1:${server.port}`, ...headers } }, (res) => {
      const c: Buffer[] = [];
      res.on('data', (d: Buffer) => c.push(d));
      res.on('end', () => {
        const text = Buffer.concat(c).toString('utf8');
        ok({ status: res.statusCode ?? 0, text, headers: res.headers, json: () => JSON.parse(text) });
      });
    });
    req.on('error', bad);
    req.end(body);
  });
}
const TRACK = { 'x-dragsilk': '1', 'content-type': 'application/json' };
const post = (query: string, headers: Record<string, string> = TRACK): Promise<Out> => http(srv, 'POST', '/graphql', { 'content-type': 'application/json', ...headers }, JSON.stringify({ query }));
const ADD = 'mutation { addItem(title: "x", release: "0.8.0", summary: "A test item with a line that says what it is.", caller: {by: "owner"}) { ok change { ownerN } } }';

describe('what counts as the page', () => {
  it('Sec-Fetch-Site same-origin, or an Origin that is exactly this server, AND this server\'s owner cookie; nothing else', () => {
    const T = 'tok';
    const c = { cookie: `${ownerCookieName(4600)}=${T}` };
    expect(isFromPage({ 'sec-fetch-site': 'same-origin', ...c }, 4600, [], T)).toBe(true);
    expect(isFromPage({ origin: 'http://127.0.0.1:4600', ...c }, 4600, [], T)).toBe(true);
    expect(isFromPage({ origin: 'http://localhost:4600', ...c }, 4600, [], T)).toBe(true);
    // the page headers without the cookie, with another port's cookie, or with a wrong value: not the page
    expect(isFromPage({ 'sec-fetch-site': 'same-origin' }, 4600, [], T)).toBe(false);
    expect(isFromPage({ 'sec-fetch-site': 'same-origin', cookie: `${ownerCookieName(4601)}=${T}` }, 4600, [], T)).toBe(false);
    expect(isFromPage({ 'sec-fetch-site': 'same-origin', cookie: `${ownerCookieName(4600)}=other` }, 4600, [], T)).toBe(false);
    // a wrong value of the SAME length as the token is not the page either (compare the value, not its length; security review 2)
    expect(isFromPage({ 'sec-fetch-site': 'same-origin', cookie: `${ownerCookieName(4600)}=${T.slice(0, -1)}X` }, 4600, [], T)).toBe(false);
    expect(isFromPage({ 'sec-fetch-site': 'same-origin', cookie: `${ownerCookieName(4600)}=${'x'.repeat(T.length)}` }, 4600, [], T)).toBe(false);
    for (const h of [{}, { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'none' }, { origin: 'http://127.0.0.1:4601' }, { origin: 'http://127.0.0.1:4600.evil.example' }, { origin: 'https://127.0.0.1:4600' }, { origin: 'null' }]) {
      expect(isFromPage({ ...h, ...c }, 4600, [], T), JSON.stringify(h)).toBe(false);
    }
  });

  it('an owner call without those headers is refused over HTTP; with them it is the owner\'s', async () => {
    const without = await post(ADD);
    expect(without.json().errors[0].message).toBe('the name "owner" is only for the owner\'s page. Use your own agent name.');
    expect((await g.cypher(`MATCH (c:Change) RETURN count(c) AS n`))[0]!['n']).toBe(0);
    const wrongOrigin = await post(ADD, { ...TRACK, origin: `http://127.0.0.1:${srv.port + 1}`, cookie: pageHeaders(srv.port)['cookie']! });
    expect(wrongOrigin.status).toBe(403); // a foreign Origin is refused before anything runs (review S3)
    const sameOrigin = await post(ADD, { ...TRACK, ...pageHeaders(srv.port) });
    expect(sameOrigin.json().data.addItem.change.ownerN).toBe(1);
    const byOrigin = await post(ADD, { ...TRACK, origin: `http://localhost:${srv.port}`, cookie: pageHeaders(srv.port)['cookie']! });
    expect(byOrigin.json().data.addItem.change.ownerN).toBe(2);
  });

  it('an upload comes from the page only; an agent attaches files with dragsilk evidence', async () => {
    const r = await http(srv, 'POST', '/api/evidence?name=a.png&links=', { 'x-dragsilk': '1' }, 'x');
    expect(r.status).toBe(403);
    expect(r.json().error).toMatch(/uploads come from the owner's page/);
  });
});

// KNOWN LIMIT (L1/L2, security.md): the cookie stops a web page and a forged header. It does NOT stop a program that can run `curl` as you:
// it fetches `/` first, takes the cookie and sends it back. This is a speed bump, not a lock; S2 is not fixed.
describe('the owner cookie (review S2: a speed bump, known limit L2)', () => {
  it('forged page headers alone are not the owner; the cookie the page was given is', async () => {
    const dist = tmp();
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title>page</title>');
    const own = await freeServer({ neo4j: testNeo(), dataDir: tmp(), config: TEST_CONFIG, webDist: dist });
    try {
      const call = (headers: Record<string, string>): Promise<Out> => http(own, 'POST', '/graphql', { 'content-type': 'application/json', 'x-dragsilk': '1', ...headers }, JSON.stringify({ query: ADD }));
      // what a script can forge: both page headers, no cookie
      const forged = await call({ 'sec-fetch-site': 'same-origin', origin: `http://127.0.0.1:${own.port}` });
      expect(forged.json().errors[0].message).toMatch(/only for the owner's page/);
      const forgedUpload = await http(own, 'POST', '/api/evidence?name=a.txt&links=', { 'x-dragsilk': '1', 'sec-fetch-site': 'same-origin' }, 'x');
      expect(forgedUpload.status).toBe(403);
      expect((await g.cypher(`MATCH (c:Change) RETURN count(c) AS n`))[0]!['n']).toBe(0);
      // the real shape: the browser opens the page (navigation), then its script calls the API with the cookie it was given
      const nav = await http(own, 'GET', '/', { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', accept: 'text/html' });
      expect(nav.status).toBe(200);
      const set = ([] as string[]).concat(nav.headers['set-cookie'] ?? []);
      expect(set).toHaveLength(1);
      expect(set[0]).toMatch(/; HttpOnly/);
      expect(set[0]).toMatch(/; SameSite=Strict/);
      const cookie = set[0]!.split(';')[0]!;
      const page = await call({ 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', origin: `http://127.0.0.1:${own.port}`, cookie });
      expect(page.json().data.addItem.change.ownerN).toBe(1);
      const upload = await http(own, 'POST', '/api/evidence?name=a.txt&links=', { 'x-dragsilk': '1', 'sec-fetch-site': 'same-origin', cookie }, 'x');
      expect(upload.status).toBe(200);
      // a wrong token, or a cookie of another port's name, is not the owner
      expect((await call({ 'sec-fetch-site': 'same-origin', cookie: cookie.replace(/=.*/, '=wrong') })).json().errors[0].message).toMatch(/only for the owner's page/);
      // the cookie also arrives with the event stream, so a page left open across a restart can act again
      const ev = await new Promise<string[]>((ok, bad) => {
        const r = httpRequest({ host: '127.0.0.1', port: own.port, path: '/api/events', headers: { host: `127.0.0.1:${own.port}` } }, (res) => {
          ok(([] as string[]).concat(res.headers['set-cookie'] ?? []));
          res.destroy();
        });
        r.on('error', bad);
        r.end();
      });
      expect(ev[0]?.split(';')[0]).toBe(cookie);
    } finally {
      await own.close();
    }
  }, 30000);
});

describe('Origin (review S3)', () => {
  const body = JSON.stringify({ query: '{ health { database } }' });
  const withOrigin = (origin: string, path = '/graphql', method = 'POST'): Promise<Out> => http(srv, method, path, { 'content-type': 'application/json', 'x-dragsilk': '1', origin }, method === 'POST' ? body : undefined);
  it('refuses any request whose Origin is not this server, for every path', async () => {
    for (const o of ['http://evil.example', 'null', `http://127.0.0.1:${srv.port + 1}`, `http://127.0.0.1:${srv.port}.evil.example`, `https://127.0.0.1:${srv.port}`]) {
      expect((await withOrigin(o)).status, o).toBe(403);
    }
    expect((await withOrigin('http://evil.example', '/api/info', 'GET')).status).toBe(403);
    expect((await withOrigin('http://evil.example', '/files/x.png', 'GET')).status).toBe(403);
  });
  it('lets this server\'s own origins and a request with no Origin through', async () => {
    expect((await withOrigin(`http://127.0.0.1:${srv.port}`)).status).toBe(200);
    expect((await withOrigin(`http://localhost:${srv.port}`)).status).toBe(200);
    expect((await http(srv, 'POST', '/graphql', { 'content-type': 'application/json', 'x-dragsilk': '1' }, body)).status).toBe(200);
  });
});

describe('/graphql bounds', () => {
  const nest = (n: number): string => `{ ${'a { '.repeat(n)}id${' }'.repeat(n)} }`;
  it('refuses a document nested deeper than the page ever asks', async () => {
    const r = await post(nest(MAX_DEPTH + 1));
    expect(r.status).toBe(400);
    expect(r.json().errors[0].message).toBe(`the query is nested deeper than ${MAX_DEPTH} levels`);
    // a deep chain through fragments is counted too, and a fragment cycle neither hangs nor passes
    const viaFragments = await post('query { ...F0 } fragment F0 on Query { a { ...F1 } } fragment F1 on Query { a { ...F2 } } fragment F2 on Query { a { ...F3 } } fragment F3 on Query { a { ...F4 } } fragment F4 on Query { a { ...F5 } } fragment F5 on Query { a { ...F6 } } fragment F6 on Query { a { b { c { d { e } } } } }');
    expect(viaFragments.status).toBe(400);
    expect(viaFragments.json().errors[0].message).toMatch(/nested deeper/);
    const cycle = await post('query { ...A } fragment A on Query { ...B } fragment B on Query { ...A }');
    expect(cycle.status).toBe(400);
  });

  it('refuses more root fields or aliases than a request needs, and still answers the page\'s own queries', async () => {
    const many = (n: number): string => `{ ${Array.from({ length: n }, (_, i) => `h${i}: health { database }`).join(' ')} }`;
    const rootFields = await post(many(MAX_ROOT_FIELDS + 1));
    expect(rootFields.status).toBe(400);
    expect(rootFields.json().errors[0].message).toMatch(new RegExp(`at most ${MAX_ROOT_FIELDS}`));
    const nested = `{ health { ${Array.from({ length: MAX_ALIASES + 1 }, (_, i) => `d${i}: database`).join(' ')} } }`;
    const aliases = await post(nested);
    expect(aliases.status).toBe(400);
    expect(aliases.json().errors[0].message).toMatch(new RegExp(`at most ${MAX_ALIASES} are allowed`));
    const fine = await post(many(MAX_ROOT_FIELDS));
    expect(fine.status).toBe(200);
  });

  it('tells a fault in one generic sentence, alone (500) or next to a refusal (200)', async () => {
    const fault = new GraphQLError('boom: MATCH (n) at /Users/someone/secret/path.ts:12', { originalError: new Error('boom: MATCH (n) at /Users/someone/secret/path.ts:12'), path: ['health'] });
    const refusal = toGraphQLError(new Refusal('no such record', 404));
    const mixed = rewriteFaults({ data: null, errors: [fault, refusal] });
    expect(mixed.status).toBe(200);
    expect(JSON.stringify(mixed.body)).not.toContain('boom');
    expect(JSON.stringify(mixed.body)).not.toContain('/Users/');
    const codes = (mixed.body as { errors: { message: string; extensions: { code: string } }[] }).errors;
    expect(codes.map((e) => [e.message, e.extensions.code])).toEqual([['internal error', 'INTERNAL'], ['no such record', 'NOT_FOUND']]);
    expect(mixed.faults).toEqual([fault]);
    const alone = rewriteFaults({ data: null, errors: [fault] });
    expect(alone.status).toBe(500);
    expect(JSON.stringify(alone.body)).not.toContain('boom');
    // and over HTTP: a fault inside the driver reaches the client as the generic sentence
    const original = srv.app.driver.session.bind(srv.app.driver);
    (srv.app.driver as { session: unknown }).session = () => {
      throw new Error('boom: MATCH (n) at /Users/someone/secret/path.ts:12');
    };
    try {
      const r = await post('{ health { database } }');
      expect(r.status).toBe(500);
      expect(r.text).not.toContain('boom');
      expect(r.json().errors[0]).toEqual({ message: 'internal error', path: ['health'], extensions: { code: 'INTERNAL' } });
    } finally {
      (srv.app.driver as { session: unknown }).session = original;
    }
  });

  it('a value of the caller that looks like an outage does not make the call one (no 503, nothing queued)', async () => {
    const r = await http(srv, 'POST', '/graphql', { 'content-type': 'application/json', ...pageHeaders(srv.port) }, JSON.stringify({ query: 'mutation($t: String!) { addItem(title: $t, release: "0.8.0", summary: "A test item with a line that says what it is.", caller: {by: "x"}) { ok } }', variables: { t: ['ECONNREFUSED ServiceUnavailable'] } }));
    expect(r.status).toBe(200);
    expect(r.json().errors[0].message).toContain('ECONNREFUSED');
  });

  it('readBody settles when the client goes away before the end', async () => {
    const req = Object.assign(new PassThrough(), { complete: false });
    const p = readBody(req as never, 1000);
    req.write('abc');
    req.destroy();
    await expect(p).rejects.toThrow(/closed the connection/);
  });

  it('closes a connection that never finishes its headers', async () => {
    const short = await freeServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: testNeo(), dataDir: tmp(), config: TEST_CONFIG, webDist: join(tmp(), 'x'), headersTimeoutMs: 800, requestTimeoutMs: 60_000 }); // only the headers timeout can close it
    try {
      const closedIn = await new Promise<number>((ok, bad) => {
        const t0 = Date.now();
        const s = createConnection({ host: '127.0.0.1', port: short.port });
        s.on('connect', () => s.write(`POST /graphql HTTP/1.1\r\nHost: 127.0.0.1:${short.port}\r\n`)); // no blank line: the headers never end
        s.on('close', () => ok(Date.now() - t0));
        s.on('data', () => undefined); // read the 408, so that the close can come
        s.on('error', () => undefined);
        setTimeout(() => {
          s.destroy();
          bad(new Error('the server kept the half-open connection'));
        }, 8000).unref();
      });
      expect(closedIn).toBeLessThan(6000);
    } finally {
      await short.close();
    }
  }, 15000);
});

describe('/files', () => {
  it('serves a PDF without the sandbox (the browser\'s viewer needs that) and everything else with it', async () => {
    const dir = join(data, 'evidence', 'files');
    mkdirSync(dir, { recursive: true });
    for (const f of ['plan.pdf', 'page.html', 'shot.png', 'logo.svg']) writeFileSync(join(dir, f), 'x');
    const pdf = await http(srv, 'GET', '/files/plan.pdf');
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-security-policy']).not.toContain('sandbox');
    expect(pdf.headers['content-security-policy']).toContain("default-src 'none'");
    expect(pdf.headers['x-content-type-options']).toBe('nosniff');
    for (const f of ['page.html', 'shot.png', 'logo.svg']) expect((await http(srv, 'GET', `/files/${f}`)).headers['content-security-policy'], f).toMatch(/^sandbox; default-src 'none'/);
  });
});

describe('/files types (review S6)', () => {
  it('the extension is matched in any case: .PNG is an inline image/png, .HTML is still a download', async () => {
    const dir = join(data, 'evidence', 'files');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'b.PNG'), 'x');
    writeFileSync(join(dir, 'b.HTML'), 'x');
    const png = await http(srv, 'GET', '/files/b.PNG');
    expect(png.headers['content-type']).toMatch(/^image\/png/);
    expect(png.headers['content-disposition']).toBeUndefined();
    const html = await http(srv, 'GET', '/files/b.HTML');
    expect(html.headers['content-type']).toBe('application/octet-stream');
    expect(html.headers['content-disposition']).toMatch(/^attachment/);
  });

  it('.bmp, .heic, .mkv, .avi and .tsv are shown by their own type (none of these is active content)', async () => {
    const dir = join(data, 'evidence', 'files');
    mkdirSync(dir, { recursive: true });
    const want: Record<string, RegExp> = { 'c.bmp': /^image\/bmp/, 'c.heic': /^image\/heic/, 'c.mkv': /^video\/x-matroska/, 'c.avi': /^video\/x-msvideo/, 'c.tsv': /^text\/tab-separated-values/ };
    for (const [f, type] of Object.entries(want)) {
      writeFileSync(join(dir, f), 'x');
      const r = await http(srv, 'GET', `/files/${f}`);
      expect(r.headers['content-type'], f).toMatch(type);
      expect(r.headers['content-disposition'], f).toBeUndefined();
      expect(r.headers['x-content-type-options'], f).toBe('nosniff');
    }
  });

  it('serves only picture, video, pdf and plain-text types inline; everything else is an octet-stream download', async () => {
    const dir = join(data, 'evidence', 'files');
    mkdirSync(dir, { recursive: true });
    const names = ['a.js', 'a.mjs', 'a.html', 'a.htm', 'a.svg', 'a.css', 'a.wasm', 'a.png', 'a.mp4', 'a.pdf', 'a.txt', 'a.md', 'a.log', 'a.csv', 'a.json'];
    for (const f of names) writeFileSync(join(dir, f), 'x');
    for (const f of ['a.js', 'a.mjs', 'a.html', 'a.htm', 'a.svg', 'a.css', 'a.wasm']) {
      const r = await http(srv, 'GET', `/files/${f}`);
      expect(r.headers['content-type'], f).toBe('application/octet-stream');
      expect(r.headers['content-disposition'], f).toMatch(/^attachment/);
      expect(r.headers['content-security-policy'], f).toMatch(/^sandbox;/);
    }
    const inline: Record<string, RegExp> = { 'a.png': /^image\/png/, 'a.mp4': /^video\/mp4/, 'a.pdf': /^application\/pdf/, 'a.txt': /^text\/plain/, 'a.md': /^text\/markdown/, 'a.log': /^text\/plain/, 'a.csv': /^text\/csv/, 'a.json': /^application\/json/ };
    for (const [f, type] of Object.entries(inline)) {
      const r = await http(srv, 'GET', `/files/${f}`);
      expect(r.headers['content-type'], f).toMatch(type);
      expect(r.headers['content-disposition'], f).toBeUndefined();
    }
  });
});

describe('the running schema', () => {
  it('has no generated mutation and no @cypher: the hand-written list is the whole list', async () => {
    const schema = await g.schema();
    const running = Object.keys(schema.getMutationType()!.getFields()).sort();
    expect(running).toEqual(Object.keys(buildResolvers(g.app)['Mutation']!).sort());
    const viaIntrospection = (await g.gql('{ __type(name: "Mutation") { fields { name } } }')).data as { __type: { fields: { name: string }[] } };
    expect(viaIntrospection.__type.fields.map((f) => f.name).sort()).toEqual(running);
    expect(readFileSync(SCHEMA_PATH, 'utf8')).not.toMatch(/@cypher/);
    for (const t of Object.values(schema.getTypeMap())) {
      if (!('getFields' in t)) continue;
      for (const f of Object.values((t as { getFields(): Record<string, { astNode?: { directives?: readonly { name: { value: string } }[] } | null }> }).getFields())) {
        expect((f.astNode?.directives ?? []).map((d) => d.name.value)).not.toContain('cypher');
      }
    }
  });
});
