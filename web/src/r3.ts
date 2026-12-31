// Round 3 on the page: the new reads (initiatives, releases, the Roadmap's entries, History) and the owner's writes that
// take list and object arguments (sent with variables, never as literals). The old reads and writes stay in graph.ts.
import initiativeQ from '../../graphql/queries/initiative.graphql?raw';
import initiativesQ from '../../graphql/queries/initiatives.graphql?raw';
import historyQ from '../../graphql/queries/history.graphql?raw';
import releasesQ from '../../graphql/queries/releases.graphql?raw';
import roadmapEntriesQ from '../../graphql/queries/roadmap-entries.graphql?raw';
import { ApiError, gql, newKey } from './graph.ts';
import { releaseLabel } from './relname.ts';
import type { BugStateRow, StateResponse } from '../../src/lib/types.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;

export interface Counts {
  planned: number;
  inProgress: number;
  done: number;
  dropped: number;
  total: number;
  k: number;
}
export interface ItemLine {
  id: string;
  title: string;
  status: string;
  release: string | null;
  initiative?: string | null;
  step?: number | null;
  position?: number | null;
  workCount: number;
}
export interface WorkLine {
  id: string;
  title: string;
  stage: string;
  state: string;
  waitingOn: string | null;
  release: string | null;
  item: string | null;
}
export interface BugLine {
  id: string;
  title: string;
  severity: string;
  status: string;
  holds: string | null;
}
export interface DecisionLine {
  id: string;
  title: string;
  status: string;
}
export interface HistoryRow {
  id: string;
  n: number;
  ownerN: number | null;
  at: string;
  action: string;
  summary: string;
  by: string;
  device: string | null;
  acknowledged: boolean;
  acknowledgedAt: string | null;
  undone: boolean;
  isUndo: boolean;
  isMove: boolean;
  canUndo: boolean;
  undoesOwnerN: number | null;
  targets: { kind: string; id: string }[];
  moves: { item: string; fromRelease: string | null; toRelease: string | null; fromPosition: number | null; toPosition: number | null; fromInitiative: string | null; toInitiative: string | null }[];
}
export interface IniSummary {
  id: string;
  title: string;
  goal: string | null;
  status: string;
  position: number;
  counts: Counts;
  releases: { release: string; count: number }[];
  workByState: { state: string; count: number }[];
  work: WorkLine[];
  openDecisions: DecisionLine[];
  holdingBugs: BugLine[];
}
export interface IniBoard {
  initiatives: IniSummary[];
  loose: { release: string; items: ItemLine[] }[];
}
export interface RelSummary {
  id: string;
  title: string | null;
  note: string | null;
  kind: 'release' | 'shelf';
  status: 'planned' | 'in-progress' | 'released';
  position: number;
  counts: Counts;
  carriedBy: string[];
  heldBugCount: number;
  workCount?: number;
}
export interface Entry {
  kind: 'group' | 'item';
  id: string;
  title: string;
  position: number;
  status: string;
  items: ItemLine[];
}
export interface RoadmapRel {
  release: RelSummary;
  entries: Entry[];
}
export interface IniDetail {
  initiative: IniSummary;
  steps: { release: string; items: ItemLine[] }[];
  work: WorkLine[];
  covers: BugLine[];
  decisions: DecisionLine[];
  history: HistoryRow[];
}
export interface Boards {
  roadmap: RoadmapRel[];
  initiatives: IniBoard;
  releases: RelSummary[];
}

export async function loadBoards(): Promise<Boards> {
  const [a, b, c] = await Promise.all([gql<J>(roadmapEntriesQ), gql<J>(initiativesQ), gql<J>(releasesQ)]);
  return { roadmap: a.roadmapBoard ?? [], initiatives: b.initiativeBoard ?? { initiatives: [], loose: [] }, releases: c.releaseBoard ?? [] };
}
export async function loadHistory(): Promise<HistoryRow[]> {
  const d = await gql<J>(historyQ, { moves: false, limit: 300 });
  return d.ownerHistory ?? [];
}
export async function loadInitiative(id: string): Promise<IniDetail | null> {
  const d = await gql<J>(initiativeQ, { id });
  return d.initiativeDetail ?? null;
}

/* ───────────────────────── writes ───────────────────────── */

/** name: [argument name, GraphQL type][]; the caller argument is added to every one. */
const SIG: Record<string, [string, string][]> = {
  moveItems: [['ids', '[ID!]!'], ['release', 'ID!'], ['expect', '[ExpectInput!]!'], ['before', 'ID']],
  closeRelease: [['id', 'ID!'], ['ship', '[ID!]'], ['moves', '[CloseMoveInput!]'], ['expect', '[ExpectInput!]!'], ['anyway', 'Boolean']],
  addRelease: [['id', 'ID!'], ['project', 'ID'], ['summary', 'String'], ['title', 'String'], ['note', 'String'], ['after', 'ID'], ['status', 'String']],
  editRelease: [['id', 'ID!'], ['title', 'String'], ['note', 'String'], ['status', 'String']],
  releaseOrderMove: [['id', 'ID!'], ['before', 'ID']],
  releaseGroupMove: [['release', 'ID!'], ['entry', 'ID!'], ['before', 'ID']],
  initiativeStepMove: [['id', 'ID!'], ['before', 'ID']],
  newInitiative: [['title', 'String!'], ['goal', 'String'], ['items', '[ID!]'], ['summary', 'String'], ['project', 'ID']],
  editInitiative: [['id', 'ID!'], ['title', 'String'], ['goal', 'String'], ['status', 'InitiativeStatus']],
  setItemInitiative: [['id', 'ID!'], ['initiative', 'ID'], ['before', 'ID']],
  linkItem: [['id', 'ID!'], ['target', 'ID!']],
  undo: [['ownerN', 'Int!']],
  // round 4
  commentAlso: [['id', 'ID!'], ['target', 'ID!']],
  commentAlsoRemove: [['id', 'ID!'], ['target', 'ID!']],
  linkBugFile: [['id', 'ID!'], ['repo', 'String'], ['path', 'String!'], ['lines', 'String'], ['symbol', 'String'], ['at', 'String'], ['confirmed', 'Boolean']],
  unlinkBugFile: [['id', 'ID!'], ['repo', 'String'], ['path', 'String!'], ['lines', 'String'], ['symbol', 'String']],
  recheckBugFile: [['id', 'ID!'], ['repo', 'String'], ['path', 'String!'], ['lines', 'String'], ['symbol', 'String']],
  setExpectedArea: [['id', 'ID!'], ['area', 'String!']],
  removeExpectedArea: [['id', 'ID!'], ['area', 'String!']],
  linkEvidence: [['id', 'ID!'], ['targets', '[ID!]!'], ['role', 'String']],
  comment: [['id', 'ID!'], ['text', 'String!'], ['also', '[ID!]']],
  // round 4, slice 2
  setFeatureDocument: [['feature', 'ID!'], ['repo', 'String'], ['path', 'String!'], ['verdict', 'String!']],
  addResearch: [['title', 'String!'], ['location', 'String!'], ['summary', 'String'], ['about', '[ID!]']],
  researchAlso: [['id', 'ID!'], ['target', 'ID!']],
  researchRemove: [['id', 'ID!'], ['target', 'ID!']],
  researchSupersede: [['id', 'ID!'], ['by', 'ID']],
  newWork: [['id', 'ID!'], ['title', 'String!'], ['release', 'ID'], ['item', 'ID'], ['from', 'ID'], ['summary', 'String'], ['context', 'String']],
  setSummary: [['id', 'ID!'], ['summary', 'String'], ['context', 'String']],
  editDecision: [['id', 'ID!'], ['context', 'String']],
  setInitiativeRepoSlug: [['id', 'ID!'], ['slug', 'String']],
};
export type WriteName = keyof typeof SIG;

export interface WriteDone {
  ok: boolean;
  id: string | null;
  message: string | null;
  change: { id: string; n: number; ownerN: number | null; summary: string } | null;
}

/** One owner write with list and object arguments. Throws ApiError with the server's words on a refusal. */
export async function r3write(name: WriteName, args: Record<string, unknown>): Promise<WriteDone> {
  const sig = SIG[name];
  if (!sig) throw new Error(`unknown write ${name}`);
  const decl = ['$ck: String!', ...sig.map(([a, t]) => `$${a}: ${t}`)].join(', ');
  const use = [...sig.map(([a]) => `${a}: $${a}`), 'caller: {by: "owner", clientKey: $ck}'].join(', ');
  const vars: Record<string, unknown> = { ck: newKey() };
  for (const [a] of sig) vars[a] = args[a] ?? null;
  const d = await gql<{ m: WriteDone }>(`mutation(${decl}) { m: ${name}(${use}) { ok id message change { id n ownerN summary } } }`, vars);
  return d.m;
}

export const refusal = (e: unknown): string => (e instanceof ApiError ? e.message : 'Something went wrong while saving. Nothing was changed.');

/* ───────────────────────── small pure helpers the views share ───────────────────────── */

export const STATUS_WORD: Record<string, string> = { done: 'Done', planned: 'Planned', 'in-progress': 'In progress', dropped: 'Dropped' };
export const REL_STATUS_WORD: Record<string, string> = { planned: 'Planned', 'in-progress': 'In progress', released: 'Released' };
export const STATE_PLAIN: Record<string, string> = { running: 'running', waiting: 'waiting on you', blocked: 'blocked', paused: 'paused', queued: 'queued' };
export const STATE_WORD: Record<string, string> = { running: 'Running', waiting: 'Waiting', blocked: 'Blocked', paused: 'Paused', queued: 'Queued', done: 'Done', dropped: 'Dropped' };
export const unfinished = (status: string): boolean => status === 'planned' || status === 'in-progress';

/** "Shelf: later" for a shelf, the id for a release. */
export const placeWord = (r: { id: string; kind?: string } | string | undefined, kind?: string): string => {
  const id = typeof r === 'string' ? r : (r?.id ?? '');
  const k = typeof r === 'string' ? kind : r?.kind;
  return k === 'shelf' ? `Shelf: ${releaseLabel(id)}` : releaseLabel(id);
};
export const placeIn = (id: string, kind?: string): string => (kind === 'shelf' ? `on the ${releaseLabel(id)} shelf` : `in ${releaseLabel(id)}`);
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** Every item the boards know, by id: from the Roadmap entries (every release, groups opened). */
export function itemIndex(b: Boards): Map<string, ItemLine> {
  const m = new Map<string, ItemLine>();
  for (const r of b.roadmap) for (const e of r.entries) for (const i of e.items) m.set(i.id, i);
  return m;
}

/** The releases in the order the Roadmap shows them: open ones, shelves, then released. */
export function orderedReleases(b: Boards): { open: RelSummary[]; shelves: RelSummary[]; released: RelSummary[] } {
  const all = b.releases.length ? b.releases : b.roadmap.map((r) => r.release);
  return {
    open: all.filter((r) => r.kind === 'release' && r.status !== 'released'),
    shelves: all.filter((r) => r.kind === 'shelf'),
    released: all.filter((r) => r.status === 'released'),
  };
}

export const unreadWords = (n: number): string => `${n} ${n === 1 ? 'change' : 'changes'} the agent has not read yet`;

/** The time of day, as the band and History say it ("15:42"). */
export const hhmm = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
export const dayWord = (iso: string, now = new Date()): string => {
  const d = new Date(iso);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const month = d.toLocaleString('en-GB', { month: 'short' });
  if (same(d, now)) return `Today, ${d.getDate()} ${month}`;
  return `${d.getDate()} ${month}`;
};

/**
 * The severity that actually holds a release for a bug (walk F5): the owner's word if set, else the severity in the checkout that carries
 * the release (the SEEN_IN edge HOLDS is computed from), not the main checkout's `b.severity`. A carrying checkout that is not a reference
 * checkout is not in `refs`; then the severity that makes it hold (blocker, else unknown) among the checkouts that have the bug is shown.
 */
export function holdSeverity(state: Pick<StateResponse, 'config'> | null, b: BugStateRow, rid: string): string {
  if (b.owner?.severity) return b.owner.severity;
  const co = state?.config.reference_checkouts.find((c) => c.release === rid)?.name;
  const here = co ? b.refs[co]?.severity : undefined;
  if (here) return here;
  const all = Object.values(b.refs).flatMap((r) => (r ? [r.severity] : []));
  return all.includes('blocker') ? 'blocker' : all.includes('unknown') ? 'unknown' : b.severity;
}
