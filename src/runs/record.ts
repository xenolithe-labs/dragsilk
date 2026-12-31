// The run record reader (FORMATS.md section 4): one file per run, `<runs_inbox>/<machine>/<run-id>/dragsilk-run.json`, format 1. The reader
// checks the JSON against the schema below (the file `schema/run.schema.json` is generated from it), cleans its text, maps snake case to
// `NRun`, fills `signature` and the stage positions, and applies the failure cap. It knows no tool: a project whose own files look different
// converts them on its own side. Nothing here reads a file from disk (files.ts does) and nothing is half-read: a record that does not pass is
// refused whole, with one plain line.
import { z } from 'zod';
import { pathProblem } from '../git/safe.ts';
import { RAW_NAME } from './raw.ts';
import { errorLine, sha256, shortText, signatureOf } from './text.ts';
import { Refused, RUN_RESULTS, type FileSet, type NFailure, type NRun, type NStage } from './types.ts';

/** The file name of a run record, and the format this build reads. */
export const RUN_RECORD_FILE = 'dragsilk-run.json';
export const RUN_FORMAT = 1;
/** What `NRun.source` says for a run read from a record. */
export const RUN_RECORD_SOURCE = `run-record-${RUN_FORMAT}`;
/** At most this many failures of one stage are stored; the rest are counted in `failures_capped`. */
export const FAILURE_CAP = 200;
/** The most a record may hold (the setting `runs_max_file_mb` can only lower it). */
export const MAX_RECORD_BYTES = 16 * 1024 * 1024;
export const MAX_ATTACHMENTS = 100;
const MAX_STAGES = 200;
const MAX_FAILURES = 40_000;

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const MACHINE = /^[a-z0-9][a-z0-9-]{0,19}$/;
const STAGE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const WORD = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SHA40 = /^[0-9a-f]{40}$/;
export const STAGE_STATUSES = ['planned', 'running', 'passed', 'failed', 'skipped', 'killed', 'not-reached'] as const;
export const FAILURE_OUTCOMES = ['failed', 'timed-out', 'flaky', 'differs', 'errored'] as const;
export const ATTACHMENT_KINDS = ['report', 'log', 'picture', 'other'] as const;

const word = z.string().regex(WORD, { error: 'must be one lower-case word of at most 40 characters' });
const stageId = z.string().regex(STAGE_ID, { error: 'is not a plain stage id' });
const isoTime = z.string().max(40).refine((s) => /^\d{4}-\d\d-\d\d[T ]/.test(s) && Number.isFinite(Date.parse(s)), { error: 'is not a date and time' });
const ms = z.number().int().min(0).nullable();
const sha40 = z.string().regex(SHA40, { error: 'is not a 40 character commit id' }).nullable();

const Counts = z.strictObject({
  ran: z.number().int().min(0),
  passed: z.number().int().min(0),
  failed: z.number().int().min(0),
  skipped: z.number().int().min(0),
  flaky: z.number().int().min(0),
  held_failing: z.number().int().min(0).nullable().optional(),
});
const Stage = z.strictObject({
  stage: stageId,
  label: z.string().max(60).default(''),
  tier: word,
  status: z.enum(STAGE_STATUSES),
  why_kind: z.string().max(40).nullable().optional(),
  why_text: z.string().max(500).nullable().optional(),
  started_at: isoTime.nullable().optional(),
  duration_ms: ms.optional(),
  queue_ms: ms.optional(),
  failed_at: z.string().max(200).nullable().optional(),
  detail: z.string().max(500).nullable().optional(),
  counts: Counts.nullable().optional(),
  flaky_only: z.number().int().min(0).nullable().optional(),
});
const Failure = z.strictObject({
  stage: stageId,
  label: z.string().max(60).default(''),
  tier: word,
  file: z.string().max(1024),
  title: z.string().max(500),
  project: z.string().max(100).default(''),
  outcome: z.enum(FAILURE_OUTCOMES),
  duration_ms: ms.optional(),
  retried_by: z.string().max(100).nullable().optional(),
  error_line: z.string().max(500),
  signature: z.string().max(100).optional(),
  /** 1 is the first attempt (the run's own count; NFailure.attempt counts from 0). */
  attempt: z.number().int().min(1),
  pixels: z.number().int().min(0).nullable().optional(),
  ratio: z.number().min(0).nullable().optional(),
  at: isoTime.nullable().optional(),
});
const Attachment = z.strictObject({ name: z.string().regex(RAW_NAME, { error: 'is not a plain file name' }), kind: z.enum(ATTACHMENT_KINDS) });

export const RunRecordSchema = z.strictObject({
  format: z.literal(RUN_FORMAT, { error: `must be ${RUN_FORMAT}: this version reads run format ${RUN_FORMAT}` }),
  run_id: z.string().regex(ID, { error: 'is not a plain run id' }),
  machine: z.string().regex(MACHINE, { error: 'is not a plain machine name' }).optional(),
  tool: word,
  level: word,
  mode: z.string().max(40).nullable().optional(),
  commit: sha40.optional(),
  tree: sha40.optional(),
  dirty: z.boolean().nullable().optional(),
  started_at: isoTime,
  finished_at: isoTime.nullable().optional(),
  duration_ms: ms.optional(),
  result: z.enum(RUN_RESULTS),
  narrowed: z.array(z.string().max(200)).max(50).optional(),
  tiers_asked: z.array(word).max(50).optional(),
  workers: z.number().int().min(0).nullable().optional(),
  time_to_first_failure_ms: ms.optional(),
  failed_stage: stageId.nullable().optional(),
  failed_at: z.string().max(200).nullable().optional(),
  load: z
    .strictObject({ stalls: z.number().int().min(0), oom_kills: z.number().int().min(0), min_mem_available_kib: z.number().int().min(0).nullable().optional() })
    .nullable()
    .optional(),
  line: z.string().max(300).nullable().optional(),
  stages: z.array(Stage).max(MAX_STAGES),
  failures: z.array(Failure).max(MAX_FAILURES).optional(),
  failures_capped: z.number().int().min(0).optional(),
  attachments: z.array(Attachment).max(MAX_ATTACHMENTS).optional(),
});
export type RunRecord = z.infer<typeof RunRecordSchema>;

/** Keys that start with `x-` are the writer's own data: dropped anywhere, before the schema looks. */
function withoutExtensions(v: unknown, depth = 0): unknown {
  if (depth > 6) return v;
  if (Array.isArray(v)) return v.map((x) => withoutExtensions(x, depth + 1));
  if (typeof v === 'object' && v !== null) return Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('x-')).map(([k, x]) => [k, withoutExtensions(x, depth + 1)]));
  return v;
}

function parseJson(bytes: Buffer): unknown {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch (e) {
    throw new Refused(`${RUN_RECORD_FILE} is not valid JSON (${shortText((e as Error).message, 80)})`);
  }
}

/** The names of the attachments a record lists, checked as plain names (a bad record gives none: the import refuses it with its reason). */
export function attachmentNames(bytes: Buffer): string[] {
  try {
    const v = JSON.parse(bytes.toString('utf8')) as { attachments?: { name?: unknown }[] };
    const out: string[] = [];
    for (const a of Array.isArray(v.attachments) ? v.attachments.slice(0, MAX_ATTACHMENTS) : []) {
      const n = a?.name;
      if (typeof n === 'string' && RAW_NAME.test(n) && !n.includes('..') && n !== RUN_RECORD_FILE && !out.includes(n)) out.push(n);
    }
    return out;
  } catch {
    return [];
  }
}

/** What the reader needs to know about where the record lies. */
export interface RecordContext {
  /** The machine folder the record lies in. */
  machine: string;
  /** The run folder the record lies in. */
  folder: string;
  repo: string;
}

const iso = (s: string): string => new Date(Date.parse(s)).toISOString();
const isoOrNull = (s: string | null | undefined): string | null => (s == null ? null : iso(s));

/** Read the record of one run folder into a run, or throw `Refused` with one plain line. */
export function readRunRecord(files: FileSet, ctx: RecordContext): NRun {
  const bytes = files.get(RUN_RECORD_FILE);
  if (!bytes) throw new Refused(`the folder holds no ${RUN_RECORD_FILE}`);
  const raw = parseJson(bytes);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Refused(`${RUN_RECORD_FILE} is not an object`);
  const format = (raw as Record<string, unknown>)['format'];
  if (format !== RUN_FORMAT) throw new Refused(`${RUN_RECORD_FILE} has format ${typeof format === 'number' || typeof format === 'string' ? shortText(String(format), 20) : 'none'}; this tracker reads run format ${RUN_FORMAT} only`);
  const parsed = RunRecordSchema.safeParse(withoutExtensions(raw));
  if (!parsed.success) {
    const i = parsed.error.issues[0]!;
    throw new Refused(`${RUN_RECORD_FILE} is not in the expected shape: ${i.path.join('.') || '(top)'}: ${shortText(i.message, 120)}`);
  }
  const r = parsed.data;
  if (r.run_id !== ctx.folder) throw new Refused(`run_id ${errorLine(r.run_id, 60)} is not the folder name (${errorLine(ctx.folder, 60)})`); // quoted record text goes through the same redaction as an error line
  if (r.machine !== undefined && r.machine !== ctx.machine) throw new Refused(`machine ${shortText(r.machine, 30)} is not the machine folder (${shortText(ctx.machine, 30)})`);
  const stages: NStage[] = r.stages.map((s, i) => ({
    stage: s.stage,
    label: shortText(s.label, 60),
    tier: s.tier,
    status: s.status,
    whyKind: s.why_kind ? shortText(s.why_kind, 40) : null,
    whyText: s.why_text ? shortText(s.why_text, 500) : null,
    startedAt: isoOrNull(s.started_at),
    durationMs: s.duration_ms ?? null,
    queueMs: s.queue_ms ?? null,
    failedAt: s.failed_at ? shortText(s.failed_at, 200) : null,
    detail: s.detail ? shortText(s.detail, 500) : null,
    counts: s.counts ? { ran: s.counts.ran, passed: s.counts.passed, failed: s.counts.failed, skipped: s.counts.skipped, flaky: s.counts.flaky, heldFailing: s.counts.held_failing ?? null } : null,
    flakyOnly: s.flaky_only ?? null,
    position: i,
  }));
  const failures: NFailure[] = [];
  let capped = r.failures_capped ?? 0;
  const perStage = new Map<string, number>();
  for (const f of r.failures ?? []) {
    const n = perStage.get(f.stage) ?? 0;
    perStage.set(f.stage, n + 1);
    if (n >= FAILURE_CAP) {
      capped++;
      continue;
    }
    const bad = pathProblem(f.file);
    if (bad !== null) throw new Refused(`a failure file "${errorLine(f.file, 60)}" ${bad}`); // redacted like an error line: the reason reaches the doctor line
    const line = errorLine(f.error_line, 500);
    failures.push({
      stage: f.stage,
      label: shortText(f.label, 60),
      tier: f.tier,
      file: f.file,
      title: shortText(f.title, 500),
      project: shortText(f.project, 100),
      outcome: f.outcome,
      durationMs: f.duration_ms ?? null,
      retriedBy: f.retried_by ? shortText(f.retried_by, 100) : null,
      errorLine: line,
      signature: f.signature !== undefined && f.signature !== '' ? shortText(f.signature, 100) : signatureOf(f.file, line),
      attempt: f.attempt - 1,
      pixels: f.pixels ?? null,
      ratio: f.ratio ?? null,
      at: isoOrNull(f.at),
    });
  }
  return {
    machine: ctx.machine,
    runId: r.run_id,
    repo: ctx.repo,
    tool: r.tool,
    level: r.level,
    mode: r.mode ? shortText(r.mode, 40) : null,
    commit: r.commit ?? null,
    tree: r.tree ?? null,
    dirty: r.dirty ?? null,
    startedAt: iso(r.started_at),
    finishedAt: isoOrNull(r.finished_at),
    durationMs: r.duration_ms ?? null,
    result: r.result,
    narrowed: (r.narrowed ?? []).map((x) => shortText(x, 200)),
    workers: r.workers ?? null,
    timeToFirstFailureMs: r.time_to_first_failure_ms ?? null,
    failedStage: r.failed_stage ?? null,
    failedAt: r.failed_at ? shortText(r.failed_at, 200) : null,
    load: r.load ? { stalls: r.load.stalls, oomKills: r.load.oom_kills, minMemAvailableKiB: r.load.min_mem_available_kib ?? null } : null,
    line: r.line ? shortText(r.line, 300) : null,
    tiersAsked: r.tiers_asked ?? [],
    source: RUN_RECORD_SOURCE,
    schema: RUN_FORMAT,
    stages,
    failures,
    failuresCapped: capped,
  };
}

/** What names a record: the SHA-256 of the file as its writer wrote it. */
export const identitySha = (files: FileSet): string => sha256(files.get(RUN_RECORD_FILE) ?? Buffer.alloc(0));

/**
 * The files the main archive (gzip, read by a rebuild) keeps for a folder: the record, which holds everything the importer reads. The attachments
 * it names are kept whole in the raw file (raw.ts, within `runs_raw_max_mb`, D689), not a second time here: a rebuild reads only the record, and
 * whole attachments copied into the gzip archive would go round that limit and double the disk use. (Brief 3e said "the record and the
 * attachments it names"; changing this one function brings them back.) Throws `Refused` where `readRunRecord` would not read the record.
 */
export function reduceFiles(files: FileSet): Map<string, Buffer> {
  const rec = files.get(RUN_RECORD_FILE);
  if (!rec) throw new Refused(`the folder holds no ${RUN_RECORD_FILE}`);
  return new Map<string, Buffer>([[RUN_RECORD_FILE, rec]]);
}
