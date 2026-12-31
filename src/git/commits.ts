// Reading commits from git: the log in one call, the trailers, the subject type, the files of a commit, the tags, the
// worktrees. Everything that comes back is hostile data: checked here, capped, never trusted (build spec 3.1).
import { DEFAULT_CONTRACT, type CommitContract, type RuleStart } from '../profile/contract.ts';
import { BUG_NONE } from './patterns.ts';
import { GitRepo, GitError } from './run.ts';
import { clean, isFullSha, isSafeRef, pathProblem } from './safe.ts';

/** The commit types of the contract. */
export const COMMIT_TYPES = ['feat', 'fix', 'test', 'docs', 'chore', 'refactor', 'perf', 'build', 'ci', 'revert'] as const;
export type CommitType = (typeof COMMIT_TYPES)[number];

const SUBJECT_RE = new RegExp(`^(${COMMIT_TYPES.join('|')})(\\([^()\\r\\n]{0,100}\\))?!?: \\S`);
const REVERT_RE = /^(Revert|Reapply) "/;
export const SUBJECT_MAX = 200;

/** `type(scope): summary`, or `Revert "…"` / `Reapply "…"` (= revert); null when the subject has neither. */
export function commitType(subject: string): CommitType | null {
  const m = SUBJECT_RE.exec(subject);
  if (m) return m[1] as CommitType;
  return REVERT_RE.test(subject) ? 'revert' : null;
}

export interface Trailers {
  /** Valid work trailer values (the contract's work slug). The contract wants exactly one. */
  work: string[];
  /** Valid issue trailer ids (the contract's issue id pattern). */
  bug: string[];
  /** `<Issue>: none (<reason>)`: the reasons, cleaned. */
  bugNone: string[];
  /** Why a trailer is malformed, one short phrase each (keys are case-sensitive: `work:` is malformed, not ignored). */
  malformed: string[];
}

/** At most this many ids of one kind are kept from one commit (I3): a commit with 100 000 `Bug:` lines is not 100 000 links. */
export const MAX_TRAILERS = 50;

/** The trailer keys that are "meant to be" one of the contract's: the configured names and the default names, in any letter case. */
function keyLike(c: Pick<CommitContract, 'workTrailer' | 'issueTrailer'>): Set<string> {
  return new Set([c.workTrailer, c.issueTrailer, DEFAULT_CONTRACT.workTrailer, DEFAULT_CONTRACT.issueTrailer].map((k) => k.toLowerCase()));
}

/** Read the trailer lines `Key: value` git printed for a commit (one entry per trailer, already unfolded), by the project's contract. */
export function readTrailers(lines: readonly string[], contract: Pick<CommitContract, 'workTrailer' | 'issueTrailer' | 'workSlug' | 'issueId'> = DEFAULT_CONTRACT): Trailers {
  const t: Trailers = { work: [], bug: [], bugNone: [], malformed: [] };
  const W = contract.workTrailer;
  const I = contract.issueTrailer;
  const like = keyLike(contract);
  for (const line of lines) {
    const at = line.indexOf(':');
    if (at < 1) continue;
    const key = line.slice(0, at);
    const value = line.slice(at + 1).trim();
    if (key === W) {
      if (contract.workSlug.test(value)) {
        if (t.work.length < MAX_TRAILERS) t.work.push(value);
      } else if (t.malformed.length < MAX_TRAILERS) t.malformed.push(`${W}: "${clean(value, 40)}" is not a work slug`);
    } else if (key === I) {
      const none = BUG_NONE.exec(value);
      if (none) {
        if (t.bugNone.length < MAX_TRAILERS) t.bugNone.push(clean(none[1] ?? '', 120));
      } else if (contract.issueId.test(value) && value.length <= 200) {
        if (t.bug.length < MAX_TRAILERS) t.bug.push(value);
      } else if (t.malformed.length < MAX_TRAILERS) t.malformed.push(`${I}: "${clean(value, 40)}" is not an issue id or none (reason)`);
    } else if (like.has(key.trim().toLowerCase())) {
      if (t.malformed.length < MAX_TRAILERS) t.malformed.push(`"${clean(key, 20)}:" must be written exactly ${W}: or ${I}:`);
    }
  }
  if (t.work.length > 1) t.malformed.push(`more than one ${W}: trailer`);
  return t;
}

/** The last second of year 9999: later dates cannot be written as an ISO date (H2). */
export const MAX_AT = 253402300799;
export const dateOk = (t: number): boolean => Number.isInteger(t) && t >= 0 && t <= MAX_AT;

/** One commit as the log gives it. `trailers` are the raw `Key: value` lines. */
export interface LogCommit {
  sha: string;
  parents: string[];
  /** Committer date, seconds since 1970; 0 when the date is outside what a date can hold (`dateBad`). */
  at: number;
  /** The committer date git printed is not a date the tracker can store (negative or after year 9999): the commit is kept, with no date. */
  dateBad: boolean;
  subject: string;
  trailers: string[];
}

/** The format of every log call that reads commits: five fields per record, NUL between fields and between records. */
const LOG_FORMAT = '--format=%H%x00%P%x00%ct%x00%s%x00%(trailers:only=true,unfold=true,separator=%x1f)';
const FIELDS = 5;

/** Parse the output of `git log -z` made with LOG_FORMAT. A record that does not look right is skipped and counted, never guessed at. */
export function parseLog(out: string): { commits: LogCommit[]; skipped: number } {
  const parts = out.split('\0');
  // a trailing NUL leaves one empty part
  if (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
  const commits: LogCommit[] = [];
  let skipped = 0;
  for (let i = 0; i + FIELDS <= parts.length; i += FIELDS) {
    // git puts a newline in front of the next record's first field in some versions
    const sha = (parts[i] ?? '').replace(/^\n+/, '');
    const parents = (parts[i + 1] ?? '').split(' ').filter(Boolean);
    const at = Number(parts[i + 2]);
    if (!isFullSha(sha) || !parents.every(isFullSha) || !Number.isFinite(at)) {
      skipped++;
      continue;
    }
    const trailers = (parts[i + 4] ?? '').split(/[\u001f\n]/).map((l) => l.trim()).filter(Boolean);
    const dateBad = !dateOk(at);
    commits.push({ sha, parents, at: dateBad ? 0 : at, dateBad, subject: clean(parts[i + 3], SUBJECT_MAX), trailers });
  }
  if (parts.length % FIELDS !== 0) skipped++;
  return { commits, skipped };
}

/** The `^sha` lines that keep a walk from going below the old tips. */
const notLines = (shas: readonly string[]): string => shas.filter(isFullSha).map((s) => `^${s}`).join('\n');

/**
 * Every commit reachable from any ref and not from `notShas`. When the log is bigger than one call may print (the first
 * walk of a very large repository), the commit ids are listed first and the commits are read in batches, so the
 * repository is never skipped for ever (I1). `maxBytes` and `batch` are for the test.
 */
export async function newCommits(repo: GitRepo, notShas: readonly string[], o: { maxBytes?: number; batch?: number; batchMaxBytes?: number } = {}): Promise<{ commits: LogCommit[]; skipped: number }> {
  const input = notShas.length > 0 ? `${notLines(notShas)}\n` : '';
  try {
    const out = await repo.run(['log', '--all', '--stdin', '-z', LOG_FORMAT], { input, timeoutMs: 120_000, ...(o.maxBytes !== undefined ? { maxBytes: o.maxBytes } : {}) });
    return parseLog(out);
  } catch (e) {
    if (!(e instanceof GitError) || e.kind !== 'too-large') throw e;
  }
  const ids = (await repo.run(['rev-list', '--all', '--stdin'], { input, timeoutMs: 300_000, maxBytes: 1024 * 1024 * 1024 })).split('\n').filter(isFullSha);
  const commits: LogCommit[] = [];
  let skipped = 0;
  // read the ids in batches; a batch that is still too large is halved, and one commit that alone is too large is skipped and counted
  const read = async (part: readonly string[]): Promise<void> => {
    try {
      const out = await repo.run(['log', '--no-walk=unsorted', '--stdin', '-z', LOG_FORMAT], { input: `${part.join('\n')}\n`, timeoutMs: 120_000, ...(o.batchMaxBytes !== undefined ? { maxBytes: o.batchMaxBytes } : {}) });
      const r = parseLog(out);
      commits.push(...r.commits);
      skipped += r.skipped;
    } catch (e) {
      if (!(e instanceof GitError) || e.kind !== 'too-large') throw e;
      if (part.length === 1) skipped++;
      else {
        const mid = part.length >> 1;
        await read(part.slice(0, mid));
        await read(part.slice(mid));
      }
    }
  };
  const size = o.batch ?? 5000;
  for (let i = 0; i < ids.length; i += size) await read(ids.slice(i, i + size));
  return { commits, skipped };
}

/** The named commits (full ids), read in one call. A commit this repository does not have is left out. */
export async function readCommits(repo: GitRepo, shas: readonly string[]): Promise<LogCommit[]> {
  const have = [...await repo.existing([...new Set(shas.filter(isFullSha))])];
  if (have.length === 0) return [];
  const out = await repo.run(['log', '--no-walk=unsorted', '--stdin', '-z', LOG_FORMAT], { input: `${have.join('\n')}\n`, timeoutMs: 60_000 });
  return parseLog(out).commits;
}

/** The merge commits on the first-parent line of `ref`, newer than `notShas`. */
export async function firstParentMerges(repo: GitRepo, ref: string, notShas: readonly string[]): Promise<string[]> {
  if (!isSafeRef(ref)) throw new GitError('refused', `ref "${clean(ref, 60)}" is not a name git would accept`);
  const out = await repo.run(['rev-list', '--first-parent', '--merges', '--stdin', '--end-of-options', ref], { input: notShas.length > 0 ? `${notLines(notShas)}\n` : '', timeoutMs: 60_000 });
  return out.split('\n').filter(isFullSha);
}

export interface FileChange {
  status: 'A' | 'M' | 'D' | 'R';
  path: string;
  /** For a rename: where it came from. */
  from?: string;
}

/** The files a commit changed (renames detected), at most `cap` of them; `total` is the real count. A merge has none. */
export async function changedFiles(repo: GitRepo, sha: string, cap: number): Promise<{ files: FileChange[]; total: number; refused: number }> {
  if (!isFullSha(sha)) throw new GitError('refused', 'changedFiles takes a full commit id');
  // `sha` is 40 hex digits (checked above): it cannot be taken for an option
  const out = await repo.run(['diff-tree', '--no-commit-id', '--name-status', '-r', '-M', '-z', '--root', sha], { timeoutMs: 30_000 });
  const parts = out.split('\0');
  if (parts[parts.length - 1] === '') parts.pop();
  const files: FileChange[] = [];
  let total = 0;
  let refused = 0;
  for (let i = 0; i < parts.length; ) {
    const code = parts[i] ?? '';
    const kind = code[0];
    if (kind === 'R' || kind === 'C') {
      const from = parts[i + 1] ?? '';
      const to = parts[i + 2] ?? '';
      i += 3;
      total++;
      if (kind === 'C') continue; // a copy is only a new file
      if (pathProblem(to) !== null || pathProblem(from) !== null) refused++;
      else if (files.length < cap) files.push({ status: 'R', path: to, from });
    } else {
      const path = parts[i + 1] ?? '';
      i += 2;
      total++;
      if (kind === 'A' || kind === 'M' || kind === 'D' || kind === 'T') {
        if (pathProblem(path) !== null) refused++;
        else if (files.length < cap) files.push({ status: kind === 'T' ? 'M' : kind, path });
      }
    }
  }
  return { files, total, refused };
}

export interface RefTip {
  ref: string;
  /** The commit the ref points at (a tag is followed to its commit). */
  sha: string;
  kind: 'branch' | 'tag' | 'remote' | 'other';
}

/** Every branch, tag and remote branch with the commit it points at. A name git accepts but the tracker will not pass on is left out and counted. */
export async function listTips(repo: GitRepo): Promise<{ tips: RefTip[]; skipped: number }> {
  const out = await repo.run(['for-each-ref', '--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)']);
  const tips: RefTip[] = [];
  let skipped = 0;
  for (const line of out.split('\n')) {
    if (line === '') continue;
    const [ref = '', sha = '', type = '', peeled = '', peeledType = ''] = line.split('\0');
    const commit = type === 'commit' ? sha : peeledType === 'commit' ? peeled : '';
    if (!isFullSha(commit)) continue; // a tag of a tree or a blob, a note ref
    if (!isSafeRef(ref)) {
      skipped++;
      continue;
    }
    tips.push({ ref, sha: commit, kind: ref.startsWith('refs/heads/') ? 'branch' : ref.startsWith('refs/tags/') ? 'tag' : ref.startsWith('refs/remotes/') ? 'remote' : 'other' });
  }
  return { tips, skipped };
}

export interface WorktreeInfo {
  path: string;
  head: string | null;
  branch: string | null;
  bare: boolean;
}

/** `git worktree list --porcelain -z`: the folders git itself knows as checkouts of this repository. */
export async function listWorktrees(repo: GitRepo): Promise<WorktreeInfo[]> {
  const out = await repo.run(['worktree', 'list', '--porcelain', '-z']);
  const items: WorktreeInfo[] = [];
  let cur: WorktreeInfo | null = null;
  for (const f of out.split('\0')) {
    if (f === '') {
      if (cur) items.push(cur);
      cur = null;
      continue;
    }
    if (f.startsWith('worktree ')) {
      if (cur) items.push(cur);
      cur = { path: f.slice(9), head: null, branch: null, bare: false };
    } else if (cur && f.startsWith('HEAD ')) cur.head = isFullSha(f.slice(5)) ? f.slice(5) : null;
    else if (cur && f.startsWith('branch ')) cur.branch = f.slice(7);
    else if (cur && f === 'bare') cur.bare = true;
  }
  if (cur) items.push(cur);
  return items;
}

export interface StructureStart {
  /** The start commit (full sha), or null. */
  start: string | null;
  /** Why the start could not be read or is doubtful (a doctor line), or null. */
  problem: string | null;
}

const MAX_START_JSON = 16 * 1024;

/**
 * Where the commit rule starts in a repository (PROFILE.md 4.3), by the profile's `rule_start`:
 * - `"all"`: the repository's oldest root commit, so every commit is under the rule;
 * - `{ marker_file }`: the `commit` that the JSON file at that path names, else the first commit in the history that added the file;
 * - `{ commit }`: that commit (a problem when this repository does not have it).
 * A marker file at the ref is hostile JSON: size capped, parse errors and a `commit` that is not a commit of this repository are a
 * `problem`, and the search by history is used instead. A marker file missing at the tip while the history had one is a `problem` too.
 */
export async function structureStartInfo(repo: GitRepo, ref: string, ruleStart: RuleStart): Promise<StructureStart> {
  if (!isSafeRef(ref)) return { start: null, problem: null };
  const tip = await repo.resolveRef(ref).catch(() => null);
  if (!tip) return { start: null, problem: null };
  if (ruleStart === 'all') {
    const out = await repo.tryRun(['log', '--max-parents=0', '--reverse', '--format=%H', '--end-of-options', tip], { timeoutMs: 30_000 });
    const first = out?.split('\n')[0] ?? '';
    return { start: isFullSha(first) ? first : null, problem: null };
  }
  if ('commit' in ruleStart) {
    const ok = await repo.verifyCommit(ruleStart.commit).catch(() => null);
    return ok ? { start: ok, problem: null } : { start: null, problem: `the profile names the rule start commit ${ruleStart.commit.slice(0, 12)}, which ${repo.name} does not have` };
  }
  const file = ruleStart.marker_file;
  let problem: string | null = null;
  const blob = (await repo.catBlobs([{ sha: tip, path: file }], MAX_START_JSON)).get(`${tip}:${file}`);
  const present = (await repo.tryRun(['cat-file', '-e', `${tip}:${file}`])) !== null;
  if (blob !== null && blob !== undefined) {
    try {
      const j = JSON.parse(blob) as unknown;
      const c = j !== null && typeof j === 'object' ? (j as Record<string, unknown>)['commit'] : undefined;
      if (typeof c === 'string' && /^[0-9a-f]{40}$/.test(c)) {
        const ok = await repo.verifyCommit(c).catch(() => null);
        if (ok) return { start: ok, problem: null };
        problem = `${file} names commit ${c.slice(0, 12)}, which ${repo.name} does not have`;
      } else problem = `${file} has no "commit" of 40 lower case hex digits`;
    } catch {
      problem = `${file} is not valid JSON`;
    }
  } else if (present) problem = `${file} is larger than ${MAX_START_JSON} bytes: not read`;
  const out = await repo.tryRun(['log', '--full-history', '--reverse', '--diff-filter=A', '--format=%H', '--end-of-options', ref, '--', file], { timeoutMs: 30_000 });
  const first = out?.split('\n')[0] ?? '';
  const found = isFullSha(first) ? first : null;
  if (found !== null && !present && problem === null) problem = `${file} is missing at the tip of ${ref}, though its history added it`;
  return { start: found, problem };
}

export async function structureStart(repo: GitRepo, ref: string, ruleStart: RuleStart): Promise<string | null> {
  return (await structureStartInfo(repo, ref, ruleStart)).start;
}
