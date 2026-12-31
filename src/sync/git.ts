// The git half of `dragsilk sync` (build spec 3.2): for every configured repository, read what is new since the last run and
// write the code CACHE (Repository, Commit, File and their edges). Nothing here is a judgement and nothing here writes a
// Change row: a rebuild of the cache gives the same graph. Every string from git is data (src/git).
import { existsSync, realpathSync } from 'node:fs';
import { DEFAULT_BULK_COMMIT_FILES, reposOf, type RepoSetting } from '../config.ts';
import { referenceBranchOf, releaseRefOf } from '../profile/lines.ts';
import { contractOf, type CommitContract } from '../profile/contract.ts';
import { repoRoot } from '../env.ts';
import type { App } from '../graph/core.ts';
import { bumpCodeGeneration } from '../graph/code-gen.ts';
import { Refusal } from '../graph/errors.ts';
import { withRead, withWrite } from '../db/access.ts';
import type { Tx } from '../graph/tx.ts';
import { changedFiles, dateOk, commitType, firstParentMerges, listTips, listWorktrees, newCommits, readCommits, readTrailers, structureStartInfo, SUBJECT_MAX, type LogCommit, type RefTip } from '../git/commits.ts';
import { GitError, GitRepo } from '../git/run.ts';
import { DEFAULT_TAG_PATTERN, tagMatcher } from '../git/release-tags.ts';
import { refreshContainment } from './containment.ts';
import { clean, isFullSha } from '../git/safe.ts';
import { syncBugCode } from './git-bugs.ts';
import { makeStubs } from './stubs.ts';

// The branches a merge into makes "released" work (contract P2) are the repository's `release_branches` (src/profile/lines.ts `releaseRefOf`).
// A tag `v<version>` names the release `<version>` (contract P2); the pattern is a setting of the repository (src/git/release-tags.ts).

export interface GitSyncOptions {
  /** Only these repositories (by name); null = all. */
  repos?: ReadonlySet<string> | null;
  /** Start after this commit (a full or abbreviated id): the walk leaves it and everything below it out. */
  since?: string | null;
  /** Read and count what would be stored; write nothing (not even the cursor). */
  dryRun?: boolean;
}

export interface RepoReport {
  repo: string;
  skipped: string | null;
  commitsRead: number;
  tracked: number;
  filesLinked: number;
  bulk: number;
  merges: number;
  tags: number;
  mergedBy: number;
  refusedPaths: number;
  refusedRefs: number;
  bugs: { observed: number; suspected: number; confirmed: number; fixedIn: number } | null;
  /** Work state from facts: what the containment step did (refs read, git calls made, refs git could not read). */
  containment?: { refs: number; gitCalls: number; failed: string[] };
  ms: number;
}

export const chunk = <T>(xs: readonly T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
};

/** A cache write: its own transaction, no Change row. */
export async function writeCache<T>(app: App, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withWrite(app.driver, fn);
}

export function readCache<T>(app: App, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withRead(app.driver, fn);
}

/** Run `fn` over the items, `width` at a time, results in order. */
export async function pool<T, R>(items: readonly T[], width: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker));
  return out;
}

export const repoSettings = (app: App): RepoSetting[] => reposOf(app.config).filter((r) => r.path !== '');

/** Which configured repository does this worktree folder belong to? Asked of git (`worktree list`) in each CONFIGURED repository; git is never run on `path` itself. */
export async function repoNameOfPath(app: App, path: string): Promise<string> {
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    throw new Refusal('that folder does not exist', 400, 'BAD_INPUT');
  }
  for (const s of repoSettings(app)) {
    if (!existsSync(s.path)) continue;
    try {
      const mine = realpathSync(s.path);
      if (real === mine) return s.name;
      for (const w of await listWorktrees(new GitRepo(s.name, mine))) {
        try {
          if (realpathSync(w.path) === real) return s.name;
        } catch {
          /* a worktree folder that is gone */
        }
      }
    } catch (e) {
      if (!(e instanceof GitError)) throw e;
    }
  }
  throw new Refusal('that folder is not a worktree of a repository the tracker reads (no git was run on it)', 400, 'BAD_INPUT');
}

interface Cursor {
  tips: Record<string, string>;
}

async function loadCursor(app: App, repo: string): Promise<Cursor> {
  const r = await readCache(app, (tx) => tx.one(`MATCH (r:Repository {id: $id}) RETURN r.tips AS tips`, { id: repo }));
  try {
    const parsed = JSON.parse(typeof r?.['tips'] === 'string' ? r['tips'] : '{}') as unknown;
    const tips: Record<string, string> = {};
    if (parsed && typeof parsed === 'object') for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) if (typeof v === 'string' && isFullSha(v)) tips[k] = v;
    return { tips };
  } catch {
    return { tips: {} };
  }
}

/** Whether a commit is under the rule: every commit (`'all'`), a member of the set, or none (the rule has not started). */
const isUnderRule = (u: Set<string> | 'all' | null, sha: string): boolean => u === 'all' || (u?.has(sha) ?? false);

/** An ISO date, or null for a commit whose date is outside the range (H2): the commit is stored with no date and the doctor lists it. */
const pad = (t: number): string | null => (dateOk(t) ? new Date(t * 1000).toISOString() : null);

interface StoreCtx {
  repo: GitRepo;
  cap: number;
  /** null = the rule has not started in this repository (no start commit); `'all'` = every commit is under the rule (`rule_start: "all"`). */
  underRule: Set<string> | 'all' | null;
  /** The trailer names and patterns of the repository's project. */
  contract: CommitContract;
  /** merge commit -> the release branches it was merged into (first-parent). */
  mergedInto: Map<string, string[]>;
  refusedPaths: number;
}

const MERGE_SUBJECT = [/^Merge branch '([^']{1,200})'/, /^Merge pull request #\d+ from \S+?\/(\S{1,200})/, /^Merge remote-tracking branch '(?:[^/']+\/)?([^']{1,200})'/];

function mergeBranchOf(subject: string): string | null {
  for (const re of MERGE_SUBJECT) {
    const m = re.exec(subject);
    if (m) return clean(m[1], 120);
  }
  return null;
}

export interface StoreStats {
  stored: number;
  files: number;
  bulk: number;
}

/** Store commits as Commit nodes (with their files). Every commit given is one the rules say to keep. */
export async function storeCommits(app: App, c: StoreCtx, commits: readonly LogCommit[]): Promise<StoreStats> {
  const stats: StoreStats = { stored: 0, files: 0, bulk: 0 };
  if (commits.length === 0) return stats;
  const name = c.repo.name;
  const rows = await pool(commits, 4, async (lc) => {
    const t = readTrailers(lc.trailers, c.contract);
    const merge = lc.parents.length > 1;
    const f = merge ? { files: [], total: 0, refused: 0 } : await changedFiles(c.repo, lc.sha, c.cap).catch((e: unknown) => {
      if (e instanceof GitError) return { files: [], total: 0, refused: 0 };
      throw e;
    });
    const bulk = f.total > c.cap;
    c.refusedPaths += f.refused;
    return {
      lc,
      t,
      merge,
      bulk,
      files: bulk ? [] : f.files,
      total: f.total,
      row: {
        id: `${name}:${lc.sha}`,
        sha: lc.sha,
        repo: name,
        at: lc.dateBad ? null : pad(lc.at),
        dateBad: lc.dateBad,
        subject: clean(lc.subject, SUBJECT_MAX),
        type: commitType(lc.subject),
        merge,
        work: t.work[0] ?? null,
        bugs: t.bug,
        bugNone: t.bugNone,
        malformed: t.malformed,
        underRule: isUnderRule(c.underRule, lc.sha),
        bulk,
        filesChanged: f.total,
        mergeBranch: merge ? mergeBranchOf(lc.subject) : null,
        mergedInto: c.mergedInto.get(lc.sha) ?? [],
      },
    };
  });
  await writeCache(app, (tx) => tx.exec(`MERGE (r:Repository {id: $name}) SET r.name = $name`, { name }));
  for (const part of chunk(rows, 200)) {
    await writeCache(app, async (tx) => {
      await tx.exec(
        `UNWIND $rows AS r
         MERGE (c:Commit {id: r.id})
         SET c.sha = r.sha, c.repo = r.repo, c.at = datetime(r.at), c.dateBad = r.dateBad, c.subject = r.subject, c.type = r.type, c.merge = r.merge,
             c.workSlug = r.work, c.bugIds = r.bugs, c.bugNone = r.bugNone, c.malformed = r.malformed, c.underRule = r.underRule,
             c.bulk = r.bulk, c.filesChanged = toInteger(r.filesChanged), c.mergeBranch = r.mergeBranch,
             c.mergedInto = CASE WHEN size(r.mergedInto) > 0 THEN r.mergedInto ELSE coalesce(c.mergedInto, []) END
         WITH c, r MATCH (rep:Repository {id: r.repo}) MERGE (c)-[:IN_REPO]->(rep)`,
        { rows: part.map((p) => p.row) },
      );
      const fileRows = part.flatMap((p) => p.files.map((f) => ({ commit: p.row.id, repo: name, fid: `${name}:${f.path}`, path: f.path, status: f.status, from: f.from ?? null })));
      // a rename: the old path is a File too, and MOVED_TO says where it went (for the per-file history; the check follows renames by itself)
      const moves = part.flatMap((p) => p.files.filter((f) => f.status === 'R' && f.from).map((f) => ({ repo: name, sha: p.row.sha, aid: `${name}:${f.from}`, apath: f.from!, bid: `${name}:${f.path}` })));
      for (const mr of chunk(moves, 500)) {
        await tx.exec(
          `UNWIND $rows AS r
           MATCH (rep:Repository {id: r.repo})
           MERGE (a:File {id: r.aid}) ON CREATE SET a.repo = r.repo, a.path = r.apath
           MERGE (a)-[:IN_REPO]->(rep)`,
          { rows: mr },
        );
      }
      for (const fr of chunk(fileRows, 500)) {
        await tx.exec(
          `UNWIND $rows AS r
           MATCH (c:Commit {id: r.commit}) MATCH (rep:Repository {id: r.repo})
           MERGE (f:File {id: r.fid}) ON CREATE SET f.repo = r.repo, f.path = r.path
           MERGE (f)-[:IN_REPO]->(rep)
           MERGE (c)-[ch:CHANGES]->(f) SET ch.status = r.status, ch.from = r.from
           WITH f, r WHERE r.status = 'R' AND r.from IS NOT NULL
           MATCH (a:File {id: r.repo + ':' + r.from})
           MERGE (a)-[m:MOVED_TO {commit: r.sha}]->(f)`,
          { rows: fr.map((x) => ({ ...x, sha: x.commit.slice(x.commit.indexOf(':') + 1) })) },
        );
      }
    });
  }
  for (const r of rows) {
    stats.stored++;
    stats.files += r.files.length;
    if (r.bulk) stats.bulk++;
  }
  return stats;
}

/** Link stored commits to the work and bugs their trailers name (those that exist now; run again when new ones appear). */
export async function healLinks(app: App): Promise<void> {
  await writeCache(app, async (tx) => {
    await tx.exec(`MATCH (c:Commit) WHERE c.workSlug IS NOT NULL AND NOT (c)-[:FOR_WORK]->() MATCH (w:Work {id: c.workSlug}) MERGE (c)-[:FOR_WORK {source: 'trailer'}]->(w)`);
    await tx.exec(`MATCH (c:Commit) WHERE c.type = 'fix' AND size(c.bugIds) > 0 UNWIND c.bugIds AS bid MATCH (b:Bug {id: bid}) MERGE (c)-[f:FIXES]->(b) ON CREATE SET f.source = 'trailer'`);
    await tx.exec(`MATCH (c:Commit) WHERE (c.type IS NULL OR c.type <> 'fix') AND size(c.bugIds) > 0 UNWIND c.bugIds AS bid MATCH (b:Bug {id: bid}) MERGE (c)-[:MENTIONS]->(b)`);
  });
}

/** The merge commit on `into` (first-parent) that brought `sha` in: the oldest first-parent merge that has it as an ancestor, or null. */
export async function mergeThatBrought(repo: GitRepo, sha: string, intoRef: string): Promise<string | null> {
  if (!isFullSha(sha)) return null;
  const refName = intoRef.replace(/^refs\/heads\//, '');
  const out = await repo.tryRun(['rev-list', '--first-parent', '--ancestry-path', '--merges', '--stdin', '--end-of-options', refName], { input: `^${sha}\n`, timeoutMs: 30_000 });
  const lines = (out ?? '').split('\n').filter(isFullSha);
  return lines.at(-1) ?? null; // rev-list prints newest first: the last is the oldest merge that contains it
}

async function linkMergedBy(app: App, repoName: string, work: string, into: string, commitSha: string): Promise<boolean> {
  return writeCache(app, async (tx) => {
    const r = await tx.one(
      `MATCH (w:Work {id: $work}) MATCH (m:Commit {id: $m})
       OPTIONAL MATCH (w)-[e:MERGED_BY {into: $into}]->()
       WITH w, m, count(e) AS n WHERE n = 0
       MERGE (w)-[:MERGED_BY {into: $into}]->(m) RETURN 1 AS ok`,
      { work, into, m: `${repoName}:${commitSha}` },
    );
    return r !== null;
  });
}

/** Commits a dry run would also read by name: release merges and tagged commits that the walk did not bring. */
function extraCount(mergedInto: Map<string, string[]>, tagTips: RefTip[], keep: Map<string, LogCommit>): number {
  return new Set([...mergedInto.keys(), ...tagTips.map((t) => t.sha)].filter((s) => !keep.has(s))).size;
}

export async function syncRepo(app: App, setting: RepoSetting, o: GitSyncOptions): Promise<RepoReport> {
  const t0 = Date.now();
  const empty = (skipped: string): RepoReport => ({ repo: setting.name, skipped, commitsRead: 0, tracked: 0, filesLinked: 0, bulk: 0, merges: 0, tags: 0, mergedBy: 0, refusedPaths: 0, refusedRefs: 0, bugs: null, ms: Date.now() - t0 });
  if (!existsSync(setting.path)) return empty('the folder is not there');
  const repo = new GitRepo(setting.name, realpathSync(setting.path));
  const cfg = app.config;
  const cap = cfg.bulk_commit_files ?? DEFAULT_BULK_COMMIT_FILES;
  const { tips, skipped: refusedRefs } = await listTips(repo).catch((e: unknown) => {
    if (e instanceof GitError) return { tips: null, skipped: 0 };
    throw e;
  });
  if (tips === null) return empty('not a git repository');
  const cursor = await loadCursor(app, setting.name);
  const have = await repo.existing(Object.values(cursor.tips)); // an old tip git no longer has (pruned) is dropped
  const nots = [...new Set(Object.values(cursor.tips).filter((s) => have.has(s)))];
  // `--since` is for a first import only (M2): with a cursor it would hide the commits between the cursor and `since` for
  // good. A `since` this repository lacks stops this repository only, never the repositories after it.
  let sinceSha: string | null = null;
  if (o.since && nots.length === 0) {
    sinceSha = await repo.verifyCommit(o.since).catch(() => null);
    if (sinceSha === null) return empty(`${setting.name} has no commit ${clean(o.since, 40)}`);
    nots.push(sinceSha);
  }
  const { commits: fresh } = await newCommits(repo, nots);

  // the rule starts where the project's profile says (PROFILE.md 4.3): at the first commit, at a marker file, or at one commit
  const contract = contractOf(app, setting.name);
  const refName = referenceBranchOf(cfg, setting);
  const refSha = (await repo.resolveRef(refName).catch(() => null)) ?? (await repo.resolveRef('main').catch(() => null));
  const startInfo = refSha ? await structureStartInfo(repo, refName, contract.ruleStart).then((s) => (s.start ? s : structureStartInfo(repo, 'main', contract.ruleStart).then((m) => (m.start ? m : { start: null, problem: s.problem ?? m.problem })))) : { start: null, problem: null };
  const start = startInfo.start;
  let underRule: Set<string> | 'all' | null = null;
  let startAt: string | null = null;
  const preRule: { count: number; sample: { sha: string; subject: string }[] } = { count: 0, sample: [] };
  if (start) {
    const startCommit = (await readCommits(repo, [start]))[0];
    startAt = startCommit ? pad(startCommit.at) : null;
    if (contract.ruleStart === 'all') underRule = 'all'; // every commit is under the rule: nothing is "before the rule"
    else {
      const out = await repo.tryRun(['rev-list', '--all', '--ancestry-path', '--stdin'], { input: `^${start}\n`, timeoutMs: 60_000 });
      const set = new Set([...(out ?? '').split('\n').filter(isFullSha), start]);
      underRule = set;
      // B1: commits of the reference that the rule does not cover (a branch forked before the start, merged in after it)
      const reach = await repo.tryRun(['log', '--format=%H%x09%s', '--end-of-options', refSha ?? start, `^${start}`], { timeoutMs: 60_000 });
      for (const ln of (reach ?? '').split('\n')) {
        const [sha, ...rest] = ln.split('\t');
        if (!sha || !isFullSha(sha) || set.has(sha)) continue;
        preRule.count++;
        if (preRule.sample.length < 200) preRule.sample.push({ sha, subject: clean(rest.join('\t'), 120) });
      }
    }
  }

  // merges into release branches (first-parent merges newer than that branch's old tip)
  const releaseTips = tips.filter((t) => releaseRefOf(setting).test(t.ref));
  const mergedInto = new Map<string, string[]>();
  for (const t of releaseTips) {
    const old = cursor.tips[t.ref];
    const stop = old && have.has(old) ? [old] : sinceSha ? [sinceSha] : [];
    const name = t.ref.replace(/^refs\/heads\//, '');
    for (const m of await firstParentMerges(repo, name, stop).catch(() => [])) mergedInto.set(m, [...(mergedInto.get(m) ?? []), name]);
  }
  const matchTag = tagMatcher(setting.tagPattern ?? DEFAULT_TAG_PATTERN);
  const tagTips = tips.filter((t) => matchTag(t.ref) !== null && cursor.tips[t.ref] !== t.sha);

  // which fresh commits are kept
  const keep = new Map<string, LogCommit>();
  for (const c of fresh) {
    const t = readTrailers(c.trailers, contract);
    const inRule = isUnderRule(underRule, c.sha);
    if (t.work.length > 0 || t.bug.length > 0 || t.bugNone.length > 0 || (inRule && t.malformed.length > 0) || mergedInto.has(c.sha)) keep.set(c.sha, c);
  }
  const ctx: StoreCtx = { repo, cap, underRule, contract, mergedInto, refusedPaths: 0 };
  if (o.dryRun === true) {
    return { repo: setting.name, skipped: null, commitsRead: fresh.length, tracked: keep.size + extraCount(mergedInto, tagTips, keep), filesLinked: 0, bulk: 0, merges: mergedInto.size, tags: tagTips.length, mergedBy: 0, refusedPaths: 0, refusedRefs, bugs: null, ms: Date.now() - t0 };
  }
  // a release merge or a tagged commit that is older than this run's walk (a tag made later): read it by name
  const extra = [...mergedInto.keys(), ...tagTips.map((t) => t.sha)].filter((s) => !keep.has(s));
  for (const c of await readCommits(repo, extra)) keep.set(c.sha, c);
  const stats = await storeCommits(app, ctx, [...keep.values()]);

  // tags
  let tagged = 0;
  for (const t of tagTips) {
    const m = matchTag(t.ref);
    if (!m) continue;
    // the release is `<project>@<version>` (a release made before projects has the bare version as its id)
    const ok = await writeCache(app, (tx) => tx.one(`MATCH (r:Release) WHERE r.id = $v OR r.id = $pv MATCH (c:Commit {id: $c}) MERGE (r)-[x:TAGGED]->(c) SET x.tag = $tag RETURN 1 AS ok`, { v: m.version, pv: `${setting.project ?? setting.name}@${m.version}`, c: `${setting.name}:${t.sha}`, tag: m.tag }));
    if (ok) tagged++;
  }

  await makeStubs(app);
  await healLinks(app);

  // work merged into a release branch: a merge commit that brought a commit of the work, a squash commit that carries its Work:,
  // or the work's own branch tip when git still has it
  let mergedBy = 0;
  for (const [m, intos] of mergedInto) {
    const lc = keep.get(m);
    if (!lc || lc.parents.length < 2) continue;
    const brought = (await repo.tryRun(['rev-list', '--stdin', lc.parents[1]!], { input: `^${lc.parents[0]}\n`, timeoutMs: 30_000 }))?.split('\n').filter(isFullSha) ?? [];
    const slugs = await readCache(app, (tx) => tx.all(`MATCH (c:Commit {repo: $repo}) WHERE c.sha IN $shas AND c.workSlug IS NOT NULL RETURN DISTINCT c.workSlug AS w`, { repo: setting.name, shas: brought.slice(0, 5000) }));
    for (const s of slugs) for (const into of intos) if (await linkMergedBy(app, setting.name, String(s['w']), into, m)) mergedBy++;
  }
  for (const t of releaseTips) {
    const into = t.ref.replace(/^refs\/heads\//, '');
    const old = cursor.tips[t.ref];
    const line = (await repo.tryRun(['rev-list', '--first-parent', '--no-merges', '--stdin', '--end-of-options', into], { input: old && have.has(old) ? `^${old}\n` : sinceSha ? `^${sinceSha}\n` : '', timeoutMs: 60_000 }))?.split('\n').filter(isFullSha) ?? [];
    const lineSet = new Set(line);
    const newestPerWork = new Map<string, string>();
    for (const sha of line) {
      const c = keep.get(sha);
      if (c) {
        const w = readTrailers(c.trailers, contract).work[0];
        if (w && !newestPerWork.has(w) && lineSet.has(sha)) newestPerWork.set(w, sha); // `line` is newest first
      }
    }
    for (const [w, sha] of newestPerWork) if (await linkMergedBy(app, setting.name, w, into, sha)) mergedBy++;
  }
  // a work item whose branch is still in git and was merged: found by ancestry
  const branched = await readCache(app, (tx) => tx.all(`MATCH (w:Work)-[:ON_BRANCH]->(b:Branch) WHERE NOT (w)-[:MERGED_BY]->() RETURN w.id AS w, b.id AS branch`));
  for (const row of branched) {
    const branch = String(row['branch']);
    const tip = tips.find((t) => t.ref === `refs/heads/${branch}`);
    if (!tip || releaseRefOf(setting).test(tip.ref)) continue;
    for (const rt of releaseTips) {
      if (!(await repo.isAncestor(tip.sha, rt.sha).catch(() => false))) continue;
      const into = rt.ref.replace(/^refs\/heads\//, '');
      const m = await mergeThatBrought(repo, tip.sha, rt.ref);
      if (m) {
        for (const c of await readCommits(repo, [m])) await storeCommits(app, { ...ctx, mergedInto: new Map([[m, [into]]]) }, [c]);
        if (await linkMergedBy(app, setting.name, String(row['w']), into, m)) mergedBy++;
      }
    }
  }

  let bugs: RepoReport['bugs'] = null;
  if (cfg.repo && realpathSync(cfg.repo) === repo.path) bugs = await syncBugCode(app, repo, { tips, comparison: refSha ? refName : null, ctx, fresh: [...keep.keys()] });

  // which release branches and release tags hold each tracked commit (read by the work facts; one pass of git per changed ref)
  const containment = await refreshContainment(app, repo, setting, tips, cursor.tips);
  const failedRefs = new Set(containment.failed);

  // the cursor moves only over commits that were walked: a `--since` walk leaves it where it was, so the next plain sync reads the rest (M2)
  if (sinceSha !== null) return { repo: setting.name, skipped: null, commitsRead: fresh.length, tracked: stats.stored, filesLinked: stats.files, bulk: stats.bulk, merges: mergedInto.size, tags: tagged, mergedBy, refusedPaths: ctx.refusedPaths, refusedRefs, bugs, containment: { refs: containment.refs, gitCalls: containment.gitCalls, failed: containment.failed }, ms: Date.now() - t0 };
  const now: Record<string, string> = {};
  for (const t of tips) if (!failedRefs.has(t.ref)) now[t.ref] = t.sha; // a ref git could not read stays out of the cursor: it is read again next time
  await writeCache(app, (tx) =>
    tx.exec(
      `MERGE (r:Repository {id: $name}) SET r.name = $name, r.tips = $tips, r.ruleStart = $start, r.ruleStartAt = $startAt, r.ruleProblem = $ruleProblem, r.preRuleCount = $preCount, r.preRuleSample = $preSample, r.lastSyncAt = datetime(), r.refusedPaths = coalesce(r.refusedPaths, 0) + $refused, r.skippedRefs = $skippedRefs`,
      { name: setting.name, tips: JSON.stringify(now), start, startAt, ruleProblem: startInfo.problem, preCount: preRule.count, preSample: JSON.stringify(preRule.sample), refused: ctx.refusedPaths, skippedRefs: refusedRefs },
    ),
  );
  return { repo: setting.name, skipped: null, commitsRead: fresh.length, tracked: stats.stored, filesLinked: stats.files, bulk: stats.bulk, merges: mergedInto.size, tags: tagged, mergedBy, refusedPaths: ctx.refusedPaths, refusedRefs, bugs, containment: { refs: containment.refs, gitCalls: containment.gitCalls, failed: containment.failed }, ms: Date.now() - t0 };
}

/** The git half of a sync: every configured repository (or those named), one after the other. Returns one line of words. */
export async function syncGit(app: App, o: GitSyncOptions = {}): Promise<{ text: string; reports: RepoReport[] }> {
  const reports: RepoReport[] = [];
  for (const s of repoSettings(app)) {
    if (o.repos && !o.repos.has(s.name)) continue;
    try {
      const r = await syncRepo(app, s, o);
      reports.push(r);
      // new commits or new links: the card markers are worked out again (a sync that found nothing leaves them alone)
      if (r.commitsRead > 0 || r.tracked > 0 || (r.bugs !== null && r.bugs.observed + r.bugs.suspected + r.bugs.confirmed + r.bugs.fixedIn > 0)) bumpCodeGeneration(app);
    } catch (e) {
      if (e instanceof Refusal) throw e;
      reports.push({ repo: s.name, skipped: e instanceof Error ? clean(e.message, 200) : 'failed', commitsRead: 0, tracked: 0, filesLinked: 0, bulk: 0, merges: 0, tags: 0, mergedBy: 0, refusedPaths: 0, refusedRefs: 0, bugs: null, ms: 0 });
    }
  }
  const text = reports.length === 0 ? 'git: no repository is configured' : `git: ${reports.map((r) => (r.skipped ? `${r.repo} skipped (${r.skipped})` : `${r.repo} ${r.commitsRead} new commits read, ${r.tracked} tracked, ${r.filesLinked} file links${r.bulk ? `, ${r.bulk} bulk` : ''}${r.tags ? `, ${r.tags} tags` : ''}${r.mergedBy ? `, ${r.mergedBy} merged-by` : ''}${r.containment && r.containment.failed.length > 0 ? `, git could not read ${r.containment.failed.length} ref${r.containment.failed.length === 1 ? '' : 's'} for the release facts (${r.containment.failed.slice(0, 3).join(', ')}); read again next sync` : ''} (${r.ms} ms)`)).join('; ')}`;
  return { text, reports };
}

export type { RefTip };
