// Work state from facts: the shapes the server sends (`workFacts` in the GraphQL schema) and the words every reader uses for them
// (the page, `dragsilk list work`, `dragsilk show`, the health check), so that one fact reads the same everywhere. Pure: no database, no git.

export interface MergedInto {
  branch: string;
  at: string | null;
}

export interface StaleRef {
  /** `W140`, `I-052` or a work slug. */
  id: string;
  what: 'answered' | 'done' | 'dropped';
  at: string | null;
}

export interface StaleWord {
  /** Which text names it: the `next` note, or the waiting note. */
  kind: 'next' | 'waiting';
  refs: StaleRef[];
  /** "names W140, answered 24 Dec" */
  text: string;
}

export interface WorkFacts {
  id: string;
  /** Commits that name the work (a `Work:` line, a merge recorded for it, a merge linked by hand). */
  commits: number;
  lastCommitAt: string | null;
  mergedInto: MergedInto[];
  /** The newest merge of it into a release or integration branch. */
  mergedAt: string | null;
  /** Commits of it that no release or integration branch holds (and no later merge of it covers). */
  unmerged: number;
  /** Commits of it that no release or integration branch holds but that are older than a merge of the same work in the same repository: counted as brought in another way (rebased, squashed), not as unmerged. Shown as a fact so nothing is hidden. */
  broughtIn: number;
  /** Time of the last claim, stage, note, check, review, evidence or handback by an agent. */
  lastAgentWriteAt: string | null;
  /** Set when the work is open, an agent is meant to be at it, and nothing was written or committed for longer than the setting. */
  idle: { since: string; hours: number } | null;
  stale: StaleWord[];
  /** The release tags (`repo:tag`) that hold every commit of it. */
  tags: string[];
  /** The part of `tags` the sync releases from: no prerelease tag, and the tag's version is the version of the work item's own release. */
  releasable: string[];
  /** "More is owed on this work" (a judgement), while no newer commit names the work. */
  owed: { reason: string; by: string; at: string } | null;
  /** The sync set it to released from a tag, and nobody undid that: the change number the owner undoes it by. */
  autoReleased: { n: number; tag: string; at: string } | null;
}

export interface ReleaseTagFact {
  /** The release record that is not closed, `my-app@0.7.1`. */
  release: string;
  repo: string;
  tag: string;
  /** The date of the commit the tag points at. */
  since: string | null;
  /** Work of that release not at stage `released` yet. */
  openWork: number;
}

export interface WorkFactsOut {
  asOf: string;
  idleHours: number;
  works: WorkFacts[];
  releaseTags: ReleaseTagFact[];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `24 Dec` (the day in UTC; nothing in a record is more exact than a day for these words). */
export function dayWords(iso: string | null): string {
  if (!iso) return 'date unknown';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'date unknown' : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** `3 h`, `2 d 3 h`, `1 d`, `40 min` */
export function durationWords(hours: number): string {
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  const whole = Math.floor(hours);
  if (whole < 48) return `${whole} h`;
  const d = Math.floor(whole / 24);
  const h = whole % 24;
  return h === 0 ? `${d} d` : `${d} d ${h} h`;
}

export const idleWords = (i: { hours: number }): string => `idle ${durationWords(i.hours)}, nobody on it`;

export function staleText(refs: readonly StaleRef[]): string {
  return `names ${refs.map((r) => `${r.id}, ${r.what} ${dayWords(r.at)}`).join('; ')}`;
}

/** "merged into main on 24 Dec" (one line for the work page and `dragsilk show`). */
export function mergedWords(f: Pick<WorkFacts, 'mergedInto' | 'unmerged' | 'commits' | 'broughtIn'>): string {
  const into = f.mergedInto.length === 0 ? 'merged into no release or integration branch' : `merged into ${f.mergedInto.map((m) => `${m.branch} (${dayWords(m.at)})`).join(', ')}`;
  const left = f.unmerged === 0 ? 'all of its commits are in' : `${f.unmerged} commit${f.unmerged === 1 ? '' : 's'} not merged yet`;
  return `${into}; ${left}${broughtInWords(f)}`;
}

/** "; 2 commits not in any release branch, older than the merge" (empty when none): the commits that are counted as brought in, so that a reader can check them. */
export function broughtInWords(f: Pick<WorkFacts, 'broughtIn'>): string {
  return f.broughtIn > 0 ? `; ${f.broughtIn} commit${f.broughtIn === 1 ? '' : 's'} not in any release branch, older than the merge` : '';
}

/** `3 h ago`, `2 d ago`, `just now`; `null` when the time is not known. */
export function agoWords(nowIso: string, then: string | null): string | null {
  if (!then) return null;
  const a = Date.parse(nowIso);
  const b = Date.parse(then);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  const hours = Math.max(0, (a - b) / 3_600_000);
  return hours < 1 / 60 ? 'just now' : `${durationWords(hours)} ago`;
}

/** The newer of the last agent write and the last commit, with which one it was: "last write 3 h ago", "last commit 2 d ago". */
export function activityWords(nowIso: string, f: Pick<WorkFacts, 'lastAgentWriteAt' | 'lastCommitAt'>): string {
  const w = f.lastAgentWriteAt;
  const c = f.lastCommitAt;
  if (!w && !c) return 'no write by an agent and no commit yet';
  const useWrite = !c || (w !== null && Date.parse(w) >= Date.parse(c));
  return useWrite ? `last write by an agent ${agoWords(nowIso, w) ?? 'at an unknown time'}` : `last commit ${agoWords(nowIso, c) ?? 'at an unknown time'}`;
}
