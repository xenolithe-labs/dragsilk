// Work state from facts: which release branches and release tags each tracked commit is contained in. The sync computes it once per
// change of a ref and keeps it on the Commit (`inRefs`, a cache like the commit itself), so no page, no doctor run and no command asks
// git "is this commit in that tag" per work item: they read the graph. It also keeps the release tags of the repository with their
// dates (`Repository.releaseTags`), which "a release's tag exists but the release is not closed" reads.
//
//   - a ref whose tip moved (or is new) is read whole: `git rev-list <ref>` (about 10 ms for 6000 commits) and intersected with the
//     tracked commits; a ref that went away is taken off every commit;
//   - a tracked commit with no `inRefs` yet (just stored, or stored before this existed) is asked of git by name,
//     `git for-each-ref --contains <sha>` over the release refs, when there are few; with many, every ref is read whole;
//   - one full pass when the `factsRev` marker of the repository is not this code's (the cursor hides what was stored earlier).
//
// Nothing here is a judgement and nothing writes a Change row: a rebuild of the cache gives the same graph.
import type { RepoSetting } from '../config.ts';
import type { App } from '../graph/core.ts';
import { DEFAULT_TAG_PATTERN, tagMatcher } from '../git/release-tags.ts';
import type { RefTip } from '../git/commits.ts';
import { readCommits } from '../git/commits.ts';
import { gitCallCount, type GitRepo } from '../git/run.ts';
import { isFullSha } from '../git/safe.ts';
import { chunk, readCache, writeCache } from './git.ts';
import { releaseRefOf } from '../profile/lines.ts';

/** Bump it when what `inRefs` holds changes: the next sync reads everything once. */
export const FACTS_REV = 1;
/** Up to this many commits with no `inRefs` are asked of git one by one; more than that and every release ref is read whole. */
const BY_NAME_MAX = 60;

export interface ReleaseTagInfo {
  tag: string;
  version: string;
  sha: string;
  /** ISO date of the commit the tag points at (null when git's date is out of range). */
  at: string | null;
}

export interface ContainmentReport {
  /** Commits whose `inRefs` were written in this run. */
  commits: number;
  /** Refs read whole in this run. */
  refs: number;
  tags: number;
  /** Refs (and commits, by name) whose git call failed: their old value was kept and the sync reads them again next time. */
  failed: string[];
  /** The git processes this call started (zero when nothing moved). */
  gitCalls: number;
  ms: number;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

export async function refreshContainment(app: App, repo: GitRepo, setting: RepoSetting, tips: readonly RefTip[], cursorTips: Readonly<Record<string, string>>): Promise<ContainmentReport> {
  const t0 = Date.now();
  const calls0 = gitCallCount();
  const failed: string[] = [];
  const matchTag = tagMatcher(setting.tagPattern ?? DEFAULT_TAG_PATTERN);
  const refs = tips.filter((t) => releaseRefOf(setting).test(t.ref) || matchTag(t.ref) !== null);
  const current = new Set(refs.map((r) => r.ref));
  const meta = await readCache(app, (tx) => tx.one(`MATCH (r:Repository {id: $id}) RETURN r.factsRev AS rev, r.releaseTags AS tags`, { id: setting.name }));
  const full = Number(meta?.['rev'] ?? 0) !== FACTS_REV;

  // the release tags with their dates: what was stored, plus any tag that is new or moved
  let known: Record<string, ReleaseTagInfo> = {};
  try {
    const parsed = JSON.parse(str(meta?.['tags']) || '{}') as unknown;
    if (parsed && typeof parsed === 'object') known = parsed as Record<string, ReleaseTagInfo>;
  } catch {
    known = {};
  }
  const tagRows: ReleaseTagInfo[] = [];
  const needDate: { tag: string; version: string; sha: string }[] = [];
  for (const t of tips) {
    const m = matchTag(t.ref);
    if (!m) continue;
    const had = known[m.tag];
    if (had && had.sha === t.sha) tagRows.push(had);
    else needDate.push({ ...m, sha: t.sha });
  }
  if (needDate.length > 0) {
    const dates = new Map<string, string | null>();
    for (const c of await readCommits(repo, needDate.map((n) => n.sha))) dates.set(c.sha, c.dateBad ? null : new Date(c.at * 1000).toISOString());
    for (const n of needDate) tagRows.push({ tag: n.tag, version: n.version, sha: n.sha, at: dates.get(n.sha) ?? null });
  }
  tagRows.sort((a, b) => a.tag.localeCompare(b.tag));

  const tracked = await readCache(app, (tx) => tx.all(`MATCH (c:Commit {repo: $repo}) RETURN c.sha AS sha, c.inRefs IS NULL AS pending`, { repo: setting.name }));
  const trackedShas = new Set(tracked.map((r) => str(r['sha'])));
  const pending = tracked.filter((r) => r['pending'] === true).map((r) => str(r['sha']));
  const vanished = Object.keys(cursorTips).filter((k) => (releaseRefOf(setting).test(k) || matchTag(k) !== null) && !current.has(k));
  const manyPending = pending.length > BY_NAME_MAX;
  const changed = refs.filter((r) => full || manyPending || cursorTips[r.ref] !== r.sha);
  const changedSet = new Set(changed.map((r) => r.ref));
  let written = 0;

  if (vanished.length > 0) {
    await writeCache(app, (tx) => tx.exec(`MATCH (c:Commit {repo: $repo}) WHERE c.inRefs IS NOT NULL AND any(x IN c.inRefs WHERE NOT x IN $current) SET c.inRefs = [x IN c.inRefs WHERE x IN $current]`, { repo: setting.name, current: [...current] }));
  }

  // a few commits with nothing yet: ask git about each of them
  if (pending.length > 0 && !manyPending) {
    const rows: { sha: string; refs: string[] }[] = [];
    for (const sha of pending) {
      const out = await repo.tryRun(['for-each-ref', '--contains', sha, '--format=%(refname)', 'refs/heads/main', 'refs/heads/integrate', 'refs/tags']);
      if (out === null) {
        failed.push(`commit ${sha.slice(0, 10)}`); // left with no value: it is asked again next time
        continue;
      }
      rows.push({ sha, refs: out.split('\n').filter((r) => current.has(r) && !changedSet.has(r)).sort() });
    }
    for (const part of chunk(rows, 500)) {
      await writeCache(app, (tx) => tx.exec(`UNWIND $rows AS r MATCH (c:Commit {id: $repo + ':' + r.sha}) SET c.inRefs = r.refs`, { rows: part, repo: setting.name }));
    }
    written += rows.length;
  } else if (pending.length > 0) {
    // every release ref is read whole below; give the pending commits an empty list now so that they are no longer "pending"
    await writeCache(app, (tx) => tx.exec(`MATCH (c:Commit {repo: $repo}) WHERE c.inRefs IS NULL SET c.inRefs = []`, { repo: setting.name }));
    written += pending.length;
  }

  // a ref that is new or moved is read whole
  for (const r of changed) {
    const out = await repo.tryRun(['rev-list', '--end-of-options', r.sha], { timeoutMs: 60_000, maxBytes: 128 * 1024 * 1024 });
    if (out === null) {
      // git failed: what the commits held for this ref stays as it was (an empty answer would take the ref off every commit), and the cursor does not move over it
      failed.push(r.ref);
      continue;
    }
    const inRef = out.split('\n').filter((s) => isFullSha(s) && trackedShas.has(s));
    for (const part of chunk(inRef, 2000)) {
      await writeCache(app, (tx) =>
        tx.exec(`UNWIND $shas AS s MATCH (c:Commit {id: $repo + ':' + s}) SET c.inRefs = CASE WHEN $ref IN coalesce(c.inRefs, []) THEN c.inRefs ELSE coalesce(c.inRefs, []) + $ref END`, { shas: part, repo: setting.name, ref: r.ref }),
      );
    }
    // commits the ref no longer reaches (a reset branch)
    await writeCache(app, (tx) => tx.exec(`MATCH (c:Commit {repo: $repo}) WHERE $ref IN c.inRefs AND NOT c.sha IN $shas SET c.inRefs = [x IN c.inRefs WHERE x <> $ref]`, { repo: setting.name, ref: r.ref, shas: inRef }));
    written += inRef.length;
  }

  const same = !full && JSON.stringify(tagRows) === JSON.stringify(Object.values(known).sort((a, b) => a.tag.localeCompare(b.tag)));
  if (full || !same) await writeCache(app, (tx) => tx.exec(`MATCH (r:Repository {id: $id}) SET r.factsRev = toInteger($rev), r.releaseTags = $tags`, { id: setting.name, rev: FACTS_REV, tags: JSON.stringify(Object.fromEntries(tagRows.map((t) => [t.tag, t]))) }));
  return { commits: written, refs: changed.length - failed.filter((f) => changedSet.has(f)).length, tags: tagRows.length, failed, gitCalls: gitCallCount() - calls0, ms: Date.now() - t0 };
}
