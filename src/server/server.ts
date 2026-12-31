// The local server: node:http on 127.0.0.1 (first free port from config.port up to 4610) and, with network access on,
// a second, restricted listener at that one port for the home network: on 0.0.0.0 on macOS, on each private IPv4 address of
// this computer elsewhere (Linux refuses 0.0.0.0 beside 127.0.0.1 on one port), followed as the addresses change.
// Network rules and pairing: network.ts, pairing.ts, DESIGN.md.
//   POST /graphql          the API (graphql/schema.graphql); GET /graphql answers where the schema is
//   POST /api/evidence     upload: the file goes to data/evidence/files, then the addEvidence mutation records it
//   GET  /api/events       server-sent "changed" whenever a mutation has committed
//   GET  /files/<name>     evidence files;  everything else: the built page
//   /pair, /pair/*         pairing a phone (open to any device on the network);  /api/network, /api/pairing/*, /api/devices*: this computer only
//   /api/this-phone*       a paired phone's own record
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createWriteStream, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { extname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { request as httpRequest } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { GraphQLError, graphql, type ExecutionResult, parse, validate, type GraphQLSchema } from 'graphql';
import type { Driver } from 'neo4j-driver';
import { PORT_MAX, PORT_MIN, type TrackerConfig } from '../config.ts';
import { loadInstallation, profileLine } from '../profile/load.ts';
import type { LoadedProfile } from '../profile/types.ts';
import { qrMatrix, matrixRows, qrSvg } from '../lib/qr.ts';
import { readAuthFile } from '../db/auth.ts';
import { isAuthRefused, isDbDown, makeDriver } from '../db/driver.ts';
import { assertNotWatched, defaultHome, homeIdOf, parseEnv, repoRoot } from '../env.ts';
import { ensureHome, ensureHomeRepository } from '../home.ts';
import type { App } from '../graph/core.ts';
import { addEvidence } from '../graph/evidence.ts';
import { portBusyMessage } from './port-busy.ts';
import { guardOutput } from '../cli/terminal.ts';
import { doctorOffProblem, doctorStrictProblem } from '../graph/doctor.ts';
import { DbDown, Refusal } from '../graph/errors.ts';
import { buildSchema, SCHEMA_PATH } from '../graph/schema.ts';
import { loadPrivate } from '../lib/private-module.ts';
import { buildInfo, GRAPHQL_PATH, INFO_PATH, SCHEMA_PATH_URL, scrubPaths, DRAGSILK_HEADER } from './info.ts';
import { homedir } from 'node:os';
import type { GqlContext } from '../graph/resolvers.ts';
import { MAX_EVIDENCE_BYTES } from '../lib/evidence-source.ts';
import { documentTooBig } from './limits.ts';
import { Cap, evidenceHeaders, kindOfFile, plainName, safeName, send, serveFile } from './files.ts';
import { Lan, classifyPeer, normalizeIp, parseCidr, privateIpv4Addresses, subnetOf, type PeerKind } from './network.ts';
import { networkStartupText, networkWanted } from './startup.ts';
import { COOKIE_MAX_AGE_S, COOKIE_NAME, Pairing, type Device, type PairingOptions } from './pairing.ts';
import { notPairedPage, pairedPage, type PairState } from './pairpage.ts';
import { startJobs, type JobSwitches, type Jobs } from './jobs.ts';
import { lockHome } from './lock.ts';
import { bindHome, waitForDatabase } from '../db/ownership.ts';
import { withReadRaw } from '../db/access.ts';
import { databaseRecords, emptyDatabaseProblem, exportRecords, ownMarkProblem, readHomeMarker } from '../db/home-marker.ts';

export { PORT_MAX };

export interface ServerOptions {
  neo4j: { uri: string; user: string; password: string };
  /** The folder that holds evidence/files (default data/ of this repository). */
  dataDir: string;
  config: TrackerConfig;
  /** The project profiles the config was compiled from (src/profile/load.ts); none when absent. */
  profiles?: readonly LoadedProfile[];
  /** Directory of the built page. Default `<repo>/web/dist`. */
  webDist?: string;
  /** First port to try. Default config.port. */
  port?: number;
  /** Test hook: smaller upload cap. */
  maxUploadBytes?: number;
  /** Test hooks: shorter limits for receiving the headers and the whole request (defaults 15 s and 120 s). */
  headersTimeoutMs?: number;
  requestTimeoutMs?: number;
  /** Test hook: smaller cap for a GraphQL request body (default 16 MB). */
  maxGraphqlBytes?: number;
  /** Where outbox/, export/ and legacy/ live and which git repository the export is committed to. Default: this repository. */
  homeDir?: string;
  /** Never run git (the export is written, not committed). */
  noGit?: boolean;
  /** What the server does by itself (see jobs.ts). Everything is off unless switched on. */
  jobs?: JobSwitches;
  /**
   * Listen for the home network too (default false here: `main` resolves DRAGSILK_NETWORK and `network_access` and passes
   * the answer). On: no port hunting, the port is config.port or nothing.
   */
  network?: boolean;
  /** DRAGSILK_NETWORK is set, so the switch on the computer may not change it. */
  networkLocked?: boolean;
  /** The settings file the switch writes `network_access` into (without it the switch is not saved). */
  configPath?: string;
  /** The networks the tracker opens to (CIDR). Default: `home_networks` of the settings; empty = the networks this computer is on at the first start with network access on. */
  homeNetworks?: string[];
  /** The paired devices file (mode 600). Without it devices are kept in memory only. */
  devicesFile?: string;
  /**
   * R3-1: the data home whose database this is. Every transaction proves the database's mark first (src/db/ownership.ts), and every
   * `watchSeconds` (default 5) one empty read proves it with no request, so a database that comes back as another data home's after a
   * loss is told to `onForeign` (the real entry stops with one line). Absent: no proof (the tests that start a server on the throwaway database).
   */
  owner?: { home: string; onForeign: (why: string) => void; watchSeconds?: number };
  /** Test hook: the owner cookie's value (default: random at every start). */
  ownerToken?: string;
  /** Test hooks for the pairing rules (clock, random source, rate limit). */
  pairing?: Omit<PairingOptions, 'file' | 'onForget'>;
  /** Test hook: headers timeout of the network listener (default 5 s; the loopback one keeps `headersTimeoutMs`). */
  lanHeadersTimeoutMs?: number;
  /** Test hook: this computer's addresses and name. */
  lan?: Lan;
  /** Test hook: say who the peer is, whatever the socket says (to play a phone over a loopback connection, or a public address). */
  peerOverride?: (remote: string, local: string) => { remote: string; local: string };
  /**
   * Test hook: where the network listener listens. `wildcard`: one listener on 0.0.0.0 (the default on macOS, which allows it beside
   * 127.0.0.1 on one port). `each-address`: one listener per private IPv4 address of this computer, re-read every few seconds (the
   * default elsewhere: Linux answers EADDRINUSE to 0.0.0.0 beside 127.0.0.1). A test sets it to run the other platform's way.
   */
  networkBind?: 'wildcard' | 'each-address';
  /** Test hook: the addresses `each-address` listens on (default: privateIpv4Addresses() of network.ts, the real interfaces). It may answer later (a promise). */
  bindAddresses?: () => string[] | Promise<string[]>;
  /** Test hook: how often `each-address` re-reads the addresses (default 3000 ms). */
  networkRefreshMs?: number;
  /** Test hook: told when a switch of the network listener is put in the queue (before it runs). */
  networkQueued?: (what: 'on' | 'off') => void;
}

export interface Running {
  url: string;
  port: number;
  server: Server;
  app: App;
  jobs: Jobs;
  pairing: Pairing;
  lan: Lan;
  /** Is the network listener open now. */
  networkOn: () => boolean;
  /** The home networks now (CIDR), and the ones adopted at this start (first start with an empty list). */
  homeNetworks: () => string[];
  adopted: string[];
  /** The listeners for the network now, one per address listened on (none with the network off); the tests look at their limits. */
  lanServers: () => Server[];
  /** Listen on the addresses this computer has now and stop on the ones it lost (the server does it by itself every few seconds; tests call it). */
  refreshNetwork: () => Promise<void>;
  close: () => Promise<void>;
}

/** A fault of the server (not a refusal, not a database that is down) goes to stderr with its stack, never to the client. */
function logFault(where: string, e: unknown): void {
  const text = e instanceof Error ? (e.stack ?? e.message) : String(e);
  process.stderr.write(`tracker: fault in ${where}: ${text}\n`);
}

const HELLO = 'dragsilk';
export const LAN_MAX_CONNECTIONS = 64;
/** The built page and its files: scripts and styles from this server only, nothing framed, nothing sent elsewhere. */
export const APP_HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};
const DB_DOWN_BODY = { errors: [{ message: new DbDown().message, extensions: { code: 'DB_DOWN' } }] };
const DB_AUTH_BODY = {
  errors: [{ message: "The tracker's database refused its password. The file .secrets/dragsilk-neo4j-auth does not belong to this database volume.", extensions: { code: 'DB_AUTH' } }],
};
/** Folders only (M1): what the information endpoint and the schema may never say. The user name is scrubbed in PROTOCOL.md's prose (info.ts), not in the schema, where a short name could be a word. */
const WHO_PATHS = { repoRoot, home: homedir(), user: '' };
const scrubOut = (o: Record<string, unknown>): Record<string, unknown> => JSON.parse(scrubPaths(JSON.stringify(o), WHO_PATHS)) as Record<string, unknown>;
const GRAPHQL_POINTER = `The tracker's GraphQL API: ${GRAPHQL_PATH} with the header ${DRAGSILK_HEADER}: 1. Everything an agent needs (where, how to authenticate, the schema, every operation with an example, the rules) is at GET ${INFO_PATH}; the schema is at GET ${SCHEMA_PATH_URL}.\n`;
const MAX_GRAPHQL_BODY = 16 * 1024 * 1024;

/**
 * Does this request come from the owner's page? The browser says so itself, and a page script cannot change either header:
 * `Sec-Fetch-Site: same-origin`, or an `Origin` that is exactly this server's address. `dragsilk` and an agent's script send
 * neither, so for them the name "owner" is refused. (This stops a web page and a forged header, and a buggy agent. It does not stop
 * a program that can run `curl` as you: it fetches the page, takes the cookie below and sends it back. Known limit L2, not fixed.)
 */
export function isFromPage(headers: IncomingMessage['headers'], port: number, extraHosts: readonly string[], ownerToken: string): boolean {
  // Both headers are forgeable by any program on this computer: the per-start cookie the page was given is required as well. A speed bump:
  // a program that fetches the page gets the cookie too (known limit L2, review S2 is not fixed).
  if (!hasOwnerCookie(headers.cookie, port, ownerToken)) return false;
  if (headers['sec-fetch-site'] === 'same-origin') return true;
  const origin = headers['origin'];
  return typeof origin === 'string' && originAllowed(origin, port, extraHosts);
}

/** One name per port: cookies ignore the port, and two trackers on one host must not overwrite each other's. */
export const ownerCookieName = (port: number): string => `dragsilk_owner_${port}`;
const hasOwnerCookie = (header: string | undefined, port: number, token: string): boolean => {
  const want = Buffer.from(token);
  return readCookies(header, ownerCookieName(port)).some((v) => {
    const got = Buffer.from(v);
    return got.length === want.length && timingSafeEqual(got, want);
  });
};

/** Is this `Origin` value one of this server's own addresses? (Loopback names, plus with the network on the names it answers to.) */
export function originAllowed(origin: string, port: number, extraHosts: readonly string[] = []): boolean {
  if (origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`) return true;
  // with the network on: `http://` plus one of the names this server answers to (the Host allow-list), exactly
  const o = origin.toLowerCase().replace(/\.:(\d+)$/, ':$1');
  return extraHosts.some((h) => o === `http://${h}:${port}`);
}

export function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((ok, bad) => {
    const chunks: Buffer[] = [];
    let n = 0;
    let over = false;
    req.on('data', (c: Buffer) => {
      if (over) return; // the rest of an oversized body is read and thrown away, so the answer can be delivered
      n += c.length;
      if (n > limit) {
        over = true;
        chunks.length = 0;
        bad(new Refusal('request body too large', 413, 'TOO_LARGE'));
      } else chunks.push(c);
    });
    req.on('end', () => ok(Buffer.concat(chunks)));
    req.on('error', bad);
    // the client went away before the end: settle, so the handler does not wait for ever (a settled promise ignores this)
    req.on('close', () => {
      if (!req.complete) bad(new Refusal('the client closed the connection before the request was complete', 400, 'BAD_INPUT'));
    });
  });
}

/** An error that something we wrote threw: not a Refusal, not an error graphql-js made itself (a variable it refused), not one that carries a code. */
const thrownByResolver = (e: GraphQLError): boolean => Boolean(e.originalError) && !(e.originalError instanceof Refusal) && !(e.originalError instanceof GraphQLError);
const isFault = (e: GraphQLError): boolean => thrownByResolver(e) && !e.extensions?.['code'];

/**
 * A fault of the server is told to the client in one generic sentence, whether it comes alone or next to refusals: its own
 * words can hold Cypher, file paths or a stack. The faults are returned so the caller can log them with their stack.
 */
export function rewriteFaults(result: ExecutionResult): { body: unknown; status: number; faults: GraphQLError[] } {
  const errs = result.errors ?? [];
  const faults = errs.filter(isFault);
  if (faults.length === 0) return { body: result, status: 200, faults };
  const status = faults.length === errs.length ? 500 : 200;
  const errors = errs.map((e) => (isFault(e) ? { message: 'internal error', ...(e.path ? { path: e.path } : {}), extensions: { code: 'INTERNAL' } } : e));
  return { body: status === 500 ? { errors } : { data: result.data, errors }, status, faults };
}

const PAGE_MISSING = `<!doctype html><meta charset="utf-8"><title>Tracker</title>
<body style="font:16px system-ui;max-width:40rem;margin:3rem auto"><h1>The page is not built yet</h1>
<p>The server is running. The API is <code>POST /graphql</code> (see <code>graphql/schema.graphql</code>). The page is built later into <code>web/dist</code>.</p></body>`;

/** Who is asking: this computer (`loopback`), or a device on the network (`lan`, with its paired record or null). */
interface Who {
  kind: PeerKind;
  peer: string;
  device: Device | null;
  cookies: string[];
}

export interface SelfCheck {
  /** `reachable`: this server answered on its own address. `not_reachable`: it did not. `no_network`: this computer has no private address. `off`: network access is off. `other_network`: this computer is on a network that is not a home network. */
  result: 'reachable' | 'not_reachable' | 'no_network' | 'other_network' | 'off';
  address: string | null;
  checkedAt: string;
}

/** Every cookie of that name, in the order sent (another program on another port of this host can set one of the same name). */
const readCookies = (header: string | undefined, name: string): string[] => {
  const out: string[] = [];
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      const v = part.slice(i + 1).trim();
      if (v) out.push(v);
    }
  }
  return out;
};

const NOT_PAIRED_JSON = { ok: false, error: 'This device is not paired.', errors: [{ message: 'This device is not paired. Open the tracker address on this device to pair it.', extensions: { code: 'NOT_PAIRED' } }] };
const MAC_ONLY_JSON = { ok: false, error: 'This works only on the computer the tracker runs on.', errors: [{ message: 'This works only on the computer the tracker runs on.', extensions: { code: 'MAC_ONLY' } }] };
const PAIR_HEADERS = { 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'" };

export async function startServer(opts: ServerOptions): Promise<Running> {
  // a wrong key in the settings is refused at the start, before anything is opened
  const offProblem = doctorOffProblem(opts.config.doctor_off);
  if (offProblem !== null) throw new Error(offProblem);
  const strictProblem = doctorStrictProblem(opts.config.doctor_strict);
  if (strictProblem !== null) throw new Error(strictProblem);
  const dataDir = resolve(opts.dataDir);
  const evidenceDir = join(dataDir, 'evidence', 'files');
  const webDist = resolve(opts.webDist ?? join(repoRoot, 'web', 'dist'));
  const uploadCap = opts.maxUploadBytes ?? MAX_EVIDENCE_BYTES;
  let port = 0;
  /** What the page is given on its first load and sends back: a speed bump, not proof: it stops a script that only copied two headers, not one that also fetches the page (known limit L2). */
  const ownerToken = opts.ownerToken ?? randomBytes(24).toString('hex');
  const ownerCookie = (): Record<string, string> => ({ 'set-cookie': `${ownerCookieName(port)}=${ownerToken}; Path=/; HttpOnly; SameSite=Strict` });

  // ---- change events ----
  /** The open event streams, each with the id of the paired device it belongs to (null = this computer). */
  const clients = new Map<ServerResponse, string | null>();
  let timer: NodeJS.Timeout | null = null;
  const announce = (): void => {
    timer ??= setTimeout(() => {
      timer = null;
      const msg = `event: changed\ndata: ${JSON.stringify({ at: new Date().toISOString() })}\n\n`;
      for (const c of clients.keys()) c.write(msg);
    }, 50);
  };

  const driver: Driver = makeDriver(opts.neo4j.uri, { user: opts.neo4j.user, password: opts.neo4j.password });
  if (opts.owner) bindHome(driver, opts.owner.home, opts.owner.onForeign);
  const homeDir = resolve(opts.homeDir ?? defaultHome());
  // which data home this server serves (F-1): `dragsilk` of another data home skips a server whose id is not its own
  const homeId = homeIdOf(homeDir);
  let jobs: Jobs | null = null;
  const app: App = {
    driver,
    config: opts.config,
    profiles: opts.profiles ?? [],
    evidenceDir,
    runsDir: join(dataDir, 'runs'),
    homeDir,
    onCommit: () => {
      announce();
      jobs?.changed();
    },
    onMarkers: announce,
  };
  const lan = opts.lan ?? new Lan();
  let homeNets = (opts.homeNetworks ?? opts.config.home_networks ?? []).slice();
  lan.setHome(homeNets);
  const adopted: string[] = [];
  let networkOn = false; // is the network listener open
  let networkSaved = opts.configPath ? true : false;
  const pairing = new Pairing({
    ...(opts.pairing ?? {}),
    file: opts.devicesFile ?? null,
    // a forgotten device loses its open streams at once
    onForget: (id) => {
      for (const [res, dev] of clients) if (dev === id) res.destroy();
    },
  });
  let lastNetworkRequestAt: string | null = null;
  let lastSelfCheck: SelfCheck | null = null;
  // Building the schema needs no connection: the server starts and stays up when the database is down.
  const schema: GraphQLSchema = await buildSchema(app);

  async function handleGraphql(req: IncomingMessage, res: ServerResponse, who: Who): Promise<void> {
    const raw = await readBody(req, opts.maxGraphqlBytes ?? MAX_GRAPHQL_BODY);
    let body: unknown;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      return send(res, 400, { errors: [{ message: 'the body is not JSON', extensions: { code: 'BAD_REQUEST' } }] });
    }
    const o = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
    if (!o || typeof o['query'] !== 'string') return send(res, 400, { errors: [{ message: 'the body must be {"query": "...", "variables": {...}}', extensions: { code: 'BAD_REQUEST' } }] });
    const vars = o['variables'];
    if (vars !== undefined && vars !== null && (typeof vars !== 'object' || Array.isArray(vars))) return send(res, 400, { errors: [{ message: '"variables" must be an object', extensions: { code: 'BAD_REQUEST' } }] });
    const opName = typeof o['operationName'] === 'string' ? o['operationName'] : undefined;
    let doc;
    try {
      doc = parse(o['query']);
    } catch (e) {
      return send(res, 400, { errors: [{ message: (e as GraphQLError).message, extensions: { code: 'BAD_REQUEST' } }] });
    }
    const tooBig = documentTooBig(doc);
    if (tooBig) return send(res, 400, { errors: [{ message: tooBig, extensions: { code: 'BAD_REQUEST' } }] });
    const problems = validate(schema, doc);
    if (problems.length > 0) return send(res, 400, { errors: problems.map((p) => ({ message: p.message, locations: p.locations, extensions: { code: 'BAD_REQUEST' } })) });
    const result = await graphql({
      schema,
      source: o['query'],
      variableValues: (vars as Record<string, unknown> | null | undefined) ?? undefined,
      operationName: opName,
      contextValue: { app, fromPage: fromPage(req), device: who.device?.name ?? null, mac: who.kind === 'loopback' } satisfies GqlContext,
    });
    const errs = result.errors ?? [];
    // Only what a resolver threw can mean "the database is down": the words of a GraphQL error that has no thrown error
    // behind it (a variable that was refused, with the caller's own value in the message) never do.
    if (errs.some((e) => thrownByResolver(e) && isDbDown(e.originalError))) return send(res, 503, DB_DOWN_BODY);
    if (errs.some((e) => thrownByResolver(e) && isAuthRefused(e.originalError))) return send(res, 503, DB_AUTH_BODY);
    const safe = rewriteFaults(result);
    for (const f of safe.faults) logFault('/graphql', f.originalError ?? f);
    if (errs.length === 0 && o['query'].includes('addEvidence')) jobs?.evidenceAdded();
    return send(res, safe.status, safe.body);
  }

  async function handleUpload(req: IncomingMessage, res: ServerResponse, url: URL, who: Who): Promise<void> {
    if (!fromPage(req)) return send(res, 403, { ok: false, error: 'uploads come from the owner\'s page. An agent attaches a file with: dragsilk evidence' });
    const name = url.searchParams.get('name') ?? '';
    if (!name.trim()) return send(res, 400, { ok: false, error: 'name is required' });
    const links = (url.searchParams.get('links') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const option = url.searchParams.get('option') ?? '';
    const title = url.searchParams.get('title') ?? '';
    const role = url.searchParams.get('role') ?? '';
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > uploadCap) return send(res, 413, { ok: false, error: 'the file is too large' });
    mkdirSync(evidenceDir, { recursive: true });
    const tmp = join(evidenceDir, `.${randomBytes(6).toString('hex')}.part`);
    const cap = new Cap(uploadCap);
    try {
      await pipeline(req, cap, createWriteStream(tmp));
    } catch (e) {
      rmSync(tmp, { force: true });
      throw e;
    }
    const file = `u${randomBytes(5).toString('hex')}-${safeName(name)}`;
    const dest = join(evidenceDir, file);
    renameSync(tmp, dest);
    try {
      const done = await addEvidence(app, {
        file,
        kind: kindOfFile(name),
        title: title.trim() || name,
        bytes: cap.bytes,
        links,
        option: option || null,
        role: role || null,
        caller: { by: 'owner', device: who.device?.name ?? null },
      });
      jobs?.evidenceAdded();
      return send(res, 200, { ok: true, evidence: { id: done.id, file, kind: kindOfFile(name), title: title.trim() || name, bytes: cap.bytes }, change: done.change });
    } catch (e) {
      rmSync(dest, { force: true });
      throw e;
    }
  }

  // ---- the network ----
  const addressesOf = (sock: Socket): { remote: string; local: string } => {
    const a = { remote: normalizeIp(sock.remoteAddress), local: normalizeIp(sock.localAddress) };
    return opts.peerOverride ? opts.peerOverride(a.remote, a.local) : a;
  };
  /**
   * loopback / lan / refused. A device is served only when both ends are on a home network: the address of this computer it dialled,
   * and its own. (Linux takes a packet for any local address on any interface: a device on another network that routes to a home
   * address of this computer is still not on the home network.)
   */
  const peerKindOf = (a: { remote: string; local: string }): PeerKind => {
    const k = classifyPeer(a.remote, a.local);
    if (k !== 'lan' || (lan.isHome(a.local) && lan.isHome(a.remote))) return k;
    if (networkOn) noteRefused(a);
    return 'refused';
  };
  /**
   * The last private peer refused because a home network check failed, by NETWORK (the subnet of this computer's interface it is on, else
   * its /24), never a list of addresses: the owner sees it in the network status and once per network on stderr. The self-check cannot
   * show it: it dials from this computer's own home address.
   */
  let lastRefused: { network: string; at: string; reason: string; hint: string } | null = null;
  const reportedRefused = new Set<string>();
  function noteRefused(a: { remote: string; local: string }): void {
    const network = lan.subnetFor(a.remote) ?? subnetOf(a.remote, 24) ?? a.remote;
    const reason = lan.isHome(a.local) ? 'its network is not a home network' : 'the address of this computer it dialled is not on a home network';
    lastRefused = { network, at: new Date().toISOString(), reason, hint: 'add this network to home_networks if it is yours' };
    if (reportedRefused.has(network) || reportedRefused.size >= 32) return;
    reportedRefused.add(network);
    process.stderr.write(`tracker: a device on ${network} was refused: ${reason}. Add this network to home_networks if it is yours.\n`);
  }
  /** The names an Origin may carry besides the loopback ones: only with the network on. */
  const extraOrigins = (): string[] => (networkOn ? lan.originHosts(port) : []);
  const fromPage = (req: IncomingMessage): boolean => isFromPage(req.headers, port, extraOrigins(), ownerToken);

  function who(req: IncomingMessage): Who | null {
    const a = addressesOf(req.socket);
    const kind = peerKindOf(a);
    if (kind === 'refused' || (kind === 'lan' && !networkOn)) return null;
    const cookies = readCookies(req.headers.cookie, COOKIE_NAME);
    // a cookie means something only to a device on the network: the computer needs none
    const device = kind === 'lan' ? pairing.authenticate(cookies, a.remote) : null;
    return { kind, peer: a.remote, device, cookies };
  }

  function networkStatus(): Record<string, unknown> {
    const addresses = networkOn ? lan.displayAddresses(port) : [];
    const subnets = lan.currentSubnets();
    // home: served. other_network: on a private network that is not a home network, nothing is served to the network.
    const state = !networkOn ? 'off' : lan.addresses().length > 0 ? 'home' : subnets.length > 0 ? 'other_network' : 'no_network';
    return {
      on: networkOn,
      state,
      /** The networks this computer is on now, and the ones the tracker is open to (CIDR). */
      subnets,
      homeNetworks: homeNets.slice(),
      locked: opts.networkLocked === true,
      saved: networkSaved,
      port,
      // the `.local` name first, then every private address, without http://
      addresses,
      selfCheck: lastSelfCheck,
      lastNetworkRequestAt,
      /** The last device refused by the home network rules (its network, when, why), or null. */
      lastRefused,
    };
  }

  async function selfCheck(): Promise<SelfCheck> {
    const checkedAt = new Date().toISOString();
    if (!networkOn) return (lastSelfCheck = { result: 'off', address: null, checkedAt });
    const address = lan.addresses()[0] ?? null;
    if (!address) return (lastSelfCheck = { result: lan.currentSubnets().length > 0 ? 'other_network' : 'no_network', address: null, checkedAt });
    // This computer dials its own LAN address. It proves the server listens there. It does not prove that a phone can get
    // here (the router may keep devices apart, the firewall may stop other devices): never read it as that.
    const ok = await new Promise<boolean>((done) => {
      const r = httpRequest({ host: address, port, path: '/pair/hello', method: 'GET', headers: { host: `${address}:${port}` }, timeout: 2500 }, (resp) => {
        const c: Buffer[] = [];
        resp.on('data', (d: Buffer) => c.push(d));
        resp.on('end', () => done(resp.statusCode === 200 && Buffer.concat(c).toString('utf8') === HELLO));
        resp.on('error', () => done(false));
      });
      r.on('timeout', () => {
        r.destroy();
        done(false);
      });
      r.on('error', () => done(false));
      r.end();
    });
    return (lastSelfCheck = { result: ok ? 'reachable' : 'not_reachable', address, checkedAt });
  }

  const sendPage = (res: ServerResponse, status: number, html: string, extra: Record<string, string> = {}): void => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...PAIR_HEADERS, ...extra });
    res.end(html);
  };
  const setCookie = (value: string, maxAge: number): string => `${COOKIE_NAME}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Strict`;
  const failState = (reason: string): PairState => (reason === 'wrong' || reason === 'expired' || reason === 'used' || reason === 'cancelled' || reason === 'unknown' || reason === 'slow' || reason === 'none' ? reason : 'unpaired');

  /** /pair, /pair/hello, /pair/welcome: open to every device on the network (except welcome, which is for a paired one). */
  async function handlePair(req: IncomingMessage, res: ServerResponse, url: URL, w: Who): Promise<void> {
    const method = req.method ?? 'GET';
    const path = url.pathname;
    if (path === '/pair/hello' && method === 'GET') return send(res, 200, HELLO);
    if (path === '/pair/welcome' && method === 'GET') {
      if (!w.device) return sendPage(res, 303, '', { location: '/' });
      return sendPage(res, 200, pairedPage(w.device.name));
    }
    if (path !== '/pair') return send(res, 404, 'not found');
    if (method === 'POST') {
      const raw = await readBody(req, 4096);
      let code = '';
      try {
        const b = JSON.parse(raw.toString('utf8')) as unknown;
        if (typeof b === 'object' && b !== null && typeof (b as Record<string, unknown>)['code'] === 'string') code = (b as { code: string }).code;
      } catch {
        return send(res, 400, { ok: false, state: 'unpaired', error: 'the body must be {"code": "XXX-XXX"}' }, PAIR_HEADERS);
      }
      const r = pairing.redeemCode(code, w.peer, req.headers['user-agent']);
      if (r.ok) return send(res, 200, { ok: true, device: { name: r.device.name } }, { ...PAIR_HEADERS, 'set-cookie': setCookie(r.cookie, COOKIE_MAX_AGE_S) });
      // one answer for every failure of a typed code (see Pairing.redeemCode): no count, no hint whether an offer is open
      const status = r.reason === 'slow' ? 429 : 200;
      return send(res, status, { ok: false, state: failState(r.reason), ...(r.retryAfterSeconds ? { retryAfterSeconds: r.retryAfterSeconds } : {}) }, { ...PAIR_HEADERS, ...(r.retryAfterSeconds ? { 'retry-after': String(r.retryAfterSeconds) } : {}) });
    }
    if (method !== 'GET' && method !== 'HEAD') return send(res, 405, 'method not allowed');
    const token = url.searchParams.get('t');
    // HEAD only looks: it never uses a link up and never sets a cookie
    if (method === 'HEAD') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...PAIR_HEADERS });
      return void res.end();
    }
    if (token === null) {
      if (w.device) return sendPage(res, 303, '', { location: '/' });
      const gone = pairing.forgottenInfo(w.cookies);
      return sendPage(res, 200, gone ? notPairedPage('forgotten', { forgottenName: gone.name, forgottenAt: gone.at }) : notPairedPage('unpaired'));
    }
    // a phone that is paired already (the Home Screen icon may have saved this very address) is sent to the tracker, not
    // asked to use a link again
    if (w.device) return sendPage(res, 303, '', { location: '/' });
    // a link preview that only looks ahead must not use up the single-use token
    if (/prefetch|preview/i.test(`${req.headers['sec-purpose'] ?? ''} ${req.headers['purpose'] ?? ''}`)) return sendPage(res, 204, '');
    const r = pairing.redeemToken(token.slice(0, 200), w.peer, req.headers['user-agent']);
    if (r.ok) return sendPage(res, 200, pairedPage(r.device.name, { linkUsed: true }), { 'set-cookie': setCookie(r.cookie, COOKIE_MAX_AGE_S) });
    return sendPage(res, r.reason === 'slow' ? 429 : 200, notPairedPage(failState(r.reason)), r.retryAfterSeconds ? { 'retry-after': String(r.retryAfterSeconds) } : {});
  }

  /** What only the computer may do (loopback peer). Changes need the owner's page too. */
  async function handleMac(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const method = req.method ?? 'GET';
    const path = url.pathname;
    const json = async (): Promise<Record<string, unknown>> => {
      const raw = await readBody(req, 8192);
      try {
        const b = raw.length === 0 ? {} : (JSON.parse(raw.toString('utf8')) as unknown);
        return typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
      } catch {
        throw new Refusal('the body is not JSON', 400, 'BAD_INPUT');
      }
    };
    const own = (): void => {
      if (!fromPage(req)) throw new Refusal("this comes from the owner's page, not from a script", 403, 'REFUSED');
    };
    if (path === '/api/network' && method === 'GET') return send(res, 200, networkStatus());
    if (path === '/api/network' && method === 'POST') {
      own();
      const b = await json();
      if (typeof b['on'] !== 'boolean') throw new Refusal('"on" must be true or false', 400, 'BAD_INPUT');
      if (opts.networkLocked) throw new Refusal('DRAGSILK_NETWORK is set where the tracker was started, so this switch cannot change it. Unset it and restart the tracker.', 409, 'REFUSED');
      // Decided in the queue (openNetwork, closeNetwork), not here: an "off" that arrives while an "on" is still binding ends off.
      if (b['on']) {
        const fresh = !networkOn && adoptHome();
        await openNetwork();
        if (fresh) saveSettings({ home_networks: homeNets });
      } else await closeNetwork();
      networkSaved = saveSettings({ network_access: b['on'] });
      return send(res, 200, networkStatus());
    }
    if (path === '/api/network/home' && method === 'POST') {
      own();
      const b = await json();
      const add = b['add'] === undefined ? null : parseCidr(b['add']);
      const remove = b['remove'] === undefined ? null : parseCidr(b['remove']);
      if ((b['add'] === undefined) === (b['remove'] === undefined)) throw new Refusal('give "add" or "remove" with a network such as 192.168.68.0/24', 400, 'BAD_INPUT');
      if (b['add'] !== undefined && !add) throw new Refusal('"add" must be a private IPv4 network such as 192.168.68.0/24 (/8 to /30)', 400, 'BAD_INPUT');
      if (b['remove'] !== undefined && !remove) throw new Refusal('"remove" must be a network as written in home_networks', 400, 'BAD_INPUT');
      if (add && !homeNets.includes(add)) homeNets.push(add);
      if (remove) homeNets = homeNets.filter((c) => c !== remove);
      lan.setHome(homeNets);
      networkSaved = saveSettings({ home_networks: homeNets });
      // a virtual bridge's network named (or removed) here is listened on (or not) now; a failure is told in the answer, the list is saved
      const listenerProblem = await tryRefresh();
      return send(res, 200, { ...networkStatus(), ...(listenerProblem ? { listenerProblem } : {}) });
    }
    if (path === '/api/network/check' && method === 'POST') {
      own();
      // an address this computer got in the last seconds is listened on before it is dialled; a failure is told, the check still runs
      const listenerProblem = networkOn ? await tryRefresh() : null;
      await selfCheck();
      return send(res, 200, { ...networkStatus(), ...(listenerProblem ? { listenerProblem } : {}) });
    }
    if (path === '/api/pairing/offer' && method === 'GET') return send(res, 200, pairing.offerStatus());
    if (path === '/api/pairing/offer' && method === 'POST') {
      own();
      if (!networkOn) throw new Refusal('Network access is off. Turn it on before pairing a phone.', 409, 'REFUSED');
      const addresses = lan.displayAddresses(port);
      if (addresses.length === 0) {
        const other = lan.currentSubnets().length > 0;
        throw new Refusal(other ? 'This computer is on a different network. The tracker is not open to it.' : 'This computer has no address on a home network (no Wi-Fi?). Connect it, then try again.', 409, 'REFUSED');
      }
      const offer = pairing.makeOffer();
      const links = addresses.map((a) => ({ address: a, url: `http://${a}/pair?t=${offer.token}` }));
      const matrix = qrMatrix(links[0]!.url);
      return send(res, 200, {
        ok: true,
        id: offer.id,
        code: offer.code,
        token: offer.token,
        expiresAt: offer.expiresAt,
        // the first address is the `.local` name (else the first IP); the QR carries the first link
        link: links[0]!.url,
        links,
        addresses,
        qr: { size: matrix.length, rows: matrixRows(matrix), svg: qrSvg(matrix) },
      });
    }
    if (path === '/api/pairing/cancel' && method === 'POST') {
      own();
      return send(res, 200, { ok: true, cancelled: pairing.cancelOffer(), ...pairing.offerStatus() });
    }
    if (path === '/api/devices' && method === 'GET') return send(res, 200, { devices: pairing.list() });
    if (path === '/api/devices/rename' && method === 'POST') {
      own();
      const b = await json();
      const r = pairing.rename(typeof b['id'] === 'string' ? b['id'] : '', b['name']);
      if ('error' in r) throw new Refusal(r.error, 400, 'BAD_INPUT');
      return send(res, 200, { ok: true, device: r });
    }
    if (path === '/api/devices/forget' && method === 'POST') {
      own();
      const b = await json();
      if (!pairing.forget(typeof b['id'] === 'string' ? b['id'] : '')) throw new Refusal('no such device', 404, 'NOT_FOUND');
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { ok: false, error: 'unknown endpoint' });
  }

  /** A paired phone's own record. */
  async function handleThisPhone(req: IncomingMessage, res: ServerResponse, url: URL, w: Who): Promise<void> {
    const method = req.method ?? 'GET';
    const path = url.pathname;
    if (path === '/api/this-phone' && method === 'GET') {
      if (!w.device) return send(res, 200, { paired: false });
      const { id: _id, ...mine } = w.device;
      return send(res, 200, { paired: true, device: mine, host: req.headers.host ?? null });
    }
    if (!w.device) throw new Refusal('this is not a paired phone', 404, 'NOT_FOUND');
    if (path === '/api/this-phone/rename' && method === 'POST') {
      const raw = await readBody(req, 4096);
      let name: unknown;
      try {
        name = (JSON.parse(raw.toString('utf8')) as { name?: unknown }).name;
      } catch {
        throw new Refusal('the body is not JSON', 400, 'BAD_INPUT');
      }
      const r = pairing.rename(w.device.id, name);
      if ('error' in r) throw new Refusal(r.error, 400, 'BAD_INPUT');
      return send(res, 200, { ok: true, device: { name: r.name, pairedAt: r.pairedAt, lastSeen: r.lastSeen, lastAddress: r.lastAddress } });
    }
    if (path === '/api/this-phone/forget' && method === 'POST') {
      pairing.forget(w.device.id);
      return send(res, 200, { ok: true }, { 'set-cookie': setCookie('', 0) });
    }
    return send(res, 404, { ok: false, error: 'unknown endpoint' });
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // 1. the address rules: a peer that is not this computer or a private address is dropped without an answer
    const w = who(req);
    if (!w) return void req.socket.destroy();
    // a request target that is not a plain path (`//`, `//host/x`, `*`, an absolute URL) is refused before anything else
    const target = req.url ?? '';
    if (!target.startsWith('/') || target.startsWith('//') || /[\u0000-\u001f\u007f\\]/.test(target)) return send(res, 400, 'bad request target');
    // 2. the Host allow-list
    if (!lan.hostAllowed(req.headers.host, port, networkOn)) return send(res, 403, 'forbidden host');
    const host = (req.headers.host ?? '').toLowerCase();
    // A page on another site must not read or write through the browser, whatever it does with the other headers.
    if (req.headers['sec-fetch-site'] === 'cross-site') return send(res, 403, 'cross-site request refused');
    // An Origin that is not this server's own address (review S3): refused, whatever else the request carries.
    const origin = req.headers['origin'];
    if (origin !== undefined && !(typeof origin === 'string' && originAllowed(origin, port, extraOrigins()))) return send(res, 403, 'foreign origin refused');
    let url: URL;
    try {
      url = new URL(target, `http://${host}`);
    } catch {
      return send(res, 400, 'bad request target');
    }
    const method = req.method ?? 'GET';
    if (method === 'POST' && req.headers[DRAGSILK_HEADER.toLowerCase()] !== '1') return send(res, 403, `missing header ${DRAGSILK_HEADER}: 1`);
    if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') return send(res, 405, 'method not allowed');
    const path = url.pathname;
    if (w.kind === 'lan' && !lan.addresses().includes(w.peer)) lastNetworkRequestAt = new Date().toISOString();

    // 3. pairing: open to a device that is not paired yet
    if (path === '/pair' || path.startsWith('/pair/')) return handlePair(req, res, url, w);

    // 4. a device on the network needs its cookie for everything else
    if (w.kind === 'lan' && !w.device) {
      if (method === 'GET' || method === 'HEAD') {
        const gone = pairing.forgottenInfo(w.cookies);
        return sendPage(res, 401, gone ? notPairedPage('forgotten', { forgottenName: gone.name, forgottenAt: gone.at }) : notPairedPage('unpaired'));
      }
      return send(res, 401, NOT_PAIRED_JSON, PAIR_HEADERS);
    }

    if (path === '/api/this-phone' || path.startsWith('/api/this-phone/')) return handleThisPhone(req, res, url, w);
    if (path === '/api/network' || path.startsWith('/api/network/') || path.startsWith('/api/pairing/') || path === '/api/devices' || path.startsWith('/api/devices/')) {
      if (w.kind !== 'loopback') return send(res, 403, MAC_ONLY_JSON);
      return handleMac(req, res, url);
    }

    if (path === GRAPHQL_PATH) {
      // N-8: a caller that says its data home (track, sample:load) is refused by a server of another one: a port can change hands between
      // the caller's probe and its POST. The page, the phone and MCP send no such header.
      const asked = req.headers['x-dragsilk-home'];
      if (method === 'POST' && typeof asked === 'string' && asked !== homeId) {
        return send(res, 409, { data: null, errors: [{ message: `this server serves another data folder (data home id ${homeId}) than the caller's (${asked.slice(0, 16)}): nothing was done`, extensions: { code: 'OTHER_HOME' } }] }, { 'x-dragsilk-home': homeId });
      }
      if (method === 'POST') return handleGraphql(req, res, w);
      return send(res, 200, GRAPHQL_POINTER, { 'x-dragsilk-home': homeId });
    }
    // the information endpoint (W176 C): the same gates as /graphql (the Host list and pairing come before this line)
    if (path === INFO_PATH && (method === 'GET' || method === 'HEAD')) return send(res, 200, scrubOut(buildInfo({ origin: `http://${host}`, schema, networkOn, homeId, profiles: app.profiles ?? [] })), { 'cache-control': 'no-store' });
    if (path === SCHEMA_PATH_URL && (method === 'GET' || method === 'HEAD')) return send(res, 200, scrubPaths(readFileSync(SCHEMA_PATH, 'utf8'), WHO_PATHS), { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });

    if (path.startsWith('/api/')) {
      if (path === '/api/events' && method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', ...ownerCookie() });
        res.write(`event: hello\ndata: ${JSON.stringify({ at: new Date().toISOString() })}\n\n`);
        clients.set(res, w.device?.id ?? null);
        const ping = setInterval(() => res.write(': ping\n\n'), 25000);
        req.on('close', () => {
          clearInterval(ping);
          clients.delete(res);
        });
        return;
      }
      if (path === '/api/evidence' && method === 'POST') return handleUpload(req, res, url, w);
      return send(res, 404, { ok: false, error: 'unknown endpoint: the API is POST /graphql' });
    }

    if (path.startsWith('/files/') && (method === 'GET' || method === 'HEAD')) {
      let name: string | null;
      try {
        name = plainName(decodeURIComponent(path.slice('/files/'.length)));
      } catch {
        name = null;
      }
      if (!name) return send(res, 400, 'bad file name');
      const full = join(evidenceDir, name);
      let real: string;
      try {
        real = realpathSync(full);
      } catch {
        return send(res, 404, 'not found');
      }
      if (!real.startsWith(realpathSync(evidenceDir) + sep)) return send(res, 400, 'bad file name');
      // Evidence may be html or svg: sandbox it so a script in it cannot call the API from this origin. A PDF is shown by
      // the browser's own viewer, which a sandbox blocks: it gets the same policy without `sandbox` (it runs no page script
      // of ours, and `nosniff` keeps a file that is not a PDF from being shown as something else).
      const policy = "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'";
      return serveFile(req, res, real, { ...evidenceHeaders(real), 'content-security-policy': extname(real).toLowerCase() === '.pdf' ? policy : `sandbox; ${policy}` });
    }

    if (method === 'GET' || method === 'HEAD') {
      if (existsSync(join(webDist, 'index.html'))) {
        let rel: string;
        try {
          rel = decodeURIComponent(path);
        } catch {
          return send(res, 400, 'bad path');
        }
        if (rel.includes('\0')) return send(res, 400, 'bad path');
        const full = resolve(webDist, `.${rel}`);
        if (full !== webDist && !full.startsWith(webDist + sep)) return send(res, 400, 'bad path');
        if (rel !== '/' && existsSync(full) && statSync(full).isFile()) return serveFile(req, res, full, APP_HEADERS);
        return serveFile(req, res, join(webDist, 'index.html'), { ...APP_HEADERS, ...ownerCookie() });
      }
      if (path === '/' || path === '/index.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...APP_HEADERS });
        return void res.end(PAGE_MISSING);
      }
    }
    return send(res, 404, 'not found');
  }

  const makeServer = (network = false): Server => {
    const srv = createServer({ connectionsCheckingInterval: 1000 }, (req, res) => {
      handle(req, res).catch((e: unknown) => {
        if (res.headersSent) return void res.destroy();
        if (isDbDown(e)) return send(res, 503, DB_DOWN_BODY);
        if (isAuthRefused(e)) return send(res, 503, DB_AUTH_BODY);
        if (e instanceof Refusal) return send(res, e.status, { ok: false, error: e.message, errors: [{ message: e.message, extensions: { code: e.code } }] });
        // the query string is left out of the log: /pair?t=<token> carries a secret
        logFault(`${req.method} ${(req.url ?? '').split('?')[0]}`, e);
        send(res, 500, { ok: false, error: 'internal error', errors: [{ message: 'internal error', extensions: { code: 'INTERNAL' } }] });
      });
    });
    // A client that opens a connection and never finishes its request must not hold it for ever.
    srv.headersTimeout = opts.headersTimeoutMs ?? 15_000;
    srv.requestTimeout = opts.requestTimeoutMs ?? 120_000;
    if (network) {
      // the listener for other devices: few connections, and a slow one does not hold a place for long
      srv.maxConnections = LAN_MAX_CONNECTIONS; // per listener; the real cap is the shared lanConnections count below
      srv.headersTimeout = Math.min(srv.headersTimeout, opts.lanHeadersTimeoutMs ?? 5_000);
    }
    // a peer that is not this computer or a private address is dropped before it can send a byte
    srv.on('connection', (sock) => {
      const a = addressesOf(sock);
      const kind = peerKindOf(a);
      // The network listener never serves the computer's own: a connection that came in on it is a device's or nothing, whatever
      // its addresses say (on macOS 0.0.0.0 also takes a loopback alias such as 127.0.0.2; elsewhere it holds no loopback address).
      if (kind === 'refused' || (network && kind === 'loopback')) return void sock.destroy();
      if (network) {
        // one cap for every network listener together (there is one per address on every platform but macOS)
        if (lanConnections >= LAN_MAX_CONNECTIONS) return void sock.destroy();
        lanConnections++;
        sock.once('close', () => void lanConnections--);
      }
    });
    return srv;
  };
  /** in-use: another socket holds the port there. gone: the address is not this computer's any more (it changed network meanwhile). */
  const listen = (srv: Server, p: number, host: string): Promise<'ok' | 'in-use' | 'gone'> =>
    new Promise((done, fail) => {
      const onError = (e: NodeJS.ErrnoException): void => (e.code === 'EADDRINUSE' ? done('in-use') : e.code === 'EADDRNOTAVAIL' ? done('gone') : fail(e));
      srv.once('error', onError);
      srv.listen(p, host, () => {
        srv.off('error', onError);
        // an error after the start (accept failing with EMFILE when no file descriptor is left) is one line, not a crash
        srv.on('error', (e: NodeJS.ErrnoException) => process.stderr.write(`tracker: the listener on ${host}:${p} reported ${e.code ?? e.message}; it keeps listening\n`));
        done('ok');
      });
    });
  const stopListening = (srv: Server): Promise<void> =>
    new Promise((done) => {
      srv.close(() => done());
      srv.closeAllConnections();
    });
  const portTaken = (p: number): Error => new Error(`Port ${p} is already in use by another program, so the tracker cannot listen there with network access on (it keeps the same address so a paired phone still finds it). Stop that program, or start the tracker with DRAGSILK_NETWORK=0: it then takes the next free port.`);

  /** The open connections of every network listener together (the cap is LAN_MAX_CONNECTIONS for all of them). */
  let lanConnections = 0;
  const server = makeServer();
  // ---- the network listener ----
  // macOS lets 0.0.0.0 and 127.0.0.1 share a port, Linux does not (EADDRINUSE): there the network listener is one listener per private
  // IPv4 address, and the list is re-read every few seconds while the network is on. Either way the computer's own listener stays
  // alone on 127.0.0.1 and the port is the same (a paired phone remembers the address).
  const bindMode = opts.networkBind ?? (process.platform === 'darwin' ? 'wildcard' : 'each-address');
  // a virtual bridge or tunnel is listened on only when the owner named its network in home_networks (network.ts isVirtualInterface)
  const bindHosts = async (): Promise<string[]> => (bindMode === 'wildcard' ? ['0.0.0.0'] : opts.bindAddresses ? await opts.bindAddresses() : privateIpv4Addresses(undefined, (a) => lan.isHome(a)));
  const NETWORK_REFRESH_MS = opts.networkRefreshMs ?? 3000;
  /** host -> its listener; empty while the network is off. */
  const lanServers = new Map<string, Server>();
  const reportedInUse = new Set<string>();
  let netTimer: NodeJS.Timeout | null = null;
  // one change of the listeners at a time: the switch, the timer and the self-check never bind or close side by side
  let netQueue: Promise<unknown> = Promise.resolve();
  const serially = <T>(f: () => Promise<T>): Promise<T> => {
    const p = netQueue.then(f);
    netQueue = p.catch(() => undefined);
    return p;
  };
  /**
   * Listen where the network listener should listen now (nowhere when `on` is false) and stop where it should not.
   * strict (turning it on): a port another program holds on one of the addresses is a Refusal, as before. Otherwise one line on
   * stderr per address, and it is tried again at the next refresh. An address that left meanwhile (EADDRNOTAVAIL) is skipped.
   */
  async function syncNetwork(on: boolean, strict: boolean): Promise<void> {
    const want = new Set(on ? await bindHosts() : []);
    for (const [host, s] of [...lanServers]) {
      if (want.has(host)) continue;
      lanServers.delete(host);
      await stopListening(s);
    }
    for (const host of want) {
      if (lanServers.has(host)) continue;
      const s = makeServer(true);
      let r: 'ok' | 'in-use' | 'gone';
      try {
        r = await listen(s, port, host);
      } catch (e) {
        if (strict) throw e;
        logFault(`listening on ${host}:${port}`, e);
        continue;
      }
      if (r === 'ok') {
        lanServers.set(host, s);
        reportedInUse.delete(host);
      } else if (r === 'in-use') {
        if (strict) throw new Refusal(portTaken(port).message, 409, 'REFUSED');
        if (!reportedInUse.has(host)) process.stderr.write(`tracker: port ${port} on ${host} is held by another program: the tracker does not answer the network on that address until it is free\n`);
        reportedInUse.add(host);
      }
    }
  }
  async function refreshNetwork(): Promise<void> {
    if (bindMode !== 'each-address') return;
    await serially(() => {
      lan.invalidate(); // the Host allow-list and the self-check read the same addresses as the listeners from here on
      return syncNetwork(networkOn, false);
    });
  }
  /** refreshNetwork, with a failure told as one line on stderr and returned (null: it worked). */
  async function tryRefresh(): Promise<string | null> {
    try {
      await refreshNetwork();
      return null;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      process.stderr.write(`tracker: could not re-read this computer's addresses for the network listener (${why}); trying again in ${NETWORK_REFRESH_MS / 1000} s\n`);
      return `could not re-read this computer's addresses: ${why}`;
    }
  }
  /** Listen for the network as well (IPv4). Requests are still refused unless the peer and the address dialled are private and on a home network (see network.ts). */
  // The switch's state changes inside the queue too: an "on" and an "off" (or close()) that overlap end in the order they were asked,
  // and no refresh timer outlives an "off".
  async function openNetwork(): Promise<void> {
    opts.networkQueued?.('on');
    await serially(async () => {
      if (networkOn) return; // on already (two "on" in a row)
      try {
        await syncNetwork(true, true);
      } catch (e) {
        await syncNetwork(false, false);
        throw e;
      }
      networkOn = true;
      if (bindMode === 'each-address' && !netTimer) {
        // a throw (os.networkInterfaces() can fail in a sandbox) is one line, and the next tick tries again
        netTimer = setInterval(() => void tryRefresh(), NETWORK_REFRESH_MS);
        netTimer.unref();
      }
    });
  }
  /** Only the network listeners are closed: the computer's own connections (and the request that asked) stay. */
  async function closeNetwork(): Promise<void> {
    opts.networkQueued?.('off');
    await serially(async () => {
      networkOn = false;
      if (netTimer) clearInterval(netTimer);
      netTimer = null;
      await syncNetwork(false, false);
    });
  }
  /** Write keys into the settings file; false = it could not be saved (the setting still works until the next start). */
  function saveSettings(patch: Record<string, unknown>): boolean {
    if (!opts.configPath) return false;
    try {
      const raw = JSON.parse(readFileSync(opts.configPath, 'utf8')) as Record<string, unknown>;
      Object.assign(raw, patch);
      const tmp = `${opts.configPath}.${randomBytes(4).toString('hex')}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(raw, null, 2)}\n`);
      renameSync(tmp, opts.configPath);
      return true;
    } catch {
      return false;
    }
  }
  /** First time with network access on and no home network named: the networks this computer is on now become home. */
  function adoptHome(): boolean {
    if (homeNets.length > 0) return false;
    const now = lan.currentSubnets();
    if (now.length === 0) return false;
    homeNets = now;
    lan.setHome(homeNets);
    adopted.push(...now);
    return true;
  }

  const first = opts.port ?? opts.config.port;
  // 4600 to 4610 is the range `dragsilk` searches without DRAGSILK_URL; another port (1024 to 65535) is the only one tried and `dragsilk` needs DRAGSILK_URL.
  const inRange = first >= PORT_MIN && first <= PORT_MAX;
  if (!inRange && (first < 1024 || first > 65535)) throw new Error(`the port must be between ${PORT_MIN} and ${PORT_MAX} (or from 1024 to 65535 when you name it), not ${first}`);
  await lan.ready(); // the computer's name, read in the background once (requests never wait for it)
  const wantNetwork = opts.network === true;
  if (wantNetwork && adoptHome()) saveSettings({ home_networks: homeNets });
  try {
    // With the network on the port is fixed (the owner's phone remembers the address): no hunting.
    for (let p = first; p <= (wantNetwork || !inRange ? first : PORT_MAX); p++) {
      if ((await listen(server, p, '127.0.0.1')) === 'ok') {
        port = (server.address() as AddressInfo).port;
        break;
      }
    }
    if (!port) throw wantNetwork ? portTaken(first) : new Error(await portBusyMessage(first, inRange ? PORT_MAX : first, homeId));
    if (wantNetwork) {
      try {
        await openNetwork();
      } catch (e) {
        throw e instanceof Refusal ? new Error(e.message) : e;
      }
    }
  } catch (e) {
    if (server.listening) await stopListening(server);
    await driver.close().catch(() => undefined);
    throw e;
  }
  const j = startJobs({ app, schema, driver, config: opts.config, homeDir, dataDir, noGit: opts.noGit ?? false, switches: opts.jobs ?? {} });
  jobs = j;
  // R3-1: the mark is proven even when nothing asks (the read goes through src/db/access.ts, which proves it first)
  const watch = opts.owner ? setInterval(() => void withReadRaw(driver, (q) => q('RETURN 1')).catch(() => undefined), (opts.owner.watchSeconds ?? 5) * 1000) : null;
  watch?.unref();

  return {
    jobs: j,
    url: `http://127.0.0.1:${port}`,
    port,
    server,
    app,
    pairing,
    lan,
    networkOn: () => networkOn,
    homeNetworks: () => homeNets.slice(),
    adopted,
    lanServers: () => [...lanServers.values()],
    refreshNetwork,
    close: async () => {
      if (watch) clearInterval(watch);
      await j.stop();
      if (timer) clearTimeout(timer);
      for (const c of clients.keys()) c.end();
      await closeNetwork();
      lan.stop();
      await new Promise<void>((done) => {
        server.close(() => void driver.close().then(() => done(), () => done()));
        server.closeAllConnections();
      });
    },
  };
}

if (import.meta.main) {
  // nothing a call, a comment or a path holds reaches the owner's terminal with an escape sequence in it (as `dragsilk` does)
  guardOutput(process.stdout);
  guardOutput(process.stderr);
  try {
    const env = parseEnv(process.env);
    for (const line of ensureHome(env)) process.stdout.write(`tracker: ${line}\n`);
    // the settings, then the profiles, compiled into one config (PROFILE.md 2); a bad profile stops the start here with one line
    const inst = loadInstallation(env);
    const config = inst.config;
    assertNotWatched(env, config, inst.profilesDir);
    for (const p of inst.profiles) process.stdout.write(`tracker: ${profileLine(p)}\n`);
    for (const w of inst.warnings) process.stdout.write(`tracker: ${w}\n`);
    // one server per data home (F-12, N-11): the lock is taken (exclusive create) before any job can start; a second server stops here
    const lock = lockHome(env.homeDir);
    process.on('exit', () => lock.release());
    if (!env.noGit) {
      const made = await ensureHomeRepository(env.homeDir);
      if (made) process.stdout.write(`tracker: ${made}\n`);
    }
    const auth = readAuthFile(env.authFile);
    // H3: the real entry never serves a database that is not marked "round 5 complete" (a half migrated or unmigrated volume)
    const probe = makeDriver(env.neo4jUri, auth);
    try {
      // R3-1: fail closed: a database that does not answer within the wait is never served (no job, write, replay, export or backup)
      await waitForDatabase(probe, { uri: env.neo4jUri, seconds: config.db_start_wait_seconds ?? 30, authFile: env.authFile });
      const why = await (await loadPrivate())?.migrationProblem(probe).catch(() => null); // the database answered above (waitForDatabase)
      if (why) throw new Error(why);
      // N-2: never start on an empty database while this data home's export holds records (a moved home that was not adopted, another checkout's database)
      // N-3: one database serves one data home: refuse a database that db:adopt marked for another one
      // R3-2: and a database with no mark is not proven either (db:up marks the database it sets up, db:adopt the one it adopts)
      const theirs = ownMarkProblem(await readHomeMarker(probe), env.homeDir, `the database at ${env.neo4jUri}`);
      if (theirs) throw new Error(theirs);
      const inDb = await databaseRecords(probe);
      const { containerAtUri } = await import('../db/home-marker.ts');
      const container = containerAtUri(env.neo4jUri, env.homeDir);
      const empty = emptyDatabaseProblem(await exportRecords(join(env.homeDir, 'export', 'graph.jsonl')), inDb, env.homeDir, env.neo4jUri, { marked: true, ...(container ? { container } : {}) });
      if (empty) throw new Error(empty);
    } finally {
      await probe.close();
    }
    // Off unless the settings (`network_access: true`) or DRAGSILK_NETWORK=1 turn it on: a new installation listens on 127.0.0.1 only.
    const network = networkWanted(env.network, config);
    // R3-1: a database that later comes back as another data home's (or with no mark) stops the server here, with one line
    let stopping = false;
    const onForeign = (why: string): void => {
      if (stopping) return;
      stopping = true;
      process.stderr.write(`tracker: ${why} The server stopped.\n`);
      process.exit(1);
    };
    const r = await startServer({
      owner: { home: env.homeDir, onForeign, watchSeconds: config.db_watch_seconds ?? 5 },
      neo4j: { uri: env.neo4jUri, user: auth.user, password: auth.password },
      dataDir: env.dataDir,
      config,
      profiles: inst.profiles,
      ...(env.port !== null ? { port: env.port } : {}),
      homeDir: env.homeDir,
      noGit: env.noGit,
      jobs: { outbox: true, sync: true, export: true, backup: true },
      network,
      networkLocked: env.network !== null,
      configPath: env.configPath,
      devicesFile: env.devicesFile,
    });
    lock.setPort(r.port);
    process.stdout.write(`tracker: ${r.url}  (database ${env.neo4jUri}, evidence files in ${env.dataDir}/evidence/files)\n`);
    const addresses = r.networkOn() ? r.lan.displayAddresses(r.port) : [];
    const other = r.networkOn() && addresses.length === 0 ? r.lan.currentSubnets() : [];
    process.stdout.write(networkStartupText({ on: r.networkOn(), addresses, locked: env.network !== null, adopted: r.adopted, otherNetworks: other, virtualHomes: r.lan.virtualHomes() }));
    // one line when it is asked to stop (Ctrl+C, a stop signal): the person sees that it ended and that the data is kept
    const stop = (): void =>
      void r.close().then(() => {
        process.stdout.write('tracker: stopped (your records are kept in the database; "pnpm start" starts it again)\n');
        process.exit(0);
      });
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  } catch (e) {
    // a bad DRAGSILK_* variable is one plain line, not a stack
    const issues = (e as { issues?: { path: PropertyKey[]; message: string }[] }).issues;
    const text = issues?.length ? issues.map((i) => `${i.path.map(String).join('.')}: ${i.message}`).join('; ') : e instanceof Error ? e.message : String(e);
    process.stderr.write(`tracker: ${text}\n`);
    process.exit(1);
  }
}
