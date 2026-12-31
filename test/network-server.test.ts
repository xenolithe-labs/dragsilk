// The server on the home network: peer rules, pairing over HTTP, the owner flag over a LAN origin, forget, the switch.
// Most tests play a phone over a loopback connection (`peerOverride` says the peer is 192.168.68.77 and a fake
// `Lan` says this computer is 192.168.68.50), so they run on any machine. The ones marked "real LAN address" connect to this
// this computer's own private address and are skipped, with a message, when it has none. Ports 4603 to 4610 only.
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NetworkInterfaceInfo } from 'node:os';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportText } from '../src/ops/export.ts';
import { qrMatrix, matrixRows } from '../src/lib/qr.ts';
import { ownerCookieName } from '../src/server/server.ts';
import { Lan, privateIpv4Addresses } from '../src/server/network.ts';
import { startServer } from '../src/server/server.ts';
import { networkStartupText } from '../src/server/startup.ts';
import { openGraph, reset, testNeo, type Graph } from './graph/helper.ts';
import { releases } from './graph/kit.ts';
import { cleanup, holdRangePorts, startTestServer, systemPort, withFreePort, TEST_OWNER_TOKEN, TEST_PORTS, tmp, track, type TestServer } from './helpers.ts';

/** The mDNS suffix, built here so that no whole computer name stands in this file. */
const LOCAL = ['', 'local'].join('.');


const PHONE = '192.168.68.77';
const MAC_LAN = '192.168.68.50';
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';
const ifaces = (): NodeJS.Dict<NetworkInterfaceInfo[]> => ({ lo0: [{ address: '127.0.0.1', internal: true, family: 'IPv4' } as NetworkInterfaceInfo], en0: [{ address: MAC_LAN, netmask: '255.255.255.0', cidr: `${MAC_LAN}/24`, internal: false, family: 'IPv4' } as NetworkInterfaceInfo] });
const fakeLan = (): Lan => new Lan({ interfaces: ifaces, localHostName: () => 'Test-Mac' });
const REAL_LAN = new Lan().addresses()[0] ?? null; // as the product picks it (the self-check's address): a link-local one only when there is no other
if (!REAL_LAN) console.warn('network-server tests marked "real LAN address" are skipped: this computer has no private IPv4 address');

/** Fixed, fake "random" values: the secrets of these tests are not secrets. */
function fixedRandom(): (n: number) => Buffer {
  let k = 100;
  return (n) => {
    k++;
    return Buffer.from(Array.from({ length: n }, (_v, i) => (k * 53 + i * 7) % 256));
  };
}

let pretend: 'mac' | 'phone' | 'public' | 'routed' = 'mac';
/** routed: a device on another private network (10.20.0.0/24) that routes to the home address of this computer (Linux takes such a packet). */
const peerOverride = (r: string, l: string): { remote: string; local: string } => (pretend === 'phone' ? { remote: PHONE, local: MAC_LAN } : pretend === 'public' ? { remote: '8.8.8.8', local: MAC_LAN } : pretend === 'routed' ? { remote: '10.20.0.5', local: MAC_LAN } : { remote: r, local: l });

interface Out {
  status: number;
  text: string;
  headers: Record<string, string | string[] | undefined>;
  json: () => any; // eslint-disable-line @typescript-eslint/no-explicit-any -- test helper: the shape differs per call
}
interface Opts {
  as?: 'mac' | 'phone' | 'public' | 'routed';
  host?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  /** connect here instead of 127.0.0.1 (the real LAN address) */
  to?: string;
}
/** The owner cookie the page was given on its first load (its name carries the server's port): it is no proof of anything without the page headers. */
const ownerCookies = (port: number): string => `${ownerCookieName(port)}=${TEST_OWNER_TOKEN}`;
function call(port: number, method: string, path: string, o: Opts = {}): Promise<Out> {
  pretend = o.as ?? 'mac';
  const headers = { ...(o.headers ?? {}) };
  headers['cookie'] = [headers['cookie'], ownerCookies(port)].filter(Boolean).join('; ');
  return new Promise((ok, bad) => {
    const req = httpRequest({ host: o.to ?? '127.0.0.1', port, method, path, headers: { host: o.host ?? `127.0.0.1:${port}`, ...headers } }, (res) => {
      const c: Buffer[] = [];
      res.on('data', (d: Buffer) => c.push(d));
      res.on('end', () => {
        const text = Buffer.concat(c).toString('utf8');
        ok({ status: res.statusCode ?? 0, text, headers: res.headers, json: () => JSON.parse(text) });
      });
    });
    req.on('error', bad);
    req.end(o.body);
  });
}

// what the process printed during these tests: no secret may be in it
const printed: string[] = [];
const secrets: string[] = [];
beforeAll(() => {
  const grab = (w: typeof process.stdout.write): typeof process.stdout.write => ((chunk: unknown, ...rest: unknown[]) => {
    printed.push(String(chunk));
    return (w as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write;
  // the real writers are taken before the spies replace them (an argument read after spyOn would be the spy itself: endless recursion)
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  vi.spyOn(process.stdout, 'write').mockImplementation(grab(out));
  vi.spyOn(process.stderr, 'write').mockImplementation(grab(err));
});

// ───────────────────────────── the server on a fake network ─────────────────────────────
// ports come from the system, never fixed (two test runs on one computer must not meet); a describe that needs its own takes one in beforeEach
let P = 0; // chosen in beforeAll, right before the server starts (a port picked earlier can be lost to another test file meanwhile)
let P4 = 0;
let P5 = 0;
let P6 = 0;
beforeEach(async () => {
  P4 = await systemPort();
  P5 = await systemPort();
  P6 = await systemPort();
});
const PAGE_MAC = { 'x-dragsilk': '1', 'sec-fetch-site': 'same-origin' };
let phoneOrigin = '';
let g: Graph;
let S: TestServer;
let devicesFile: string;

beforeAll(async () => {
  g = openGraph();
  devicesFile = join(tmp(), '.secrets', 'devices.json');
  // with network access on the port stays the same for the whole file; a port lost to another program before the listen is replaced here
  S = await withFreePort((port) => {
    P = port;
    return startTestServer({ port, extra: { network: true, lan: fakeLan(), peerOverride, devicesFile, pairing: { random: fixedRandom(), maxAttempts: 1000 } } });
  });
  phoneOrigin = `http://${MAC_LAN}:${P}`;
});
afterAll(async () => {
  await S?.close(); // a failed set-up is reported once, not hidden behind a TypeError here
  await g?.close();
  cleanup();
});
beforeEach(async () => {
  await reset(g.driver);
  await releases(g);
  pretend = 'mac';
  for (const d of S.srv.pairing.list()) S.srv.pairing.forget(d.id); // every test starts with no paired phone
});
afterEach(() => {
  pretend = 'mac';
});

/** Pair a phone through the computer's offer and the link; returns its cookie ("name=value"). */
async function pairByLink(ua = IPHONE_UA): Promise<{ cookie: string; token: string; code: string }> {
  const offer = (await call(P, 'POST', '/api/pairing/offer', { headers: PAGE_MAC })).json();
  secrets.push(offer.token, offer.code, offer.code.replace('-', ''));
  const r = await call(P, 'GET', `/pair?t=${offer.token}`, { as: 'phone', host: `${MAC_LAN}:${P}`, headers: { 'user-agent': ua } });
  expect(r.status).toBe(200);
  const cookie = String(r.headers['set-cookie']).split(';')[0]!;
  secrets.push(cookie.split('=')[1]!);
  return { cookie, token: offer.token, code: offer.code };
}
const phone = (method: string, path: string, cookie: string | null, o: Opts = {}): Promise<Out> => call(P, method, path, { as: 'phone', host: `${MAC_LAN}:${P}`, ...o, headers: { ...(cookie ? { cookie } : {}), ...(o.headers ?? {}) } });
const ADD = 'mutation { addItem(title: "from the phone", release: "0.8.0", summary: "A test item with a line that says what it is.", caller: {by: "owner"}) { ok change { ownerN } } }';
const gqlHeaders = { 'x-dragsilk': '1', 'content-type': 'application/json' };

describe('a device on the network that is not paired', () => {
  const ROUTES: [string, string, string?][] = [
    ['GET', '/'],
    ['GET', '/index.html'],
    ['GET', '/graphql'],
    ['POST', '/graphql', JSON.stringify({ query: '{ health { ok } }' })],
    ['GET', '/files/anything.png'],
    ['POST', '/api/evidence?name=a.png', 'x'],
    ['GET', '/api/events'],
    ['GET', '/api/this-phone'],
    ['POST', '/api/this-phone/forget', '{}'],
    ['GET', '/api/network'],
    ['GET', '/api/devices'],
    ['POST', '/api/pairing/offer', '{}'],
    ['POST', '/api/network', '{"on":false}'],
    ['GET', '/some/page/of/the/app'],
  ];
  it.each(ROUTES)('%s %s gets the pairing page (or its JSON twin) and nothing else', async (method, path, body) => {
    const r = await phone(method, path, null, { headers: { 'x-dragsilk': '1', 'content-type': 'application/json' }, ...(body ? { body } : {}) });
    expect(r.status).toBe(401);
    if (method === 'GET') {
      expect(r.text).toContain('This device is not paired');
      expect(r.headers['content-type']).toMatch(/text\/html/);
    } else expect(r.json().errors[0].extensions.code).toBe('NOT_PAIRED');
    expect(r.text).not.toMatch(/GraphQL API|schema|evidence|bug|work item/i);
    expect(r.headers['set-cookie']).toBeUndefined();
  });

  it('a wrong or malformed cookie is no cookie', async () => {
    for (const c of ['dragsilk_device=nonsense', 'dragsilk_device=', 'other=1', 'dragsilk_device']) expect((await phone('GET', '/graphql', c)).status, c).toBe(401);
  });

  it('the pairing page itself is open, in light and dark, 16 px inputs, the line about a changed address', async () => {
    const r = await phone('GET', '/pair', null);
    expect(r.status).toBe(200);
    expect(r.text).toContain('prefers-color-scheme:dark');
    expect(r.text).toContain('autocapitalize="characters"');
    expect(r.text).toContain('autocorrect="off"');
    expect(r.text).toContain('spellcheck="false"');
    expect(r.text).toContain("The computer's address may have changed: open the address the computer shows now.");
    expect(r.text).toMatch(/input\{[^}]*font:600 18px/);
    expect(r.headers['content-security-policy']).toContain("default-src 'none'");
    expect(r.headers['referrer-policy']).toBe('no-referrer');
  });

  it('a request for a host that is not this computer gets 403, before anything else; the cross-site refusal and X-Dragsilk rule still hold', async () => {
    expect((await phone('GET', '/pair', null, { host: `evil.example:${P}` })).status).toBe(403);
    expect((await phone('GET', '/pair', null, { host: `${MAC_LAN}:${P + 1}` })).status).toBe(403);
    expect((await phone('GET', '/pair', null, { host: `test-mac${LOCAL}.evil.example:${P}` })).status).toBe(403);
    expect((await phone('GET', '/pair', null, { host: `test-mac${LOCAL}:${P}` })).status).toBe(200);
    expect((await phone('GET', '/pair', null, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect((await phone('POST', '/pair', null, { body: '{"code":"AAA-AAA"}' })).status).toBe(403); // no X-Dragsilk
  });
});

describe('pairing over HTTP', () => {
  it('the computer makes an offer; the QR in the answer is the code of the link; the phone pairs by the link once, with the cookie the design asks for', async () => {
    const o = (await call(P, 'POST', '/api/pairing/offer', { headers: PAGE_MAC })).json();
    secrets.push(o.token, o.code);
    expect(o.ok).toBe(true);
    expect(o.code).toMatch(/^[A-Z0-9]{3}-[A-Z0-9]{3}$/);
    expect(o.link).toBe(`http://test-mac${LOCAL}:${P}/pair?t=${o.token}`);
    expect(o.addresses).toEqual([`test-mac${LOCAL}:${P}`, `${MAC_LAN}:${P}`]);
    expect(o.qr.rows).toEqual(matrixRows(qrMatrix(o.link)));
    expect(o.qr.svg).toMatch(/^<svg /);
    const r = await call(P, 'GET', `/pair?t=${o.token}`, { as: 'phone', host: `test-mac${LOCAL}:${P}`, headers: { 'user-agent': IPHONE_UA } });
    expect(r.status).toBe(200);
    expect(r.text).toContain('This phone is now paired as');
    expect(r.text).toContain('add this page to your Home Screen to open it next time');
    const sc = String(r.headers['set-cookie']);
    expect(sc).toMatch(/^dragsilk_device=[A-Za-z0-9_-]{43}; Max-Age=34560000; Path=\/; HttpOnly; SameSite=Strict$/);
    expect(sc).not.toMatch(/Secure|Domain/i);
    secrets.push(sc.split(';')[0]!.split('=')[1]!);
    expect(r.headers['cache-control']).toBe('no-store');
    const again = await call(P, 'GET', `/pair?t=${o.token}`, { as: 'phone', host: `test-mac${LOCAL}:${P}` });
    expect(again.text).toContain('This code was already used');
    expect(again.headers['set-cookie']).toBeUndefined();
    expect((await call(P, 'GET', '/api/pairing/offer')).json()).toMatchObject({ state: 'paired', device: { name: 'iPhone' } });
  });

  it('a paired phone that opens the link again (a Home Screen icon saved it) is sent to the tracker and loses no try; the paired page replaces the address with /', async () => {
    const o = (await call(P, 'POST', '/api/pairing/offer', { headers: PAGE_MAC })).json();
    secrets.push(o.token, o.code);
    const r = await phone('GET', `/pair?t=${o.token}`, null);
    expect(r.text).toContain("history.replaceState(null,'','/')");
    const cookie = String(r.headers['set-cookie']).split(';')[0]!;
    secrets.push(cookie.split('=')[1]!);
    const again = await phone('GET', `/pair?t=${o.token}`, cookie);
    expect(again.status).toBe(303);
    expect(again.headers['location']).toBe('/');
    const welcome = await phone('GET', '/pair/welcome', cookie);
    expect(welcome.status).toBe(200);
    expect(welcome.text).toContain("history.replaceState(null,'','/')");
  });

  it('the typed code pairs once (lower case, no hyphen); the form needs X-Dragsilk; five wrong tries kill the code but not the link', async () => {
    let o = (await call(P, 'POST', '/api/pairing/offer', { headers: PAGE_MAC })).json();
    secrets.push(o.token, o.code);
    const post = (code: string, extra: Record<string, string> = { 'x-dragsilk': '1' }): Promise<Out> => phone('POST', '/pair', null, { headers: { 'content-type': 'application/json', ...extra }, body: JSON.stringify({ code }) });
    expect((await post(o.code, {})).status).toBe(403);
    const wrong = (await post('AAA-AAA')).json();
    expect(wrong).toEqual({ ok: false, state: 'wrong' }); // no count of tries left for a device that is not paired
    const ok = await post(o.code.replace('-', '').toLowerCase());
    expect(ok.json()).toMatchObject({ ok: true, device: { name: 'Device' } });
    expect(String(ok.headers['set-cookie'])).toMatch(/^dragsilk_device=/);
    secrets.push(String(ok.headers['set-cookie']).split(';')[0]!.split('=')[1]!);
    expect((await post(o.code)).json()).toEqual({ ok: false, state: 'wrong' }); // a used code answers like any wrong one
    // a new offer, then five wrong tries
    o = (await call(P, 'POST', '/api/pairing/offer', { headers: PAGE_MAC })).json();
    secrets.push(o.token, o.code);
    for (let i = 0; i < 5; i++) expect((await post('AAA-AAA')).json()).toEqual({ ok: false, state: 'wrong' });
    expect((await post(o.code)).json()).toEqual({ ok: false, state: 'wrong' }); // the typed code is dead, even the right one
    expect((await call(P, 'GET', '/api/pairing/offer')).json()).toMatchObject({ state: 'pending', codeDead: true, triesLeft: null });
    // the QR link of the same offer still works
    expect((await phone('GET', `/pair?t=${o.token}`, null)).text).toContain('This phone is now paired as');
    expect((await call(P, 'GET', '/api/pairing/offer')).json()).toMatchObject({ state: 'paired', codeDead: true });
  });

  it('a wrong code gets the same answer with no offer open as with one open', async () => {
    const post = (code: string): Promise<Out> => phone('POST', '/pair', null, { headers: { 'content-type': 'application/json', 'x-dragsilk': '1' }, body: JSON.stringify({ code }) });
    const none = await post('AAA-AAA');
    await call(P, 'POST', '/api/pairing/offer', { headers: PAGE_MAC });
    const open = await post('AAA-AAA');
    expect([none.status, none.text]).toEqual([open.status, open.text]);
    expect(none.json()).toEqual({ ok: false, state: 'wrong' });
  });

  it('a phone that tries too fast is slowed down per address (429 with Retry-After), another address is not', async () => {
    const PB = await systemPort();
    const small = await startServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: testNeo(), dataDir: tmp(), config: S.cfg, port: PB, webDist: join(tmp(), 'x'), network: true, lan: fakeLan(), peerOverride, pairing: { random: fixedRandom(), maxAttempts: 5 } });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 7; i++) codes.push((await call(PB, 'GET', `/pair?t=${'z'.repeat(43)}`, { as: 'phone', host: `${MAC_LAN}:${PB}` })).status);
      expect(codes).toEqual([200, 200, 200, 200, 200, 429, 429]);
      const slow = await call(PB, 'GET', `/pair?t=${'z'.repeat(43)}`, { as: 'phone', host: `${MAC_LAN}:${PB}` });
      expect(slow.text).toContain('Too many tries');
      expect(Number(slow.headers['retry-after'])).toBeGreaterThan(0);
      // the computer is not a peer of that kind
      expect((await call(PB, 'GET', `/pair?t=${'z'.repeat(43)}`, { host: `127.0.0.1:${PB}` })).status).toBe(200);
    } finally {
      await small.close();
    }
  });

  it('a link preview that only looks ahead does not use up the link', async () => {
    const o = (await call(P, 'POST', '/api/pairing/offer', { headers: PAGE_MAC })).json();
    secrets.push(o.token, o.code);
    expect((await phone('GET', `/pair?t=${o.token}`, null, { headers: { 'sec-purpose': 'prefetch' } })).status).toBe(204);
    expect((await phone('GET', `/pair?t=${o.token}`, null)).text).toContain('This phone is now paired as');
  });

  it('the devices file holds a hash only, has mode 600, and the cookie, link and code are nowhere in it', async () => {
    const { cookie, token, code } = await pairByLink();
    const text = readFileSync(devicesFile, 'utf8');
    for (const s of [cookie.split('=')[1]!, token, code, code.replace('-', '')]) expect(text).not.toContain(s);
    expect(text).toMatch(/"hash": "[0-9a-f]{64}"/);
    expect(statSync(devicesFile).mode & 0o777).toBe(0o600);
  });
});

describe('a paired phone', () => {
  it('reads and writes like the page; the owner flag follows the allow-list; the change says which device', async () => {
    const { cookie } = await pairByLink();
    expect((await phone('GET', '/', cookie)).status).toBe(200);
    expect((await phone('GET', '/graphql', cookie)).text).toContain("The tracker's GraphQL API");
    // same-origin, as the page sends it
    const viaFetchMeta = await phone('POST', '/graphql', cookie, { headers: { ...gqlHeaders, 'sec-fetch-site': 'same-origin' }, body: JSON.stringify({ query: ADD }) });
    expect(viaFetchMeta.json().data.addItem.change.ownerN).toBe(1);
    // or by an Origin that is exactly an allowed address
    const viaOrigin = await phone('POST', '/graphql', cookie, { headers: { ...gqlHeaders, origin: phoneOrigin }, body: JSON.stringify({ query: ADD }) });
    expect(viaOrigin.json().data.addItem.change.ownerN).toBe(2);
    const viaName = await phone('POST', '/graphql', cookie, { headers: { ...gqlHeaders, origin: `http://test-mac${LOCAL}:${P}` }, body: JSON.stringify({ query: ADD }) });
    expect(viaName.json().data.addItem.change.ownerN).toBe(3);
    // no page headers: not the owner, and nothing is written
    const bare = await phone('POST', '/graphql', cookie, { headers: gqlHeaders, body: JSON.stringify({ query: ADD }) });
    expect(bare.json().errors[0].message).toMatch(/only for the owner's page/);
    // a look-alike or foreign origin is refused before anything runs (review S3)
    for (const h of [{ origin: `${phoneOrigin}.evil.example` }, { origin: `http://${MAC_LAN}:${P + 1}` }, { origin: `http://192.168.68.51:${P}` }] as Record<string, string>[]) {
      const r = await phone('POST', '/graphql', cookie, { headers: { ...gqlHeaders, ...h }, body: JSON.stringify({ query: ADD }) });
      expect(r.status, JSON.stringify(h)).toBe(403);
    }
    const rows = await g.cypher(`MATCH (c:Change {kind: 'owner'}) RETURN c.ownerN AS n, c.device AS device ORDER BY c.ownerN`);
    expect(rows).toEqual([{ n: 1, device: 'iPhone' }, { n: 2, device: 'iPhone' }, { n: 3, device: 'iPhone' }]);
    // history and the owner feed say it
    const feed = await phone('POST', '/graphql', cookie, { headers: gqlHeaders, body: JSON.stringify({ query: '{ ownerChanges { ownerN device } }' }) });
    expect(feed.json().data.ownerChanges.map((c: { device: string }) => c.device)).toEqual(['iPhone', 'iPhone', 'iPhone']);
    const hist = await phone('POST', '/graphql', cookie, { headers: gqlHeaders, body: JSON.stringify({ query: '{ history(id: "I-001") { device } }' }) });
    expect(hist.json().data.history[0].device).toBe('iPhone');
    // the export carries it
    expect((await exportText(g.driver)).text).toContain('"device":"iPhone"');
  });

  it('F4: dragsilk research check works on the computer only; a paired phone gets a plain refusal and no row', async () => {
    const { cookie } = await pairByLink();
    const q = JSON.stringify({ query: '{ researchCheck { repo path verdict rule line } }' });
    const fromPhone = await phone('POST', '/graphql', cookie, { headers: { ...gqlHeaders, origin: phoneOrigin }, body: q });
    const answer = fromPhone.json() as { data?: { researchCheck?: unknown } | null; errors?: { message: string; extensions?: { code?: string } }[] };
    expect(answer.data?.researchCheck ?? null).toBeNull();
    expect(answer.errors?.[0]?.message).toBe('The research check works only on the computer the tracker runs on: run dragsilk research check there.');
    expect(answer.errors?.[0]?.extensions?.code).toBe('MAC_ONLY');
    // the phone still reads the research list (the check is the only field that is closed)
    const list = await phone('POST', '/graphql', cookie, { headers: { ...gqlHeaders, origin: phoneOrigin }, body: JSON.stringify({ query: '{ researchList { id } }' }) });
    expect(list.json()).toMatchObject({ data: { researchList: [] } });
    // the computer is answered
    const fromMac = await call(P, 'POST', '/graphql', { headers: gqlHeaders, body: q });
    expect(fromMac.status).toBe(200);
    expect(Array.isArray((fromMac.json() as { data: { researchCheck: unknown[] } }).data.researchCheck)).toBe(true);
  });

  it('the device name comes from the cookie, never from the client: a caller cannot send one', async () => {
    const { cookie } = await pairByLink();
    const r = await phone('POST', '/graphql', cookie, { headers: { ...gqlHeaders, 'sec-fetch-site': 'same-origin' }, body: JSON.stringify({ query: 'mutation { addItem(title: "x", release: "0.8.0", summary: "A test item with a line that says what it is.", caller: {by: "owner", device: "My Mac"}) { ok } }' }) });
    expect(r.status).toBe(400);
    expect((await g.cypher(`MATCH (c:Change) RETURN count(c) AS n`))[0]!['n']).toBe(0);
  });

  it('a change made on the computer says nothing about a device (the computer is the default)', async () => {
    const r = await call(P, 'POST', '/graphql', { headers: { ...gqlHeaders, ...PAGE_MAC }, body: JSON.stringify({ query: ADD }) });
    expect(r.json().data.addItem.change.ownerN).toBe(1);
    expect((await g.cypher(`MATCH (c:Change {ownerN: 1}) RETURN c.device AS device`))[0]!['device']).toBe(null);
    expect((await exportText(g.driver)).text).not.toContain('"device"');
  });

  it('an upload from the phone is the owner\'s and names the device', async () => {
    const { cookie } = await pairByLink();
    const r = await phone('POST', '/api/evidence?name=a.txt&links=', cookie, { headers: { 'x-dragsilk': '1', origin: phoneOrigin }, body: 'hello' });
    expect(r.status).toBe(200);
    expect(r.json().ok).toBe(true);
    expect((await g.cypher(`MATCH (c:Change {action: 'evidence.add'}) RETURN c.device AS device`))[0]!['device']).toBe('iPhone');
    const file = await phone('GET', `/files/${r.json().evidence.file}`, cookie);
    expect(file.text).toBe('hello');
    expect((await phone('GET', `/files/${r.json().evidence.file}`, null)).status).toBe(401);
  });

  it('reads its own record, renames itself, forgets itself (and the cookie is cleared); it cannot do what is the computer\'s', async () => {
    const { cookie } = await pairByLink();
    const mine = (await phone('GET', '/api/this-phone', cookie)).json();
    expect(mine).toMatchObject({ paired: true, device: { name: 'iPhone', lastAddress: PHONE }, host: `${MAC_LAN}:${P}` });
    expect(mine.device.pairedAt).toMatch(/^\d{4}-/);
    expect(JSON.stringify(mine)).not.toMatch(/hash|token/i);
    expect((await phone('POST', '/api/this-phone/rename', cookie, { headers: { 'x-dragsilk': '1' }, body: '{"name":"My iPhone"}' })).json()).toMatchObject({ ok: true, device: { name: 'My iPhone' } });
    expect((await phone('GET', '/api/this-phone', cookie)).json().device.name).toBe('My iPhone');
    // the computer's things: refused for a paired phone, each one
    for (const [method, path, body] of [['POST', '/api/pairing/offer', '{}'], ['GET', '/api/pairing/offer'], ['POST', '/api/pairing/cancel', '{}'], ['GET', '/api/devices'], ['POST', '/api/devices/forget', '{"id":"x"}'], ['POST', '/api/devices/rename', '{"id":"x","name":"y"}'], ['GET', '/api/network'], ['POST', '/api/network', '{"on":false}'], ['POST', '/api/network/check', '{}']] as const) {
      const r = await phone(method, path, cookie, { headers: { ...PAGE_MAC, origin: phoneOrigin }, ...(body ? { body } : {}) });
      expect(r.status, `${method} ${path}`).toBe(403);
      expect(r.json().errors[0].extensions.code).toBe('MAC_ONLY');
    }
    expect((await call(P, 'GET', '/api/network')).json().on).toBe(true); // nothing was switched
    const gone = await phone('POST', '/api/this-phone/forget', cookie, { headers: { 'x-dragsilk': '1' }, body: '{}' });
    expect(gone.status).toBe(200);
    expect(String(gone.headers['set-cookie'])).toMatch(/Max-Age=0/);
    const after = await phone('GET', '/', cookie);
    expect(after.status).toBe(401);
    expect(after.text).toContain('This phone was forgotten');
    expect(after.text).toContain('&quot;My iPhone&quot;');
    expect(after.text).toMatch(/On \d{1,2} [A-Z][a-z]{2} at \d\d:\d\d your computer removed/);
  });

  it('on the computer "this phone" says it is not a paired phone', async () => {
    expect((await call(P, 'GET', '/api/this-phone')).json()).toEqual({ paired: false });
    expect((await call(P, 'POST', '/api/this-phone/forget', { headers: { 'x-dragsilk': '1' }, body: '{}' })).status).toBe(404);
  });
});

describe('the computer (loopback)', () => {
  it('lists devices without a token, renames and forgets them; changes need the owner\'s page, not just the loopback address', async () => {
    const { cookie } = await pairByLink();
    const list = (await call(P, 'GET', '/api/devices')).json().devices;
    expect(list).toHaveLength(1);
    expect(Object.keys(list[0]).sort()).toEqual(['id', 'lastAddress', 'lastSeen', 'name', 'pairedAt']);
    expect(JSON.stringify(list)).not.toContain(cookie.split('=')[1]!);
    // a script on this computer (no page headers) may read but not change
    for (const [path, body] of [['/api/pairing/offer', '{}'], ['/api/pairing/cancel', '{}'], ['/api/devices/rename', `{"id":"${list[0].id}","name":"Z"}`], ['/api/devices/forget', `{"id":"${list[0].id}"}`], ['/api/network', '{"on":false}'], ['/api/network/check', '{}']] as const) {
      const r = await call(P, 'POST', path, { headers: { 'x-dragsilk': '1' }, body });
      expect(r.status, path).toBe(403);
    }
    expect((await call(P, 'POST', '/api/devices/rename', { headers: PAGE_MAC, body: JSON.stringify({ id: list[0].id, name: 'Kitchen' }) })).json().device.name).toBe('Kitchen');
    expect((await call(P, 'POST', '/api/devices/forget', { headers: PAGE_MAC, body: JSON.stringify({ id: list[0].id }) })).status).toBe(200);
    expect((await call(P, 'GET', '/api/devices')).json().devices).toEqual([]);
    expect((await phone('GET', '/graphql', cookie)).status).toBe(401);
  });

  it('a new offer cancels the old one, and "cancel" shows as cancelled', async () => {
    const a = (await call(P, 'POST', '/api/pairing/offer', { headers: PAGE_MAC })).json();
    const b = (await call(P, 'POST', '/api/pairing/offer', { headers: PAGE_MAC })).json();
    secrets.push(a.token, a.code, b.token, b.code);
    expect((await phone('GET', `/pair?t=${a.token}`, null)).text).toContain('This code was cancelled');
    expect((await call(P, 'POST', '/api/pairing/cancel', { headers: PAGE_MAC, body: '{}' })).json()).toMatchObject({ cancelled: true, state: 'cancelled' });
    expect((await call(P, 'GET', '/api/pairing/offer')).json()).toMatchObject({ state: 'cancelled' });
  });

  it('the computer itself needs no cookie and is not shown the pairing page', async () => {
    expect((await call(P, 'GET', '/graphql')).status).toBe(200);
    expect((await call(P, 'GET', '/', { host: `localhost:${P}` })).status).toBe(200);
    expect((await call(P, 'GET', '/', { host: `${MAC_LAN}:${P}` })).status).toBe(200); // a name this computer answers to, dialled over loopback
  });

  it(`the network status: on, the ${LOCAL} name first, then the addresses, the port, no self-check yet`, async () => {
    const st = (await call(P, 'GET', '/api/network')).json();
    expect(st).toMatchObject({ on: true, locked: false, port: P, addresses: [`test-mac${LOCAL}:${P}`, `${MAC_LAN}:${P}`], selfCheck: null });
  });

  it('track keeps talking to 127.0.0.1 and is unaffected; it shows which device made a change', async () => {
    const before = await track(S, 'feed');
    expect(before.code).toBe(0);
    expect(before.out).toMatch(/nothing new/);
    const { cookie } = await pairByLink();
    await phone('POST', '/graphql', cookie, { headers: { ...gqlHeaders, origin: phoneOrigin }, body: JSON.stringify({ query: ADD }) });
    pretend = 'mac'; // `dragsilk` is a process on this computer
    const after = await track(S, 'feed');
    expect(after.err).toBe('');
    expect(after.code).toBe(0);
    expect(after.out).toMatch(/#1 .*\n {4}owner added I-001.*\(made on iPhone\)/);
    const mutation = await track(S, 'ack', '1');
    expect(mutation.code).toBe(0);
  });
});

describe('forget stops access at once', () => {
  it('an open event stream of that device is closed, other streams stay; later requests are refused', async () => {
    const a = await pairByLink();
    const b = await pairByLink();
    const stream = (cookie: string | null, as: 'phone' | 'mac'): Promise<{ res: IncomingMessage; events: string[]; closed: Promise<void> }> => {
      pretend = as;
      return new Promise((ok, bad) => {
        const req = httpRequest({ host: '127.0.0.1', port: P, path: '/api/events', headers: { host: as === 'phone' ? `${MAC_LAN}:${P}` : `127.0.0.1:${P}`, ...(cookie ? { cookie } : {}) } }, (res) => {
          const events: string[] = [];
          const closed = new Promise<void>((done) => res.on('close', () => done()));
          res.on('data', (d: Buffer) => events.push(d.toString('utf8')));
          res.on('error', () => undefined);
          setTimeout(() => ok({ res, events, closed }), 100);
        });
        req.on('error', bad);
        req.end();
      });
    };
    const sa = await stream(a.cookie, 'phone');
    const sb = await stream(b.cookie, 'phone');
    const sm = await stream(null, 'mac');
    expect(sa.res.statusCode).toBe(200);
    expect(sa.events.join('')).toContain('event: hello');
    // a change made on the computer reaches the phones' streams
    pretend = 'mac';
    await call(P, 'POST', '/graphql', { headers: { ...gqlHeaders, ...PAGE_MAC }, body: JSON.stringify({ query: ADD }) });
    await new Promise((r) => setTimeout(r, 300));
    expect(sa.events.join('')).toContain('event: changed');
    const list = (await call(P, 'GET', '/api/devices')).json().devices as { id: string; name: string }[];
    const first = list.find((d) => d.name === 'iPhone')!;
    expect(list).toHaveLength(2);
    // forget one of them: its stream ends, the other phone's and the computer's stay
    await call(P, 'POST', '/api/devices/forget', { headers: PAGE_MAC, body: JSON.stringify({ id: first.id }) });
    await Promise.race([sa.closed, new Promise((_r, bad) => setTimeout(() => bad(new Error('the forgotten phone\'s stream is still open')), 2000))]);
    expect(sb.res.destroyed).toBe(false);
    expect(sm.res.destroyed).toBe(false);
    expect((await phone('GET', '/graphql', a.cookie)).status).toBe(401);
    expect((await phone('GET', '/graphql', b.cookie)).status).toBe(200);
    sb.res.destroy();
    sm.res.destroy();
  });
});

describe('requests that must not redeem or crash', () => {
  it('HEAD /pair?t= and OPTIONS never use the link up and set no cookie; the link still works afterwards', async () => {
    const o = (await call(P, 'POST', '/api/pairing/offer', { headers: PAGE_MAC })).json();
    secrets.push(o.token, o.code);
    const head = await phone('HEAD', `/pair?t=${o.token}`, null);
    expect(head.status).toBe(200);
    expect(head.headers['set-cookie']).toBeUndefined();
    for (const path of ['/pair?t=' + o.token, '/graphql', '/', '/api/events']) {
      const r = await phone('OPTIONS', path, null);
      expect(r.status, path).toBe(405);
      expect(r.headers['set-cookie']).toBeUndefined();
    }
    expect((await call(P, 'GET', '/api/pairing/offer')).json().state).toBe('pending');
    expect((await phone('GET', `/pair?t=${o.token}`, null)).text).toContain('This phone is now paired as');
  });

  it('a malformed request target is a plain 400 before anything else, with no stack on stderr', async () => {
    const before = printed.length;
    for (const path of ['//', '//evil.example/x', '//?x=1', '/a\\b']) {
      expect((await phone('GET', path, null)).status, path).toBe(400);
      expect((await call(P, 'GET', path)).status, path).toBe(400);
    }
    expect(printed.slice(before).join('')).not.toMatch(/TypeError|Invalid URL|fault in/);
  });

  it('several cookies of the same name: a junk one in front does not lock the phone out', async () => {
    const { cookie } = await pairByLink();
    const r = await phone('GET', '/graphql', null, { headers: { cookie: `dragsilk_device=junk; ${cookie}; dragsilk_device=more-junk` } });
    expect(r.status).toBe(200);
  });
});

describe('limits of the network listener', () => {
  it('only the listeners for other devices have a connection cap and a short headers timeout; they never hold a loopback address', () => {
    const servers = S.srv.lanServers();
    // macOS: one listener on 0.0.0.0. Elsewhere: one per private IPv4 address of this computer (Linux refuses 0.0.0.0 beside 127.0.0.1)
    const hosts = servers.map((s) => (s.address() as AddressInfo).address).sort();
    expect(servers.length, 'no network listener: on every platform but macOS this needs a private IPv4 address on this computer').toBeGreaterThan(0);
    expect(hosts).toEqual(process.platform === 'darwin' ? ['0.0.0.0'] : privateIpv4Addresses().sort());
    for (const s of servers) {
      expect((s.address() as AddressInfo).port).toBe(P);
      expect(s.maxConnections).toBe(64);
      expect(s.headersTimeout).toBeLessThanOrEqual(5000);
      expect(S.srv.server.headersTimeout).toBeGreaterThan(s.headersTimeout);
    }
    expect(S.srv.server.address()).toMatchObject({ address: '127.0.0.1', port: P });
    expect(S.srv.server.maxConnections).toBeUndefined();
  });
});

describe('headers of the app page', () => {
  it('the page and its files carry a CSP, nosniff and no referrer', async () => {
    const dist = tmp();
    const { mkdirSync, writeFileSync: wf } = await import('node:fs');
    mkdirSync(join(dist, 'assets'));
    wf(join(dist, 'index.html'), '<!doctype html><title>x</title>');
    wf(join(dist, 'assets', 'a.js'), 'console.log(1)');
    const s = await startServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: testNeo(), dataDir: tmp(), config: S.cfg, port: P5, webDist: dist });
    try {
      for (const path of ['/', '/assets/a.js', '/some/route']) {
        const r = await call(P5, 'GET', path, { host: `127.0.0.1:${P5}` });
        expect(r.status, path).toBe(200);
        const csp = String(r.headers['content-security-policy']);
        for (const part of ["default-src 'none'", "script-src 'self'", "connect-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'"]) expect(csp, path).toContain(part);
        expect(csp).not.toMatch(/script-src[^;]*unsafe/);
        expect(r.headers['x-content-type-options']).toBe('nosniff');
        expect(r.headers['referrer-policy']).toBe('no-referrer');
      }
    } finally {
      await s.close();
    }
  });
});

describe('home networks only', () => {
  const home = (extra: Record<string, unknown> = {}): Promise<Awaited<ReturnType<typeof startServer>>> => startServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: testNeo(), dataDir: tmp(), config: S.cfg, port: P5, webDist: join(tmp(), 'x'), network: true, lan: fakeLan(), peerOverride, pairing: { random: fixedRandom() }, ...extra });
  const net = (s: string, method = 'GET', body?: string): Promise<Out> => call(P5, method, s, { host: `127.0.0.1:${P5}`, headers: PAGE_MAC, ...(body ? { body } : {}) });
  const lanDial = (): Promise<Out> => call(P5, 'GET', '/pair', { as: 'phone', host: `${MAC_LAN}:${P5}` });

  it('first start with network on and an empty list: the networks this computer is on become home, are saved, and are said', async () => {
    const cfg = join(tmp(), 'dragsilk.config.json');
    writeFileSync(cfg, JSON.stringify({ next_w: 1, port: P5 }));
    const s = await home({ configPath: cfg });
    try {
      expect(s.adopted).toEqual(['192.168.68.0/24']);
      expect(s.homeNetworks()).toEqual(['192.168.68.0/24']);
      expect(JSON.parse(readFileSync(cfg, 'utf8')).home_networks).toEqual(['192.168.68.0/24']);
      expect((await lanDial()).status).toBe(200);
      expect(networkStartupText({ on: true, addresses: [`${MAC_LAN}:${P5}`], locked: false, adopted: s.adopted })).toMatch(/192\.168\.68\.0\/24 is now your home network/);
    } finally {
      await s.close();
    }
  });

  it('on a network that is not a home network nothing is served to the network, the status says other_network, and the computer can add it and remove it', async () => {
    const s = await home({ homeNetworks: ['10.9.0.0/24'] });
    try {
      expect(s.adopted).toEqual([]);
      const st = (await net('/api/network')).json();
      expect(st).toMatchObject({ on: true, state: 'other_network', subnets: ['192.168.68.0/24'], homeNetworks: ['10.9.0.0/24'], addresses: [] });
      // a device on the other network is dropped, whatever it asks for
      await expect(lanDial()).rejects.toThrow(/socket hang up|ECONNRESET/);
      // the Host names of this computer are not answered either, and the computer gets no pairing offer
      expect((await call(P5, 'GET', '/', { host: `${MAC_LAN}:${P5}` })).status).toBe(403);
      expect((await net('/api/pairing/offer', 'POST', '{}')).json().error).toMatch(/different network/);
      expect((await net('/api/network/check', 'POST', '{}')).json().selfCheck.result).toBe('other_network');
      expect((await net('/api/network/home', 'POST', '{"add":"192.168.68.0/24"}')).json()).toMatchObject({ state: 'home', homeNetworks: ['10.9.0.0/24', '192.168.68.0/24'], addresses: [`test-mac${LOCAL}:${P5}`, `${MAC_LAN}:${P5}`] });
      expect((await lanDial()).status).toBe(200);
      expect((await net('/api/network/home', 'POST', '{"remove":"192.168.68.0/24"}')).json()).toMatchObject({ state: 'other_network' });
      await expect(lanDial()).rejects.toThrow(/socket hang up|ECONNRESET/);
      // bad input
      for (const body of ['{"add":"8.8.8.0/24"}', '{"add":"192.168.68.5/24"}', '{"add":"192.168.0.0/31"}', '{"add":"x"}', '{}', '{"add":"192.168.68.0/24","remove":"10.9.0.0/24"}']) expect((await net('/api/network/home', 'POST', body)).status, body).toBe(400);
    } finally {
      await s.close();
    }
  });

  it('a virtual bridge of this computer (docker0) is not adopted at the first start; only the real network becomes home', async () => {
    const withBridge = new Lan({ interfaces: () => ({ ...ifaces(), docker0: [{ address: '172.17.0.1', netmask: '255.255.0.0', cidr: '172.17.0.1/16', internal: false, family: 'IPv4' } as NetworkInterfaceInfo] }), localHostName: () => 'Test-Mac' });
    const s = await home({ lan: withBridge });
    try {
      expect(s.adopted).toEqual(['192.168.68.0/24']);
      const st = (await net('/api/network')).json();
      expect(st).toMatchObject({ state: 'home', subnets: ['192.168.68.0/24'], homeNetworks: ['192.168.68.0/24'] });
      expect(st.addresses).not.toContain(`172.17.0.1:${P5}`);
    } finally {
      await s.close();
    }
  });

  it('a device on the network cannot add a network, paired or not', async () => {
    const s = await home({ homeNetworks: ['192.168.68.0/24'] });
    try {
      const o = (await net('/api/pairing/offer', 'POST', '{}')).json();
      secrets.push(o.token, o.code);
      const r = await call(P5, 'GET', `/pair?t=${o.token}`, { as: 'phone', host: `${MAC_LAN}:${P5}` });
      const cookie = String(r.headers['set-cookie']).split(';')[0]!;
      secrets.push(cookie.split('=')[1]!);
      const body = '{"add":"10.0.0.0/8"}';
      const asPhone = await call(P5, 'POST', '/api/network/home', { as: 'phone', host: `${MAC_LAN}:${P5}`, headers: { ...PAGE_MAC, origin: `http://${MAC_LAN}:${P5}`, cookie }, body });
      expect(asPhone.status).toBe(403);
      const unpaired = await call(P5, 'POST', '/api/network/home', { as: 'phone', host: `${MAC_LAN}:${P5}`, headers: PAGE_MAC, body });
      expect(unpaired.status).toBe(401);
      expect(s.homeNetworks()).toEqual(['192.168.68.0/24']);
      // a script on the computer without the page's headers cannot either
      expect((await call(P5, 'POST', '/api/network/home', { host: `127.0.0.1:${P5}`, headers: { 'x-dragsilk': '1' }, body })).status).toBe(403);
    } finally {
      await s.close();
    }
  });
});

describe('addresses that are refused', () => {
  it('a peer that is not this computer or a private address is dropped without an answer', async () => {
    await expect(call(P, 'GET', '/pair', { as: 'public', host: `${MAC_LAN}:${P}` })).rejects.toThrow(/socket hang up|ECONNRESET/);
  });
  it('a device on another private network that dials the home address of this computer is dropped too; a phone on the home network is answered', async () => {
    // both ends must be on a home network: here the home network is the one MAC_LAN is on (adopted from fakeLan), the peer is not on it
    await expect(call(P, 'GET', '/pair', { as: 'routed', host: `${MAC_LAN}:${P}` })).rejects.toThrow(/socket hang up|ECONNRESET/);
    await expect(call(P, 'GET', '/pair/hello', { as: 'routed', host: `${MAC_LAN}:${P}` })).rejects.toThrow(/socket hang up|ECONNRESET/);
    expect((await call(P, 'GET', '/pair/hello', { as: 'phone', host: `${MAC_LAN}:${P}` })).text).toBe('dragsilk');
    // the owner can see it: the network status names the network (not the address), when and why, once on stderr
    const st = (await call(P, 'GET', '/api/network')).json();
    expect(st.lastRefused).toMatchObject({ network: '10.20.0.0/24', reason: 'its network is not a home network', hint: 'add this network to home_networks if it is yours' });
    expect(Date.parse(st.lastRefused.at)).toBeGreaterThan(Date.now() - 60_000);
    expect(JSON.stringify(st)).not.toContain('10.20.0.5');
    const lines = printed.join('').split('\n').filter((l) => l.includes('a device on 10.20.0.0/24 was refused'));
    expect(lines).toEqual(['tracker: a device on 10.20.0.0/24 was refused: its network is not a home network. Add this network to home_networks if it is yours.']);
  });
  it(`the start text has the ${LOCAL} name first, then the addresses, the macOS prompt, the off switch, a QR of the plain address and no secret`, () => {
    const text = networkStartupText({ on: true, addresses: [`test-mac${LOCAL}:${P}`, `${MAC_LAN}:${P}`], locked: false });
    const lines = text.split('\n');
    expect(lines.findIndex((l) => l.includes(`test-mac${LOCAL}:${P}`))).toBeLessThan(lines.findIndex((l) => l.includes(`${MAC_LAN}:${P}`)));
    expect(text).toContain('Open on your phone');
    expect(text).toMatch(/macOS may ask once .*"node".*Click Allow/);
    expect(text).toMatch(/switch network access off/);
    expect(text).toContain('\x1b[30;47m');
    expect(text).not.toMatch(/[A-Za-z0-9_-]{43}/);
    expect(text).not.toMatch(/[?&]t=/);
    expect(networkStartupText({ on: false, addresses: [], locked: false })).toContain('Network access is OFF');
    expect(networkStartupText({ on: true, addresses: [], locked: false })).toContain('no address on a home network');
  });
});

describe('a database that is down, seen from a phone', () => {
  it('answers 503 DB_DOWN over the network address as over loopback', async () => {
    const dead = await startServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: { uri: `bolt://127.0.0.1:${TEST_PORTS.down}`, user: 'neo4j', password: 'x' }, dataDir: tmp(), config: S.cfg, port: P4, webDist: join(tmp(), 'x'), network: true, lan: fakeLan(), peerOverride, pairing: { random: fixedRandom() } });
    try {
      pretend = 'mac';
      const o = (await call(P4, 'POST', '/api/pairing/offer', { host: `127.0.0.1:${P4}`, headers: PAGE_MAC })).json();
      secrets.push(o.token, o.code);
      const r = await call(P4, 'GET', `/pair?t=${o.token}`, { as: 'phone', host: `${MAC_LAN}:${P4}` });
      const cookie = String(r.headers['set-cookie']).split(';')[0]!;
      secrets.push(cookie.split('=')[1]!);
      const out = await call(P4, 'POST', '/graphql', { as: 'phone', host: `${MAC_LAN}:${P4}`, headers: { ...gqlHeaders, cookie }, body: JSON.stringify({ query: '{ health { database } }' }) });
      expect(out.status).toBe(503);
      expect(out.json().errors[0].extensions.code).toBe('DB_DOWN');
    } finally {
      await dead.close();
    }
  });
});

describe('the switch and the port', () => {
  it('network off from the computer: the settings file says so, the LAN listener is gone at once, the computer keeps working; on again brings it back', async () => {
    const dir = tmp();
    const cfgPath = join(dir, 'dragsilk.config.json');
    writeFileSync(cfgPath, JSON.stringify({ next_w: 1, port: P5, network_access: true }));
    const s = await startServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: testNeo(), dataDir: tmp(), config: S.cfg, port: P5, webDist: join(tmp(), 'x'), network: true, lan: fakeLan(), peerOverride, configPath: cfgPath, pairing: { random: fixedRandom() } });
    try {
      const lanDial = async (): Promise<number> => (await call(P5, 'GET', '/pair', { as: 'phone', host: `${MAC_LAN}:${P5}` })).status;
      expect(s.networkOn()).toBe(true);
      const net = s.server.address() as { port: number };
      expect(net.port).toBe(P5);
      expect(await lanDial()).toBe(200);
      const off = await call(P5, 'POST', '/api/network', { host: `127.0.0.1:${P5}`, headers: PAGE_MAC, body: '{"on":false}' });
      expect(off.json()).toMatchObject({ on: false, saved: true, addresses: [] });
      expect(JSON.parse(readFileSync(cfgPath, 'utf8'))).toMatchObject({ network_access: false, next_w: 1 });
      expect(s.networkOn()).toBe(false);
      expect((await call(P5, 'GET', '/graphql', { host: `127.0.0.1:${P5}` })).status).toBe(200);
      // with the network off the names of this computer are not answered, even over loopback
      expect((await call(P5, 'GET', '/', { host: `${MAC_LAN}:${P5}` })).status).toBe(403);
      expect((await call(P5, 'POST', '/api/pairing/offer', { host: `127.0.0.1:${P5}`, headers: PAGE_MAC })).status).toBe(409);
      expect((await call(P5, 'POST', '/api/network/check', { host: `127.0.0.1:${P5}`, headers: PAGE_MAC })).json().selfCheck.result).toBe('off');
      const on = await call(P5, 'POST', '/api/network', { host: `127.0.0.1:${P5}`, headers: PAGE_MAC, body: '{"on":true}' });
      expect(on.json()).toMatchObject({ on: true, saved: true });
      expect(JSON.parse(readFileSync(cfgPath, 'utf8')).network_access).toBe(true);
      expect(await lanDial()).toBe(200);
    } finally {
      await s.close();
    }
  });

  it('a switch fixed by DRAGSILK_NETWORK says so and changes nothing', async () => {
    const s = await startServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: testNeo(), dataDir: tmp(), config: S.cfg, port: P5, webDist: join(tmp(), 'x'), network: true, networkLocked: true, lan: fakeLan(), peerOverride });
    try {
      const r = await call(P5, 'POST', '/api/network', { host: `127.0.0.1:${P5}`, headers: PAGE_MAC, body: '{"on":false}' });
      expect(r.status).toBe(409);
      expect(r.json().error).toMatch(/DRAGSILK_NETWORK/);
      expect(s.networkOn()).toBe(true);
    } finally {
      await s.close();
    }
  });

  it('with network access on the port is fixed: a taken port is a plain failure, whoever holds it', async () => {
    const hold = (host: string): Promise<import('node:net').Server> =>
      import('node:net').then(({ createServer }) => new Promise((ok, bad) => {
        const s = createServer();
        s.once('error', bad);
        s.listen(P6, host, () => ok(s));
      }));
    for (const host of ['127.0.0.1', '0.0.0.0']) {
      const holder = await hold(host);
      try {
        await expect(startServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: testNeo(), dataDir: tmp(), config: S.cfg, port: P6, webDist: join(tmp(), 'x'), network: true, lan: fakeLan() })).rejects.toThrow(new RegExp(`Port ${P6} is already in use .* DRAGSILK_NETWORK=0`));
      } finally {
        await new Promise((done) => holder.close(done));
      }
    }
  });

  it('with network access off a taken port is skipped as before', async () => {
    // needs the server's own range (it falls forward from the port it was given): a port of it, locked across test runs
    const { createServer } = await import('node:net');
    const range = await holdRangePorts(1);
    const [first] = range.ports as [number];
    const holder = createServer();
    await new Promise<void>((ok) => holder.listen(first, '127.0.0.1', ok));
    try {
      const s = await startServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: testNeo(), dataDir: tmp(), config: S.cfg, port: first, webDist: join(tmp(), 'x') });
      // it fell forward past the held port (another test run's unlocked server may hold the next one too: any later port of the range)
      expect(s.port).toBeGreaterThan(first);
      expect(s.port).toBeLessThanOrEqual(4610);
      expect(s.networkOn()).toBe(false);
      await s.close();
    } finally {
      await new Promise((done) => holder.close(done));
      range.release();
    }
  });
});

describe('the compose file: the database never leaves 127.0.0.1', () => {
  it('every published port of the tracker database is bound to 127.0.0.1', () => {
    const text = readFileSync(join(import.meta.dirname, '..', 'db', 'compose.yml'), 'utf8');
    const mappings = [...text.matchAll(/^\s*-\s*"([^"\n]+:\d+)"\s*(?:#.*)?$/gm)].map((m) => m[1]!);
    expect(mappings.length).toBeGreaterThanOrEqual(2);
    for (const m of mappings) expect(m, m).toMatch(/^127\.0\.0\.1:/);
    expect(text).not.toMatch(/0\.0\.0\.0/);
  });
});

// ───────────────────────────── real LAN address ─────────────────────────────
describe.skipIf(!REAL_LAN)('real LAN address of this computer', () => {
  let RP = 0;
  let R: Awaited<ReturnType<typeof startServer>>;
  beforeAll(async () => {
    R = await withFreePort((port) => {
      RP = port;
      return startServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: testNeo(), dataDir: tmp(), config: S.cfg, port, webDist: join(tmp(), 'x'), network: true, devicesFile: join(tmp(), 'd.json'), pairing: { random: fixedRandom() } });
    });
  });
  afterAll(async () => {
    await R?.close();
  });
  const lan = (method: string, path: string, o: Opts = {}): Promise<Out> => call(RP, method, path, { to: REAL_LAN!, host: `${REAL_LAN}:${RP}`, ...o });

  it('a device on the LAN address sees only the pairing page, on every route; a wrong Host is 403', async () => {
    for (const [method, path] of [['GET', '/'], ['GET', '/graphql'], ['GET', '/files/a.png'], ['GET', '/api/events'], ['GET', '/api/network']] as const) {
      const r = await lan(method, path);
      expect(r.status, path).toBe(401);
      expect(r.text).toContain('This device is not paired');
    }
    // the loopback Host, the page's headers and the owner cookie do not make a request from the network the computer's own
    for (const [method, path, body] of [['GET', '/api/network'], ['GET', '/api/devices'], ['POST', '/api/network', '{"on":false}'], ['POST', '/api/pairing/offer', '{}']] as const) {
      const r = await lan(method, path, { host: `127.0.0.1:${RP}`, headers: PAGE_MAC, ...(body ? { body } : {}) });
      expect(r.status, `${method} ${path}`).toBe(401);
    }
    expect(R.networkOn()).toBe(true);
    expect((await lan('POST', '/graphql', { headers: gqlHeaders, body: '{"query":"{ health { ok } }"}' })).status).toBe(401);
    expect((await lan('GET', '/pair', { host: `evil.example:${RP}` })).status).toBe(403);
    expect((await lan('GET', '/pair', { host: `${REAL_LAN}:${RP + 1}` })).status).toBe(403);
  });

  it('pairs over the LAN address, is a device afterwards, and still cannot use the computer\'s endpoints', async () => {
    const o = (await call(RP, 'POST', '/api/pairing/offer', { host: `127.0.0.1:${RP}`, headers: PAGE_MAC })).json();
    secrets.push(o.token, o.code);
    expect(o.addresses).toContain(`${REAL_LAN}:${RP}`); // the computer may have more than one private address
    const r = await lan('GET', `/pair?t=${o.token}`);
    expect(r.status).toBe(200);
    const cookie = String(r.headers['set-cookie']).split(';')[0]!;
    secrets.push(cookie.split('=')[1]!);
    expect((await lan('GET', '/graphql', { headers: { cookie } })).status).toBe(200);
    expect((await lan('GET', '/api/this-phone', { headers: { cookie } })).json()).toMatchObject({ paired: true, device: { lastAddress: REAL_LAN } });
    expect((await lan('GET', '/api/devices', { headers: { cookie } })).status).toBe(403);
    expect((await lan('POST', '/api/network', { headers: { cookie, ...PAGE_MAC }, body: '{"on":false}' })).status).toBe(403);
  });

  it('the self-check: this server answers on its own address', async () => {
    const r = (await call(RP, 'POST', '/api/network/check', { host: `127.0.0.1:${RP}`, headers: PAGE_MAC })).json();
    expect(r.selfCheck).toMatchObject({ result: 'reachable', address: REAL_LAN });
    // the check does not count as "a phone has reached the tracker"
    expect(r.lastNetworkRequestAt === null || typeof r.lastNetworkRequestAt === 'string').toBe(true);
  });

  it('with network access off nothing listens on the LAN address; 127.0.0.1 works', async () => {
    const PA = await systemPort();
    const off = await startServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: testNeo(), dataDir: tmp(), config: S.cfg, port: PA, webDist: join(tmp(), 'x'), network: false });
    try {
      const dial = (host: string, port: number): Promise<string> =>
        new Promise((done) => {
          const s = connect({ host, port, timeout: 1500 }, () => {
            s.destroy();
            done('open');
          });
          s.on('error', (e: NodeJS.ErrnoException) => done(e.code ?? 'error'));
          s.on('timeout', () => {
            s.destroy();
            done('timeout');
          });
        });
      expect(await dial('127.0.0.1', off.port)).toBe('open');
      expect(await dial(REAL_LAN!, off.port)).toBe('ECONNREFUSED');
    } finally {
      await off.close();
    }
  });

  it('the test database (and so the tracker database) is not reachable on the LAN address while it is on 127.0.0.1', async () => {
    const bolt = Number(/:(\d+)$/.exec(testNeo().uri)![1]);
    const dial = (host: string): Promise<string> =>
      new Promise((done) => {
        const s = connect({ host, port: bolt, timeout: 1500 }, () => {
          s.destroy();
          done('open');
        });
        s.on('error', (e: NodeJS.ErrnoException) => done(e.code ?? 'error'));
        s.on('timeout', () => {
          s.destroy();
          done('timeout');
        });
      });
    expect(await dial('127.0.0.1')).toBe('open');
    expect(await dial(REAL_LAN!)).toBe('ECONNREFUSED');
  });
});

// ───────────────────────────── failures of the listeners ─────────────────────────────
describe('the network listeners under failure', () => {
  const start = (port: number, extra: Record<string, unknown> = {}): Promise<Awaited<ReturnType<typeof startServer>>> =>
    startServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: testNeo(), dataDir: tmp(), config: S.cfg, port, webDist: join(tmp(), 'x'), lan: fakeLan(), networkBind: 'each-address', pairing: { random: fixedRandom() }, ...extra });
  const until = async (ok: () => boolean, ms = 5000): Promise<void> => {
    const end = Date.now() + ms;
    while (!ok()) {
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  it('a throw while the addresses are re-read is one line on stderr, and the refresh goes on', async () => {
    const PF = await systemPort();
    let calls = 0;
    const before = printed.length;
    const s = await start(PF, {
      network: true,
      networkRefreshMs: 40,
      bindAddresses: () => {
        calls++;
        if (calls === 2) throw new Error('interfaces could not be read');
        return [];
      },
    });
    try {
      await until(() => calls >= 4); // the tick after the throw ran, and the one after that
      const lines = printed.slice(before).join('').split('\n').filter((l) => l.includes("could not re-read this computer's addresses"));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('interfaces could not be read');
      expect(s.networkOn()).toBe(true);
      expect((await call(PF, 'GET', '/graphql', { host: `127.0.0.1:${PF}` })).status).toBe(200);
    } finally {
      await s.close();
    }
  });

  it('a failure to re-read the addresses in "home networks" or the self-check is told in the answer, not a 500; the list is saved', async () => {
    const PF = await systemPort();
    let fail = false;
    const s = await start(PF, {
      network: true,
      bindAddresses: () => {
        if (fail) throw new Error('interfaces could not be read');
        return [];
      },
    });
    try {
      fail = true;
      const home = await call(PF, 'POST', '/api/network/home', { host: `127.0.0.1:${PF}`, headers: PAGE_MAC, body: '{"add":"10.9.0.0/24"}' });
      expect(home.status).toBe(200);
      expect(home.json()).toMatchObject({ listenerProblem: "could not re-read this computer's addresses: interfaces could not be read" });
      expect(s.homeNetworks()).toContain('10.9.0.0/24');
      const check = await call(PF, 'POST', '/api/network/check', { host: `127.0.0.1:${PF}`, headers: PAGE_MAC });
      expect(check.status).toBe(200);
      expect(check.json().listenerProblem).toMatch(/interfaces could not be read/);
      expect(check.json().selfCheck).not.toBeNull();
      fail = false;
      expect((await call(PF, 'POST', '/api/network/check', { host: `127.0.0.1:${PF}`, headers: PAGE_MAC })).json().listenerProblem).toBeUndefined();
    } finally {
      await s.close();
    }
  });

  it('an error a listener reports after its start (accept failing with EMFILE) is one line, not a crash; both listeners keep answering', async () => {
    const before = printed.length;
    const emfile = Object.assign(new Error('accept EMFILE'), { code: 'EMFILE' });
    for (const srv of [S.srv.server, ...S.srv.lanServers()]) expect(() => srv.emit('error', emfile)).not.toThrow();
    expect(printed.slice(before).join('')).toMatch(new RegExp(`the listener on 127\\.0\\.0\\.1:${P} reported EMFILE; it keeps listening`));
    expect((await call(P, 'GET', '/graphql')).status).toBe(200);
  });

  it('an "off" that arrives while an "on" is still binding ends with the network off', async () => {
    const PF = await systemPort();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    let reached: () => void = () => undefined;
    const binding = new Promise<void>((r) => (reached = r));
    let offQueued: () => void = () => undefined;
    const queuedOff = new Promise<void>((r) => (offQueued = r));
    const s = await start(PF, {
      network: false,
      bindAddresses: async () => {
        reached();
        await gate; // the "on" is still binding
        return [];
      },
      networkQueued: (what: 'on' | 'off') => void (what === 'off' && offQueued()),
    });
    try {
      const switchTo = (on: boolean): Promise<Out> => call(PF, 'POST', '/api/network', { host: `127.0.0.1:${PF}`, headers: PAGE_MAC, body: JSON.stringify({ on }) });
      const on = switchTo(true);
      await binding;
      const off = switchTo(false);
      // no sleep: the gate opens when the "off" is in the queue behind the "on", or when it was answered without waiting for the
      // "on" (the old rule: it saw the network still off and did nothing; the "on" then ended on)
      await Promise.race([queuedOff, off.then(() => undefined)]);
      release();
      expect((await on).status).toBe(200);
      expect((await off).json()).toMatchObject({ on: false });
      expect(s.networkOn()).toBe(false);
      expect((await call(PF, 'GET', '/api/network', { host: `127.0.0.1:${PF}` })).json()).toMatchObject({ on: false });
      expect(s.lanServers()).toEqual([]);
    } finally {
      release();
      await s.close();
    }
  });
});

// ───────────────────────────── one listener per address (the Linux way) ─────────────────────────────
// Linux answers EADDRINUSE to 0.0.0.0 beside 127.0.0.1 on one port, so there the network listener listens on each private address.
// These tests force that way on every platform (networkBind), so a macOS run covers it too.
describe('the network listener on each address', () => {
  beforeAll(() => {
    // not skipped: a pass here must mean the per-address listeners were exercised
    if (!REAL_LAN) throw new Error('these tests need a private IPv4 address on this computer (a LAN, Wi-Fi or container network), and none was found');
  });
  const dial = (host: string, port: number): Promise<string> =>
    new Promise((done) => {
      const s = connect({ host, port, timeout: 1500 }, () => {
        s.destroy();
        done('open');
      });
      s.on('error', (e: NodeJS.ErrnoException) => done(e.code ?? 'error'));
      s.on('timeout', () => {
        s.destroy();
        done('timeout');
      });
    });
  const start = (port: number, extra: Record<string, unknown> = {}): Promise<Awaited<ReturnType<typeof startServer>>> =>
    startServer({ ownerToken: TEST_OWNER_TOKEN, neo4j: testNeo(), dataDir: tmp(), config: S.cfg, port, webDist: join(tmp(), 'x'), network: true, networkBind: 'each-address', pairing: { random: fixedRandom() }, ...extra });

  it('the computer on 127.0.0.1 and the network on each private address, one port; nothing from the network is the computer\'s own; off closes it and the computer stays', async () => {
    const PE = await systemPort();
    const s = await start(PE);
    try {
      expect(s.server.address()).toMatchObject({ address: '127.0.0.1', port: PE });
      const hosts = s.lanServers().map((x) => x.address() as AddressInfo);
      expect(hosts.map((h) => h.address).sort()).toEqual(privateIpv4Addresses().sort());
      for (const h of hosts) {
        expect(h.port).toBe(PE);
        expect(h.address).not.toMatch(/^(0\.0\.0\.0|127\.)/);
      }
      const fromNet = (method: string, path: string, body?: string): Promise<Out> => call(PE, method, path, { to: REAL_LAN!, host: `127.0.0.1:${PE}`, headers: PAGE_MAC, ...(body ? { body } : {}) });
      expect((await call(PE, 'GET', '/pair/hello', { to: REAL_LAN!, host: `${REAL_LAN}:${PE}` })).text).toBe('dragsilk');
      for (const [method, path, body] of [['GET', '/api/network'], ['GET', '/api/devices'], ['POST', '/api/network', '{"on":false}'], ['POST', '/api/pairing/offer', '{}']] as const) {
        const r = await fromNet(method, path, body);
        expect(r.status, `${method} ${path}`).toBe(401);
        expect(r.text).toContain('This device is not paired');
      }
      expect(s.networkOn()).toBe(true);
      expect((await call(PE, 'GET', '/api/network', { host: `127.0.0.1:${PE}` })).json()).toMatchObject({ on: true, port: PE });
      // off from the page: nothing listens on the network address, the computer keeps its port
      expect((await call(PE, 'POST', '/api/network', { host: `127.0.0.1:${PE}`, headers: PAGE_MAC, body: '{"on":false}' })).json()).toMatchObject({ on: false });
      expect(s.lanServers()).toEqual([]);
      expect(await dial(REAL_LAN!, PE)).toBe('ECONNREFUSED');
      expect((await call(PE, 'GET', '/graphql', { host: `127.0.0.1:${PE}` })).status).toBe(200);
      // on again: the same port on the network address
      expect((await call(PE, 'POST', '/api/network', { host: `127.0.0.1:${PE}`, headers: PAGE_MAC, body: '{"on":true}' })).json()).toMatchObject({ on: true, port: PE });
      expect((await call(PE, 'GET', '/pair/hello', { to: REAL_LAN!, host: `${REAL_LAN}:${PE}` })).text).toBe('dragsilk');
    } finally {
      await s.close();
    }
  });

  it('follows the addresses: one this computer gets is listened on at the next refresh, one it loses is closed', async () => {
    const PE = await systemPort();
    let have: string[] = [];
    const s = await start(PE, { bindAddresses: () => have });
    try {
      expect(s.networkOn()).toBe(true);
      expect(await dial(REAL_LAN!, PE)).toBe('ECONNREFUSED');
      have = [REAL_LAN!];
      await s.refreshNetwork();
      expect(s.lanServers().map((x) => (x.address() as AddressInfo).address)).toEqual([REAL_LAN]);
      expect(await dial(REAL_LAN!, PE)).toBe('open');
      have = [];
      await s.refreshNetwork();
      expect(s.lanServers()).toEqual([]);
      expect(await dial(REAL_LAN!, PE)).toBe('ECONNREFUSED');
      expect(await dial('127.0.0.1', PE)).toBe('open');
    } finally {
      await s.close();
    }
  });

  // macOS only: Linux refuses the 0.0.0.0 listener beside 127.0.0.1 (the reason for the per-address mode), so the wildcard cannot start there
  it.runIf(process.platform === 'darwin')('macOS (0.0.0.0): a connection on the network listener whose addresses say loopback is dropped, the computer is answered', async () => {
    const PE = await systemPort();
    const s = await start(PE, { networkBind: 'wildcard', peerOverride: () => ({ remote: '127.0.0.1', local: '127.0.0.1' }) });
    try {
      expect(s.lanServers().map((x) => (x.address() as AddressInfo).address)).toEqual(['0.0.0.0']);
      await expect(call(PE, 'GET', '/api/network', { to: REAL_LAN!, host: `127.0.0.1:${PE}` })).rejects.toThrow(/socket hang up|ECONNRESET/);
      expect((await call(PE, 'GET', '/api/network', { host: `127.0.0.1:${PE}` })).status).toBe(200);
    } finally {
      await s.close();
    }
  });

  it('a connection that came in on the network listener is never served as the computer\'s, even when its addresses say loopback', async () => {
    const PE = await systemPort();
    // the address rules fooled on purpose: every connection says it is 127.0.0.1 to 127.0.0.1
    const s = await start(PE, { peerOverride: () => ({ remote: '127.0.0.1', local: '127.0.0.1' }) });
    try {
      await expect(call(PE, 'GET', '/api/network', { to: REAL_LAN!, host: `127.0.0.1:${PE}` })).rejects.toThrow(/socket hang up|ECONNRESET/);
      expect((await call(PE, 'GET', '/api/network', { host: `127.0.0.1:${PE}` })).status).toBe(200);
    } finally {
      await s.close();
    }
  });
});

afterAll(() => {
  // nothing that was secret in these tests was printed or logged
  const all = printed.join('');
  for (const s of secrets) expect(all.includes(s), 'a secret value was printed').toBe(false);
});
