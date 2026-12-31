// R3-3: one `db:up` at a time per compose project and per data home. Two starts with one compose project at the same moment let the later
// `compose up` remove the container the other had just made (its checks ran before the other's create). Each start now holds two lock files
// from its first check to the end of its run: `project-<project>.lock` and `home-<id>.lock` in one folder for the whole machine (Docker is one
// per machine; the per-user TMPDIR is not), default `/tmp/dragsilk-db-locks`, or DRAGSILK_DB_LOCK_DIR. A lock is made with an exclusive create
// and holds the pid and the start time of its process; a lock whose process is gone is taken over, under a takeover lock, only while it still
// holds what was read as stale. A start that finds a live holder waits, then refuses with one line.
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { homeIdOf } from '../src/env.ts';
import { processStart } from '../src/server/lock.ts';

/**
 * Make the lock folder shared by every user of the computer (R4-6): mode 1777, like /tmp, so a second user can make a lock in it and nobody can
 * remove another user's lock. `mkdirSync`'s mode is cut by the umask, so the folder this process made is set explicitly; a folder of another user is
 * left as it is (only its owner may change it).
 */
export function ensureLockDir(dir: string): void {
  const made = mkdirSync(dir, { recursive: true, mode: 0o1777 });
  if (made !== undefined || (statSync(dir).mode & 0o7777) !== 0o1777) {
    try {
      chmodSync(dir, 0o1777);
    } catch {
      // not ours: its owner made it; a lock this process cannot make there is refused by take() with its own line
    }
  }
}

export const defaultLockDir = (): string => (process.platform === 'win32' ? join(tmpdir(), 'dragsilk-db-locks') : '/tmp/dragsilk-db-locks');

interface Holder {
  pid: number;
  started: string | null;
}

const read = (f: string): Holder | null => {
  try {
    const o = JSON.parse(readFileSync(f, 'utf8')) as { pid?: unknown; started?: unknown };
    return typeof o.pid === 'number' ? { pid: o.pid, started: typeof o.started === 'string' ? o.started : null } : null;
  } catch {
    return null;
  }
};

/** Alive: a process with that pid answers (kill 0, or EPERM) and, when both start times can be read, it is the same process. */
function alive(h: Holder): boolean {
  try {
    process.kill(h.pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') return false;
  }
  const now = h.started === null ? null : processStart(h.pid);
  return h.started === null || now === null || now === h.started;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Take one lock file, waiting up to `waitMs` for a live holder; throws a plain refusal. Returns its release. */
async function take(f: string, what: string, waitMs: number, say: (s: string) => void): Promise<() => void> {
  const mine: Holder = { pid: process.pid, started: processStart(process.pid) };
  const until = Date.now() + waitMs;
  let told = false;
  for (;;) {
    try {
      writeFileSync(f, `${JSON.stringify(mine)}\n`, { flag: 'wx', mode: 0o644 });
      return () => {
        const now = read(f);
        if (now && now.pid === mine.pid && now.started === mine.started) rmSync(f, { force: true });
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const held = read(f);
    if (held && alive(held)) {
      if (Date.now() > until) throw new Error(`another db:up for ${what} still runs (pid ${held.pid}, lock ${f}). Nothing was touched. Run again when it has ended; if no db:up runs, remove that lock file.`);
      if (!told) say(`waiting: another db:up for ${what} runs now (pid ${held.pid})`);
      told = true;
      await sleep(250);
      continue;
    }
    if (held === null) {
      // being written this very moment, or damaged: a young file is waited for, an old one is stale
      try {
        if (Date.now() - statSync(f).mtimeMs < 2000) {
          await sleep(100);
          continue;
        }
      } catch {
        continue;
      }
    }
    const takeover = `${f}.takeover`;
    try {
      writeFileSync(takeover, `${process.pid}\n`, { flag: 'wx', mode: 0o644 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      try {
        if (Date.now() - statSync(takeover).mtimeMs > 5000) rmSync(takeover, { force: true });
      } catch {
        /* gone meanwhile */
      }
      await sleep(50);
      continue;
    }
    try {
      const now = read(f);
      const same = held === null ? now === null : now !== null && now.pid === held.pid && now.started === held.started;
      if (same) rmSync(f, { force: true });
    } finally {
      rmSync(takeover, { force: true });
    }
  }
}

/** Hold the lock of the compose project and of the data home (in that order) until the returned release. */
export async function holdDbLocks(env: { project: string; homeDir: string; lockDir: string }, say: (s: string) => void, waitMs = 360_000): Promise<() => void> {
  ensureLockDir(env.lockDir);
  const project = await take(join(env.lockDir, `project-${env.project}.lock`), `the compose project ${env.project}`, waitMs, say);
  try {
    const home = await take(join(env.lockDir, `home-${homeIdOf(env.homeDir)}.lock`), `the data home ${env.homeDir}`, waitMs, say);
    return () => {
      home();
      project();
    };
  } catch (e) {
    project();
    throw e;
  }
}
