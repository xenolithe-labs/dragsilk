// What the reader makes of one run record (`dragsilk-run.json`, format 1, FORMATS.md section 4): the normalised run the importer writes.
export const RUN_RESULTS = ['running', 'passed', 'failed', 'killed', 'crashed'] as const;
export type RunResult = (typeof RUN_RESULTS)[number];
export const CAUSE_CLASSES = ['product', 'test', 'infra-memory', 'infra-port', 'infra-container', 'infra-other', 'operator', 'voided', 'unknown'] as const;
export type CauseClass = (typeof CAUSE_CLASSES)[number];

export interface StageCounts {
  ran: number;
  passed: number;
  failed: number;
  skipped: number;
  flaky: number;
  /** null: this source does not say (never printed as 0). */
  heldFailing: number | null;
}

export interface NStage {
  stage: string;
  /** The invocation label of a real-app run (`main`, `dataset`); '' otherwise. */
  label: string;
  tier: string;
  status: string;
  whyKind: string | null;
  whyText: string | null;
  startedAt: string | null;
  durationMs: number | null;
  queueMs: number | null;
  failedAt: string | null;
  detail: string | null;
  /** null: this record does not count cases (a proof stage line). */
  counts: StageCounts | null;
  /** A stage line that counts no cases but says how many flaky ones it had (the proof). */
  flakyOnly: number | null;
  position: number;
}

export interface NFailure {
  stage: string;
  label: string;
  tier: string;
  file: string;
  title: string;
  project: string;
  outcome: 'failed' | 'timed-out' | 'flaky' | 'differs' | 'errored';
  durationMs: number | null;
  retriedBy: string | null;
  errorLine: string;
  signature: string;
  attempt: number;
  pixels: number | null;
  ratio: number | null;
  at: string | null;
}

import type { RawRecord } from './raw.ts';

export interface NRun {
  machine: string;
  runId: string;
  repo: string;
  /** The tool that wrote the record: one word (the record's `tool`). */
  tool: string;
  level: string;
  mode: string | null;
  commit: string | null;
  tree: string | null;
  /** null: the record does not say. */
  dirty: boolean | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  result: RunResult;
  narrowed: string[];
  workers: number | null;
  timeToFirstFailureMs: number | null;
  failedStage: string | null;
  failedAt: string | null;
  load: { stalls: number; oomKills: number; minMemAvailableKiB: number | null } | null;
  line: string | null;
  tiersAsked: string[];
  /** The reader and the format it read: `run-record-1`. */
  source: string;
  schema: number;
  stages: NStage[];
  failures: NFailure[];
  /** How many failures of one stage were more than the cap (200) and so are not stored. */
  failuresCapped: number;
  /** The raw report file of this run (raw.ts), set by the import from what the archive says; absent for a run archived before raw reports were kept. */
  raw?: RawRecord | null;
}

/** The files of one run folder that the reader looks at, by name. */
export type FileSet = ReadonlyMap<string, Buffer>;

/** A plain reason a file was refused. */
export class Refused extends Error {}
