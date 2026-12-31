// Round 4: the reads of the code check, the code of a record, the list of comments and the doctor (graphql/queries/*.graphql).
// Every answer is computed on the server from git on read; nothing here writes.
import bugCodeQ from '../../graphql/queries/bug-code.graphql?raw';
import recordCodeQ from '../../graphql/queries/record-code.graphql?raw';
import commentsQ from '../../graphql/queries/comments.graphql?raw';
import doctorQ from '../../graphql/queries/doctor.graphql?raw';
import { ApiError, gql } from './graph.ts';
import { readOnly } from './api.ts';
import type { AlsoAbout } from './graph.ts';

export interface CodeCommit {
  sha: string;
  repo: string;
  at: string | null;
  subject: string;
  type: string | null;
  work: string | null;
  bugs: string[];
  /** landed-after | already-on-branch | the-fix */
  row: string;
}
export interface CodeLink {
  repo: string;
  path: string;
  /** code | document | test */
  kind: string;
  nowAt: string | null;
  package: string | null;
  /** The package's folder (`packages/ui`, `src-tauri`), and how many features it owns (the "N features" of its group). */
  packageFolder?: string | null;
  packageFeatures?: number | null;
  confidence: 'suspected' | 'confirmed' | string;
  source: string;
  lines: string | null;
  symbol: string | null;
  observedAt: string | null;
  /** current | lines-changed | changed-elsewhere | lines-removed | deleted | moved | unchecked */
  state: string;
  fixChangedIt: boolean;
  /** G1: this file is in the Confirmed list: "It is listed under Confirmed too" is true only then. */
  inConfirmed?: boolean;
  recheckedAt: string | null;
  fileCommits: CodeCommit[];
  commits: CodeCommit[];
}
export interface BugCode {
  id: string;
  checking: boolean;
  note: string | null;
  comparison: { repo: string; name: string; tip: string | null } | null;
  firstSeenHead: string | null;
  firstSeenAt: string | null;
  bulkImport: boolean;
  linesChanged: number;
  changedElsewhere: number;
  alsoNamed: string[];
  fixOnBranch: string | null;
  links: CodeLink[];
}
export interface RecordCode {
  id: string;
  kind: string;
  fromBranch: boolean;
  note: string | null;
  files: number;
  commits: number;
  packages: { name: string | null; folder: string | null; files: number; commits: number; features?: number; inside?: boolean | null; folders?: { folder: string; files: number; inside: boolean | null }[]; featureRefs?: { id: string; description: string }[] }[];
  expectedArea: { name: string; folder: boolean; by: string | null; at: string | null }[];
  outsideExpected: string[];
}
export interface CommentRow {
  id: string;
  text: string;
  at: string;
  by: string;
  origin: string;
  originKind: string;
  originTitle: string | null;
  also: (AlsoAbout & { by?: string | null; at?: string | null })[];
}
export interface DoctorList {
  key: string;
  title: string;
  information: boolean;
  beforeRule: boolean;
  count: number;
  /** D2: why the list exists and what clearing it does, from the API. */
  why: string;
  lines: DoctorLine[];
}
export interface DoctorLine {
  id: string | null;
  text: string;
  command: string | null;
  /** B2: the inputs of the `dragsilk new work` command, set only on a line whose work is unknown. */
  createWork?: { id: string; title: string; release: string; summary: string } | null;
}
export interface Doctor {
  exitCode: number;
  total: number;
  ruleStart: string | null;
  /** B1: commits the rule does not cover (merged in from before the start): not violations. */
  beforeRuleCommits: number;
  beforeRuleSample: DoctorLine[];
  lists: DoctorList[];
}

/** A snapshot opened from disk asks the server nothing (its policy has no connect-src): the callers keep what the snapshot carries. */
const live = (): void => {
  if (readOnly) throw new ApiError('This page is a read-only snapshot.', 0);
};
export const loadBugCode = async (id: string): Promise<BugCode> => (live(), await gql<{ bugCode: BugCode }>(bugCodeQ, { id })).bugCode;
export const loadRecordCode = async (id: string): Promise<RecordCode> => (live(), await gql<{ recordCode: RecordCode }>(recordCodeQ, { id })).recordCode;
export const loadComments = async (vars: { limit?: number; before?: string | null; about?: string | null } = {}): Promise<CommentRow[]> =>
  (live(), await gql<{ commentList: CommentRow[] }>(commentsQ, { limit: vars.limit ?? 100, before: vars.before ?? null, about: vars.about ?? null })).commentList;
export const loadDoctor = async (): Promise<Doctor> => (live(), await gql<{ doctor: Doctor }>(doctorQ)).doctor;

/** "Mon 7 Dec" style short date for a commit. */
export const shortDate = (iso: string | null): string => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
export const sha7 = (sha: string): string => sha.slice(0, 7);
