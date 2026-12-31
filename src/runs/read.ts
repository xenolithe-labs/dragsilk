// The reads of the run observations (test knowledge S1): the list of runs, one run, and the "as of" line every read starts with.
// Nothing here writes. A run with no cause is "not classified"; it is never counted as product or test (design 1.4).
import { inboxOf, machinesOf } from './import.ts';
import { read, type App } from '../graph/core.ts';
import { bad } from '../graph/errors.ts';
import type { Row, Tx } from '../graph/tx.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const num = (v: unknown): number | null => (v == null ? null : Number(v));
const strOrNull = (v: unknown): string | null => (v == null || v === '' ? null : String(v));

export const FAILED_RESULTS = ['failed', 'killed', 'crashed'];

/** A `since` that came over the wire: a date or an ISO time, never anything else (the server checks what the command line already checked). */
export function checkSince(v: string | null | undefined): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}(?:T[\d:.]{1,20}Z?)?$/.test(v) || !Number.isFinite(Date.parse(v.length === 10 ? `${v}T00:00:00.000Z` : v.endsWith('Z') ? v : `${v}Z`))) return bad(`"since" "${v.slice(0, 40)}" is not a date (2026-12-01) or an ISO time`);
  return v;
}

export interface MachineAsOf {
  machine: string;
  newestRunAt: string | null;
  tool: string | null;
  level: string | null;
  commit: string | null;
  tree: string | null;
}
export interface AsOf {
  inbox: string;
  runs: number;
  lastImportAt: string | null;
  machines: MachineAsOf[];
  notRecorded: string[];
}

/** What S1 does not record, in every answer (design 5.4: "as of", "not recorded"). */
export const NOT_RECORDED_S1 = [
  'cases of the tiers that write stage lines only (no per-case file exists for them today)',
  'the tree and whether the checkout was clean, for proof runs (their record does not hold them)',
  'the work item of a run',
];

export async function asOf(app: App, tx: Tx): Promise<AsOf> {
  const rows = await tx.all(`MATCH (r:Run) WITH r.machine AS m, r ORDER BY r.startedAt DESC WITH m, collect(r)[0] AS n RETURN m, n.startedAt AS at, n.tool AS tool, n.level AS level, n.commit AS commit, n.tree AS tree`);
  const byMachine = new Map(rows.map((r) => [str(r['m']), r]));
  const names = [...new Set([...machinesOf(app.config).map((m) => m.name), ...byMachine.keys()])];
  const total = Number((await tx.one(`MATCH (r:Run) RETURN count(r) AS c`))?.['c'] ?? 0);
  const unfinished = (await tx.one(`MATCH (f:RunFile {id: '!rebuild/'}) RETURN f.reason AS r`))?.['r'];
  const imp = await tx.one(`MATCH (r:Run) RETURN max(r.importedAt) AS at`);
  return {
    inbox: inboxOf(app),
    runs: total,
    lastImportAt: strOrNull(imp?.['at']),
    machines: names.map((m) => {
      const r = byMachine.get(m);
      return { machine: m, newestRunAt: r ? strOrNull(r['at']) : null, tool: r ? strOrNull(r['tool']) : null, level: r ? strOrNull(r['level']) : null, commit: r ? strOrNull(r['commit']) : null, tree: r ? strOrNull(r['tree']) : null };
    }),
    notRecorded: typeof unfinished === 'string' ? [`THE RUNS BELOW ARE INCOMPLETE: ${unfinished}`, ...NOT_RECORDED_S1] : NOT_RECORDED_S1,
  };
}

export interface CauseOut {
  class: string;
  /** `run`, `stage <id>`, or `signature <sig>` (with the stage when it names one). */
  scope: string;
  stage: string | null;
  signature: string | null;
  bug: string | null;
  note: string | null;
  by: string;
  at: string;
}

const causeOf = (p: Row): CauseOut => ({
  class: str(p['class']),
  scope: p['signature'] ? `signature ${str(p['signature'])}${p['stage'] ? ` in ${str(p['stage'])}` : ''}` : p['stage'] ? `stage ${str(p['stage'])}` : 'run',
  stage: strOrNull(p['stage']),
  signature: strOrNull(p['signature']),
  bug: strOrNull(p['bug']),
  note: strOrNull(p['note']),
  by: str(p['by']),
  at: str(p['at']),
});

export interface RunRowOut {
  id: string;
  machine: string;
  runId: string;
  tool: string;
  level: string;
  result: string;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  commit: string | null;
  tree: string | null;
  dirty: boolean | null;
  failedStage: string | null;
  failedAt: string | null;
  narrowed: string[];
  workers: number | null;
  timeToFirstFailureMs: number | null;
  project: string | null;
  /** The cause that settles the run (the run's own, else the one on its failed stage); null = not classified. */
  cause: CauseOut | null;
  /** The raw report file (names, sizes and the hash only): `kept`, `over-limit`, or `none` (archived before raw reports were kept). */
  rawState: 'kept' | 'over-limit' | 'none';
  rawBytes: number | null;
  rawWholeBytes: number | null;
  rawSha256: string | null;
  rawFiles: { name: string; bytes: number }[];
  rawAt: string | null;
}

const rowOf = (r: Row, cause: CauseOut | null): RunRowOut => ({
  id: str(r['id']),
  machine: str(r['machine']),
  runId: str(r['runId']),
  tool: str(r['tool']),
  level: str(r['level']),
  result: str(r['result']),
  startedAt: str(r['startedAt']),
  finishedAt: strOrNull(r['finishedAt']),
  durationMs: num(r['durationMs']),
  commit: strOrNull(r['commit']),
  tree: strOrNull(r['tree']),
  dirty: typeof r['dirty'] === 'boolean' ? r['dirty'] : null,
  failedStage: strOrNull(r['failedStage']),
  failedAt: strOrNull(r['failedAt']),
  narrowed: ((r['narrowed'] as unknown[] | null) ?? []).map(str),
  workers: num(r['workers']),
  timeToFirstFailureMs: num(r['timeToFirstFailureMs']),
  project: strOrNull(r['project']),
  cause,
  rawState: r['rawState'] === 'kept' || r['rawState'] === 'over-limit' ? r['rawState'] : 'none',
  rawBytes: num(r['rawBytes']),
  rawWholeBytes: num(r['rawWholeBytes']),
  rawSha256: strOrNull(r['rawSha256']),
  rawFiles: ((r['rawFileNames'] as unknown[] | null) ?? []).map((n, i) => ({ name: str(n), bytes: Number(((r['rawFileSizes'] as unknown[] | null) ?? [])[i] ?? 0) })),
  rawAt: strOrNull(r['rawAt']),
});

/** The causes of every run, by run key: [machine/runId] → judgements. */
async function causesByRun(tx: Tx): Promise<Map<string, CauseOut[]>> {
  const out = new Map<string, CauseOut[]>();
  for (const r of await tx.all(`MATCH (j:Judgement {kind: 'run-cause'}) RETURN properties(j) AS p ORDER BY j.at`)) {
    const p = r['p'] as Row;
    const k = `${str(p['machine'])}/${str(p['runId'])}`;
    (out.get(k) ?? out.set(k, []).get(k)!).push(causeOf(p));
  }
  return out;
}

/** The cause that settles a run: its own, else the one on its failed stage. */
export function settling(run: { failedStage: string | null }, causes: CauseOut[]): CauseOut | null {
  return causes.find((c) => c.stage === null && c.signature === null) ?? (run.failedStage ? (causes.find((c) => c.stage === run.failedStage && c.signature === null) ?? null) : null);
}

export interface RunFilter {
  since?: string | null;
  level?: string | null;
  machine?: string | null;
  failed?: boolean | null;
  unclassified?: boolean | null;
  project?: string | null;
  limit?: number | null;
}

export interface RunsList {
  asOf: AsOf;
  rows: RunRowOut[];
  total: number;
  wallMs: number;
  message: string | null;
}

export async function runsList(app: App, f0: RunFilter): Promise<RunsList> {
  const f = { ...f0, since: checkSince(f0.since) };
  return read(app, async (tx) => {
    const rows = await tx.all(
      `MATCH (r:Run)
       WHERE ($since IS NULL OR r.startedAt >= $since) AND ($level IS NULL OR r.level = $level) AND ($machine IS NULL OR r.machine = $machine)
         AND ($project IS NULL OR r.project = $project) AND (NOT $failed OR r.result IN $bad)
       RETURN properties(r) AS r ORDER BY r.startedAt DESC`,
      { since: f.since ?? null, level: f.level ?? null, machine: f.machine ?? null, project: f.project ?? null, failed: f.failed === true, bad: FAILED_RESULTS },
    );
    const causes = await causesByRun(tx);
    let out = rows.map((x) => {
      const r = x['r'] as Row;
      return rowOf(r, settling({ failedStage: strOrNull(r['failedStage']) }, causes.get(str(r['id'])) ?? []));
    });
    if (f.unclassified) out = out.filter((r) => FAILED_RESULTS.includes(r.result) && r.cause === null);
    const total = out.length;
    const wallMs = out.reduce((s, r) => s + (r.durationMs ?? 0), 0);
    const a = await asOf(app, tx);
    return { asOf: a, rows: out.slice(0, Math.max(1, Math.min(f.limit ?? 50, 1000))), total, wallMs, message: a.runs === 0 ? 'no runs have been imported yet (the inbox is read by the next sync, or: dragsilk tests import)' : total === 0 ? 'no runs match' : null };
  });
}

export interface StageRowOut {
  stage: string;
  tier: string;
  status: string;
  whyKind: string | null;
  whyText: string | null;
  startedAt: string | null;
  durationMs: number | null;
  queueMs: number | null;
  failedAt: string | null;
  countsRecorded: boolean;
  ran: number | null;
  passed: number | null;
  failed: number | null;
  skipped: number | null;
  flaky: number | null;
  heldFailing: number | null;
}
export interface FailureRowOut {
  stage: string;
  tier: string;
  file: string;
  title: string;
  project: string;
  outcome: string;
  errorLine: string;
  signature: string;
  attempt: number;
  durationMs: number | null;
  retriedBy: string | null;
  pixels: number | null;
  ratio: number | null;
}
export interface RunPage {
  asOf: AsOf;
  run: RunRowOut;
  stages: StageRowOut[];
  failures: FailureRowOut[];
  causes: CauseOut[];
  commitKnown: boolean;
  source: string;
  failuresCapped: number;
  notRecorded: string[];
  archiveFolder: string | null;
  rawSince: string | null;
}

/** `<run>` is `machine/runId` or a prefix of a run id that names exactly one run. Null when none; a refusal (BAD_INPUT) when several. */
export async function findRun(tx: Tx, machine: string | null, runId: string): Promise<Row | null> {
  const exact = machine ? await tx.one(`MATCH (r:Run {id: $id}) RETURN properties(r) AS r`, { id: `${machine}/${runId}` }) : null;
  if (exact) return exact['r'] as Row;
  const rows = await tx.all(`MATCH (r:Run) WHERE ($m IS NULL OR r.machine = $m) AND (r.runId = $q OR r.runId STARTS WITH $q) RETURN properties(r) AS r ORDER BY r.startedAt DESC LIMIT 6`, { m: machine, q: runId });
  const exactId = rows.filter((x) => str((x['r'] as Row)['runId']) === runId);
  const pool = exactId.length > 0 ? exactId : rows;
  if (pool.length > 1) return bad(`"${runId.slice(0, 60)}" names more than one run (${pool.slice(0, 5).map((x) => str((x['r'] as Row)['id'])).join(', ')}); give machine/runId`);
  return pool[0] ? (pool[0]['r'] as Row) : null;
}

export async function runPage(app: App, machine: string | null, runId: string): Promise<RunPage | null> {
  return read(app, async (tx) => {
    const r = await findRun(tx, machine, runId);
    if (!r) return null;
    const key = str(r['id']);
    const stages = await tx.all(`MATCH (s:StageResult)-[:PART_OF]->(:Run {id: $k}) RETURN properties(s) AS s ORDER BY s.position`, { k: key });
    const failures = await tx.all(`MATCH (f:Failure {runKey: $k}) RETURN properties(f) AS f ORDER BY f.stage, f.id`, { k: key });
    const causes = (await causesByRun(tx)).get(key) ?? [];
    const commitKnown = (await tx.one(`MATCH (:Run {id: $k})-[:AT_COMMIT]->(:Commit) RETURN 1 AS x`, { k: key })) !== null;
    const a = await asOf(app, tx);
    const folder = await tx.one(`MATCH (f:RunFile {state: 'imported', runKey: $k}) RETURN f.id AS id`, { k: key });
    const since = await tx.one(`MATCH (r:Run) WHERE r.rawAt IS NOT NULL AND r.rawState = 'kept' RETURN min(r.rawAt) AS at`);
    const notRecorded = [...(strOrNull(r['tree']) ? [] : ['tree (not in this record)']), ...(typeof r['dirty'] === 'boolean' ? [] : ['whether the checkout was clean (not in this record)'])];
    return {
      asOf: a,
      run: rowOf(r, settling({ failedStage: strOrNull(r['failedStage']) }, causes)),
      stages: stages.map((x) => {
        const s = x['s'] as Row;
        const rec = s['countsRecorded'] === true;
        return { stage: str(s['stage']), tier: str(s['tier']), status: str(s['status']), whyKind: strOrNull(s['whyKind']), whyText: strOrNull(s['whyText']), startedAt: strOrNull(s['startedAt']), durationMs: num(s['durationMs']), queueMs: num(s['queueMs']), failedAt: strOrNull(s['failedAt']), countsRecorded: rec, ran: rec ? num(s['ran']) : null, passed: rec ? num(s['passed']) : null, failed: rec ? num(s['failed']) : null, skipped: rec ? num(s['skipped']) : null, flaky: s['flaky'] == null ? null : num(s['flaky']), heldFailing: rec ? num(s['heldFailing']) : null };
      }),
      failures: failures.map((x) => {
        const f = x['f'] as Row;
        return { stage: str(f['stage']), tier: str(((tierOfStage(stages, str(f['stage']))))), file: str(f['file']), title: str(f['title']), project: str(f['project']), outcome: str(f['outcome']), errorLine: str(f['errorLine']), signature: str(f['signature']), attempt: Number(f['attempt'] ?? 0), durationMs: num(f['durationMs']), retriedBy: strOrNull(f['retriedBy']), pixels: num(f['pixels']), ratio: f['ratio'] == null ? null : Number(f['ratio']) };
      }),
      causes,
      commitKnown,
      source: str(r['source']),
      failuresCapped: Number(r['failuresCapped'] ?? 0),
      notRecorded,
      archiveFolder: strOrNull(folder?.['id']),
      rawSince: strOrNull(since?.['at'])?.slice(0, 10) ?? null,
    };
  });
}

function tierOfStage(stages: Row[], id: string): string {
  const s = stages.find((x) => str((x['s'] as Row)['stage']) === id);
  return s ? str((s['s'] as Row)['tier']) : '';
}
