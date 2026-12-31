// The bug sync: read the bug files (read only), send the checkouts and the bugs to the graph in batches under one run
// id, `complete: true` on the last batch. A second run with no file change records no Change. One run at a time per
// server: a request while one runs joins it and makes it loop once more (so 50 requests cost two runs).
import { bugReadConfigOf, bugsSkippedMessage, scanBugFiles, type ScanCache } from '../lib/bugs.ts';
import { sampleRepos } from '../config.ts';
import type { App, Done } from '../graph/core.ts';
import { syncBugs, syncWorktrees, type BugFileInput } from '../graph/sync.ts';
import { syncGit, type GitSyncOptions } from './git.ts';
import { autoRelease } from './auto-release.ts';
import { sourcesOf } from '../sources/index.ts';

export const BATCH = 150;
/** A batch also stops growing at this many bytes of bug text, so one request stays well under the server's body cap. */
export const BATCH_BYTES = 8 * 1024 * 1024;

/** Cut the bugs into batches of at most `maxCount` bugs and about `maxBytes` bytes (one bug larger than that goes alone). */
export function batchesOf(bugs: BugFileInput[], maxCount = BATCH, maxBytes = BATCH_BYTES): BugFileInput[][] {
  const out: BugFileInput[][] = [];
  let cur: BugFileInput[] = [];
  let bytes = 0;
  for (const b of bugs) {
    const size = Buffer.byteLength(b.text ?? '') + 2000; // the text plus the other fields, as JSON
    if (cur.length > 0 && (cur.length >= maxCount || bytes + size > maxBytes)) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(b);
    bytes += size;
  }
  if (cur.length > 0) out.push(cur);
  return out;
}

const caches = new WeakMap<App, ScanCache>();

/**
 * A single flight with a run-again flag: `request()` while nothing runs starts a run; while one runs it only marks
 * "again", and the run loops once more when it ends, however many requests came. Every caller gets the answer of the
 * last run. (Exported for the test, which gates the runner.)
 */
export function singleFlight<T>(runner: () => Promise<T>): { request: () => Promise<T>; running: () => boolean; idle: () => Promise<void> } {
  let current: { promise: Promise<T>; again: boolean } | null = null;
  return {
    running: () => current !== null,
    /** Resolves when no run is going or wanted, WITHOUT asking for one (a test waits on this, not on a request). */
    idle: () => (current ? current.promise.then(() => undefined, () => undefined) : Promise.resolve()),
    request(): Promise<T> {
      if (current) {
        current.again = true;
        return current.promise;
      }
      const f: { promise: Promise<T>; again: boolean } = { again: false, promise: undefined as unknown as Promise<T> };
      f.promise = (async (): Promise<T> => {
        try {
          let last: T;
          do {
            f.again = false;
            last = await runner();
          } while (f.again);
          return last;
        } finally {
          current = null;
        }
      })();
      current = f;
      return f.promise;
    },
  };
}

interface Flying {
  by: string;
  flight: ReturnType<typeof singleFlight<Done>>;
}
const flights = new WeakMap<App, Flying>();
const runCounts = new WeakMap<App, number>();

/** How many runs (bug files, and git once it is built) this app has made. */
export const syncRuns = (app: App): number => runCounts.get(app) ?? 0;

function fly(app: App, by: string): Promise<Done> {
  let f = flights.get(app);
  if (!f) {
    f = {
      by,
      flight: singleFlight(async () => {
        runCounts.set(app, syncRuns(app) + 1);
        return run(app, by);
      }),
    };
    flights.set(app, f);
  }
  return f.flight.request();
}

/** Wait until the sync of this app is idle without asking for a run. */
export const syncIdle = (app: App): Promise<void> => flights.get(app)?.flight.idle() ?? Promise.resolve();

/** Run now and wait: a request during a run joins it, and the answer is the one of its last run. */
export function syncNow(app: App, by = 'bug sync'): Promise<Done> {
  return fly(app, by);
}

/** Ask for a run and return at once ("requested"); a failure is written to stderr, never to the caller. */
export function requestSync(app: App, by = 'bug sync'): Promise<Done> {
  fly(app, by).catch((e: unknown) => process.stderr.write(`tracker: sync: ${e instanceof Error ? e.message : String(e)}\n`));
  return Promise.resolve({ ok: true, id: null, change: null, message: 'requested' });
}

/** The answer of a bug pass that found no bug folder (also the answer when no bug source is configured). */
function bugsSkipped(app: App): Done {
  return { ok: true, id: null, change: null, message: bugsSkippedMessage(bugReadConfigOf(app)) };
}

export async function runBugFiles(app: App, by: string): Promise<Done> {
  const cache = caches.get(app) ?? new Map();
  caches.set(app, cache);
  const caller = { by };
  // The bug files are read from one repository (`repo`). With none set, the sample project's folder (when it is loaded) stands in, so a new installation shows a bug.
  const sample = !app.config.repo ? sampleRepos()[0] : undefined;
  const scan = await scanBugFiles(sample ? { repo: sample.path, reference_checkouts: [{ name: 'main', path: '.', release: '' }] } : bugReadConfigOf(app), cache);
  if (scan.foldersFound === 0) {
    return bugsSkipped(app);
  }
  const runId = `sync-${Date.now().toString(36)}`;
  const first: { change: Done['change'] } = { change: null };
  const note = (d: Done): void => {
    first.change ??= d.change;
  };
  const w = await syncWorktrees(app, { worktrees: scan.worktrees, caller });
  note(w);
  const complete = scan.readErrors === 0;
  const batches = batchesOf(scan.bugs);
  if (batches.length === 0) batches.push([]);
  const sums = { new: 0, changed: 0, gone: 0 };
  for (const [i, b] of batches.entries()) {
    const last = i === batches.length - 1;
    const d = await syncBugs(app, { bugs: b, run: runId, complete: last && complete, problems: last ? scan.problems : null, caller });
    note(d);
    const m = /(\d+) new, (\d+) changed(?:, (\d+) gone)?/.exec(d.message ?? '');
    if (m) {
      sums.new += Number(m[1]);
      sums.changed += Number(m[2]);
      sums.gone += Number(m[3] ?? 0);
    }
  }
  const message =
    `bug sync: ${scan.bugs.length} bugs from ${scan.files} files in ${scan.foldersFound} checkouts (${scan.reparsed} read again, ${scan.ms} ms); ` +
    `${sums.new} new, ${sums.changed} changed, ${sums.gone} gone; ${scan.problems.length} malformed files` +
    (first.change === null ? '; nothing changed' : '') +
    (complete ? '' : '; a file could not be read, so no bug was marked gone');
  return { ok: true, id: runId, change: first.change, message };
}

/** What the requests of this flight asked for: a repository only when every request named one, the earliest `since` otherwise none. */
interface Pending {
  repos: Set<string> | 'all' | null;
  since: string | null;
}
const pending = new WeakMap<App, Pending>();

/** Note what a request wants; the next run reads it. */
export function wantSync(app: App, o: { repo?: string | null; since?: string | null }): void {
  const p = pending.get(app) ?? { repos: null, since: null };
  if (!o.repo) p.repos = 'all';
  else if (p.repos !== 'all') p.repos = new Set([...(p.repos ?? []), o.repo]);
  p.since = o.since ?? p.since;
  pending.set(app, p);
}

function takeWanted(app: App): GitSyncOptions {
  const p = pending.get(app);
  pending.delete(app);
  return { repos: p && p.repos !== 'all' && p.repos !== null ? p.repos : null, since: p?.since ?? null };
}

/** One run of the sync: the bug files, then git for every configured repository. A failure of git is part of the answer; it never fails the bug sync. */
async function run(app: App, by: string): Promise<Done> {
  const wanted = takeWanted(app);
  const runners = sourcesOf(app);
  const bugsRunner = runners.find((s) => s.key === 'bugs');
  const bugs = bugsRunner ? ((await bugsRunner.sync(app, by)).done ?? bugsSkipped(app)) : bugsSkipped(app);
  let gitText = '';
  try {
    gitText = (await syncGit(app, wanted)).text;
  } catch (e) {
    gitText = `git sync failed: ${e instanceof Error ? e.message.slice(0, 300) : String(e)}`;
  }
  // work whose every commit a release tag holds is released (work state from facts, A); a failure here never fails the sync
  try {
    const released = await autoRelease(app);
    if (released.length > 0) gitText += `; released from a tag: ${released.join(', ')}`;
  } catch (e) {
    gitText += `; auto release failed: ${e instanceof Error ? e.message.slice(0, 300) : String(e)}`;
  }
  // the other sources, in order: features (and research), then runs; each never fails the sync
  for (const s of runners.filter((x) => x.key !== 'bugs')) gitText += `; ${(await s.sync(app, by)).line}`;
  return { ...bugs, message: `${bugs.message ?? 'bug sync done'}; ${gitText}` };
}
