// How `dragsilk` talks to the tracker server: POST /graphql with the header X-Dragsilk: 1, a wait of 5 seconds at most.
import { PORT_MAX, PORT_MIN } from '../config.ts';
import { classify, mutationDocument, type CallOutcome } from './ops.ts';

/** How long `dragsilk` waits for the server before it saves a write to the outbox. DRAGSILK_WAIT_MS (1000 to 600000) changes it: a busy computer, or the sample loader after a fresh start. */
export const WAIT_MS = ((): number => {
  const n = Number(process.env['DRAGSILK_WAIT_MS']);
  return Number.isInteger(n) && n >= 1000 && n <= 600_000 ? n : 5000;
})();
/** Commands that read all bug files or copy a lot (sync, migrate) may take longer; they say so. */
export const LONG_WAIT_MS = 180_000;

export interface Posted {
  status: number;
  body: unknown;
}

/** Thrown when nobody answers; carries the plain reason. */
export class NotReachable extends Error {
  constructor(why: string) {
    super(why);
    this.name = 'NotReachable';
  }
}

function why(e: unknown): string {
  const err = e as { name?: string; cause?: { code?: string; message?: string }; message?: string };
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return 'no answer within the time allowed';
  const code = err?.cause?.code;
  if (code === 'ECONNREFUSED') return 'nothing is listening (connection refused)';
  if (code) return `connection failed (${code})`;
  return `connection failed (${err?.message ?? 'unknown'})`;
}

export async function post(base: string, query: string, variables: Record<string, unknown>, waitMs = WAIT_MS, stop?: AbortSignal, homeId?: string): Promise<Posted> {
  let res: Response;
  try {
    res = await fetch(`${base}/graphql`, {
      method: 'POST',
      // homeId (N-8): the caller's data home; a server of another one refuses the call (OTHER_HOME)
      headers: { 'content-type': 'application/json', 'x-dragsilk': '1', ...(homeId ? { 'x-dragsilk-home': homeId } : {}) },
      body: JSON.stringify({ query, variables }),
      signal: stop ? AbortSignal.any([AbortSignal.timeout(waitMs), stop]) : AbortSignal.timeout(waitMs),
      redirect: 'error', // the tracker never redirects; an answer that does is not the tracker
    });
  } catch (e) {
    throw new NotReachable(why(e));
  }
  let text: string;
  try {
    text = await res.text();
  } catch (e) {
    throw new NotReachable(why(e));
  }
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* not JSON: a fault, classified by status */
  }
  return { status: res.status, body };
}

/** Send one mutation; never throws for an answer, only classifies it. */
export async function sendMutation(base: string, name: string, variables: Record<string, unknown>, caller: { by: string; clientKey?: string; session?: string }, waitMs = WAIT_MS, homeId?: string): Promise<CallOutcome> {
  let doc: string;
  try {
    doc = mutationDocument(name, variables);
  } catch (e) {
    // a call that cannot even be written (an unknown mutation or argument, from an old or damaged outbox line): refused, never a crash
    return { kind: 'refused', code: 'BAD_LINE', message: e instanceof Error ? e.message : String(e) };
  }
  try {
    const r = await post(base, doc, { ...variables, caller }, waitMs, undefined, homeId);
    return classify(r.status, r.body, name);
  } catch (e) {
    if (e instanceof NotReachable) return { kind: 'unreachable', why: e.message };
    throw e;
  }
}

/** Run a read document. Throws NotReachable, or Error with the tracker's words for a refusal or a fault. */
export async function runQuery<T>(base: string, query: string, variables: Record<string, unknown> = {}, waitMs = WAIT_MS, stop?: AbortSignal): Promise<T> {
  const r = await post(base, query, variables, waitMs, stop);
  const o = typeof r.body === 'object' && r.body !== null ? (r.body as { data?: T; errors?: { message?: string; extensions?: { code?: string } }[] }) : null;
  const first = o?.errors?.[0];
  const code = first?.extensions?.code;
  if (r.status === 503 || code === 'DB_DOWN' || code === 'DB_AUTH') throw new NotReachable(first?.message ?? "the tracker's database is not reachable");
  if (first) throw new Error(first.message ?? 'the tracker refused the request');
  if (r.status !== 200 || !o?.data) throw new Error(`the tracker answered ${r.status}`);
  return o.data;
}

/** What `findServer` found: the server of this data home (or null), the ports where another data home's server answered, and why there is none. */
export interface FoundServer {
  base: string | null;
  /** Ports where a tracker answered that is not this data home's (another checkout, another data folder, or an old server that does not say). */
  foreign: number[];
  /** Why `base` is null, in plain words; null when a server was found. */
  reason: string | null;
  /** One line for stderr when DRAGSILK_URL names a server of another data home, or one that does not say whose it is: reads use it, writes are refused (N-6). */
  warning: string | null;
  /** True when something answered at `base` just now. With a DRAGSILK_URL `base` is the address even when nothing answers (a write waits in the outbox); a command that needs the tracker checks this. */
  answered: boolean;
}

const portOf = (base: string): number => Number(/:(\d+)$/.exec(base)?.[1] ?? 0);

/** GET /graphql at `base`: null when it is not the tracker, else the data home id it says (`''` when an old server says none). */
async function probe(base: string, probeMs: number): Promise<string | null> {
  try {
    const res = await fetch(`${base}/graphql`, { signal: AbortSignal.timeout(probeMs), redirect: 'error' });
    if (res.status === 200 && (await res.text()).includes("The tracker's GraphQL API")) return res.headers.get('x-dragsilk-home') ?? '';
  } catch {
    /* nothing there */
  }
  return null;
}

/**
 * The tracker server of THIS data home (F-1): DRAGSILK_URL, else the lowest of 4600..4610 whose GET /graphql says this data home's id
 * (`homeIdOf`). A server of another data home, or one that does not say whose it is, is skipped and never written to: two data homes on one
 * machine both start at 4600, and the first that answers is often the other one. The ports are asked all at once, so the wait is one `probeMs`.
 * `bases` replaces the scan (tests). DRAGSILK_URL wins; it is checked once, briefly, only to warn when it serves another data home.
 */
export async function findServer(url: string | null, o: { homeId: string; firstPort?: number; probeMs?: number; bases?: string[] }): Promise<FoundServer> {
  const probeMs = o.probeMs ?? 1500;
  if (url) {
    const id = await probe(url, Math.min(probeMs, 1000));
    // null: nothing answers (the server is down: a write waits in this home's outbox, and is sent only to this home's own server)
    const warning = id === null || id === o.homeId ? null : id === '' ? `DRAGSILK_URL ${url} is a tracker that does not say which data folder it serves` : `DRAGSILK_URL ${url} serves another data folder than this one (DRAGSILK_HOME)`;
    return { base: url, foreign: [], reason: null, warning, answered: id !== null };
  }
  const bases = o.bases ?? [];
  if (!o.bases) for (let p = o.firstPort ?? PORT_MIN; p <= PORT_MAX; p++) bases.push(`http://127.0.0.1:${p}`);
  const ids = await Promise.all(bases.map((b) => probe(b, probeMs)));
  const at = ids.findIndex((id) => id === o.homeId);
  const foreign = bases.filter((_, i) => ids[i] !== null && ids[i] !== o.homeId).map(portOf);
  if (at >= 0) return { base: bases[at]!, foreign, reason: null, warning: null, answered: true };
  const reason = foreign.length > 0
    ? `a tracker is running on port${foreign.length > 1 ? 's' : ''} ${foreign.join(', ')}, but for another data folder, not this one; nothing was sent to it. Start this data folder's own server: pnpm start with the same DRAGSILK_HOME`
    : `nothing is listening on port ${o.firstPort ?? PORT_MIN} to ${PORT_MAX}`;
  return { base: null, foreign, reason, warning: null, answered: false };
}
