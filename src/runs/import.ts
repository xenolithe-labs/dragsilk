// The run import (test knowledge S1; design 2.4): read the run folders of the inbox, refuse what is not right, write what is as
// observations, archive the reduced files. Idempotent: a folder whose bytes were already imported changes nothing. One transaction
// per run folder: a folder is imported whole or not at all, and ANY failure of one folder is a refusal of that folder (stored with
// its fingerprint and listed by the doctor), never a stop of the folders after it. A run is not "done" until it is archived.
// Observations are written with no Change rows (like the code cache) and are rebuilt from the archive by `rebuildObservations`,
// which validates the whole archive before it changes anything. The tracker never writes to the inbox.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { defaultRunsInbox, type TrackerConfig } from '../config.ts';
import { sourceRepoOf } from '../profile/compile.ts';
import { repoRoot } from '../env.ts';
import { createEdges, createNodes } from '../db/write.ts';
import { withWrite } from '../db/access.ts';
import { OBSERVATION_LABELS } from '../lib/cache-types.ts';
import { checkByAllowed, checkCaller, isOwnerBy, mutate, ownerOnly, type App, type Caller, type Outcome } from '../graph/core.ts';
import { read } from '../graph/core.ts';
import type { Row, Tx } from '../graph/tx.ts';
import { identitySha, readRunRecord, reduceFiles, RUN_RECORD_FILE } from './record.ts';
import { buildRaw, rawLimitBytes, rawProblem, validRaw, RAW_FILE, RAW_LIMIT_DEFAULT_MB, type RawBuilt, type RawRecord } from './raw.ts';
import { archiveFolder, archiveProblem, readIdentity, writeAtomic, writeIdentity, FOLDER_RE, folderFingerprint, isArchived, limitsOf, listArchive, listInbox, readArchived, readRunFolder, removeArchiveFolder, RUN_LIMIT_DEFAULTS } from './files.ts';
import { shortText } from './text.ts';
import { runsProfileOf, type TierSpec } from './tiers.ts';
import { Refused, type FileSet, type NRun } from './types.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

export interface MachineInfo {
  name: string;
  os: 'macos' | 'linux';
}
/** The machines the settings name; when they say nothing, the one machine of this computer, named `local`. */
export function machinesOf(config: TrackerConfig): MachineInfo[] {
  return config.machines ?? [{ name: 'local', os: process.platform === 'darwin' ? 'macos' : 'linux' }];
}
export const inboxOf = (app: { config: TrackerConfig; homeDir?: string | null }): string => app.config.runs_inbox ?? defaultRunsInbox(app.homeDir ?? undefined);
/** The repository the runs are of: the setting `runs_repo`, else the first repository; `repo` is the name used when the settings name none. */
export function runRepoOf(app: Pick<App, 'config' | 'profiles'>): string {
  return sourceRepoOf(app, 'runs')?.name ?? app.config.runs_repo ?? 'repo';
}
/** The project of that repository; absent: `default_project`, else the repository's name. */
export function projectOfRuns(app: Pick<App, 'config' | 'profiles'>): string {
  return sourceRepoOf(app, 'runs')?.project ?? app.config.default_project ?? runRepoOf(app);
}

export const runKey = (machine: string, runId: string): string => `${machine}/${runId}`;
const testId = (repo: string, tier: string, file: string, project: string, title: string): string => createHash('sha1').update(`${repo}|${tier}|${file}|${project}|${title}`).digest('hex');

export interface Refusal1 {
  machine: string;
  folder: string;
  reason: string;
}
export interface ImportSummary {
  inbox: string;
  inboxMissing: boolean;
  seen: number;
  imported: number;
  replaced: number;
  unchanged: number;
  refused: Refusal1[];
  failures: number;
  /** Folders the pass did not reach because its time or size budget ran out (the next pass reads them). */
  left: number;
  message: string;
}

// ───────────── writing one run ─────────────

async function recomputeTests(tx: Tx, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await tx.exec(
    `MATCH (t:Test) WHERE t.id IN $ids
     OPTIONAL MATCH (f:Failure)-[:OF_TEST]->(t)
     WITH t, count(f) AS fails, sum(CASE WHEN f.outcome = 'flaky' THEN 1 ELSE 0 END) AS flakes, max(f.at) AS lastFailAt, min(f.at) AS firstAt
     SET t.fails = fails, t.flakes = flakes, t.lastFailAt = lastFailAt, t.firstFailedAt = firstAt, t.lastFailRun = null`,
    { ids },
  );
  await tx.exec(`MATCH (t:Test) WHERE t.id IN $ids AND t.fails = 0 DETACH DELETE t`, { ids });
  await tx.exec(`MATCH (t:Test) WHERE t.id IN $ids MATCH (f:Failure)-[:OF_TEST]->(t) WHERE f.at = t.lastFailAt SET t.lastFailRun = f.runKey`, { ids });
}

/** Remove one run's observations (its stages and failures); the judgements about it stay, they are not attached to it. */
async function deleteRun(tx: Tx, key: string): Promise<void> {
  const tests = (await tx.all(`MATCH (:Run {id: $k})<-[:PART_OF]-(:StageResult)<-[:IN_STAGE]-(:Failure)-[:OF_TEST]->(t:Test) RETURN DISTINCT t.id AS id`, { k: key })).map((r) => str(r['id']));
  await tx.exec(`MATCH (:Run {id: $k})<-[:PART_OF]-(s:StageResult) OPTIONAL MATCH (s)<-[:IN_STAGE]-(f:Failure) DETACH DELETE f, s`, { k: key });
  await tx.exec(`MATCH (r:Run {id: $k}) DETACH DELETE r`, { k: key });
  await recomputeTests(tx, tests);
}

async function writeRun(tx: Tx, run: NRun, os: string, sha: string, project: string, importedAt: string, tiers: readonly TierSpec[]): Promise<void> {
  const key = runKey(run.machine, run.runId);
  await createNodes(tx, 'Run', [{
    id: key, machine: run.machine, runId: run.runId, repo: run.repo, tool: run.tool, level: run.level, ...(run.mode ? { mode: run.mode } : {}),
    ...(run.commit ? { commit: run.commit } : {}), ...(run.tree ? { tree: run.tree } : {}), ...(run.dirty !== null ? { dirty: run.dirty } : {}),
    startedAt: run.startedAt, ...(run.finishedAt ? { finishedAt: run.finishedAt } : {}), ...(run.durationMs !== null ? { durationMs: run.durationMs } : {}),
    result: run.result, narrowed: run.narrowed, narrowedHow: run.narrowed.join('; '), ...(run.workers !== null ? { workers: run.workers } : {}),
    ...(run.timeToFirstFailureMs !== null ? { timeToFirstFailureMs: run.timeToFirstFailureMs } : {}), ...(run.failedStage ? { failedStage: run.failedStage } : {}), ...(run.failedAt ? { failedAt: run.failedAt } : {}),
    loadRecorded: run.load !== null, ...(run.load ? { stalls: run.load.stalls, oomKills: run.load.oomKills, ...(run.load.minMemAvailableKiB !== null ? { minMemAvailableKiB: run.load.minMemAvailableKiB } : {}) } : {}),
    manifestSha256: sha, schema: run.schema, importedAt, project, source: run.source, tiersAsked: run.tiersAsked, failuresCapped: run.failuresCapped, ...(run.line ? { line: run.line } : {}),
    ...rawProps(run.raw ?? null),
  }]);
  await tx.exec(`MERGE (m:Machine {id: $n}) SET m.name = $n, m.os = $os`, { n: run.machine, os });
  // a Tier node for every tier the profile lists and for every tier the run names (an unknown one is stored as written, level unknown)
  const levels = new Map(tiers.map((t) => [t.name, t.level]));
  const names = new Set([...levels.keys(), ...run.stages.map((s) => s.tier)]);
  for (const n of names) await tx.exec(`MERGE (t:Tier {id: $n}) SET t.name = $n, t.levelGuess = $l`, { n, l: levels.get(n) ?? 'unknown' });
  await createEdges(tx, 'ON_MACHINE', 'Run', 'Machine', [{ a: key, b: run.machine, props: {} }]);
  const stageId = (s: { stage: string }): string => `${key}#${s.stage}`;
  await createNodes(tx, 'StageResult', run.stages.map((s) => ({
    id: stageId(s), runKey: key, stage: s.stage, tier: s.tier, status: s.status, ...(s.whyKind ? { whyKind: s.whyKind } : {}), ...(s.whyText ? { whyText: s.whyText } : {}),
    ...(s.startedAt ? { startedAt: s.startedAt } : {}), ...(s.durationMs !== null ? { durationMs: s.durationMs } : {}), ...(s.queueMs !== null ? { queueMs: s.queueMs } : {}),
    ...(s.failedAt ? { failedAt: s.failedAt } : {}), ...(s.label ? { label: s.label } : {}), ...(s.detail ? { detail: s.detail } : {}), countsRecorded: s.counts !== null, position: s.position,
    ...(s.flakyOnly !== null ? { flaky: s.flakyOnly } : {}),
    ...(s.counts ? { ran: s.counts.ran, passed: s.counts.passed, failed: s.counts.failed, skipped: s.counts.skipped, flaky: s.counts.flaky, ...(s.counts.heldFailing !== null ? { heldFailing: s.counts.heldFailing } : {}) } : {}),
  })));
  await createEdges(tx, 'PART_OF', 'StageResult', 'Run', run.stages.map((s) => ({ a: stageId(s), b: key, props: {} })));
  await createEdges(tx, 'OF_TIER', 'StageResult', 'Tier', run.stages.map((s) => ({ a: stageId(s), b: s.tier, props: {} })));
  // failures and the tests they are of
  const stageIds = new Set(run.stages.map((s) => s.stage));
  const tests = new Map<string, { id: string; tier: string; file: string; project: string; title: string }>();
  const counter = new Map<string, number>();
  const failureRows: Row[] = [];
  const failureTest: { a: string; b: string; props: Row }[] = [];
  const failureStage: { a: string; b: string; props: Row }[] = [];
  for (const f of run.failures) {
    const sid = stageIds.has(f.stage) ? f.stage : run.stages[0]?.stage;
    if (sid === undefined) continue;
    const tid = testId(run.repo, f.tier, f.file, f.project, f.title);
    tests.set(tid, { id: tid, tier: f.tier, file: f.file, project: f.project, title: f.title });
    const n = (counter.get(sid) ?? 0) + 1;
    counter.set(sid, n);
    const id = `${key}#${sid}#${n}`;
    failureRows.push({
      id, runKey: key, stage: sid, testKey: tid, attempt: f.attempt, outcome: f.outcome, ...(f.durationMs !== null ? { durationMs: f.durationMs } : {}), ...(f.retriedBy ? { retriedBy: f.retriedBy } : {}),
      tier: f.tier, errorLine: f.errorLine, signature: f.signature, ...(f.pixels !== null ? { pixels: f.pixels } : {}), ...(f.ratio !== null ? { ratio: f.ratio } : {}), file: f.file, title: f.title, project: f.project, ...(f.at ? { at: f.at } : {}),
    });
    failureTest.push({ a: id, b: tid, props: {} });
    failureStage.push({ a: id, b: `${key}#${sid}`, props: {} });
  }
  if (tests.size > 0) {
    await tx.exec(
      `UNWIND $rows AS r MERGE (t:Test {id: r.id}) ON CREATE SET t.repo = $repo, t.tier = r.tier, t.file = r.file, t.project = r.project, t.title = r.title, t.fails = 0, t.flakes = 0`,
      { rows: [...tests.values()], repo: run.repo },
    );
  }
  await createNodes(tx, 'Failure', failureRows);
  await createEdges(tx, 'IN_STAGE', 'Failure', 'StageResult', failureStage);
  await createEdges(tx, 'OF_TEST', 'Failure', 'Test', failureTest);
  await recomputeTests(tx, [...tests.keys()]);
  if (project) await tx.exec(`MATCH (r:Run {id: $k}), (p:Project {id: $p}) MERGE (r)-[:OF_PROJECT]->(p)`, { k: key, p: project });
  if (run.commit) await tx.exec(`MATCH (r:Run {id: $k}), (c:Commit {id: $c}) MERGE (r)-[:AT_COMMIT]->(c)`, { k: key, c: `${run.repo}:${run.commit}` });
}

const RAW_KEYS = ['rawState', 'rawBytes', 'rawWholeBytes', 'rawSha256', 'rawFileNames', 'rawFileSizes', 'rawAt', 'rawLimitMb'] as const;
/** The properties of a run's raw report record (names and sizes only, never content). A run archived before raw reports were kept has none of them. */
export function rawProps(r: RawRecord | null): Row {
  if (!r) return {};
  if (r.state === 'over-limit') return { rawState: 'over-limit', rawWholeBytes: r.wholeBytes, rawLimitMb: r.limitMb, rawAt: r.at };
  return { rawState: 'kept', rawBytes: r.bytes, rawWholeBytes: r.wholeBytes, rawSha256: r.sha256, rawFileNames: r.entries.map((e) => e.name), rawFileSizes: r.entries.map((e) => e.bytes), rawAt: r.at };
}
/** Set (or clear) the raw record on a run that is already in the graph. */
async function setRunRaw(tx: Tx, key: string, r: RawRecord | null): Promise<void> {
  const p = rawProps(r);
  await tx.exec(
    `MATCH (r:Run {id: $k}) SET r.rawState = $rawState, r.rawBytes = $rawBytes, r.rawWholeBytes = $rawWholeBytes, r.rawSha256 = $rawSha256, r.rawFileNames = $rawFileNames, r.rawFileSizes = $rawFileSizes, r.rawAt = $rawAt, r.rawLimitMb = $rawLimitMb`,
    { k: key, ...Object.fromEntries(RAW_KEYS.map((k) => [k, p[k] ?? null])) },
  );
}

interface FileRow {
  machine: string;
  folder: string;
  state: 'imported' | 'refused';
  reason: string | null;
  sha: string | null;
  runKey: string | null;
  adapter: string | null;
  at: string;
  fingerprint: string | null;
}
async function upsertFile(tx: Tx, o: FileRow): Promise<void> {
  await tx.exec(
    `MERGE (f:RunFile {id: $id}) SET f.machine = $m, f.folder = $folder, f.state = $state, f.reason = $reason, f.manifestSha256 = $sha, f.runKey = $rk, f.adapter = $adapter, f.seenAt = $at, f.fingerprint = $fp`,
    { id: `${o.machine}/${o.folder}`, m: o.machine, folder: o.folder, state: o.state, reason: o.reason, sha: o.sha, rk: o.runKey, adapter: o.adapter, at: o.at, fp: o.fingerprint },
  );
}

/** Make the edge from each run to its commit and to its project where the node exists now. Idempotent. */
export async function linkRuns(app: App): Promise<void> {
  await withWrite(app.driver, async (tx) => {
    await tx.exec(`MATCH (r:Run) WHERE r.commit IS NOT NULL AND NOT (r)-[:AT_COMMIT]->(:Commit) MATCH (c:Commit {id: r.repo + ':' + r.commit}) MERGE (r)-[:AT_COMMIT]->(c)`);
    await tx.exec(`MATCH (r:Run) WHERE r.project IS NOT NULL AND NOT (r)-[:OF_PROJECT]->(:Project) MATCH (p:Project {id: r.project}) MERGE (r)-[:OF_PROJECT]->(p)`);
  });
}

/** Changes whenever the reader reads more or less than before (the run format it reads), so a folder refused (or read) by an older tracker is read again. */
export const ADAPTERS_VERSION = 'run-format-1';

// one import or rebuild at a time per app
const chains = new WeakMap<App, Promise<unknown>>();
function exclusive<T>(app: App, fn: () => Promise<T>): Promise<T> {
  const run = (chains.get(app) ?? Promise.resolve()).then(fn, fn);
  chains.set(app, run.catch(() => undefined));
  return run;
}

// ───────────── one folder ─────────────

interface Prior {
  state: string;
  sha: string;
  fp: string;
  reason: string;
  runKey: string;
}
interface Ctx1 {
  now: string;
  force: boolean;
  priors: Map<string, Prior>;
  /** run key -> the folder (machine/folder) that holds it, from the imported RunFile rows. */
  holders: Map<string, string>;
  /** Every folder the inbox lists this pass (machine/folder). */
  present: Set<string>;
}
type Outcome1 = { kind: 'imported' | 'replaced' | 'unchanged'; failures: number; bytes: number } | { kind: 'refused'; reason: string; bytes: number };

/** Read a folder's files into a run, or say why not. ANY error is a refusal: a folder never stops the ones after it. */
function prepare(app: App, machine: string, folder: string, files: FileSet, o: { sha?: string }): { run: NRun; sha: string } {
  if (!files.has(RUN_RECORD_FILE)) throw new Refused(`the folder holds no ${RUN_RECORD_FILE}`);
  try {
    return { run: readRunRecord(files, { machine, folder, repo: runRepoOf(app) }), sha: o.sha ?? identitySha(files) };
  } catch (e) {
    if (e instanceof Refused) throw e;
    throw new Refused(`could not be read: ${shortText(e instanceof Error ? e.message : String(e), 200)}`);
  }
}

const isLinkReason = (r: string): boolean => r.includes('symbolic link');

async function importFolder(app: App, machine: string, folder: string, files: FileSet | null, readError: string | null, c: Ctx1, fingerprint: string | null): Promise<Outcome1> {
  const bytes = files ? [...files.values()].reduce((a, b) => a + b.length, 0) : 0;
  const id = `${shortText(machine, 60)}/${shortText(folder, 100)}`;
  const refuse = async (reason: string, sha: string | null = null, fp: string | null = fingerprint, key: string | null = null): Promise<Outcome1> => {
    const clean = shortText(reason, 300);
    await withWrite(app.driver, (tx) => upsertFile(tx, { machine: shortText(machine, 60), folder: shortText(folder, 100), state: 'refused', reason: clean, sha, runKey: key, adapter: null, at: c.now, fingerprint: fp }));
    c.priors.set(id, { state: 'refused', sha: sha ?? '', fp: fp ?? '', reason: clean, runKey: key ?? '' });
    return { kind: 'refused', reason: clean, bytes };
  };
  if (readError !== null && files === null && (isLinkReason(readError))) return refuse(readError);
  if (!FOLDER_RE.test(folder) || !FOLDER_RE.test(machine)) return refuse('the folder name is not a plain name');
  const known = machinesOf(app.config).find((m) => m.name === machine);
  if (!known) return refuse(`the machine "${shortText(machine, 30)}" is not in the settings (machines); known: ${machinesOf(app.config).map((m) => m.name).join(', ')}`);
  if (readError !== null || files === null) return refuse(readError ?? 'the folder could not be read');
  let p: ReturnType<typeof prepare>;
  let reduced: Map<string, Buffer>;
  try {
    p = prepare(app, machine, folder, files, {});
    reduced = reduceFiles(files);
  } catch (e) {
    return refuse(e instanceof Refused ? e.message : `could not be read: ${shortText(e instanceof Error ? e.message : String(e), 200)}`);
  }
  const { run, sha } = p;
  const kind = 'run-record';
  const key = runKey(run.machine, run.runId);
  const prior = c.priors.get(id);
  // a missing or damaged archive is made again from the folder now in the inbox (a person asking checks every file's hash)
  const archived = (): boolean => !app.runsDir || (archiveProblem(app.runsDir, machine, folder, c.force) === null && rawProblem(app.runsDir, machine, folder, c.force) === null);
  // the raw files of the folder, whole, compressed into one file (raw.ts); over the limit they are not kept and the doctor says so
  const rawLimit = app.config.runs_raw_max_mb ?? RAW_LIMIT_DEFAULT_MB;
  const rawOf = (at: string = c.now): RawBuilt => buildRaw(files, rawLimitBytes(app.config), rawLimit, at);
  if (prior && prior.state === 'imported' && prior.sha === sha) {
    // the same bytes as before: nothing to write, but the fingerprint is refreshed and a missing archive is made now
    if (!archived()) {
      try {
        // an archive from before raw files were kept stays as it is (dragsilk tests archive-raw --missing adds them): only a folder that lists a raw file is given one again
        const before = readIdentity(join(app.runsDir!, machine, folder), 1024 * 1024);
        const record = archiveFolder(app.runsDir!, machine, folder, reduced, { sha256: sha, kind }, before !== null && before.raw === undefined ? undefined : rawOf(before?.raw?.at));
        if (record !== null) await withWrite(app.driver, (tx) => setRunRaw(tx, key, record));
      } catch (e) {
        return refuse(`the archive could not be written: ${shortText(e instanceof Error ? e.message : String(e), 150)}`, sha, null);
      }
    }
    if (prior.fp !== (fingerprint ?? '')) {
      await withWrite(app.driver, (tx) => upsertFile(tx, { machine, folder, state: 'imported', reason: null, sha, runKey: key, adapter: run.source, at: c.now, fingerprint }));
      c.priors.set(id, { ...prior, fp: fingerprint ?? '' });
    }
    return { kind: 'unchanged', failures: 0, bytes };
  }
  // one run id on one machine is one folder: a second folder with the same id is refused, never a silent replace. When the first folder is gone
  // from the inbox, the second takes the run over (the first's archive and row are dropped, so live and rebuilt graphs agree).
  const holder = c.holders.get(key);
  let takeover: string | null = null;
  if (holder !== undefined && holder !== id) {
    if (c.present.has(holder)) return refuse(`the run id ${shortText(run.runId, 80)} on ${machine} is already imported from ${holder}`, sha, fingerprint, key);
    takeover = holder;
  }
  // the run is not done until it is archived: the archive first, then the graph
  if (app.runsDir) {
    try {
      run.raw = archiveFolder(app.runsDir, machine, folder, reduced, { sha256: sha, kind }, rawOf());
    } catch (e) {
      return refuse(`the archive could not be written: ${shortText(e instanceof Error ? e.message : String(e), 150)}`, sha, null);
    }
  }
  const project = projectOfRuns(app);
  let result: 'imported' | 'replaced' | 'unchanged';
  try {
    result = await withWrite(app.driver, async (tx): Promise<'imported' | 'replaced' | 'unchanged'> => {
      const have = await tx.one(`MATCH (r:Run {id: $k}) RETURN r.manifestSha256 AS sha`, { k: key });
      let out: 'imported' | 'replaced' | 'unchanged' = 'imported';
      if (have) {
        if (str(have['sha']) === sha) out = 'unchanged';
        else {
          await deleteRun(tx, key);
          out = 'replaced';
        }
      }
      if (out !== 'unchanged') await writeRun(tx, run, known.os, sha, project, c.now, runsProfileOf(app).tiers);
      // a folder that changed its run id leaves no run behind, and a folder that took a run over drops the row of the one that is gone
      if (prior && prior.state === 'imported' && prior.runKey && prior.runKey !== key && c.holders.get(prior.runKey) === id) await deleteRun(tx, prior.runKey);
      if (takeover) await tx.exec(`MATCH (f:RunFile {id: $h}) DELETE f`, { h: takeover });
      await upsertFile(tx, { machine, folder, state: 'imported', reason: null, sha, runKey: key, adapter: run.source, at: c.now, fingerprint });
      return out;
    });
  } catch (e) {
    return refuse(`could not be written: ${shortText(e instanceof Error ? e.message : String(e), 200)}`, sha);
  }
  if (prior && prior.runKey && prior.runKey !== key && c.holders.get(prior.runKey) === id) c.holders.delete(prior.runKey);
  if (takeover && app.runsDir) {
    const [hm, hf] = takeover.split('/');
    if (hm && hf) removeArchiveFolder(app.runsDir, hm, hf);
    c.priors.delete(takeover);
  }
  c.priors.set(id, { state: 'imported', sha, fp: fingerprint ?? '', reason: '', runKey: key });
  c.holders.set(key, id);
  return { kind: result, failures: result === 'unchanged' ? 0 : run.failures.length, bytes };
}

function summarise(inbox: string, missing: boolean, rows: { machine: string; folder: string; out: Outcome1 }[], left: number): ImportSummary {
  const s: ImportSummary = { inbox, inboxMissing: missing, seen: rows.length, imported: 0, replaced: 0, unchanged: 0, refused: [], failures: 0, left, message: '' };
  for (const r of rows) {
    if (r.out.kind === 'refused') s.refused.push({ machine: r.machine, folder: r.folder, reason: r.out.reason });
    else {
      s[r.out.kind]++;
      s.failures += r.out.failures;
    }
  }
  s.message = missing
    ? `run import: the inbox folder ${inbox} does not exist, nothing to read`
    : `run import: ${s.seen} folders in ${inbox}; ${s.imported} new, ${s.replaced} replaced, ${s.unchanged} unchanged, ${s.refused.length} refused${s.refused.length ? ` (${s.refused.map((r) => `${r.machine}/${r.folder}: ${r.reason}`).join('; ').slice(0, 400)})` : ''}${left > 0 ? `; ${left} more folders wait for the next pass (the time or size budget of one pass was used)` : ''}`;
  return s;
}

async function loadPriors(app: App): Promise<{ priors: Map<string, Prior>; holders: Map<string, string> }> {
  // ONE query for every folder's state and fingerprint (the sync asks every 30 s)
  const rows = await read(app, (tx) => tx.all(`MATCH (f:RunFile) RETURN f.id AS id, f.state AS state, f.manifestSha256 AS sha, f.fingerprint AS fp, f.reason AS reason, f.runKey AS rk`));
  const priors = new Map<string, Prior>();
  const holders = new Map<string, string>();
  for (const r of rows) {
    priors.set(str(r['id']), { state: str(r['state']), sha: str(r['sha']), fp: str(r['fp']), reason: str(r['reason']), runKey: str(r['rk']) });
    if (str(r['state']) === 'imported' && str(r['rk'])) holders.set(str(r['rk']), str(r['id']));
  }
  return { priors, holders };
}

/** Read the inbox. A second call with the same files changes nothing. `force` (a person asked) reads every folder again and has no budget. */
export const importRuns = (app: App, o: { force?: boolean } = {}): Promise<ImportSummary> => exclusive(app, () => importRunsNow(app, o.force === true));

async function importRunsNow(app: App, force: boolean): Promise<ImportSummary> {
  const inbox = inboxOf(app);
  const { folders, missing } = listInbox(inbox);
  const now = new Date().toISOString();
  const limits = limitsOf(app.config);
  const deadline = Date.now() + (app.config.runs_tick_budget_seconds ?? RUN_LIMIT_DEFAULTS.tickSeconds) * 1000;
  const byteBudget = (app.config.runs_tick_max_mb ?? RUN_LIMIT_DEFAULTS.tickMb) * 1024 * 1024;
  const { priors, holders } = await loadPriors(app);
  const present = new Set(folders.map((f) => `${shortText(f.machine, 60)}/${shortText(f.folder, 100)}`));
  const c: Ctx1 = { now, force, priors, holders, present };
  const salt = `${machinesOf(app.config).map((m) => m.name).join(',')}#${ADAPTERS_VERSION}`;
  const rows: { machine: string; folder: string; out: Outcome1 }[] = [];
  let spent = 0;
  let left = 0;
  // a folder whose archive could not be written goes to the back: it is tried once a pass, after the others, and cannot starve them
  const failedArchive = (f: { machine: string; folder: string }): boolean => (priors.get(`${shortText(f.machine, 60)}/${shortText(f.folder, 100)}`)?.reason ?? '').startsWith('the archive could not be written');
  const ordered = [...folders.filter((f) => !failedArchive(f)), ...folders.filter(failedArchive)];
  for (const [i, f] of ordered.entries()) {
    if (!force && rows.length > 0 && (Date.now() > deadline || spent > byteBudget)) {
      left = ordered.length - i;
      break;
    }
    const id = `${shortText(f.machine, 60)}/${shortText(f.folder, 100)}`;
    try {
      if (f.bad !== null) {
        rows.push({ machine: f.machine, folder: f.folder, out: await importFolder(app, f.machine, f.folder, null, f.bad, c, null) });
        continue;
      }
      // the machines the settings name and the adapter version are part of the fingerprint: a refusal that depended on them is read again when they change
      const fp = folderFingerprint(f.dir);
      const fingerprint = `${fp}#${salt}`;
      const prior = priors.get(id);
      // a refused duplicate is read again once the folder that holds its run id is gone from the inbox
      const releasable = prior?.state === 'refused' && prior.runKey !== '' && ((): boolean => { const h = holders.get(prior.runKey); return h !== undefined && !present.has(h); })();
      if (!force && prior && fp !== '' && prior.fp === fingerprint && !releasable && (!app.runsDir || prior.state !== 'imported' || isArchived(app.runsDir, f.machine, f.folder))) {
        // nothing in the folder changed since the last read: not read again
        rows.push({ machine: f.machine, folder: f.folder, out: prior.state === 'imported' ? { kind: 'unchanged', failures: 0, bytes: 0 } : { kind: 'refused', reason: prior.reason, bytes: 0 } });
        continue;
      }
      let files: FileSet | null = null;
      let err: string | null = null;
      try {
        files = readRunFolder(f.dir, limits);
      } catch (e) {
        err = e instanceof Refused ? e.message : `could not be read: ${shortText(e instanceof Error ? e.message : String(e), 200)}`;
      }
      const out = await importFolder(app, f.machine, f.folder, files, err, c, fingerprint);
      spent += out.bytes;
      rows.push({ machine: f.machine, folder: f.folder, out });
    } catch (e) {
      // the last net: whatever went wrong with this folder, the ones after it are still read
      const reason = shortText(`could not be imported: ${e instanceof Error ? e.message : String(e)}`, 300);
      try {
        await withWrite(app.driver, (tx) => upsertFile(tx, { machine: shortText(f.machine, 60), folder: shortText(f.folder, 100), state: 'refused', reason, sha: null, runKey: null, adapter: null, at: now, fingerprint: null }));
      } catch {
        /* the database itself is down: the next pass tries again */
      }
      rows.push({ machine: f.machine, folder: f.folder, out: { kind: 'refused', reason, bytes: 0 } });
    }
  }
  // a refused folder that is gone from the inbox is no longer something to act on
  await withWrite(app.driver, (tx) => tx.exec(`MATCH (f:RunFile {state: 'refused'}) WHERE NOT f.id IN $present DELETE f`, { present: [...present] }));
  await linkRuns(app);
  return summarise(inbox, missing, rows, left);
}

// ───────────── the rebuild ─────────────

export const REBUILD_MARK = '!rebuild';

export interface RebuildOptions {
  /** Folders (machine/folder) the owner gives up: imported before, not in the archive any more. Each must really be missing. */
  acceptLoss?: string[];
  /** For the test: called after each folder is written (may throw to stop the rebuild part way). */
  afterFolder?: (written: number) => void | Promise<void>;
}

/**
 * Wipe every observation and read the archive again (design 2.4), in small steps that do not hold the tracker's write lock:
 *  1. the WHOLE archive is read and checked first, one folder at a time (every file hashed): an unreadable or unfinished folder, a run id held by
 *     two folders, or a folder the graph imported that the archive lacks (unless named in `acceptLoss`) refuses the rebuild and changes nothing;
 *  2. a marker row (`!rebuild`, state `rebuilding`) is written, then the observations are deleted in batches and every folder is written in its
 *     own transaction. A failure part way leaves the marker: the graph is CLEARLY INCOMPLETE (the doctor and every read say so) and running the
 *     rebuild again finishes it (the archive is intact, the marker is cleared at the end);
 *  3. one short `mutate` leaves the Change row (who, the owner's word, the losses accepted).
 * Owner only. Judgements (the cause of a run) are not touched: they hang on the run's key, not on a node that is deleted here.
 */
export function rebuildObservations(app: App, caller: Caller, note?: string, opts: RebuildOptions = {}): Promise<ImportSummary> {
  return exclusive(app, async () => {
    if (!app.runsDir) throw new Refused('this tracker keeps no run archive (no data folder)');
    if (!isOwnerBy(caller.by)) throw new Refused('only the owner can wipe and rebuild the run observations (the orchestrator, on the owner\'s word, as "owner, by comment")');
    // the same refusals the Change row at the end would make, BEFORE anything is changed
    checkByAllowed(checkCaller(caller).by, caller.transport, caller.action);
    const runsDir = app.runsDir;
    const limits = limitsOf(app.config);
    const names = listArchive(runsDir);
    const problems: string[] = [];
    const seen = new Map<string, string>();
    for (const n of names) {
      const m = machinesOf(app.config).find((x) => x.name === n.machine);
      if (!m) {
        problems.push(`${n.machine}/${n.folder}: the machine is not in the settings`);
        continue;
      }
      const a = readArchived(runsDir, n.machine, n.folder, limits);
      if (a.files === null || a.identity === null) {
        problems.push(`${n.machine}/${n.folder}: ${a.reason ?? 'unreadable'}`);
        continue;
      }
      try {
        const p = prepare(app, n.machine, n.folder, a.files, { sha: a.identity.sha256 });
        const k = runKey(p.run.machine, p.run.runId);
        const other = seen.get(k);
        if (other !== undefined) problems.push(`${n.machine}/${n.folder}: the run id ${shortText(p.run.runId, 60)} is also in ${other}`);
        else seen.set(k, `${n.machine}/${n.folder}`);
      } catch (e) {
        problems.push(`${n.machine}/${n.folder}: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (problems.length >= 20) break;
    }
    // what the graph imported and the archive no longer has: named by name, never by a count
    const inArchive = new Set(names.map((n) => `${n.machine}/${n.folder}`));
    const importedIds = (await read(app, (tx) => tx.all(`MATCH (f:RunFile {state: 'imported'}) RETURN f.id AS id ORDER BY id`))).map((r) => str(r['id']));
    const missing = importedIds.filter((x) => !inArchive.has(x));
    const accepted = (opts.acceptLoss ?? []).map((x) => x.trim()).filter(Boolean);
    for (const a of accepted) if (!missing.includes(a)) problems.push(`--accept-loss ${shortText(a, 80)}: that folder is not missing from the archive`);
    const unaccepted = missing.filter((x) => !accepted.includes(x));
    if (unaccepted.length > 0) problems.push(`the archive lacks ${unaccepted.slice(0, 5).join(', ')}${unaccepted.length > 5 ? ` and ${unaccepted.length - 5} more` : ''}, which the graph imported: restore them, or give them up with --accept-loss "${unaccepted.slice(0, 3).join(',')}"`);
    if (problems.length > 0) throw new Refused(`the rebuild was refused and nothing was changed: ${problems.slice(0, 5).join('; ')}${problems.length > 5 ? `; and ${problems.length - 5} more` : ''}`);
    const now = new Date().toISOString();
    const project = projectOfRuns(app);
    const mark = (reason: string): Promise<void> => withWrite(app.driver, (tx) => upsertFile(tx, { machine: REBUILD_MARK, folder: '', state: 'rebuilding' as 'imported', reason, sha: null, runKey: null, adapter: null, at: now, fingerprint: null }));
    await mark(`a rebuild by ${caller.by} started ${now.slice(0, 16)} and did not finish: run it again (dragsilk tests import --rebuild --owner-word "...")`);
    for (;;) {
      const n = await withWrite(app.driver, async (tx) => Number((await tx.one(`MATCH (n) WHERE any(l IN labels(n) WHERE l IN $labels) AND coalesce(n.id, '') <> $mark WITH n LIMIT 2000 DETACH DELETE n RETURN count(*) AS c`, { labels: [...OBSERVATION_LABELS], mark: `${REBUILD_MARK}/` }))?.['c'] ?? 0));
      if (n === 0) break;
    }
    const rows: { machine: string; folder: string; out: Outcome1 }[] = [];
    for (const [i, n] of names.entries()) {
      const a = readArchived(runsDir, n.machine, n.folder, limits);
      const m = machinesOf(app.config).find((x) => x.name === n.machine)!;
      const p = prepare(app, n.machine, n.folder, a.files!, { sha: a.identity!.sha256 });
      // the raw record comes from the identity file; the raw file itself is never read by a rebuild
      p.run.raw = validRaw(a.identity!.raw);
      await withWrite(app.driver, async (tx) => {
        await writeRun(tx, p.run, m.os, p.sha, project, now, runsProfileOf(app).tiers);
        await upsertFile(tx, { machine: n.machine, folder: n.folder, state: 'imported', reason: null, sha: p.sha, runKey: runKey(p.run.machine, p.run.runId), adapter: p.run.source, at: now, fingerprint: null });
      });
      rows.push({ machine: n.machine, folder: n.folder, out: { kind: 'imported', failures: p.run.failures.length, bytes: 0 } });
      await opts.afterFolder?.(i + 1);
    }
    await withWrite(app.driver, (tx) => tx.exec(`MATCH (f:RunFile {id: $id}) DELETE f`, { id: `${REBUILD_MARK}/` }));
    await mutate(app, caller, async (_tx, ctx): Promise<Outcome> => {
      ownerOnly(ctx, 'wipe and rebuild the run observations');
      return { action: 'runs.rebuild', summary: `${ctx.by} rebuilt the run observations from the archive (${names.length} run folders${accepted.length ? `, gave up ${accepted.length} lost` : ''})${note ? `: ${note}` : ''}`, ...(accepted.length ? { to: JSON.stringify({ lost: accepted }) } : {}), touched: [] };
    });
    await linkRuns(app);
    const s = summarise(runsDir, false, rows, 0);
    s.message = s.message.replace('run import:', 'run rebuild from the archive:') + (accepted.length ? `; gave up the lost folders ${accepted.join(', ')}` : '');
    return s;
  });
}

// ───────────── raw reports for runs archived before they were kept ─────────────

export interface RawMissingSummary {
  added: number;
  noInboxFolder: number;
  inboxChanged: number;
  /** The folders (machine/folder) whose files in the inbox are not the ones that were imported. */
  changed: string[];
  overLimit: number;
  alreadyHave: number;
  message: string;
}

/**
 * `dragsilk tests archive-raw --missing`: for every archived run with no raw file (archived before raw reports were kept, or over a limit that is
 * larger now), when its folder is still in the inbox and holds the very files that were imported (same SHA-256), write the raw file and add the
 * `raw` field to that folder's identity file (one atomic rename; the identity is the only archived file that changes, and the reduced files are
 * not touched), and the raw record on the run. It only adds: it never rewrites a raw file, never touches a run whose inbox folder changed, and
 * never deletes. Open to agents like a plain import (it adds what the owner decided to keep).
 */
export function addMissingRaw(app: App): Promise<RawMissingSummary> {
  return exclusive(app, async () => {
    if (!app.runsDir) throw new Refused('this tracker keeps no run archive (no data folder)');
    const runsDir = app.runsDir;
    const inbox = inboxOf(app);
    const limits = limitsOf(app.config);
    const limit = app.config.runs_raw_max_mb ?? RAW_LIMIT_DEFAULT_MB;
    const now = new Date().toISOString();
    const s: RawMissingSummary = { added: 0, noInboxFolder: 0, inboxChanged: 0, changed: [], overLimit: 0, alreadyHave: 0, message: '' };
    const inboxDirs = new Map(listInbox(inbox).folders.filter((f) => f.bad === null).map((f) => [`${f.machine}/${f.folder}`, f.dir]));
    const rows = await read(app, (tx) => tx.all(`MATCH (f:RunFile {state: 'imported'}) RETURN f.id AS id, f.runKey AS rk`));
    const keyOf = new Map(rows.map((r) => [str(r['id']), str(r['rk'])]));
    for (const n of listArchive(runsDir)) {
      const dir = join(runsDir, n.machine, n.folder);
      const id = readIdentity(dir, 1024 * 1024);
      if (id === null) continue;
      const have = validRaw(id.raw);
      if (have?.state === 'kept') {
        s.alreadyHave++;
        continue;
      }
      const from = inboxDirs.get(`${n.machine}/${n.folder}`);
      if (from === undefined) {
        s.noInboxFolder++;
        continue;
      }
      let files: FileSet;
      try {
        files = readRunFolder(from, limits);
      } catch {
        s.inboxChanged++;
        continue;
      }
      // the files must be the ones that were imported: the record's own hash (reduceFiles is the check the import itself makes)
      let same = files.has(RUN_RECORD_FILE) && identitySha(files) === id.sha256;
      if (same) {
        try {
          reduceFiles(files);
        } catch {
          same = false;
        }
      }
      if (!same) {
        s.inboxChanged++;
        s.changed.push(`${n.machine}/${n.folder}`);
        continue;
      }
      const built = buildRaw(files, rawLimitBytes(app.config), limit, now);
      if (built.zst === null) {
        s.overLimit++;
        if (have?.state === 'over-limit' && have.limitMb === limit) continue;
      } else writeAtomic(join(dir, RAW_FILE), built.zst);
      writeIdentity(dir, { ...id, raw: built.record });
      const key = keyOf.get(`${n.machine}/${n.folder}`);
      if (key) await withWrite(app.driver, (tx) => setRunRaw(tx, key, built.record));
      if (built.zst !== null) s.added++;
    }
    s.message = `raw reports: ${s.added} added; ${s.alreadyHave} already had one; ${s.noInboxFolder} have no folder in the inbox any more; ${s.inboxChanged} changed in the inbox since they were imported (left alone${s.changed.length ? `: ${s.changed.slice(0, 10).join(', ')}${s.changed.length > 10 ? ' and more' : ''}` : ''}); ${s.overLimit} over the limit of ${limit} MB (setting runs_raw_max_mb)`;
    return s;
  });
}
