// Everything the page computes from /api/state, in one place so the same number is never computed twice.
import type { BugRow, Change, Item, Release, StateResponse, Work, WorkRow } from '../../src/lib/types.ts';
import { STAGES } from '../../src/lib/types.ts';
import type { Route, View } from './hash.ts';
import { turnChipLabel, turnTime, type TurnRowOut } from '../../src/lib/turns.ts';

export const STAGE_WORDS: Record<string, string> = {
  brief: 'Brief',
  design: 'Design',
  'design-review': 'Design review',
  build: 'Build',
  review: 'Review',
  fix: 'Fixes',
  merged: 'Merged',
  'combined-check': 'Check of everything merged',
  proof: 'Release checks',
  'owner-word': 'Your word',
  released: 'Released',
};
export const stageWord = (s: string): string => STAGE_WORDS[s] ?? s;
export const stageNo = (s: string): number => (STAGES as readonly string[]).indexOf(s) + 1;

const SEV_RANK: Record<string, number> = { blocker: 3, major: 2, minor: 1 };
/** The bug log asks for a reason only when a known severity is lowered (or set back to unknown): the same rule as the server's. */
export const isLowering = (from: string | null, to: string): boolean => !!from && from in SEV_RANK && (to === 'unknown' || (SEV_RANK[to] ?? 0) < (SEV_RANK[from] ?? 0));

export const SEV_WORD: Record<string, string> = { blocker: 'Blocker', major: 'Major', minor: 'Minor', unknown: 'Unknown' };

/** The severity that counts: the owner's, once set, else the repository's. */
export const effSev = (b: BugRow): string => b.owner?.severity ?? b.severity;
/** The owner has set a real severity (setting "unknown" again is not a judgement). */
export const judged = (b: BugRow): boolean => !!b.owner && b.owner.severity !== null && b.owner.severity !== 'unknown';

export const checkoutOf = (s: StateResponse, release: string): string | null =>
  s.config.reference_checkouts.find((c) => c.release === release)?.name ?? null;

/** The graph says it: the bug holds `release` (open there, and blocker or unknown with the owner's word counted). */
export function holds(_s: StateResponse, b: BugRow, release: string): boolean {
  return !!(b as { holds_releases?: string[] }).holds_releases?.includes(release);
}

export const holdsUnknown = (s: StateResponse, b: BugRow, release: string): boolean => holds(s, b, release) && effSev(b) === 'unknown';

/** Bugs the repository calls unknown and are open (the To judge tab, judged ones included so progress shows). */
export const toJudgeList = (s: StateResponse): BugRow[] => s.bugs.filter((b) => b.status === 'open' && b.severity === 'unknown');
/** The top bar badge: those the owner has not judged yet. */
export const toJudgeCount = (s: StateResponse): number => toJudgeList(s).filter((b) => !judged(b)).length;

/** Bugs that hold `release` and are still at severity unknown (nobody has judged them). */
export const holdingUnknown = (s: StateResponse, release: string): BugRow[] =>
  toJudgeList(s).filter((b) => !judged(b) && holds(s, b, release));

/** Every "to judge" number on every view comes from here. */
export function judgeSummary(s: StateResponse, release: string) {
  const list = toJudgeList(s);
  const unjudged = list.filter((b) => !judged(b));
  const mine = list.length - unjudged.length;
  const hold = release ? holdingUnknown(s, release) : [];
  const others = s.config.reference_checkouts
    .filter((c) => c.release && c.release !== release)
    .map((c) => ({ release: c.release, n: unjudged.filter((b) => !hold.includes(b) && b.refs[c.name]?.status === 'open' && !b.only_in.length).length }))
    .filter((x) => x.n > 0);
  return { list, unjudged: unjudged.length, judgedByYou: mine, hold: hold.length, others, branch: unjudged.filter((b) => b.only_in.length).length };
}

export const firstActiveRelease = (releases: Release[]): Release | undefined => releases.find((r) => r.status === 'in-progress');

export const pendingFor = (s: StateResponse, id: string): Change[] => s.pending.filter((c) => c.target === id);
export const isPending = (s: StateResponse, id: string): boolean => s.pending.some((c) => c.target === id);

/** Why a change of yours cannot be taken back from the page, in plain words (the server says the same when asked). */
export function whyNotUndo(c: Change): string {
  switch (c.action) {
    case 'comment':
      return 'A comment cannot be taken back. Write another comment to say it was a mistake.';
    case 'evidence.add':
      return 'A file you added cannot be taken back here. Open it and choose Remove from this record.';
    case 'evidence.link':
    case 'evidence.unlink':
      return 'A change to where a file belongs cannot be taken back here. Open the file and change it again.';
    case 'decision.edit':
      return 'An edit of a question cannot be taken back here.';
    default:
      return 'This kind of change cannot be taken back here.';
  }
}

export const canUndo = (c: Change): boolean => c.undo !== undefined && c.action !== 'undo';

const ageMin = (s: StateResponse, iso: string): number | null => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.max(0, Math.round((Date.parse(s.now) - t) / 60000)) : null;
};
export function updatedWords(s: StateResponse, w: WorkRow): { text: string; stale: boolean } | null {
  if (w.state !== 'running') return null;
  const m = ageMin(s, w.updated);
  if (m === null) return null;
  if (m >= 60) return { text: 'no update for over 1 h', stale: true };
  return { text: m < 1 ? 'updated just now' : `last update ${m} min ago`, stale: false };
}

export const checkCounts = (w: { checks: Work['checks'] }): { pass: number; fail: number; notRun: number } => {
  const c = { pass: 0, fail: 0, notRun: 0 };
  for (const k of w.checks) {
    if (k.result === 'pass') c.pass++;
    else if (k.result === 'fail') c.fail++;
    else c.notRun++;
  }
  return c;
};

export const unfinished = (w: WorkRow): boolean => w.state !== 'done' && w.state !== 'dropped';
export const waitingOnOwner = (w: WorkRow): boolean => w.state === 'waiting' && w.waiting_on === 'owner';
/** The work waits on you by what was typed, but your comment moved it: the agent has to reply first (src/graph/turns.ts). */
export const waitingOnAgentReply = (w: WorkRow): boolean => waitingOnOwner(w) && w.waiting_on_effective === 'agent';
/** The chip of a turn: the glyph kind (the agent's turn is the running glyph, the owner's the waiting one; no new colour) and the words. Without a turn (an older snapshot): the old wording. */
export function turnChipOf(turn: TurnRowOut | undefined, fallback = 'Waiting on you'): { k: 'running' | 'waiting'; label: string } {
  if (!turn) return { k: 'waiting', label: fallback };
  return { k: turn.who === 'agent' ? 'running' : 'waiting', label: turnChipLabel(turn, turnTime(turn.since)) };
}
/** The owner's own word for a work item typed waiting on him whose turn an owner comment moved to the agent; null when it is only what was typed. */
export const agentReplyWord = (w: { state: string; waiting_on: string; waiting_on_effective?: string | undefined; turn?: { cause: string } | undefined }): string | null =>
  w.state === 'waiting' && w.waiting_on === 'owner' && w.waiting_on_effective === 'agent' ? (w.turn?.cause === 'decision-answered' ? "Answered, the agent's next step" : "Waiting on an agent's reply") : null;
/** The work waits on you by what was typed, but every decision it waited on is answered: the next step is the agent's (src/graph/turns.ts, cause decision-answered). */
export const decisionAnswered = (w: WorkRow): boolean => waitingOnAgentReply(w) && w.turn?.cause === 'decision-answered';
/** A decision that is open and whose turn is the agent's: you commented and nobody has replied. */
export const decisionAgentTurn = (d: { status: string; turn?: { who: string } | undefined }): boolean => d.status === 'open' && d.turn?.who === 'agent';

/** Decisions named in a work row's waiting note that the owner has answered, with an answer not picked up yet. */
export function answeredByYou(s: StateResponse, w: WorkRow): boolean {
  if (!waitingOnOwner(w)) return false;
  const ids = w.waiting_note.match(/\bW\d+\b/g);
  if (!ids) return false;
  const ds = ids.map((id) => s.decisions.find((d) => d.id === id));
  return ds.every((d) => d && d.status === 'answered') && ds.some((d) => d && s.pending.some((c) => c.target === d.id && (c.action === 'decision.answer' || c.action === 'decision.accept')));
}
/** Still waiting on the owner (what the "for you" count and the Waiting on you group show). */
export const youWait = (s: StateResponse, w: WorkRow): boolean => waitingOnOwner(w) && !waitingOnAgentReply(w) && !answeredByYou(s, w);

export interface Way {
  release: string;
  unknown: BugRow[];
  blockers: BugRow[];
  decisions: { id: string; title: string }[];
  work: WorkRow[];
  tracked: boolean;
}

/** What is in the way of a release, counted from the real data. */
export function wayOf(s: StateResponse, release: string): Way {
  const tracked = checkoutOf(s, release) !== null;
  const held = s.bugs.filter((b) => holds(s, b, release));
  return {
    release,
    tracked,
    unknown: holdingUnknown(s, release),
    blockers: held.filter((b) => effSev(b) === 'blocker'),
    decisions: s.decisions.filter((d) => d.status === 'open' && !decisionAgentTurn(d) && d.release === release).map((d) => ({ id: d.id, title: d.title })),
    work: s.work.filter((w) => w.release === release && unfinished(w)),
  };
}

export const idLabel = (b: { id: string }): string => b.id.replace(/^BUG-/, '');

export const sortItems = (items: Item[]): Item[] => [...items].sort((a, b) => a.id.localeCompare(b.id));

/** Plain words for a bug's state in each reference checkout. */
export function refWords(b: BugRow): { name: string; word: 'open' | 'fixed' | 'not there yet' | 'wontfix'; severity: string }[] {
  return Object.entries(b.refs).map(([name, r]) => ({
    name,
    word: !r ? 'not there yet' : r.status === 'open' ? 'open' : r.status === 'fixed' ? 'fixed' : 'wontfix',
    severity: r?.severity ?? '',
  }));
}

/** "open in 0.7.1 and 0.8.0", "only on branch feat/x", "not in any checkout yet". */
export function whereWords(b: BugRow): string {
  if (b.only_in.length) {
    const branches = [...new Set(b.only_in.map((w) => b.only_in_branch[w] ?? w))];
    return `only on branch ${branches.join(', ')}`;
  }
  const open = Object.entries(b.refs)
    .filter(([, r]) => r && r.status === 'open')
    .map(([n]) => n.replace(/^integrate\//, ''));
  const fixed = Object.entries(b.refs)
    .filter(([, r]) => r && r.status === 'fixed')
    .map(([n]) => n.replace(/^integrate\//, ''));
  const parts: string[] = [];
  if (open.length) parts.push(`open in ${open.join(' and ')}`);
  if (fixed.length) parts.push(`fixed in ${fixed.join(' and ')}`);
  return parts.join(', ') || 'not open anywhere';
}

/** The tab that is marked for a route: a record opens where it lives, an archived one in the Archive. */
export function markedView(route: Route, s: StateResponse | null): View | '' {
  if (route.page === 'initiative') return 'initiatives';
  if (route.page && route.page !== 'item' && route.page !== 'release') return ''; // More, My changes, Jump, This phone: no view is marked
  if (!s) return route.view;
  if (route.page === 'item') return s.items.find((i) => i.id === route.id)?.archived ? 'archive' : 'roadmap';
  // a release that has shipped is in the Archive; one still in progress belongs to no tab (G9)
  if (route.page === 'release') return s.releases.find((r) => r.id === route.id)?.status === 'released' ? 'archive' : '';
  if (route.id && archivedRecord(route, s)) return 'archive';
  return route.view;
}

/** A route to a record that has left the working lists: it opens as a page of its own. */
export function archivedRecord(route: Route, s: StateResponse): boolean {
  if (!route.id) return false;
  if (route.view === 'bugs' && /^BUG-/.test(route.id)) return !s.bugs.some((b) => b.id === route.id) && !!s.archive?.some((r) => r.kind === 'bug' && r.id === route.id);
  if (route.view === 'work') return !!s.work.find((w) => w.id === route.id)?.archived;
  if (route.view === 'decisions') return !!s.decisions.find((d) => d.id === route.id)?.archived;
  return false;
}

/** One line per owner action: neighbouring changes to the same record by the same action count once. */
export function groupChanges(pending: Change[]): Change[][] {
  const groups: Change[][] = [];
  for (const c of pending) {
    const g = groups[groups.length - 1];
    if (g && g[0]!.action === c.action && g[0]!.target === c.target && canUndo(c) === canUndo(g[0]!)) g.push(c);
    else groups.push([c]);
  }
  return groups;
}

/** The groups of the Work page, in the order they are shown; a group with no rows is left out (except "Waiting on you"). `queued` has a group of its own: nobody is assigned, which is not the same as paused. */
export interface WorkGroup {
  key: string;
  title: string;
  you?: boolean;
  fold?: boolean;
  rows: WorkRow[];
}

export function workGroups(s: StateResponse, rows: WorkRow[]): WorkGroup[] {
  const order = new Map(s.releases.map((r, i) => [r.id, i]));
  const sorted = [...rows].sort((a, b) => (order.get(a.release) ?? 99) - (order.get(b.release) ?? 99) || b.updated.localeCompare(a.updated));
  const pick = (f: (w: WorkRow) => boolean) => sorted.filter(f);
  return [
    { key: 'you', title: 'Waiting on you', you: true, rows: pick((w) => youWait(s, w)) },
    { key: 'reply', title: "Waiting on an agent's reply or next step", rows: pick((w) => waitingOnAgentReply(w) && !answeredByYou(s, w)) },
    { key: 'ans', title: 'Answered by you, not picked up', rows: pick((w) => answeredByYou(s, w)) },
    { key: 'run', title: 'Running now', rows: pick((w) => w.state === 'running') },
    { key: 'queued', title: 'Queued, nobody assigned', rows: pick((w) => w.state === 'queued') },
    { key: 'stuck', title: 'Blocked or paused', rows: pick((w) => w.state === 'blocked' || w.state === 'paused') },
    { key: 'wait', title: 'Waiting on an agent or for a quiet machine', rows: pick((w) => w.state === 'waiting' && w.waiting_on !== 'owner') },
    { key: 'done', title: 'Done, riding with a later check', fold: true, rows: pick((w) => w.state === 'done' || w.state === 'dropped') },
  ].filter((g) => g.rows.length > 0 || g.key === 'you');
}

