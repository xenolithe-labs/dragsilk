// `dragsilk wait`: hold the server's event stream and end when `check` finds something to read.
//
// No lost wake-up: the order is subscribe, then check, then check again after every "changed" event.
//   - The server writes `event: hello` and puts this stream in its list of clients in the same tick (server.ts, GET /api/events), so
//     once `hello` has arrived every later commit is announced to us. The first check runs after `hello`: a commit before it is seen by the check, a commit
//     after it is announced.
//   - A "changed" event that arrives while a check is running sets a flag; the check runs again when it ends (one check at a
//     time, never lost, never piled up).
//   - After a dropped connection the same order runs again (new stream, `hello`, check), so what committed while we were away
//     (also a commit the server never announced because it stopped) is found by the check.
// The check reads the whole state, so the stream only has to say "something committed". Nothing here asks the server on a timer.
import { NotReachable } from './client.ts';

export interface WaitSettings {
  /** null = wait for ever. */
  timeoutMs: number | null;
  /** Consecutive failed attempts (no stream, no answer, a stream that dropped) before it gives up. */
  maxFailures: number;
  /** The pause before attempt number `failure + 1`, `failure` counting from 1. */
  backoffMs: (failure: number) => number;
  /** No byte from the server (its keep-alive ping is every 25 s) for this long: the connection is taken as dead. */
  idleMs: number;
  /** A connection that stayed up this long after `hello` counts as good: the failure count starts again. */
  stableMs: number;
}

export const MAX_FAILURES = 8;
export const WAIT_DEFAULTS: Omit<WaitSettings, 'timeoutMs'> = {
  maxFailures: MAX_FAILURES,
  backoffMs: (n) => Math.min(500 * 2 ** (n - 1), 10_000),
  idleMs: 75_000,
  stableMs: 10_000,
};

export interface WaitDeps {
  /** The server's address now (asked again for every attempt: a restarted server may sit on another port), or null. */
  locate: () => Promise<string | null>;
  /** The text to print when there is something to read, else null. Throws NotReachable when the tracker does not answer. */
  check: (base: string, stop: AbortSignal) => Promise<string | null>;
}

export type WaitOutcome =
  | { kind: 'found'; text: string }
  | { kind: 'timeout' }
  | { kind: 'unreachable'; why: string; attempts: number }
  | { kind: 'stopped'; signal: string };

const sleep = (ms: number, stop: AbortSignal): Promise<void> =>
  new Promise((done) => {
    if (stop.aborted) return done();
    const t = setTimeout(done, ms);
    stop.addEventListener('abort', () => (clearTimeout(t), done()), { once: true });
  });

/** The events of a server-sent stream: `event:` names only (comments such as the ping are dropped). */
export function* sseEvents(buffer: { text: string }): Generator<string> {
  for (;;) {
    const at = buffer.text.indexOf('\n\n');
    if (at < 0) return;
    const block = buffer.text.slice(0, at);
    buffer.text = buffer.text.slice(at + 2);
    for (const line of block.split('\n')) if (line.startsWith('event:')) yield line.slice(6).trim();
  }
}

export async function runWait(cfg: WaitSettings, deps: WaitDeps, external: AbortSignal): Promise<WaitOutcome> {
  const life = new AbortController();
  const st: { outcome: WaitOutcome | null } = { outcome: null };
  const finish = (o: WaitOutcome): void => {
    if (st.outcome) return;
    st.outcome = o;
    life.abort();
  };
  const timer = cfg.timeoutMs === null ? null : setTimeout(() => finish({ kind: 'timeout' }), cfg.timeoutMs);
  const onStop = (): void => finish({ kind: 'stopped', signal: typeof external.reason === 'string' ? external.reason : 'SIGTERM' });
  if (external.aborted) onStop();
  else external.addEventListener('abort', onStop, { once: true });

  /** One connection: stream, hello, check, then check after each "changed". Returns when the stream ended. Throws NotReachable for a bad attempt. */
  async function session(base: string, good: () => void): Promise<void> {
    const conn = new AbortController();
    const stopConn = (): void => conn.abort();
    life.signal.addEventListener('abort', stopConn, { once: true });
    let idle: NodeJS.Timeout | null = null;
    let idled = false;
    const arm = (): void => {
      if (idle) clearTimeout(idle);
      idle = setTimeout(() => {
        idled = true;
        conn.abort();
      }, cfg.idleMs);
    };
    let failure: unknown = null;
    let running = false;
    let dirty = false;
    const pump = async (): Promise<void> => {
      if (running) return;
      running = true;
      try {
        while (dirty && st.outcome === null) {
          dirty = false;
          const text = await deps.check(base, conn.signal);
          good();
          if (text !== null) return finish({ kind: 'found', text });
        }
      } catch (e) {
        failure = e;
        conn.abort();
      } finally {
        running = false;
      }
    };
    try {
      let res: Response;
      try {
        res = await fetch(`${base}/api/events`, { headers: { accept: 'text/event-stream' }, signal: conn.signal, redirect: 'error' });
      } catch {
        throw new NotReachable(idled ? 'no sign of the server' : 'the event stream could not be opened');
      }
      if (res.status !== 200 || !res.body) throw new NotReachable(`the event stream answered ${res.status}`);
      arm();
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      const buf = { text: '' };
      let hello = false;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          arm();
          buf.text += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
          for (const ev of sseEvents(buf)) {
            if (ev === 'hello') hello = true;
            if (ev === 'hello' || (ev === 'changed' && hello)) {
              dirty = true;
              void pump();
            }
          }
        }
      } catch {
        /* aborted (a stop, a timeout, a failed check) or the connection broke: told below */
      } finally {
        reader.cancel().catch(() => undefined);
      }
      if (failure !== null) throw failure;
      if (st.outcome === null) throw new NotReachable(idled ? 'no sign of the server for a long time' : hello ? 'the event stream ended' : 'the event stream ended before it said hello');
    } finally {
      if (idle) clearTimeout(idle);
      life.signal.removeEventListener('abort', stopConn);
      conn.abort();
    }
  }

  let failures = 0;
  let attempts = 0;
  let everWorked = false;
  try {
    while (st.outcome === null) {
      attempts++;
      let goodAt: number | null = null;
      try {
        const base = await deps.locate();
        if (st.outcome !== null) break;
        if (base === null) throw new NotReachable('nothing is listening on port 4600 to 4610');
        await session(base, () => {
          everWorked = true;
          goodAt ??= Date.now();
        });
      } catch (e) {
        if (st.outcome !== null) break;
        if (!(e instanceof NotReachable)) throw e;
        // a connection that stayed up is not a failed attempt in a row; one that dropped at once is (never a spin)
        failures = goodAt !== null && Date.now() - goodAt >= cfg.stableMs ? 1 : failures + 1;
        // the first attempt of all: say so at once (exit 4, like `exists`); later: a restart is normal, try again
        if (!everWorked || failures >= cfg.maxFailures) return { kind: 'unreachable', why: e.message, attempts };
        await sleep(cfg.backoffMs(failures), life.signal);
      }
    }
  } finally {
    if (timer) clearTimeout(timer);
    external.removeEventListener('abort', onStop);
    life.abort();
  }
  return st.outcome ?? { kind: 'stopped', signal: 'SIGTERM' };
}
