// Ports for the tests, chosen so that two test runs on one machine never meet (item I-140).
//
// Two rules:
//  1. A test that only needs a server or a closed port takes one from the system (`systemPort`: bind to 0, read the number back).
//     That is the default everywhere; no test names a fixed port.
//  2. A test that needs the server's OWN range (4601 to 4610: the range `dragsilk` scans without DRAGSILK_URL, the fall-forward of the
//     server) takes it through `holdRangePorts`. Every port in the range has a lock file in the OS temp folder, created exclusively
//     (`wx`) and holding the pid of its owner; another process skips a port whose owner is alive, takes over one whose owner is
//     gone, and also skips a port something is listening on (the owner's server on 4600 is never in the range used: 4600 is the live one).
//     Tests that need it: server.test.ts (fall forward), network-server.test.ts (fall forward past a held port),
//     outbox.test.ts (`dragsilk` finds the server without DRAGSILK_URL), round5-fixes.test.ts (the helper itself) and test/e2e/lib.ts.
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const RANGE_FIRST = 4601;
export const RANGE_LAST = 4610;

const issued = new Set<number>();

function bindZero(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => ok(port));
    });
  });
}

/**
 * A port the system gives away right now (bind to 0, read it back, close). Use it at once; `withFreePort` retries when it was lost.
 * Linux hands a just-closed port out again readily, and the server with network access on listens on every address: so a port is
 * given out once per process, and only when it can be bound on 127.0.0.1 and on 0.0.0.0.
 */
export async function systemPort(): Promise<number> {
  for (let i = 0; i < 20; i++) {
    const port = await bindZero();
    if (issued.has(port) || !(await isFree(port))) continue;
    issued.add(port);
    return port;
  }
  throw new Error('the system gave no free port in 20 tries');
}

function canBind(port: number, host: string): Promise<boolean> {
  return new Promise((done) => {
    const s = createServer();
    s.once('error', () => done(false));
    s.listen(port, host, () => s.close(() => done(true)));
  });
}

/** Nothing listens on this port, on 127.0.0.1 or on every address. */
export async function isFree(port: number): Promise<boolean> {
  return (await canBind(port, '127.0.0.1')) && (await canBind(port, '0.0.0.0'));
}

/** Run `start(port)` on a fresh system port; when the port was taken in between, take another (up to 8 times). */
export async function withFreePort<T>(start: (port: number) => Promise<T>): Promise<T> {
  let last: unknown;
  for (let i = 0; i < 8; i++) {
    const port = await systemPort();
    try {
      return await start(port);
    } catch (e) {
      last = e;
      if (!/not free|EADDRINUSE|already in use/i.test(String((e as Error).message))) throw e;
    }
  }
  throw last;
}

const lockDir = (): string => process.env['DRAGSILK_TEST_LOCK_DIR'] || join(tmpdir(), 'dragsilk-test-ports');
const lockFile = (port: number): string => join(lockDir(), `port-${port}.lock`);
const held = new Set<number>();

function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Take the lock file of one port; false when a live process of another owner holds it. */
function takeLock(port: number): boolean {
  mkdirSync(lockDir(), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(lockFile(port), 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      held.add(port);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      let owner = NaN;
      try {
        owner = Number(readFileSync(lockFile(port), 'utf8'));
      } catch {
        continue; // the file went away between the two calls: try again
      }
      // a lock of a process that is gone, or of THIS process that this module no longer holds (a file that ended without cleanup)
      const stale = !alive(owner) || (owner === process.pid && !held.has(port));
      if (!stale) return false;
      rmSync(lockFile(port), { force: true });
    }
  }
  return false;
}

function dropLock(port: number): void {
  if (!held.delete(port)) return;
  try {
    if (Number(readFileSync(lockFile(port), 'utf8')) === process.pid) rmSync(lockFile(port), { force: true });
  } catch {
    /* gone already */
  }
}

export interface RangePorts {
  /** `count` neighbouring ports from 4601 to 4610 that nothing listens on and no other test run holds. */
  readonly ports: number[];
  release: () => void;
}

/** Hold `count` neighbouring ports of the server's own range (4601 to 4610) for this process until `release()` (or its end). Waits up to `waitMs` for other runs to let go. */
export async function holdRangePorts(count = 1, waitMs = 60_000): Promise<RangePorts> {
  const until = Date.now() + waitMs;
  for (;;) {
    for (let first = RANGE_FIRST; first + count - 1 <= RANGE_LAST; first++) {
      const got: number[] = [];
      let ok = true;
      for (let p = first; p < first + count && ok; p++) {
        if (takeLock(p)) {
          got.push(p);
          if (!(await isFree(p))) ok = false;
        } else ok = false;
      }
      if (ok) return { ports: got, release: () => got.forEach(dropLock) };
      got.forEach(dropLock);
    }
    if (Date.now() > until) throw new Error(`no ${count} free neighbouring ports from ${RANGE_FIRST} to ${RANGE_LAST}: other test runs hold them (lock files in ${lockDir()})`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** Let go of every range port this process holds (also on the end of the process). */
export function releaseAllRangePorts(): void {
  for (const p of [...held]) dropLock(p);
}
process.on('exit', releaseAllRangePorts);
