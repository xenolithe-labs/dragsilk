// The bug half of the code sync (build spec 3.2, design note 2.2 and section 10): for every bug the bug files hold, where it
// was first seen (`firstSeenHead`), the commit it was observed at, the files its text names (suspected), the commits that
// fix it (`fixed_in:`) and the files the fix changed that still exist (confirmed). All of it is cache except `firstSeenHead`
// and `firstSeenAt`, which cannot be derived again. Nothing here changes a bug's status or severity.
import { createHash } from 'node:crypto';
import type { App } from '../graph/core.ts';
import { listWorktrees, readCommits, type RefTip } from '../git/commits.ts';
import { GitError, GitRepo } from '../git/run.ts';
import { isFullSha, refProblem } from '../git/safe.ts';
import { mentionedPaths } from '../lib/bug-paths.ts';
import { bugReadConfigOf, bugsFolderOf } from '../lib/bugs.ts';
import { contractOf } from '../profile/contract.ts';
import { realpathSync } from 'node:fs';
import { chunk, mergeThatBrought, readCache, storeCommits, writeCache } from './git.ts';
import { NO_PROFILE_REFERENCE, releaseRefOf, repoSettingNamed } from '../profile/lines.ts';

/** A commit that adds more bug files than this at once is a bulk import: "logged in the bulk import; the bug may be older". */
export const BULK_BUG_IMPORT = 20;

interface Ctx {
  tips: readonly RefTip[];
  /** The comparison branch name (`code_reference`), or null when it does not resolve. */
  comparison: string | null;
  ctx: Parameters<typeof storeCommits>[1];
  /** The commits stored in this run: a fix that arrived now confirms files even for a bug whose text did not change. */
  fresh: readonly string[];
}

interface BugRow {
  id: string;
  text: string;
  fixedIn: string;
  status: string;
  firstSeenHead: string | null;
  seen: { id: string; path: string | null }[];
  doneHash: string | null;
}

interface FileVersion {
  sha: string;
  status: string;
}

const hashOf = (b: BugRow): string => createHash('sha256').update(`${b.text}\u0000${b.fixedIn}\u0000${b.status}`).digest('hex').slice(0, 24);
/** The bug file of an id, in the configured folder (`sources.bugs.path`). */
const bugPathOf = (folder: string, id: string): string => `${folder}/${id}.md`;

/** One pass over the history of every file in the bug folder: the commits that added or changed each, and which commits added many at once. */
export async function bugFileHistory(repo: GitRepo, folder: string, idPattern: RegExp): Promise<{ versions: Map<string, FileVersion[]>; bulkCommits: Set<string> }> {
  const out = await repo.run(['log', '--all', '--reverse', '-z', '--no-renames', '--format=%x01%H%x00%ct%x00', '--name-status', '--', `${folder}/*.md`], { timeoutMs: 120_000 });
  const prefix = `${folder}/`;
  const fileId = (file: string): string | undefined => {
    if (!file.startsWith(prefix) || !file.endsWith('.md')) return undefined;
    const id = file.slice(prefix.length, -3);
    return id === '' || id.includes('/') ? undefined : id; // the glob also matches deeper folders: only a file directly in the folder is a bug file
  };
  const versions = new Map<string, FileVersion[]>();
  const added = new Map<string, number>();
  // a record starts with \x01 and a full commit id; a stray \x01 inside a path does not start one
  const chunks: string[] = [];
  for (const piece of out.split('\u0001')) {
    if (/^[0-9a-f]{40}\0\d+\0/.test(piece) || chunks.length === 0) chunks.push(piece);
    else chunks[chunks.length - 1] += `\u0001${piece}`;
  }
  for (const rec of chunks) {
    const m = /^([0-9a-f]{40})\0\d+\0([\s\S]*)$/.exec(rec);
    if (!m) continue;
    const sha = m[1]!;
    const parts = (m[2] ?? '').replace(/^\0+/, '').split('\0'); // the header ends with an empty field in -z mode
    if (parts[parts.length - 1] === '') parts.pop();
    if (parts.length > 0) parts[0] = parts[0]!.replace(/^\n+/, '');
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const status = parts[i]!;
      const file = parts[i + 1]!;
      const id = fileId(file);
      if (!id || !idPattern.test(id)) continue;
      if (status === 'A' || status === 'M') {
        const list = versions.get(id) ?? [];
        list.push({ sha, status });
        versions.set(id, list);
        if (status === 'A') added.set(sha, (added.get(sha) ?? 0) + 1);
      }
    }
  }
  return { versions, bulkCommits: new Set([...added].filter(([, n]) => n > BULK_BUG_IMPORT).map(([s]) => s)) };
}

/** Commit ids in `text`: 7 to 40 hex, and names that look like branches. */
export function fixedInTokens(text: string): { shas: string[]; branches: string[] } {
  const shas = new Set<string>();
  const branches = new Set<string>();
  for (const tok of text.split(/[\s,;()[\]]+/)) {
    const t = tok.slice(0, 120).replace(/^[`'"]+|[`'".:]+$/g, '');
    if (!t) continue;
    if (/^[0-9a-f]{7,40}$/.test(t)) shas.add(t);
    else if (/^[A-Za-z0-9][A-Za-z0-9._/-]{1,100}$/.test(t) && (t.includes('/') || /^[a-z]+(-[a-z0-9]+)+$/.test(t)) && refProblem(t) === null) branches.add(t);
    if (shas.size + branches.size >= 20) break;
  }
  return { shas: [...shas], branches: [...branches] };
}

export async function syncBugCode(app: App, repo: GitRepo, c: Ctx): Promise<{ observed: number; suspected: number; confirmed: number; fixedIn: number }> {
  const result = { observed: 0, suspected: 0, confirmed: 0, fixedIn: 0 };
  const bugs: BugRow[] = (
    await readCache(app, (tx) =>
      tx.all(
        `MATCH (b:Bug) WHERE coalesce(b.gone, false) = false AND b.text IS NOT NULL
         OPTIONAL MATCH (b)-[s:SEEN_IN]->(w:Worktree)
         WITH b, collect(DISTINCT CASE WHEN w IS NULL THEN null ELSE {id: w.id, path: w.path} END) AS seen
         OPTIONAL MATCH (b)-[o:OBSERVED_AT]->(:Commit)
         RETURN b.id AS id, b.text AS text, coalesce(b.fixedIn, '') AS fixedIn, b.status AS status, b.firstSeenHead AS head, seen, head(collect(o.textHash)) AS doneHash`,
      ),
    )
  ).map((r) => ({
    id: String(r['id']),
    text: String(r['text'] ?? ''),
    fixedIn: String(r['fixedIn'] ?? ''),
    status: String(r['status'] ?? ''),
    firstSeenHead: typeof r['head'] === 'string' ? r['head'] : null,
    seen: ((r['seen'] as ({ id: string; path: string | null } | null)[]) ?? []).filter((x): x is { id: string; path: string | null } => x !== null),
    doneHash: typeof r['doneHash'] === 'string' ? r['doneHash'] : null,
  }));
  if (bugs.length === 0) return result;

  const folder = bugsFolderOf(bugReadConfigOf(app)).path;
  const idPattern = contractOf(app, repo.name).issueId;
  const compTip = c.comparison ? await repo.resolveRef(c.comparison).catch(() => null) : null;
  const todoNow = bugs.filter((b) => b.doneHash !== hashOf(b));
  // the history of the bug files is a walk over every branch: only when some bug needs it (a quiet sync costs none of it)
  const { versions, bulkCommits } = todoNow.length > 0 ? await bugFileHistory(repo, folder, idPattern) : { versions: new Map<string, FileVersion[]>(), bulkCommits: new Set<string>() };
  // the commits the comparison branch holds: observed-at prefers those, `--all` only when a bug has none
  let onBranch: Set<string> | null = null;
  if (compTip && todoNow.length > 0) {
    const out = await repo.tryRun(['rev-list', '--end-of-options', c.comparison ?? NO_PROFILE_REFERENCE], { timeoutMs: 60_000 });
    onBranch = new Set((out ?? '').split('\n').filter(isFullSha));
  }
  const worktrees = await listWorktrees(repo).catch(() => []);
  const real = (p: string): string => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  const headByPath = new Map(worktrees.map((w) => [real(w.path), w.head]));
  const headOf = (path: string | null): string | null => (path ? (headByPath.get(real(path)) ?? null) : null);

  // 1. firstSeenHead: stored once, when the sync first sees the file in a worktree
  const nowIso = new Date().toISOString();
  const firstSeen = new Map<string, string>();
  for (const b of bugs) {
    if (b.firstSeenHead) {
      firstSeen.set(b.id, b.firstSeenHead);
      continue;
    }
    for (const s of b.seen) {
      const head = headOf(s.path) ?? worktrees.find((w) => w.path.endsWith(`/${s.id}`))?.head ?? null;
      if (head) {
        firstSeen.set(b.id, head);
        break;
      }
    }
  }
  const newHeads = bugs.filter((b) => !b.firstSeenHead && firstSeen.has(b.id));
  for (const part of chunk(newHeads, 300)) {
    await writeCache(app, (tx) => tx.exec(`UNWIND $rows AS r MATCH (b:Bug {id: r.id}) WHERE b.firstSeenHead IS NULL SET b.firstSeenHead = r.head, b.firstSeenAt = datetime($now)`, { rows: part.map((b) => ({ id: b.id, head: firstSeen.get(b.id)! })), now: nowIso }));
  }

  // 2. which bugs need work: new text, or never done
  const todo = todoNow;

  // 3. the observed-at commit of each bug (the oldest commit that added the file, on the comparison branch when it can be)
  const pick = (id: string): { sha: string; uncommitted: boolean } | null => {
    const adds = (versions.get(id) ?? []).filter((v) => v.status === 'A').map((v) => v.sha);
    const onTip = onBranch ? adds.filter((s) => onBranch.has(s)) : [];
    const added = onTip[0] ?? adds[0] ?? null; // `git log --reverse`: the oldest first
    if (added) return { sha: added, uncommitted: false };
    const seen = firstSeen.get(id) ?? null;
    return seen ? { sha: seen, uncommitted: true } : null; // the file is in a worktree only: that worktree's HEAD, until it is committed
  };
  const observed = new Map<string, { sha: string; uncommitted: boolean }>();
  for (const b of todo) {
    const p = pick(b.id);
    if (p) observed.set(b.id, p);
  }
  // the older of the first sighting and the commit that added the file (by ancestry)
  for (const b of todo) {
    const added = observed.get(b.id);
    const seen = firstSeen.get(b.id);
    if (added && seen && !added.uncommitted && added.sha !== seen && (await repo.isAncestor(seen, added.sha).catch(() => false))) observed.set(b.id, { sha: seen, uncommitted: false });
  }

  // 4. each path named in the text is observed at the oldest version of the bug file that already names it
  const wanted = new Map<string, ReturnType<typeof mentionedPaths>>();
  const blobSpecs: { sha: string; path: string }[] = [];
  for (const b of todo) {
    const mentions = mentionedPaths(b.text);
    if (mentions.length === 0) continue;
    wanted.set(b.id, mentions);
    const vs = versions.get(b.id) ?? [];
    const preferred = onBranch ? vs.filter((v) => onBranch.has(v.sha)) : [];
    for (const v of (preferred.length > 0 ? preferred : vs).slice(0, 12)) blobSpecs.push({ sha: v.sha, path: bugPathOf(folder, b.id) });
  }
  const blobs = blobSpecs.length > 0 ? await repo.catBlobs(blobSpecs).catch((e: unknown) => (e instanceof GitError ? new Map<string, string | null>() : Promise.reject(e))) : new Map<string, string | null>();
  const links = new Map<string, { path: string; lines: string | null; symbol: string | null; at: string }[]>();
  const existsQ: { sha: string; path: string }[] = [];
  const cand: { id: string; path: string; lines: string | null; symbol: string | null; at: string }[] = [];
  for (const b of todo) {
    const mentions = wanted.get(b.id);
    const obs = observed.get(b.id);
    if (!mentions || !obs) continue;
    const vs = versions.get(b.id) ?? [];
    const preferred = onBranch ? vs.filter((v) => onBranch.has(v.sha)) : [];
    const chain = (preferred.length > 0 ? preferred : vs).map((v) => v.sha);
    for (const m of mentions) {
      let at = obs.sha;
      for (const sha of chain) {
        const text = blobs.get(`${sha}:${bugPathOf(folder, b.id)}`);
        if (typeof text === 'string' && text.includes(m.raw)) {
          at = sha;
          break;
        }
      }
      cand.push({ id: b.id, path: m.path, lines: m.lines, symbol: m.symbol, at });
      existsQ.push({ sha: at, path: m.path });
    }
  }
  const exist = existsQ.length > 0 ? await repo.existAt(existsQ) : new Set<string>();
  for (const k of cand) {
    if (!exist.has(`${k.at}:${k.path}`)) continue; // a path that did not exist where the bug was seen is not a suspect
    const list = links.get(k.id) ?? [];
    list.push({ path: k.path, lines: k.lines, symbol: k.symbol, at: k.at });
    links.set(k.id, list);
  }

  // 5. observed-at, flags and suspected links
  for (const part of chunk(todo, 100)) {
    await writeCache(app, async (tx) => {
      await tx.exec(`UNWIND $ids AS id MATCH (b:Bug {id: id}) OPTIONAL MATCH (b)-[o:OBSERVED_AT]->() DELETE o`, { ids: part.map((b) => b.id) });
      await tx.exec(`UNWIND $ids AS id MATCH (b:Bug {id: id})-[a:ABOUT_FILE {source: 'bug-text'}]->() DELETE a`, { ids: part.map((b) => b.id) });
    });
  }
  const obsRows = todo.flatMap((b) => {
    const o = observed.get(b.id);
    return o ? [{ id: b.id, commit: `${repo.name}:${o.sha}`, sha: o.sha, uncommitted: o.uncommitted, bulk: bulkCommits.has(o.sha), hash: hashOf(b) }] : [];
  });
  // the observed-at commits are Commit nodes (O9): read them by name
  const obsCommits = await readCommits(repo, [...new Set(obsRows.map((r) => r.sha))]);
  if (obsCommits.length > 0) await storeCommits(app, c.ctx, obsCommits);
  for (const part of chunk(obsRows, 200)) {
    await writeCache(app, (tx) => tx.exec(`UNWIND $rows AS r MATCH (b:Bug {id: r.id}) MATCH (c:Commit {id: r.commit}) CREATE (b)-[:OBSERVED_AT {uncommitted: r.uncommitted, bulkImport: r.bulk, textHash: r.hash}]->(c)`, { rows: part }));
  }
  // a bug with no observed-at commit still gets its hash noted, so it is not worked on again every run: a marker on the Repository's side is not needed, the bug is simply tried again when its text changes
  result.observed = obsRows.length;
  const linkRows = [...links].flatMap(([id, ls]) => ls.map((l) => ({ id, fid: `${repo.name}:${l.path}`, repo: repo.name, path: l.path, lines: l.lines, symbol: l.symbol, at: l.at })));
  for (const part of chunk(linkRows, 400)) {
    await writeCache(app, (tx) =>
      tx.exec(
        `UNWIND $rows AS r MATCH (b:Bug {id: r.id}) MATCH (rep:Repository {id: r.repo})
         MERGE (f:File {id: r.fid}) ON CREATE SET f.repo = r.repo, f.path = r.path MERGE (f)-[:IN_REPO]->(rep)
         MERGE (b)-[a:ABOUT_FILE {source: 'bug-text', confidence: 'suspected', path: r.path, lines: coalesce(r.lines, ''), symbol: coalesce(r.symbol, '')}]->(f)
         SET a.observedAt = r.at, a.at = datetime($now)`,
        { rows: part, now: nowIso },
      ),
    );
  }
  result.suspected = linkRows.length;

  // 6. fixed_in: a commit (a sha), or a branch whose merge into a release branch is found
  const fixedCommits: { bug: string; sha: string }[] = [];
  const releaseRefs = c.tips.filter((t) => releaseRefOf(repoSettingNamed(app.config, repo.name)).test(t.ref));
  for (const b of todo) {
    if (!b.fixedIn.trim()) continue;
    const { shas, branches } = fixedInTokens(b.fixedIn);
    for (const s of shas) {
      const full = await repo.verifyCommit(s).catch(() => null);
      if (full) fixedCommits.push({ bug: b.id, sha: full });
    }
    for (const br of branches) {
      if (releaseRefs.some((r) => r.ref === `refs/heads/${br}`)) continue; // the release branch itself is not "the fix"
      const tip = await repo.resolveRef(br).catch(() => null);
      if (!tip) continue;
      for (const rr of releaseRefs) {
        const m = await mergeThatBrought(repo, tip, rr.ref);
        if (m) {
          fixedCommits.push({ bug: b.id, sha: m });
          break;
        }
      }
    }
  }
  if (fixedCommits.length > 0) {
    const have = await readCache(app, (tx) => tx.all(`MATCH (c:Commit {repo: $repo}) WHERE c.sha IN $shas RETURN c.sha AS sha`, { repo: repo.name, shas: [...new Set(fixedCommits.map((f) => f.sha))] }));
    const known = new Set(have.map((r) => String(r['sha'])));
    const fresh = await readCommits(repo, [...new Set(fixedCommits.map((f) => f.sha))].filter((s) => !known.has(s)));
    if (fresh.length > 0) await storeCommits(app, c.ctx, fresh);
    for (const part of chunk(fixedCommits, 300)) {
      await writeCache(app, (tx) => tx.exec(`UNWIND $rows AS r MATCH (b:Bug {id: r.bug}) MATCH (c:Commit {id: r.c}) MERGE (c)-[f:FIXES]->(b) ON CREATE SET f.source = 'fixed_in'`, { rows: part.map((f) => ({ bug: f.bug, c: `${repo.name}:${f.sha}` })) }));
    }
    result.fixedIn = fixedCommits.length;
  }

  // 7. confirmed: the files a fixing commit changed that still exist at the comparison tip (a bulk commit gives none)
  if (compTip) {
    const rows = await readCache(app, (tx) =>
      tx.all(
        `MATCH (c:Commit {repo: $repo})-[:FIXES]->(b:Bug) WHERE b.id IN $ids OR c.sha IN $fresh
         MATCH (c)-[ch:CHANGES]->(f:File) WHERE ch.status <> 'D'
         RETURN b.id AS bug, f.path AS path, c.sha AS sha`,
        { repo: repo.name, ids: todo.map((b) => b.id), fresh: [...c.fresh] },
      ),
    );
    const pairs = rows.map((r) => ({ sha: compTip, path: String(r['path']) }));
    const there = pairs.length > 0 ? await repo.existAt(pairs) : new Set<string>();
    const conf = rows.filter((r) => there.has(`${compTip}:${String(r['path'])}`)).map((r) => ({ id: String(r['bug']), fid: `${repo.name}:${String(r['path'])}`, repo: repo.name, path: String(r['path']), at: String(r['sha']) }));
    for (const part of chunk(conf, 400)) {
      await writeCache(app, (tx) =>
        tx.exec(
          `UNWIND $rows AS r MATCH (b:Bug {id: r.id}) MATCH (f:File {id: r.fid})
           MERGE (b)-[a:ABOUT_FILE {source: 'fix', confidence: 'confirmed', path: r.path, lines: '', symbol: ''}]->(f) SET a.observedAt = r.at, a.at = datetime($now)`,
          { rows: part, now: nowIso },
        ),
      );
    }
    result.confirmed = conf.length;
  }
  return result;
}
