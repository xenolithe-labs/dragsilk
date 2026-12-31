// Work state from facts (item I-087). What git and the tracker's own log prove about a work item, worked out in ONE batched read
// of the graph (a handful of statements for all work items, never one per item, and never a call to git: the sync cached which
// release branches and tags hold each commit, see src/sync/containment.ts). The page, `dragsilk list work`, `dragsilk show` and the health
// check all read this one function, so they cannot disagree.
//
//   B  merged: into which release or integration branches and when (MERGED_BY, a merge commit that names the work, a merge linked by hand),
//      and how many of its commits no such branch holds;
//   C  activity: the last write by an agent (claim, stage, note, check, review, bug, evidence, handback) and the last commit naming it;
//   D  stale words: a `next` or waiting note that names a decision that was answered, or an item or work item that is done, since the note was written;
//   A  the release tags that hold every commit of it (the sync sets stage `released` from them: src/sync/auto-release.ts).
//
// A typed field is never changed here: this file reads. Judgement ("more is owed on this work") is read from its Judgement node.
import { DEFAULT_WORK_IDLE_HOURS, reposOf } from '../config.ts';
import { repoRoot } from '../env.ts';
import { STAGES } from './work.ts';
import { staleText, type MergedInto, type ReleaseTagFact, type StaleRef, type StaleWord, type WorkFacts } from '../lib/work-facts.ts';
import type { App } from './core.ts';
import type { Row, Tx } from './tx.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const ms = (v: unknown): number | null => {
  if (typeof v !== 'string' || v === '') return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
};
const iso = (t: number | null): string | null => (t === null ? null : new Date(t).toISOString());

/** The writes by an agent that say "somebody is at this work". */
export const AGENT_WRITE_ACTIONS = ['work.claim', 'work.stage', 'work.note', 'work.check', 'work.review', 'work.bug', 'work.handback', 'evidence.add', 'evidence.link'] as const;

const MERGED_AT = STAGES.indexOf('merged');
/** Typed stage index; -1 for a stage the tracker does not know. */
export const stageIndex = (stage: string): number => (STAGES as readonly string[]).indexOf(stage);
/** One definition of "done work" for the stale words and for an item's status: the stage is `merged` or later, or the state is done (a dropped one is not counted as work that was done). */
export const isDoneWork = (w: { stage: string; state: string }): boolean => w.state !== 'dropped' && (w.state === 'done' || stageIndex(w.stage) >= MERGED_AT);

export interface WorkBase {
  id: string;
  stage: string;
  state: string;
  waitingOn: string;
  waitingNote: string;
  next: string;
  archived: boolean;
  updated: string | null;
  claimedAt: string | null;
  item: string | null;
  release: string | null;
}

export interface ItemBase {
  id: string;
  status: string;
  works: { id: string; stage: string; state: string }[];
}

export interface LoadedFacts {
  asOf: string;
  idleHours: number;
  facts: Map<string, WorkFacts>;
  works: Map<string, WorkBase>;
  /** Items still `planned` or `in-progress` that build at least one work item (not archived). */
  openItems: ItemBase[];
  releaseTags: ReleaseTagFact[];
}

interface CommitFact {
  key: string;
  repo: string;
  sha: string;
  at: number | null;
  merge: boolean;
  into: string[];
  /** null = the sync has not worked out yet which refs hold it. */
  refs: string[] | null;
  /** a merge, a squash that the sync recorded, or a merge linked by hand: the commit that says "this work was merged". */
  anchor: boolean;
}

let clock: () => number = () => Date.now();
/** For tests: the time `now` is taken from. Call with no argument to put the real clock back. */
export function setFactsClock(fn?: () => number): void {
  clock = fn ?? (() => Date.now());
}

const isBranch = (r: string): boolean => r.startsWith('refs/heads/');
const isTag = (r: string): boolean => r.startsWith('refs/tags/');
const branchName = (r: string): string => r.replace(/^refs\/heads\//, '');

const WORD_ID = /\bW\d+\b/g;
const ITEM_ID = /\bI-\d+\b/g;
const SLUG_TOKEN = /[a-z0-9]+(?:-[a-z0-9]+)+/g;

interface Held {
  works: Map<string, WorkBase>;
  commits: Map<string, Map<string, CommitFact>>;
  agentAt: Map<string, number>;
  nextAt: Map<string, number>;
  waitAt: Map<string, number>;
  decisions: Map<string, { status: string; at: number | null }>;
  /** An item's status and when it was settled (the change that set it done or dropped; null when no change says). */
  items: Map<string, { status: string; at: number | null }>;
  /** When a work item was settled: the first change that set it to merged or later or to done, or the last that dropped it. */
  workDoneAt: Map<string, number>;
  workDroppedAt: Map<string, number>;
  tagVersion: Map<string, string>;
  owed: Map<string, { reason: string; by: string; at: string; sha: string }>;
  tagAt: Map<string, number | null>;
  auto: Map<string, { n: number; tag: string; at: string }>;
}

async function readAll(app: App, tx: Tx): Promise<Held> {
  const works = new Map<string, WorkBase>();
  for (const r of await tx.all(
    `MATCH (w:Work) OPTIONAL MATCH (w)-[:BUILDS]->(i:Item) OPTIONAL MATCH (i)-[:IN_RELEASE]->(r1:Release) OPTIONAL MATCH (w)-[:FOR_RELEASE]->(r2:Release)
     RETURN w.id AS id, w.stage AS stage, w.state AS state, coalesce(w.waitingOn, '') AS waitingOn, coalesce(w.waitingNote, '') AS waitingNote, coalesce(w.next, '') AS next,
            coalesce(w.archived, false) AS archived, w.updated AS updated, w.claimedAt AS claimedAt, i.id AS item, coalesce(r1.id, r2.id) AS release`,
  )) {
    works.set(str(r['id']), { id: str(r['id']), stage: str(r['stage']), state: str(r['state']), waitingOn: str(r['waitingOn']), waitingNote: str(r['waitingNote']), next: str(r['next']), archived: r['archived'] === true, updated: r['updated'] == null ? null : str(r['updated']), claimedAt: r['claimedAt'] == null ? null : str(r['claimedAt']), item: r['item'] == null ? null : str(r['item']), release: r['release'] == null ? null : str(r['release']) });
  }
  const commits = new Map<string, Map<string, CommitFact>>();
  const put = (work: string, r: Row, anchor: boolean, into: string[]): void => {
    const key = `${str(r['repo'])}:${str(r['sha'])}`;
    const mine = commits.get(work) ?? new Map<string, CommitFact>();
    commits.set(work, mine);
    const had = mine.get(key);
    const merge = r['merge'] === true;
    mine.set(key, {
      key,
      repo: str(r['repo']),
      sha: str(r['sha']),
      at: ms(r['at']),
      merge,
      into: [...new Set([...(had?.into ?? []), ...into])],
      refs: Array.isArray(r['refs']) ? (r['refs'] as unknown[]).map(str) : null,
      anchor: (had?.anchor ?? false) || anchor || merge,
    });
  };
  const cols = `c.repo AS repo, c.sha AS sha, c.at AS at, c.merge AS merge, coalesce(c.mergedInto, []) AS into, c.inRefs AS refs`;
  for (const r of await tx.all(`MATCH (c:Commit)-[:FOR_WORK]->(w:Work) RETURN w.id AS w, ${cols}`)) put(str(r['w']), r, false, r['merge'] === true ? ((r['into'] as unknown[]) ?? []).map(str).map(branchLabel) : []);
  for (const r of await tx.all(`MATCH (w:Work)-[m:MERGED_BY]->(c:Commit) RETURN w.id AS w, m.into AS mergedInto, ${cols}`)) put(str(r['w']), r, true, r['mergedInto'] == null ? [] : [branchLabel(str(r['mergedInto']))]);
  for (const r of await tx.all(`MATCH (j:Judgement {kind: 'merge-work', verdict: 'link'}) MATCH (w:Work {id: j.slug}) MATCH (c:Commit {repo: j.repo, sha: j.sha}) RETURN w.id AS w, ${cols}`)) put(str(r['w']), r, true, ((r['into'] as unknown[]) ?? []).map(str).map(branchLabel));

  const agentAt = new Map<string, number>();
  for (const r of await tx.all(`MATCH (c:Change {kind: 'agent'})-[:CHANGED]->(w:Work) WHERE c.action IN $actions RETURN w.id AS id, max(c.at) AS at`, { actions: [...AGENT_WRITE_ACTIONS] })) {
    const t = ms(r['at']);
    if (t !== null) agentAt.set(str(r['id']), t);
  }
  const nextAt = new Map<string, number>();
  for (const r of await tx.all(`MATCH (c:Change {action: 'work.note'})-[:CHANGED]->(w:Work) WHERE c.to = 'next' RETURN w.id AS id, max(c.at) AS at`)) {
    const t = ms(r['at']);
    if (t !== null) nextAt.set(str(r['id']), t);
  }
  const waitAt = new Map<string, number>();
  for (const r of await tx.all(`MATCH (c:Change)-[:CHANGED]->(w:Work) WHERE c.action IN ['work.stage', 'work.handback'] RETURN w.id AS id, max(c.at) AS at`)) {
    const t = ms(r['at']);
    if (t !== null) waitAt.set(str(r['id']), t);
  }
  const decisions = new Map<string, { status: string; at: number | null }>();
  for (const r of await tx.all(`MATCH (d:Decision) RETURN d.id AS id, d.status AS status, d.answeredAt AS at`)) decisions.set(str(r['id']), { status: str(r['status']), at: ms(r['at']) });
  // the time a thing was settled is the time of the change that settled it, never `updated` (an edit of a title or a note bumps that)
  const itemSettledAt = new Map<string, number>();
  for (const r of await tx.all(`MATCH (c:Change {action: 'item.status'})-[:CHANGED]->(i:Item) WHERE c.to IN ['done', 'dropped'] RETURN i.id AS id, max(c.at) AS at`)) {
    const t = ms(r['at']);
    if (t !== null) itemSettledAt.set(str(r['id']), t);
  }
  const items = new Map<string, { status: string; at: number | null }>();
  for (const r of await tx.all(`MATCH (i:Item) RETURN i.id AS id, i.status AS status`)) items.set(str(r['id']), { status: str(r['status']), at: itemSettledAt.get(str(r['id'])) ?? null });
  const workDoneAt = new Map<string, number>();
  for (const r of await tx.all(`MATCH (c:Change {action: 'work.stage'})-[:CHANGED]->(w:Work) WHERE c.to IN $past OR c.summary =~ '(?s)\\\\S+ moved to [a-z-]+, done(: .*)?' RETURN w.id AS id, min(c.at) AS at`, { past: STAGES.filter((_, i) => i >= MERGED_AT) })) {
    const t = ms(r['at']);
    if (t !== null) workDoneAt.set(str(r['id']), t);
  }
  const workDroppedAt = new Map<string, number>();
  for (const r of await tx.all(`MATCH (c:Change {action: 'work.stage'})-[:CHANGED]->(w:Work) WHERE c.summary =~ '(?s)\\\\S+ moved to [a-z-]+, dropped(: .*)?' RETURN w.id AS id, max(c.at) AS at`)) {
    const t = ms(r['at']);
    if (t !== null) workDroppedAt.set(str(r['id']), t);
  }
  const owed = new Map<string, { reason: string; by: string; at: string; sha: string }>();
  for (const r of await tx.all(`MATCH (j:Judgement {kind: 'work-more-owed'}) RETURN j.slug AS slug, j.note AS note, j.by AS by, j.at AS at, j.sha AS sha`)) owed.set(str(r['slug']), { reason: str(r['note']), by: str(r['by']), at: str(r['at']), sha: str(r['sha']) });
  const tagAt = new Map<string, number | null>();
  const tagVersion = new Map<string, string>();
  for (const r of await tx.all(`MATCH (r:Repository) WHERE r.releaseTags IS NOT NULL RETURN r.name AS repo, r.releaseTags AS tags`)) {
    try {
      for (const t of Object.values(JSON.parse(str(r['tags'])) as Record<string, { tag: string; version?: string; at: string | null }>)) {
        tagAt.set(`${str(r['repo'])}:${t.tag}`, ms(t.at));
        tagVersion.set(`${str(r['repo'])}:${t.tag}`, str(t.version));
      }
    } catch {
      /* a value that does not read is left out: the tag then has no date */
    }
  }
  const auto = new Map<string, { n: number; tag: string; at: string }>();
  for (const r of await tx.all(`MATCH (c:Change {action: 'work.autoRelease'}) WHERE coalesce(c.undone, false) = false MATCH (c)-[:CHANGED]->(w:Work) RETURN w.id AS id, c.n AS n, c.at AS at, c.undo AS undo ORDER BY c.n`)) {
    try {
      auto.set(str(r['id']), { n: Number(r['n']), tag: str((JSON.parse(str(r['undo'])) as { tag?: string }).tag), at: str(r['at']) });
    } catch {
      /* no plan: not offered for undo */
    }
  }
  void app;
  return { auto, works, commits, agentAt, nextAt, waitAt, decisions, items, workDoneAt, workDroppedAt, tagVersion, owed, tagAt };
}

/** The branch as the graph writes it in `mergedInto` and on MERGED_BY (`main`, `release/1.2.0`). */
const branchLabel = (b: string): string => branchName(b);

function commonTags(cs: CommitFact[]): string[] | null {
  let common = null as Set<string> | null;
  for (const c of cs) {
    if (c.refs === null) return null; // not worked out yet: no tag can be named
    const tags = new Set(c.refs.filter(isTag));
    common = common === null ? tags : new Set([...common].filter((t) => tags.has(t)));
  }
  return common === null ? [] : [...common];
}

function factsOf(base: WorkBase, h: Held, now: number, idleHours: number): WorkFacts {
  const all = [...(h.commits.get(base.id)?.values() ?? [])];
  const anchors = all.filter((c) => c.anchor && c.refs !== null && c.refs.length > 0);
  const inBranch = (c: CommitFact): boolean => c.refs !== null && c.refs.some(isBranch);
  const anchorInBranch = anchors.filter(inBranch);
  // a commit that no release ref holds but that is older than a merge (or squash) of this work, in the SAME repository, that one does hold: the work was probably brought in another way (amended, rebased).
  // It is not counted as unmerged, but it is counted on its own (`broughtIn`) and shown, so nothing is hidden. It never counts for the release (A).
  const covered = (c: CommitFact): boolean => c.at !== null && anchorInBranch.some((a) => a.repo === c.repo && a.at !== null && a.at >= c.at!);
  const outside = all.filter((c) => !c.merge && !inBranch(c));
  const broughtIn = outside.filter(covered).length;
  const unmerged = outside.length - broughtIn;

  const events = new Map<string, number | null>();
  let mergedAt: number | null = null;
  for (const c of all) {
    for (const b of c.into) {
      const had = events.get(b);
      if (had === undefined || (c.at !== null && (had === null || c.at < had))) events.set(b, c.at);
      if (c.at !== null && (mergedAt === null || c.at > mergedAt)) mergedAt = c.at;
    }
  }
  const mergedInto: MergedInto[] = [...events].map(([branch, at]) => ({ branch, at: iso(at) })).sort((a, b) => (a.at ?? '').localeCompare(b.at ?? '') || a.branch.localeCompare(b.branch));

  let lastCommit: number | null = null;
  let newest: CommitFact | null = null;
  for (const c of all) {
    if (c.at !== null && (lastCommit === null || c.at > lastCommit)) lastCommit = c.at;
    if (newest === null || (c.at ?? 0) > (newest.at ?? 0) || ((c.at ?? 0) === (newest.at ?? 0) && c.sha > newest.sha)) newest = c;
  }
  const lastAgent = h.agentAt.get(base.id) ?? null;

  const open = !base.archived && (base.state === 'running' || (base.state === 'waiting' && base.waitingOn === 'agent'));
  let idle: WorkFacts['idle'] = null;
  if (open) {
    const last = Math.max(lastAgent ?? 0, lastCommit ?? 0) || ms(base.claimedAt) || ms(base.updated);
    if (last !== null && last !== 0) {
      const hours = (now - last) / 3_600_000;
      if (hours > idleHours) idle = { since: new Date(last).toISOString(), hours: Math.floor(hours * 10) / 10 };
    }
  }

  // stale words (D): a note that names something settled after the note was written
  const stale: StaleWord[] = [];
  if (!base.archived && base.state !== 'done' && base.state !== 'dropped') {
    const check = (kind: 'next' | 'waiting', text: string, wrote: number | null): void => {
      if (text.trim() === '') return;
      const refs: StaleRef[] = [];
      // a missing date is "not newer than the note": nothing is said that cannot be checked, and a new note always clears the line
      const newerThanNote = (at: number | null): boolean => at !== null && (wrote === null || at > wrote);
      for (const id of new Set(text.match(WORD_ID) ?? [])) {
        const d = h.decisions.get(id);
        if (d && d.status === 'answered' && newerThanNote(d.at)) refs.push({ id, what: 'answered', at: iso(d.at) });
      }
      for (const id of new Set(text.match(ITEM_ID) ?? [])) {
        const i = h.items.get(id);
        if (i && (i.status === 'done' || i.status === 'dropped') && newerThanNote(i.at)) refs.push({ id, what: i.status, at: iso(i.at) });
      }
      for (const id of new Set(text.match(SLUG_TOKEN) ?? [])) {
        if (id === base.id) continue;
        const o = h.works.get(id);
        if (!o) continue;
        const dropped = o.state === 'dropped';
        if (!dropped && !isDoneWork(o)) continue;
        const at = (dropped ? h.workDroppedAt : h.workDoneAt).get(id) ?? null;
        if (newerThanNote(at)) refs.push({ id, what: dropped ? 'dropped' : 'done', at: iso(at) });
      }
      if (refs.length > 0) stale.push({ kind, refs, text: staleText(refs) });
    };
    check('next', base.next, h.nextAt.get(base.id) ?? null);
    if (base.state === 'waiting') check('waiting', base.waitingNote, h.waitAt.get(base.id) ?? null);
  }

  // tags that hold every commit of the work (A): the commits of each repository must share a tag, and every repository must have one.
  // Every commit counts: one that no tag holds keeps the work unreleased, whatever its date (the "brought in" rule is for the merged fact only).
  const byRepo = new Map<string, CommitFact[]>();
  for (const c of all) byRepo.set(c.repo, [...(byRepo.get(c.repo) ?? []), c]);
  const releaseVersion = base.release === null ? null : base.release.slice(base.release.indexOf('@') + 1);
  const names: string[] = [];
  const releasableNames: string[] = [];
  if (byRepo.size > 0) {
    let every = true;
    let everyReleasable = true;
    for (const [repo, cs] of byRepo) {
      const t = commonTags(cs);
      if (t === null || t.length === 0) {
        every = false;
        everyReleasable = false;
        break;
      }
      const mine = t.map((x) => `${repo}:${x.replace(/^refs\/tags\//, '')}`);
      names.push(...mine);
      // a prerelease tag (anything after the version core) never releases work, and neither does the tag of another release than the work's
      const ok = mine.filter((n) => {
        const v = h.tagVersion.get(n) ?? '';
        return /^\d+\.\d+(?:\.\d+)?$/.test(v) && releaseVersion !== null && v === releaseVersion;
      });
      if (ok.length === 0) everyReleasable = false;
      releasableNames.push(...ok);
    }
    if (!every) names.length = 0;
    if (!everyReleasable) releasableNames.length = 0;
  }
  const byDate = (a: string, b: string): number => (h.tagAt.get(a) ?? Infinity) - (h.tagAt.get(b) ?? Infinity) || a.localeCompare(b);
  const tags = names.sort(byDate);
  const releasable = releasableNames.sort(byDate);

  const j = h.owed.get(base.id);
  const owed = j && newest !== null && newest.sha === j.sha ? { reason: j.reason, by: j.by, at: j.at } : null;

  return { id: base.id, commits: all.length, lastCommitAt: iso(lastCommit), mergedInto, mergedAt: iso(mergedAt), unmerged, broughtIn, lastAgentWriteAt: iso(lastAgent), idle, stale, tags, releasable, owed, autoReleased: base.stage === 'released' ? (h.auto.get(base.id) ?? null) : null };
}

/** The newest commit naming a work item, as `dragsilk more-owed` records it (the acknowledgement lapses when a newer one appears). */
export async function newestCommitOf(tx: Tx, work: string): Promise<string | null> {
  const rows = [
    ...(await tx.all(`MATCH (c:Commit)-[:FOR_WORK]->(:Work {id: $w}) RETURN c.sha AS sha, c.at AS at`, { w: work })),
    ...(await tx.all(`MATCH (:Work {id: $w})-[:MERGED_BY]->(c:Commit) RETURN c.sha AS sha, c.at AS at`, { w: work })),
    ...(await tx.all(`MATCH (j:Judgement {kind: 'merge-work', verdict: 'link', slug: $w}) MATCH (c:Commit {repo: j.repo, sha: j.sha}) RETURN c.sha AS sha, c.at AS at`, { w: work })),
  ];
  let best: { sha: string; at: number } | null = null;
  for (const r of rows) {
    const at = ms(r['at']) ?? 0;
    const sha = str(r['sha']);
    if (best === null || at > best.at || (at === best.at && sha > best.sha)) best = { sha, at };
  }
  return best?.sha ?? null;
}

const memo = new WeakMap<Tx, Promise<LoadedFacts>>();

/** The facts of every work item, in one read. Memoized for the transaction, so the five lists of the health check read the graph once. */
export function loadFacts(app: App, tx: Tx): Promise<LoadedFacts> {
  const hit = memo.get(tx);
  if (hit) return hit;
  const p = (async (): Promise<LoadedFacts> => {
    const now = clock();
    const idleHours = app.config.work_idle_hours ?? DEFAULT_WORK_IDLE_HOURS;
    const h = await readAll(app, tx);
    const facts = new Map<string, WorkFacts>();
    for (const w of h.works.values()) facts.set(w.id, factsOf(w, h, now, idleHours));

    const byItem = new Map<string, ItemBase>();
    for (const r of await tx.all(`MATCH (i:Item) WHERE i.status IN ['planned', 'in-progress'] AND coalesce(i.archived, false) = false MATCH (w:Work)-[:BUILDS]->(i) RETURN i.id AS id, i.status AS status, collect(w.id) AS works`)) {
      byItem.set(str(r['id']), { id: str(r['id']), status: str(r['status']), works: ((r['works'] as unknown[]) ?? []).map(str).flatMap((id) => (h.works.has(id) ? [{ id, stage: h.works.get(id)!.stage, state: h.works.get(id)!.state }] : [])) });
    }

    // a release whose tag exists in a repository while the release is not closed (E)
    const releaseTags: ReleaseTagFact[] = [];
    const open = new Set((await tx.all(`MATCH (r:Release) WHERE coalesce(r.kind, 'release') = 'release' AND r.status <> 'released' RETURN r.id AS id`)).map((r) => str(r['id'])));
    const projectOf = new Map(reposOf(app.config).map((r) => [r.name, r.project ?? r.name]));
    for (const r of await tx.all(`MATCH (r:Repository) WHERE r.releaseTags IS NOT NULL RETURN r.name AS repo, r.releaseTags AS tags ORDER BY r.name`)) {
      let parsed: Record<string, { tag: string; version: string; at: string | null }> = {};
      try {
        parsed = JSON.parse(str(r['tags'])) as typeof parsed;
      } catch {
        continue;
      }
      const repo = str(r['repo']);
      for (const t of Object.values(parsed)) {
        const release = [`${projectOf.get(repo) ?? repo}@${t.version}`, t.version].find((id) => open.has(id));
        if (!release) continue;
        const openWork = [...h.works.values()].filter((w) => w.release === release && w.state !== 'dropped' && !w.archived && w.stage !== 'released').length;
        releaseTags.push({ release, repo, tag: t.tag, since: t.at, openWork });
      }
    }
    return { asOf: new Date(now).toISOString(), idleHours, facts, works: h.works, openItems: [...byItem.values()], releaseTags };
  })();
  memo.set(tx, p);
  return p;
}
