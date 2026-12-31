// The part of the typed client that talks to the tracker (I-134). Hand written; the functions an agent calls are
// generated into tracker.gen.ts and bound here by name. Only web-standard APIs (fetch, AbortSignal, crypto.randomUUID
// when present): no node: imports (only `graphql`, plain JavaScript, to parse the document of query()), no process, no files, so the same code can later run in the sandbox of I-135 and
// behind the MCP server of I-116. The mutation document and the sorting of answers are track's own (src/cli/ops.ts).
import { Kind, OperationTypeNode, parse } from 'graphql';
import { classify, mutationDocument, type DoneOut } from '../cli/ops.ts';
import { AGENT_MUTATIONS, AGENT_READS, DENIED_ARGS, type ReadEntry } from './agent-ops.ts';
import { agentNameProblem } from '../lib/names.ts';
import { DEFAULT_FEED_MAX, DEFAULT_LIST_DEFAULT, DEFAULT_LIST_MAX, pageOffset, pageSize, SHAPES, toPage } from './shapes.ts';

export interface ClientOptions {
  /** Your agent name: recorded on every write (caller.by). The names "owner" and "owner, by comment" are refused. */
  by: string;
  /** The tracker server. Default http://127.0.0.1:4600. */
  url?: string;
  /** Groups this program's writes: each write's clientKey is `<run>/<n>`. Default: a random id (needs crypto.randomUUID). */
  run?: string;
  /** How long one call may wait, in milliseconds. Default 5000. */
  waitMs?: number;
  /** A fetch to use instead of the global one (a test, or a sandbox that binds its own). */
  fetch?: typeof fetch;
  /** The rows of a list read when it names no `limit` (the setting mcp_list_default). Default 30. */
  listDefault?: number;
  /** The most rows of a list read, whatever `limit` says (the setting mcp_list_max). Default 100. */
  listMax?: number;
  /** The project the lists of work, items and releases default to (the hint `dragsilk list` would use); an argument `project` overrides it, `all` means every project. */
  project?: string;
  /** The most rows of one `feed` page (the setting mcp_feed_max). Default 20. */
  feedMax?: number;
  /**
   * Asked before every write is sent: a reason (text) means earlier calls are still waiting somewhere and this one must not go
   * first, so it is not sent and fails as unreachable with the reason (the MCP server puts it behind them). null: send it.
   */
  beforeWrite?: () => Promise<string | null>;
}

/** The tracker understood the call and said no (BAD_INPUT, NOT_FOUND, REFUSED, TOO_LARGE, BAD_REQUEST): nothing was recorded. */
export class TrackerRefused extends Error {
  readonly code: string;
  /** Writes of this client applied before this one (each write is its own transaction and stays applied). */
  readonly applied: number;
  constructor(code: string, message: string, applied: number) {
    super(message);
    this.name = 'TrackerRefused';
    this.code = code;
    this.applied = applied;
  }
}

/** The write that did not reach the tracker: what a host that keeps calls for later needs to send it again (I-154). */
export interface UnsentCall {
  mutation: string;
  variables: Record<string, unknown>;
  /** The clientKey it was sent with (or would have been): the same one when it is sent again, so it is applied once. */
  clientKey: string;
  /** The agent name of the call. */
  by: string;
  /** True: it was not sent because earlier calls are still waiting (`beforeWrite`), not because nobody answered. */
  held?: boolean;
}

/**
 * Nobody answered, or the tracker's database is down. This client keeps nothing for later; for a write, `call` says what it was,
 * so the MCP server can put it in the outbox of the data home as the command line does.
 */
export class TrackerUnreachable extends Error {
  readonly applied: number;
  call?: UnsentCall;
  /** True: the call was sent and its time ran out (the tracker was slow), so it MAY have been applied; false: nothing answered at all. */
  readonly timedOut: boolean;
  constructor(message: string, applied: number, call?: UnsentCall, timedOut = false) {
    super(message);
    this.name = 'TrackerUnreachable';
    this.applied = applied;
    this.timedOut = timedOut;
    if (call !== undefined) this.call = call;
  }
}

/** Something answered that was not a plain yes or no: the call may or may not have been applied. */
export class TrackerFault extends Error {
  readonly applied: number;
  constructor(message: string, applied: number) {
    super(message);
    this.name = 'TrackerFault';
    this.applied = applied;
  }
}

/** The most clients `as(name)` keeps (one per agent name): the entry's own and the newest ones. */
export const CLIENT_CACHE_MAX = 32;
const REFUSALS = new Set(['BAD_INPUT', 'NOT_FOUND', 'REFUSED', 'TOO_LARGE', 'BAD_REQUEST']);
/**
 * Why `name` is not an agent name, or null: the rule of `--agent` and of the server, from one function (src/lib/names.ts):
 * 1 to 120 printable ASCII characters (U+0020 to U+007E), no space at the start or the end, and not "owner...". `as(name)`
 * and the MCP tools use it, so a refusal comes before anything is sent; the server applies the same rule to every caller.
 */
export { agentNameProblem };

/**
 * Why `document` may not be sent by `query()`, or null: it must parse, and every operation in it must be a query (a mutation or a
 * subscription is refused, whatever precedes it in the text). Fragments may come before or after the query.
 */
export function queryOnlyProblem(document: unknown): string | null {
  if (typeof document !== 'string') return 'query() takes the text of a GraphQL document';
  let ast;
  try {
    ast = parse(document, { noLocation: true });
  } catch (e) {
    return `query() sends only a document that parses (${e instanceof Error ? e.message.split('\n')[0] : 'a syntax error'}). Nothing was sent.`;
  }
  const ops = ast.definitions.filter((d) => d.kind === Kind.OPERATION_DEFINITION);
  if (ops.length === 0) return 'query() needs a query operation in the document. Nothing was sent.';
  if (ops.some((d) => d.kind === Kind.OPERATION_DEFINITION && d.operation !== OperationTypeNode.QUERY)) return 'query() is for reads; a write is one of the named functions';
  return null;
}

/** The root field of a one-field document: the first name after the first `{`. */
export const rootField = (document: string): string => /\{\s*([A-Za-z_]\w*)/.exec(document)?.[1] ?? '';

const defined = (o: Record<string, unknown> | undefined): Record<string, unknown> => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined));

function newRun(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (typeof c?.randomUUID !== 'function') throw new Error('this runtime has no crypto.randomUUID: pass tracker({ run: "<a unique id>" })');
  return `run-${c.randomUUID().slice(0, 8)}`;
}

/** A function per name of the agent table. The generated tracker() gives it its type. */
export function bind(o: ClientOptions): Record<string, unknown> {
  if (typeof o.by !== 'string' || o.by.trim() === '') throw new Error('tracker({ by }): say who is calling (your agent name)');
  const entryProblem = agentNameProblem(o.by);
  if (entryProblem !== null) throw new Error(`tracker({ by }): ${entryProblem}`);
  const entryBy = o.by;
  const base = (o.url ?? 'http://127.0.0.1:4600').replace(/\/+$/, '');
  const run = o.run ?? newRun();
  const waitMs = o.waitMs ?? 5000;
  const doFetch = o.fetch ?? globalThis.fetch;
  let n = 0;
  let applied = 0;

  async function post(query: string, variables: Record<string, unknown>, wait = waitMs): Promise<{ status: number; body: unknown }> {
    let res: Response;
    let text: string;
    try {
      res = await doFetch(`${base}/graphql`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-dragsilk': '1' },
        body: JSON.stringify({ query, variables }),
        redirect: 'error', // the tracker never redirects; an answer that does is not the tracker
        ...(typeof globalThis.AbortSignal?.timeout === 'function' ? { signal: globalThis.AbortSignal.timeout(wait) } : {}),
      });
      text = await res.text();
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
      throw new TrackerUnreachable(`the tracker at ${base} did not answer${timedOut ? ` within ${wait} ms` : ''} (${e instanceof Error ? e.message : String(e)})`, applied, undefined, timedOut);
    }
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON: sorted by status below */
    }
    return { status: res.status, body };
  }

  async function write(by: string, name: string, args: Record<string, unknown> | undefined): Promise<DoneOut> {
    const variables = defined(args);
    for (const [k, why] of Object.entries(DENIED_ARGS[name] ?? {})) {
      if (Object.hasOwn(variables, k)) throw new TrackerRefused('REFUSED', `${name}: the argument ${k} is not offered to agents (${why})`, applied);
    }
    // one acknowledgement is at most one page of the feed (the server refuses a longer list as well): the numbers are sequential and can be guessed
    const feedCap = o.feedMax ?? DEFAULT_FEED_MAX;
    if (name === 'acknowledge' && Array.isArray(variables['ownerNs']) && variables['ownerNs'].length > feedCap) {
      throw new TrackerRefused('REFUSED', `acknowledge: at most ${feedCap} changes in one call (the setting mcp_feed_max): the numbers you read in one page of feed. Read the next page, then acknowledge those.`, applied);
    }
    const doc = mutationDocument(name, variables); // throws for an argument the mutation does not have
    n += 1;
    const unsent: UnsentCall = { mutation: name, variables, clientKey: `${run}/${n}`, by };
    const hold = o.beforeWrite ? await o.beforeWrite() : null;
    if (hold !== null) throw new TrackerUnreachable(hold, applied, { ...unsent, held: true });
    let r: { status: number; body: unknown };
    try {
      r = await post(doc, { ...variables, caller: { by, clientKey: unsent.clientKey } });
    } catch (e) {
      if (e instanceof TrackerUnreachable) e.call = unsent;
      throw e;
    }
    const out = classify(r.status, r.body, name);
    if (out.kind === 'ok') {
      applied += 1;
      return out.done;
    }
    if (out.kind === 'refused') throw new TrackerRefused(out.code, out.message, applied);
    if (out.kind === 'unreachable') throw new TrackerUnreachable(out.why, applied, unsent);
    throw new TrackerFault(out.message, applied);
  }

  async function read(document: string, args: Record<string, unknown> | undefined, root: string | null, wait = waitMs): Promise<unknown> {
    const r = await post(document, defined(args), wait);
    const o = typeof r.body === 'object' && r.body !== null ? (r.body as { data?: Record<string, unknown> | null; errors?: { message?: unknown; extensions?: { code?: unknown } }[] }) : null;
    const first = Array.isArray(o?.errors) ? o.errors[0] : undefined;
    const code = typeof first?.extensions?.code === 'string' ? first.extensions.code : '';
    const message = typeof first?.message === 'string' ? first.message : `the tracker answered ${r.status}`;
    if (r.status === 503 || code === 'DB_DOWN' || code === 'DB_AUTH') throw new TrackerUnreachable(message, applied);
    if (first && REFUSALS.has(code)) throw new TrackerRefused(code, message, applied);
    if (first && r.status === 400) throw new TrackerRefused('BAD_REQUEST', message, applied);
    if (first || r.status !== 200 || !o?.data) throw new TrackerFault(message, applied);
    return root === null ? o.data : o.data[root];
  }

  // the reads do not depend on who calls: made once, shared by every client of this program
  const reads: Record<string, unknown> = {
    query: (document: string, variables?: Record<string, unknown>) => {
      // the document is parsed, never matched by text: a leading comma, a carriage return after a comment or a fragment before the
      // operation each hid a mutation from a text check. Only a document of queries is sent.
      const why = queryOnlyProblem(document);
      if (why !== null) return Promise.reject(new TrackerRefused('BAD_INPUT', why, applied));
      return read(document, variables, null);
    },
  };
  const limits = { listDefault: o.listDefault ?? DEFAULT_LIST_DEFAULT, listMax: o.listMax ?? DEFAULT_LIST_MAX };
  const feedLimits = { listDefault: o.feedMax ?? DEFAULT_FEED_MAX, listMax: o.feedMax ?? DEFAULT_FEED_MAX };
  for (const [name, entry] of Object.entries(AGENT_READS) as [string, ReadEntry][]) {
    const { list } = entry;
    const root = list?.whole === true ? null : rootField(entry.document);
    if (!list) {
      reads[name] = (args?: Record<string, unknown>) => read(entry.document, args, root, entry.waitMs);
      continue;
    }
    // a list read: only the variables its document declares go to the server; the filters and the limit are applied here
    const declared = new Set([...entry.document.matchAll(/\$(\w+)\s*:/g)].map((m) => m[1]!));
    reads[name] = async (args?: Record<string, unknown>) => {
      const a0 = defined(args);
      const a = o.project !== undefined && a0['project'] === undefined && list.args['project'] !== undefined ? { ...a0, project: o.project } : a0;
      const size = list.one !== undefined ? 1 : pageSize(a['limit'], list.feed === true ? feedLimits : limits); // before anything is sent: a bad limit costs no read
      const offset = list.one !== undefined ? 0 : pageOffset(a['offset']);
      const shape = SHAPES[list.shape];
      if (!shape) throw new Error(`the read ${name} names the shape "${list.shape}", which does not exist`);
      const data = await read(entry.document, Object.fromEntries(Object.entries(a).filter(([k]) => declared.has(k))), root, entry.waitMs);
      const rows = shape(data, a);
      if (list.one === undefined) return toPage(rows, size, offset);
      if (rows.length === 0) throw new TrackerRefused('NOT_FOUND', `no ${list.one} ${String(a['id'] ?? '')}`.trim(), applied);
      return rows[0];
    };
  }
  // one client per agent name, all of them one program: the run, the numbering of the writes and the count of the applied writes are shared
  // at most CLIENT_CACHE_MAX of them: a program or an agent that cycles through names must not grow this process for ever (the oldest is
  // dropped, and made again when its name comes back: nothing is kept in it that the shared counters do not hold)
  const clients = new Map<string, Record<string, unknown>>();
  function clientFor(by: string): Record<string, unknown> {
    const have = clients.get(by);
    if (have) return have;
    const api: Record<string, unknown> = {
      get run() {
        return run;
      },
      get applied() {
        return applied;
      },
      ...reads,
      as: (name: string) => {
        const why = agentNameProblem(name);
        if (why !== null) throw new Error(why);
        return clientFor(name);
      },
    };
    for (const name of Object.keys(AGENT_MUTATIONS)) api[name] = (args?: Record<string, unknown>) => write(by, name, args);
    clients.set(by, api);
    if (clients.size > CLIENT_CACHE_MAX) {
      for (const name of clients.keys()) {
        if (name === entryBy || name === by) continue;
        clients.delete(name);
        break;
      }
    }
    return api;
  }
  return clientFor(entryBy);
}
