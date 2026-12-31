// Types shared by the tool, the server and the page. Erasable syntax only (no enums).
import type { ReleaseTagFact, WorkFacts } from './work-facts.ts';
import type { TurnRowOut } from './turns.ts';
import type { RecChange } from './decision-rec.ts';


export const STAGES = [
  'brief',
  'design',
  'design-review',
  'build',
  'review',
  'fix',
  'merged',
  'combined-check',
  'proof',
  'owner-word',
  'released',
] as const;
export type Stage = (typeof STAGES)[number];

export const STATES = ['running', 'waiting', 'blocked', 'paused', 'queued', 'done', 'dropped'] as const;
export type State = (typeof STATES)[number];

export const WAITING_ON = ['owner', 'agent', 'machine'] as const;
export type WaitingOn = (typeof WAITING_ON)[number];

export const CHECK_RESULTS = ['pass', 'fail', 'not-run'] as const;
export type CheckResult = (typeof CHECK_RESULTS)[number];

export const REVIEW_KINDS = ['design', 'security', 'code', 'walkthrough'] as const;
export type ReviewKind = (typeof REVIEW_KINDS)[number];

export const ITEM_STATUSES = ['planned', 'in-progress', 'done', 'dropped'] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const RELEASE_STATUSES = ['planned', 'in-progress', 'released'] as const;
export type ReleaseStatus = (typeof RELEASE_STATUSES)[number];

export const SEVERITIES = ['blocker', 'major', 'minor', 'unknown'] as const;
export type Severity = (typeof SEVERITIES)[number];

export const BUG_STATUSES = ['open', 'fixed', 'wontfix'] as const;
export type BugStatus = (typeof BUG_STATUSES)[number];

export const EVIDENCE_KINDS = ['picture', 'video', 'report', 'other'] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export const NOTE_KINDS = ['brief', 'plan', 'deviation', 'next', 'report', 'log'] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

/** Section heading for each kind of note. */
export const NOTE_SECTION: Record<NoteKind, string> = {
  brief: 'Brief',
  plan: 'Plan',
  deviation: 'Deviations for the owner',
  next: 'Next step',
  report: 'Reports',
  log: 'Log',
};

export interface ReferenceCheckout {
  name: string;
  /** Relative to `repo`; "." is the main checkout. */
  path: string;
  release: string;
}

export interface Config {
  repo?: string;
  reference_checkouts: ReferenceCheckout[];
  next_w: number;
  port: number;
  /** Folder `dragsilk backup` writes into (a folder `data/` and `last-backup.json` go inside it). */
  backup_dir?: string;
}

export interface Release {
  id: string;
  title: string;
  status: ReleaseStatus;
  note: string;
}

export interface Item {
  id: string;
  title: string;
  release: string;
  group: string;
  status: ItemStatus;
  created?: string;
  /** Bug ids listed on the item (the bug files stay in the repository). */
  bugs: string[];
  /** Decision ids listed on the item. */
  decisions: string[];
  /** The value written by hand (`archived: true|false`), or null when the file does not say. See `archive.ts`. */
  archived_flag: boolean | null;
  body: string;
}

export interface Check {
  name: string;
  result: CheckResult;
  note: string;
  at: string;
  /** The run that proves it (`machine/run_id`) and its commit, set only while that proof is for this result; empty: claimed, not proved. */
  proof?: { run: string; commit: string } | null;
}

export interface Review {
  kind: string;
  verdict: string;
  file: string;
  at: string;
}

export interface Work {
  id: string;
  title: string;
  release: string;
  item: string;
  stage: Stage;
  state: State;
  waiting_on: WaitingOn | '';
  waiting_note: string;
  branch: string;
  worktree: string;
  agent: string;
  model: string;
  updated: string;
  checks: Check[];
  reviews: Review[];
  bugs: string[];
  from?: string;
  archived_flag: boolean | null;
  /** Markdown after the front matter: `## Brief`, `## Plan`, ... */
  body: string;
}

export interface DecisionOption {
  key: string;
  text: string;
}

export interface Decision {
  id: string;
  title: string;
  status: 'open' | 'answered';
  about: string[];
  release: string;
  options: DecisionOption[];
  recommendation: string;
  answer: string;
  answer_note: string;
  answered_at: string;
  d: string;
  archived_flag: boolean | null;
  /** Context, then optional `## Comments`. */
  body: string;
}

export interface OrderFile {
  queue: string[];
  backlog: string[];
  /** Item ids per release id. */
  roadmap: Record<string, string[]>;
}

export interface BugOverlay {
  id: string;
  severity?: Severity;
  reason?: string;
  at?: string;
  comments?: { at: string; by: string; text: string }[];
}

/** A picture that belongs to one option of one decision (the decision id is then also in `links`). */
export interface EvidenceOption {
  decision: string;
  option: string;
}

export interface Evidence {
  id: string;
  file: string;
  kind: EvidenceKind;
  title: string;
  links: string[];
  /** Absent when the evidence belongs to no option. */
  options?: EvidenceOption[];
  added_by: string;
  at: string;
  bytes: number;
}

export interface Change {
  n: number;
  at: string;
  by: string;
  action: string;
  target: string;
  summary: string;
  from: unknown;
  to: unknown;
  /** What `undo` needs to reverse the change; absent for changes that cannot be undone. */
  undo?: unknown;
  /** The device the change was made from (a paired phone's name), when the server says; the page shows it when present. */
  device?: string;
}

export interface Ack {
  n: number;
  at: string;
  by: string;
  note: string;
}

export interface Activity {
  n: number;
  at: string;
  by: string;
  cmd: string;
  target: string;
  summary: string;
}

// ---- bug index ----

export interface BugFields {
  id: string;
  title: string;
  severity: string;
  status: string;
  kind: string;
  area: string;
  found: string;
  source: string;
  fixed_in: string;
}

export interface BugRef {
  severity: string;
  status: string;
}

export interface BugRow extends BugFields {
  /** Round 4: the first `before` picture of the bug (the card shows it), and the code marker (changed | elsewhere | checking). */
  thumbnail?: { id: string; file: string; title: string } | null;
  code_marker?: string | null;
  /** Per reference checkout name: its state, or null when the checkout lacks the bug. */
  refs: Record<string, BugRef | null>;
  /** Worktree names that hold the bug, only when no reference checkout does. */
  only_in: string[];
  /** For each worktree in `only_in`: the branch it has checked out (a bare commit when detached). */
  only_in_branch: Record<string, string>;
  /** Absolute path of the file the fields came from. */
  path: string;
  /** Name of the checkout the fields came from. */
  from_checkout: string;
  /** Owner overlay, when the owner touched the bug. */
  owner: { severity: Severity | null; reason: string; at: string } | null;
  /** The owner's severity differs from the repository's. */
  severity_pending: boolean;
  owner_comments: number;
}

export interface BugProblem {
  file: string;
  error: string;
  /** Checkouts (reference names or worktree names) holding the malformed copy. */
  in: string[];
  path: string;
}

export interface BugCopy {
  checkout: string;
  reference: boolean;
  path: string;
  mtime_ms: number;
  severity: string;
  status: string;
  ok: boolean;
}

export interface ScanInfo {
  ms: number;
  files: number;
  reparsed: number;
  checkouts: number;
  cold: boolean;
  at: string;
}

export interface BugIndex {
  rows: BugRow[];
  problems: BugProblem[];
  scan: ScanInfo;
  /** Every copy of every bug, by id (not sent in /api/state). */
  copies: Record<string, BugCopy[]>;
}

// ---- edit actions ----

export type EditAction =
  | { action: 'bug.severity'; id: string; severity: Severity; reason: string }
  | { action: 'queue.add'; id: string; position: 'top' | 'bottom' }
  | { action: 'queue.remove'; id: string }
  | { action: 'queue.move'; id: string; before: string | null }
  | { action: 'backlog.move'; id: string; before: string | null; visible?: string[] }
  | { action: 'roadmap.move'; id: string; release: string; before: string | null }
  | { action: 'item.add'; title: string; release: string; group: string; body: string; summary: string }
  | {
      action: 'item.edit';
      id: string;
      title?: string;
      status?: ItemStatus;
      group?: string;
      body?: string;
      release?: string;
    }
  | { action: 'decision.answer'; id: string; answer: string; note: string }
  | { action: 'decision.accept'; id: string; note?: string }
  | { action: 'comment'; id: string; text: string; also?: string[] }
  | { action: 'evidence.edit'; id: string; title?: string; links?: string[]; options?: EvidenceOption[] }
  | { action: 'archive'; id: string }
  | { action: 'restore'; id: string }
  | { action: 'item.link'; id: string; target: string }
  | { action: 'item.unlink'; id: string; target: string }
  | { action: 'undo'; n: number };

export interface EditResult {
  change: Change;
  /** Id of a created record (item.add). */
  created?: string;
}

// ---- API shapes ----

/** What every row of /api/state carries for lists: the computed archive state and small counts. */
export interface RowExtras {
  /** Computed by the one rule in `archive.ts` (ROUND2.md section 3). */
  archived?: boolean;
  evidence_count?: number;
  comment_count?: number;
}

export interface ItemRow extends Item, RowExtras {}

export interface BugStateRow extends BugRow, RowExtras {
  /** The owner commented on the bug and has set no severity: it is not judged. */
  owner_commented_no_severity?: boolean;
  /** Releases this bug holds (the graph's HOLDS edges: open in the release's checkout, severity blocker or unknown). */
  holds_releases?: string[];
}

export interface WorkRow extends Omit<Work, 'body'>, RowExtras {
  /** Whose turn it is while the work is typed waiting on the owner (derived from comments; `waiting_on` stays what was typed). */
  turn?: TurnRowOut | undefined;
  /** The typed `waiting_on`, moved by `turn`: `agent` after an owner comment, `owner` after a reply. Absent: the server sent no turns (an older snapshot). */
  waiting_on_effective?: string | undefined;
  /** What git and the tracker's log prove about it (merged into, commits not merged, last write, idle, stale words), when the server sent them. */
  facts?: WorkFacts | undefined;
  /** Names of the non-empty `##` sections. */
  sections: string[];
  /** The `## Next step` text, cut at 300 characters. */
  next: string;
}

export interface DecisionRow extends Omit<Decision, 'body'>, RowExtras {
  /** Whose turn it is while the decision is open (derived from its comments). Absent: answered, or the server sent no turns. */
  turn?: TurnRowOut | undefined;
  sections: string[];
  has_context: boolean;
  /** The question's context text (markdown). */
  context?: string;
  /** Earlier wordings and answers, dated (kept when a decision is edited or reopened). */
  history?: string;
  /** Changes of the recommended option while the decision was open, oldest first (src/lib/decision-rec.ts). */
  rec_changes?: RecChange[];
}

export interface OrderView {
  /** Ids of bugs and items, in the order the orchestrator should start them. */
  queue: string[];
  /** The queue with titles; `missing` is true for an id that no longer exists. */
  queue_entries: { id: string; kind: 'bug' | 'item'; title: string; missing: boolean }[];
  /** Open bugs and backlog items in the owner's order. */
  backlog: string[];
  /** Item ids per release, in order. */
  roadmap: Record<string, string[]>;
  /** What the owner stored. */
  raw: OrderFile;
}

/** Counts of a released release (only released ones carry them in /api/state). */
export interface ReleaseCounts {
  items: number;
  done: number;
  dropped: number;
  work: number;
  decisions: number;
  bugs: number;
}

export interface ReleaseRow extends Release {
  counts?: ReleaseCounts;
}

export interface RecordsGit {
  /** ISO time of the last commit that touched data/, or null (none, or git is off). */
  last_commit_at: string | null;
  /** data/ holds changes that are not committed yet. */
  uncommitted: boolean;
  /** The last commit failure in plain words, or null. */
  error: string | null;
}

export interface BackupStatus {
  /** ISO time of the last backup, or null (never, or the drive is not connected). */
  at: string | null;
  files: number;
  dir: string;
  mounted: boolean;
}

/** What the top bar's menu shows (the `health` query). */
export interface HealthInfo {
  database: boolean;
  version: string | null;
  lastChangeAt: string | null;
  lastExportAt: string | null;
  exportProblem: string | null;
  lastBackupAt: string | null;
  backupMounted: boolean | null;
  backupProblem: string | null;
  bugSyncAt: string | null;
  bugSyncProblems: string[];
  outboxPending: number;
  outboxRefused: number;
}

/** One row of the Archive view. */
export interface ArchiveRow {
  kind: 'decision' | 'item' | 'work' | 'bug' | 'release';
  id: string;
  title: string;
  /** Why it is here, in words ("Status Done", "Answered a, picked up", "Fixed in 0.7.1", "Archived by hand"). */
  why: string;
  /** ISO time of the change that archived it (or made it done), when the graph knows it. */
  at: string;
  meta: string;
  /** The owner can restore it (items, work, decisions); bugs and releases cannot. */
  restorable: boolean;
  /** Releases only: counts. */
  counts?: { items: number; work: number; decisions: number };
}

export interface StateResponse {
  now: string;
  config: Config;
  releases: ReleaseRow[];
  items: ItemRow[];
  work: WorkRow[];
  decisions: DecisionRow[];
  bugs: BugStateRow[];
  order: OrderView;
  evidence: Evidence[];
  pending: Change[];
  activity: Activity[];
  scan: ScanInfo | null;
  scanning: boolean;
  problems: BugProblem[];
  record_problems: string[];
  records_git?: RecordsGit;
  backup?: BackupStatus;
  /** Since the move to the graph: the database's own report. */
  health?: HealthInfo;
  /** The archive rule applied (ids by kind); the rows themselves are in `archive`. */
  archive?: ArchiveRow[];
  /** Release tags that exist while the release is not closed (the owner closes it). */
  release_tags?: ReleaseTagFact[];
  /** The setting `work_idle_hours`. */
  idle_hours?: number;
}
