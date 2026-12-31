// What the server does by itself, besides answering: send the calls that wait in the outbox, read the bug files on a
// timer, export the graph to text and commit it (some seconds after the last change and when it stops), and back up
// once a day and after an evidence file arrived. Each part is switched on by the caller (the real entry switches all on;
// a test switches on what it tests). A failure of any of them is written to the Meta node and to stderr; it never
// fails a mutation.
import { plainLine } from '../cli/terminal.ts';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { graphql, type GraphQLSchema } from 'graphql';
import type { Driver } from 'neo4j-driver';
import { runOne } from '../db/access.ts';
import { classify, mutationDocument, type CallOutcome } from '../cli/ops.ts';
import { Outbox, replay, type Sender } from '../cli/outbox.ts';
import { type TrackerConfig } from '../config.ts';
import { isAuthRefused, isDbDown } from '../db/driver.ts';
import { homeIdOf, realish } from '../env.ts';
import { read, type App } from '../graph/core.ts';
import { Refusal } from '../graph/errors.ts';
import { runBackup } from '../ops/backup.ts';
import { exportGraph } from '../ops/export.ts';
import { isMounted } from '../ops/mount.ts';
import { gitEnv, syncGitEnv } from '../git/env.ts';
import { GIT_PREFIX } from '../git/run.ts';
import { HOME_IDENTITY } from '../home.ts';
import { syncNow } from '../sync/run.ts';

const run = promisify(execFile);

export interface JobSwitches {
  /** Send the calls waiting in the outbox (at start and on every sync tick). */
  outbox?: boolean;
  /** Read the bug files at start and every `sync_interval_seconds`. */
  sync?: boolean;
  /** Export after changes and commit to git. */
  export?: boolean;
  /** Back up daily and after an evidence upload. */
  backup?: boolean;
  /** Test hooks: shorter waits (milliseconds). */
  exportDelayMs?: number;
  backupDelayMs?: number;
  syncIntervalMs?: number;
}

export interface Jobs {
  /** A mutation committed: the export is due soon. */
  changed(): void;
  /** An evidence file arrived: a backup is due soon. */
  evidenceAdded(): void;
  exportNow(): Promise<void>;
  backupNow(): Promise<string>;
  replayNow(): Promise<{ sent: number; refused: number; left: number }>;
  syncNow(): Promise<string>;
  /** Stop the timers, wait for what runs, and export once more when something changed since the last export. */
  stop(): Promise<void>;
}

function fault(where: string, e: unknown): void {
  process.stderr.write(`tracker: ${where}: ${e instanceof Error ? e.message : String(e)}\n`);
}

export { gitEnv };

/**
 * Is this folder the top folder of its own git repository? The export is committed only then: a home folder that sits
 * inside some other repository (or has no repository) must never get a commit in that other repository.
 */
export async function isOwnRepository(home: string): Promise<boolean> {
  try {
    const r = await run('git', [...EXPORT_GIT, 'rev-parse', '--show-toplevel'], { cwd: home, timeout: 30_000, env: syncGitEnv() });
    return realish(r.stdout.trim()) === realish(home);
  } catch {
    return false;
  }
}

/**
 * The git calls of the export commit run in a folder whose own `.git/config` and hooks may be hostile (S10): the safe environment
 * (no global or system config), the fixed `-c` prefix (hooksPath, fsmonitor, external diff off) and no signing. The committer is the data
 * home repository's own identity or the fixed one (`exportIdentity`).
 */
const EXPORT_GIT = [...GIT_PREFIX, '-c', 'commit.gpgsign=false'];

/**
 * The committer of the export commit (F-8): the data home repository's OWN identity (its .git/config) when set, else the fixed one. Never the
 * user's global identity: the data home holds records, not the user's work, and `syncGitEnv` keeps the global settings out.
 */
async function exportIdentity(cwd: string): Promise<NodeJS.ProcessEnv> {
  const get = (key: string): Promise<string> => run('git', ['config', '--local', '--get', key], { cwd, timeout: 30_000, env: syncGitEnv() }).then((r) => r.stdout.trim().slice(0, 200), () => '');
  const name = (await get('user.name')) || HOME_IDENTITY.name;
  const email = (await get('user.email')) || HOME_IDENTITY.email;
  return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
}

async function git(cwd: string, args: string[], extraEnv: NodeJS.ProcessEnv = {}): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await run('git', [...EXPORT_GIT, ...args], { cwd, timeout: 30_000, env: { ...syncGitEnv(), ...extraEnv } });
      return r.stdout;
    } catch (e) {
      const text = `${(e as { stderr?: string }).stderr ?? ''}${(e as Error).message}`;
      if (attempt < 3 && /index\.lock/.test(text)) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      throw new Error(`git ${args[0]} failed: ${text.trim().split('\n').slice(0, 2).join(' | ').slice(0, 300)}`);
    }
  }
}

/** Commit `export/graph.jsonl` of the data home's repository when it changed. Exported for the hostile-config test. */
export async function commitExport(home: string, message: string, o: { identity?: { name: string; email: string } } = {}): Promise<boolean> {
  const status = (await git(home, ['status', '--porcelain', '--', 'export/graph.jsonl'])).trim();
  if (!status) return false;
  await git(home, ['add', '--', 'export/graph.jsonl']);
  // `identity`: a fixed committer (the move script's first commit), instead of the user's own
  const who = o.identity ? { GIT_AUTHOR_NAME: o.identity.name, GIT_AUTHOR_EMAIL: o.identity.email, GIT_COMMITTER_NAME: o.identity.name, GIT_COMMITTER_EMAIL: o.identity.email } : await exportIdentity(home);
  await git(home, ['commit', '-m', message, '--', 'export/graph.jsonl'], who);
  return true;
}

export function startJobs(o: {
  app: App;
  schema: GraphQLSchema;
  driver: Driver;
  config: TrackerConfig;
  homeDir: string;
  dataDir: string;
  noGit: boolean;
  switches: JobSwitches;
}): Jobs {
  const { app, schema, driver, config, homeDir, dataDir, switches } = o;
  const box = new Outbox(join(homeDir, 'outbox'));
  const exportPath = join(homeDir, 'export', 'graph.jsonl');
  const timers = new Set<NodeJS.Timeout>();
  const running = new Set<Promise<unknown>>();
  let stopped = false;
  let dirty = false;
  let exportTimer: NodeJS.Timeout | null = null;
  let backupTimer: NodeJS.Timeout | null = null;
  let firstBackupCheck: NodeJS.Timeout | null = null;
  let lastProblem = '';

  const track = <T>(p: Promise<T>): Promise<T> => {
    running.add(p);
    return p.finally(() => running.delete(p));
  };
  const quiet = (where: string, e: unknown): void => {
    if (isDbDown(e) || isAuthRefused(e)) {
      if (lastProblem !== 'db') fault(where, 'the database is not reachable; will try again');
      lastProblem = 'db';
      return;
    }
    lastProblem = '';
    fault(where, e);
  };
  const setMeta = async (cypher: string, params: Record<string, unknown> = {}): Promise<void> => {
    await runOne(driver, cypher, params);
  };

  // ---- the outbox, sent in-process ----
  const sender: Sender = {
    async send(name, variables, caller): Promise<CallOutcome> {
      let r;
      try {
        r = await graphql({ schema, source: mutationDocument(name, variables), variableValues: { ...variables, caller }, contextValue: {} });
      } catch (e) {
        return { kind: 'fault', message: e instanceof Error ? e.message : String(e) };
      }
      const errs = r.errors ?? [];
      if (errs.some((e) => isDbDown(e) || isAuthRefused(e))) return { kind: 'unreachable', why: "the tracker's database is not reachable" };
      const refusal = errs.find((e) => e.originalError instanceof Refusal || typeof e.extensions?.['code'] === 'string');
      if (refusal) return classify(200, { data: null, errors: [{ message: refusal.message, extensions: { code: refusal.extensions?.['code'] } }] }, name);
      // the request itself was wrong (a variable of the wrong type, an argument the schema does not have): graphql() answers errors and
      // no `data` at all, as the HTTP side answers 400. It is this line that is wrong, never a fault of the tracker: set it aside
      if (errs.length > 0 && r.data === undefined) return classify(400, { errors: [{ message: errs[0]!.message }] }, name);
      if (errs.length > 0) return { kind: 'fault', message: errs[0]!.message };
      return classify(200, { data: r.data }, name);
    },
    async agentOf(slug): Promise<string | null> {
      const rows = await read(app, (tx) => tx.all(`MATCH (:Work {id: $id})-[r:WORKED_BY]->(a:Agent) RETURN a.id AS id ORDER BY r.since DESC LIMIT 1`, { id: slug }));
      return (rows[0]?.['id'] as string | undefined) ?? null;
    },
  };
  const replayNow = async (): Promise<{ sent: number; refused: number; left: number }> => {
    if (box.count() === 0) return { sent: 0, refused: 0, left: 0 };
    const r = await replay(box, sender, { budgetMs: 20_000, home: homeIdOf(homeDir) });
    if (r.sent > 0) process.stderr.write(`tracker: sent ${r.sent} call${r.sent === 1 ? '' : 's'} that waited in the outbox\n`);
    // the command and the reason hold what an agent wrote: no control or escape character reaches the owner's terminal
    for (const x of r.refused) process.stderr.write(`tracker: refused a call from the outbox (set aside in outbox/refused.jsonl): ${plainLine(x.command, 120)}: ${plainLine(x.reason, 300)}\n`);
    return { sent: r.sent, refused: r.refused.length, left: r.left };
  };

  // ---- the bug files ----
  const syncOnce = async (): Promise<string> => {
    const d = await syncNow(app);
    return d.message ?? 'bug sync done';
  };
  const tick = (): void => {
    if (stopped) return;
    void track(
      (async () => {
        if (switches.outbox) await replayNow();
        if (switches.sync) await syncOnce();
      })().catch((e: unknown) => quiet('bug sync', e)),
    );
  };

  // ---- export and commit ----
  const exportNow = async (): Promise<void> => {
    dirty = false;
    let problem: string | null = null;
    try {
      const r = await exportGraph(driver, exportPath, { homeDir, ...(config.export_shrink_max_percent !== undefined ? { maxShrinkPercent: config.export_shrink_max_percent } : {}) });
      if (!o.noGit) {
        try {
          if (!(await isOwnRepository(homeDir))) throw new Error(`${homeDir} is not the top folder of a git repository of its own`);
          await commitExport(homeDir, `records: graph export ${new Date().toISOString().slice(0, 19)}Z (${r.nodes} nodes, ${r.edges} edges)`);
        } catch (e) {
          problem = `the export was written but not committed: ${(e as Error).message}`;
        }
      }
    } catch (e) {
      if (!isDbDown(e)) problem = `the export failed: ${(e as Error).message}`.slice(0, 300);
      else dirty = true;
      quiet('export', e);
    }
    if (problem) {
      fault('export', problem);
      await setMeta(`MERGE (m:Meta {id: 'meta'}) SET m.exportProblem = $p`, { p: problem }).catch(() => undefined);
    }
  };
  const scheduleExport = (): void => {
    if (stopped || !switches.export) return;
    dirty = true;
    if (exportTimer) clearTimeout(exportTimer);
    exportTimer = setTimeout(() => {
      exportTimer = null;
      void track(exportNow());
    }, switches.exportDelayMs ?? (config.export_delay_seconds ?? 30) * 1000);
    exportTimer.unref();
  };

  // ---- the backup ----
  const backupNow = async (): Promise<string> => {
    const r = await runBackup({ config, dataDir, homeDir, driver });
    return r.text;
  };
  const scheduleBackup = (): void => {
    if (stopped || !switches.backup) return;
    if (backupTimer) clearTimeout(backupTimer);
    backupTimer = setTimeout(() => {
      backupTimer = null;
      void track(backupNow().catch((e: unknown) => quiet('backup', e)));
    }, switches.backupDelayMs ?? 60_000);
    backupTimer.unref();
  };
  const dailyBackup = async (): Promise<void> => {
    const dir = config.backup_dir;
    if (dir === undefined || !isMounted(dir)) return;
    const rows = await read(app, (tx) => tx.all(`MATCH (m:Meta {id: 'meta'}) RETURN m.lastBackupAt AS at`));
    const at = rows[0]?.['at'];
    if (typeof at === 'string' && Date.now() - Date.parse(at) < 23 * 3600 * 1000) return;
    await backupNow();
  };

  // ---- start ----
  if (switches.outbox || switches.sync) {
    setImmediate(tick); // after the server listens: the first read of the files must not delay the first answer
    const every = setInterval(tick, switches.syncIntervalMs ?? (config.sync_interval_seconds ?? 30) * 1000);
    every.unref();
    timers.add(every);
  }
  if (switches.backup) {
    const hourly = setInterval(() => void track(dailyBackup().catch((e: unknown) => quiet('backup', e))), 3600 * 1000);
    hourly.unref();
    timers.add(hourly);
    firstBackupCheck = setTimeout(() => void track(dailyBackup().catch((e: unknown) => quiet('backup', e))), 20_000);
    firstBackupCheck.unref();
  }

  return {
    changed: scheduleExport,
    evidenceAdded: scheduleBackup,
    exportNow: () => track(exportNow()),
    backupNow: () => track(backupNow()),
    replayNow: () => track(replayNow()),
    syncNow: () => track(syncOnce()),
    async stop(): Promise<void> {
      stopped = true;
      for (const t of timers) clearInterval(t);
      if (exportTimer) clearTimeout(exportTimer);
      if (backupTimer) clearTimeout(backupTimer);
      if (firstBackupCheck) clearTimeout(firstBackupCheck);
      exportTimer = backupTimer = firstBackupCheck = null;
      await Promise.allSettled([...running]);
      if (dirty && switches.export) await exportNow().catch((e: unknown) => quiet('export', e));
    },
  };
}
