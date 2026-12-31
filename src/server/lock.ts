// One server per data home (F-12): two servers on one data home would both run the outbox, sync, export and backup jobs on the same files.
// The server holds `<home>/.server.lock` while it runs: its pid, its port (written once it listens) and the start time of its process. The lock
// is made with an exclusive create (N-11), before the server starts any job. A holder counts as alive only while a process with that pid
// AND that start time runs (N-12: a pid is reused by other programs); any other lock is stale and is taken over.
import { execFileSync } from 'node:child_process';
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homeIdOf, namesHome, realish } from '../home-id.ts';

export const SERVER_LOCK = '.server.lock';
/**
 * R3-6: the port this data home's server listened on last, written when it listens and KEPT after it stops (the lock is removed then):
 * `dragsilk` queues a write for a DRAGSILK_URL where nothing answers only when it is this port, the lock's or DRAGSILK_PORT.
 */
export const SERVER_PORT_FILE = '.server-port';

interface LockBody {
  pid: number;
  port: number | null;
  started: string | null;
  /** R4-7: the data home the lock was written in (its real path): a lock copied with the folder (`cp -a`) is another folder's, never this one's. */
  home?: string;
}

/** When the process with this pid started, as `ps` says it (null: no such process). Two processes with one pid never share it. */
export function processStart(pid: number): string | null {
  try {
    const out = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return out === '' ? null : out;
  } catch {
    return null;
  }
}

function readLock(f: string): LockBody | null {
  try {
    const o = JSON.parse(readFileSync(f, 'utf8')) as { pid?: unknown; port?: unknown; started?: unknown; home?: unknown };
    if (typeof o.pid !== 'number') return null;
    return { pid: o.pid, port: typeof o.port === 'number' ? o.port : null, started: typeof o.started === 'string' ? o.started : null, ...(typeof o.home === 'string' ? { home: o.home } : {}) };
  } catch {
    return null;
  }
}

/** Does a process of this user with this pid answer (kill 0)? EPERM is another user's process (pid 1, a reused pid): never a server of this data home. */
function answers(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Is the holder of this lock a live process of another server? Not this process, and a process with that pid answers; when both start times
 * can be read they must be the same (N-12: a pid is reused by other programs). A start time that cannot be read (R3-7: no `ps`, a holder that
 * wrote none) never makes a live pid stale: two servers on one data home are worse than a lock that must be removed by hand.
 */
function alive(b: LockBody): boolean {
  if (b.pid === process.pid || !answers(b.pid)) return false;
  if (b.started === null) return true;
  const now = processStart(b.pid);
  return now === null || now === b.started;
}

/** Was the lock written in this data home? A lock that names another folder was copied with it (its server runs there, not here). */
const lockOfHome = (b: LockBody, home: string): boolean => b.home === undefined || namesHome({ path: b.home }, home);

/** The server of this data home that runs now (pid and port, port 0 while it starts), or null. */
export function runningServer(home: string): { pid: number; port: number } | null {
  const b = readLock(join(home, SERVER_LOCK));
  return b && lockOfHome(b, home) && alive(b) ? { pid: b.pid, port: b.port ?? 0 } : null;
}

/**
 * R3-6 leftover: the port this data home's own server listened on last (`.server-port`), only when the file names this folder: a copy of the
 * data home holds the original's file, and a call queued for that port would wait for the original's server. null: none known.
 */
export function lastServerPort(home: string): number | null {
  try {
    const o = JSON.parse(readFileSync(join(home, SERVER_PORT_FILE), 'utf8')) as { port?: unknown; path?: unknown; home_id?: unknown };
    if (typeof o !== 'object' || o === null || typeof o.port !== 'number' || !Number.isInteger(o.port) || o.port <= 0) return null;
    return namesHome({ id: typeof o.home_id === 'string' ? o.home_id : null, path: typeof o.path === 'string' ? o.path : null }, home) ? o.port : null;
  } catch {
    return null; // none, the plain number of the code before review 4, or damaged: no port is known until the server listens again
  }
}

/** The port in this data home's own lock (a server that runs, or one that ended without cleaning up), or null. */
export function lockPort(home: string): number | null {
  const b = readLock(join(home, SERVER_LOCK));
  return b && b.home !== undefined && namesHome({ path: b.home }, home) && b.port !== null && b.port > 0 ? b.port : null;
}

const refusal = (home: string, b: LockBody): string =>
  `a server of this data home (${home}) already runs: pid ${b.pid}${b.port ? ` on port ${b.port}` : ' (starting)'}. Stop it first; two servers on one data home would both write its files. (The lock is ${join(home, SERVER_LOCK)}; it is taken over by itself once that process has ended.)`;

export interface HomeLock {
  /** Write the port the server listens on into the lock (for the refusal of a second server, and for `dragsilk`). */
  setPort(port: number): void;
  /** Remove the lock if it is still this process's (idempotent). */
  release(): void;
}

const pause = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Take the lock or throw a plain refusal. */
export function lockHome(home: string): HomeLock {
  const f = join(home, SERVER_LOCK);
  const started = processStart(process.pid);
  // R3-7: without our own start time a later server could not tell this one from a reused pid: refuse instead of writing a lock that holds nothing
  if (started === null) throw new Error(`the start time of this server's own process cannot be read (ps), so the lock of the data home could not tell it from a later process with the same number. Nothing was started. Make sure the ps command is on the PATH.`);
  const mine: LockBody = { pid: process.pid, port: null, started, home: realish(home) };
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      writeFileSync(f, `${JSON.stringify(mine)}\n`, { flag: 'wx', mode: 0o644 });
      return handle(f, mine);
    } catch (e) {
      if ((e as { code?: string }).code !== 'EEXIST') throw e;
    }
    const held = readLock(f);
    // R4-7: a lock copied with the folder (it names another data home) is not this data home's: its server runs in that folder; stale here
    if (held && lockOfHome(held, home) && alive(held)) throw new Error(refusal(home, held));
    if (held === null) {
      // empty or damaged: another start may be writing it this very moment; an old one is stale
      let young = false;
      try {
        young = Date.now() - statSync(f).mtimeMs < 2000;
      } catch {
        continue; // gone meanwhile: try again
      }
      if (young) {
        pause(100);
        continue;
      }
    }
    // stale: only the holder of the takeover lock (`<lock>.takeover`, an exclusive create) may remove it, and only when the lock still holds
    // what was read above as stale. Nothing else removes or replaces the lock file while it exists (a start creates it exclusively, a holder
    // rewrites only its own), so the check and the removal cannot interleave with another start (N-11; a move-aside-and-put-back left a window
    // in which two starts both held the lock).
    const takeover = `${f}.takeover`;
    try {
      writeFileSync(takeover, `${process.pid}\n`, { flag: 'wx', mode: 0o644 });
    } catch (e) {
      if ((e as { code?: string }).code !== 'EEXIST') throw e;
      try {
        if (Date.now() - statSync(takeover).mtimeMs > 5000) rmSync(takeover, { force: true }); // a start that died during its takeover
      } catch {
        /* gone meanwhile */
      }
      pause(50);
      continue;
    }
    try {
      const now = readLock(f);
      const same = held === null ? now === null : now !== null && now.pid === held.pid && now.started === held.started;
      if (same) rmSync(f, { force: true });
    } finally {
      rmSync(takeover, { force: true });
    }
  }
  throw new Error(`could not take the lock ${f} (other starts keep changing it): run again`);
}

function handle(f: string, mine: LockBody): HomeLock {
  let done = false;
  // R3-7: only the lock this process wrote (its pid AND its start time) is ever rewritten or removed by it
  const ours = (): boolean => {
    const now = readLock(f);
    return now !== null && now.pid === mine.pid && now.started === mine.started;
  };
  return {
    setPort(port) {
      if (done || !ours()) return;
      const tmp = `${f}.${process.pid}.part`;
      writeFileSync(tmp, `${JSON.stringify({ ...mine, port })}\n`, { mode: 0o644 });
      renameSync(tmp, f);
      const pf = join(dirname(f), SERVER_PORT_FILE);
      // bound to the data home (R3-6 leftover): a copy of the folder holds this file, and must not take the port for its own
      writeFileSync(`${pf}.${process.pid}.part`, `${JSON.stringify({ port, home_id: homeIdOf(dirname(f)), path: realish(dirname(f)) })}\n`, { mode: 0o644 });
      renameSync(`${pf}.${process.pid}.part`, pf);
    },
    release() {
      if (done) return;
      done = true;
      if (ours()) rmSync(f, { force: true });
    },
  };
}
