// "Code changed since this was logged" for one bug-to-file link (build spec 3.3, design note 10 "Changed since").
// Pure git: no graph, no commit nodes (R5). Every value is checked before it reaches git: shas are full ids, paths are file
// keys (after `--`), symbols and line ranges have a fixed shape. Nothing here writes anything.
import { GitError, runGit, type GitRepo } from './run.ts';
import { dateOk, MAX_AT } from './commits.ts';
import { clean, isFullSha, pathProblem } from './safe.ts';
import { deniedPath, isRegularFileMode } from '../lib/read-gate.ts';

export const NOT_BUILT = 'the changed-since check is not built yet (round 4, slice 1 part 2)';

/** The states of GraphQL `CodeLink.state`. */
export type LinkState = 'current' | 'lines-changed' | 'changed-elsewhere' | 'lines-removed' | 'deleted' | 'moved' | 'unchecked';
/** The rows of GraphQL `CodeCommit.row`. */
export type CommitRow = 'landed-after' | 'already-on-branch' | 'the-fix';

/** What the check reads of one link. `observedAt` is a full commit id; `recheckedAt` (a full commit id) starts the comparison instead when set. */
export interface LinkToCheck {
  path: string;
  /** `120-140` (lines at the observed commit). */
  lines?: string | null;
  /** A function name, resolved to a line range at the observed commit (`git grep -n -w -e`). */
  symbol?: string | null;
  observedAt: string;
  recheckedAt?: string | null;
}

export interface CheckOptions {
  /** The comparison tip: a full commit id (the caller resolves the branch name, so a reset branch is a new tip). */
  tip: string;
  /** The bug is fixed: the fix commit is labelled and nothing prompts. */
  fixed?: boolean;
  /** Full commit ids of the bug's fix commits (to label them "the fix"). */
  fixShas?: readonly string[];
}

export interface CheckedCommit {
  sha: string;
  /** Committer date, seconds since 1970. */
  at: number;
  subject: string;
  row: CommitRow;
}

export interface LinkCheck {
  state: LinkState;
  /** Where the file is at the tip when it moved (null = the same path). */
  nowAt: string | null;
  /** The commit that deleted it, for `deleted`. */
  deletedIn: string | null;
  /** The range at the observed commit and at the tip (`120-140` -> `121-141`), when the link has lines or a resolved symbol. */
  lines: string | null;
  mapped: string | null;
  /** A symbol that could not be found at the observed commit: the check is at file level (the page says so). */
  symbolResolved: boolean | null;
  /** The commits that touched the range (or the file, when the link has no range), newest first. Rebased copies of commits already in the observed tree are not listed. */
  commits: CheckedCommit[];
  /** With a line range: the commits that touched the file but not the range ("the file changed elsewhere: N commits"). Empty without a range. */
  fileCommits: CheckedCommit[];
  /** Should the page prompt a re-check. False when current, and always false on a fixed bug. */
  prompt: boolean;
}

export const SYMBOL_RE = /^[A-Za-z_$][\w$.]{0,99}$/;
export const LINES_RE = /^(\d{1,7})-(\d{1,7})$/;
const RS = '\x1e';
const US = '\x1f';
const LOG_FMT = `--format=%H${US}%ct${US}%s${RS}`;

/** A file key as a pathspec that means exactly that file: no glob, no `:(magic)` (L2). Not a global option: `<sources.bugs.path>/*.md` elsewhere relies on the glob. */
const lit = (p: string): string => `:(literal)${p}`;

const refuse = (what: string): never => {
  throw new GitError('refused', what);
};

export function parseRange(lines: string): [number, number] {
  const m = LINES_RE.exec(lines);
  if (!m) return refuse(`"${clean(lines, 30)}" is not a line range like 120-140`);
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a < 1 || b < a) return refuse(`"${lines}" is not a line range like 120-140`);
  return [a, b];
}

interface Hunk {
  a: number;
  b: number;
  d: number;
}

/** The hunks of `git diff -U0`: old start and count, new count. */
function parseHunks(diff: string): Hunk[] {
  const out: Hunk[] = [];
  for (const m of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/gm)) out.push({ a: Number(m[1]), b: m[2] === undefined ? 1 : Number(m[2]), d: m[3] === undefined ? 1 : Number(m[3]) });
  return out;
}

const DIFF_HEADER = /^(diff --git |index |old mode |new mode |similarity index |dissimilarity index |rename (from|to) |copy (from|to) |deleted file mode |new file mode |--- |\+\+\+ )/;
const unreadable = (diff: string): boolean => diff.split('\n').some((l) => l !== '' && !DIFF_HEADER.test(l));

/** Where the old range [A, B] is in the new file, or 'changed' (some of its lines changed) or 'removed' (all of them went). */
function mapRange(hunks: Hunk[], A: number, B: number): { kind: 'removed' } | { kind: 'changed' | 'same'; mapped: [number, number] } {
  let overlap = false;
  let covered = 0;
  let shift = 0;
  let inside = 0;
  for (const h of hunks) {
    if (h.b === 0) {
      // an insert after old line h.a
      if (h.a >= A && h.a < B) overlap = true;
      else if (h.a < A) shift += h.d;
      continue;
    }
    const end = h.a + h.b - 1;
    if (end < A) shift += h.d - h.b;
    else if (h.a > B) continue;
    else {
      overlap = true;
      if (h.d === 0) covered += Math.min(end, B) - Math.max(h.a, A) + 1;
      if (h.a >= A && end <= B) inside += h.d - h.b;
    }
  }
  if (covered >= B - A + 1) return { kind: 'removed' };
  return { kind: overlap ? 'changed' : 'same', mapped: [A + shift, B + shift + inside] };
}

function parseCommits(out: string, obsAt: number, fixShas: ReadonlySet<string>): CheckedCommit[] {
  const res: CheckedCommit[] = [];
  for (const rec of out.split(RS)) {
    const parts = rec.replace(/^\n+/, '').split(US);
    const sha = parts[0] ?? '';
    const raw = Number(parts[1]);
    if (!isFullSha(sha) || !Number.isFinite(raw)) continue;
    // a date outside the range of a Date is clamped (and so counts as "landed after"): one bad commit never stops the check (H2)
    const at = dateOk(raw) ? raw : MAX_AT;
    res.push({ sha, at, subject: clean(parts.slice(2).join(' '), 200), row: fixShas.has(sha) ? 'the-fix' : at < obsAt ? 'already-on-branch' : 'landed-after' });
  }
  return res;
}

/** The end of the block that starts at `start` (1-based) when the line ends with `{`; else the line itself. */
function blockEnd(text: string, start: number): number {
  const all = text.split('\n');
  if (!/\{\s*$/.test(all[start - 1] ?? '')) return start;
  let depth = 0;
  for (let i = start - 1; i < all.length && i < start + 2000; i++) {
    for (const ch of all[i]!) {
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
    }
    if (depth <= 0) return i + 1;
  }
  return start;
}

/** How many finished checks one repository's checker remembers (least recently used go first). */
export const CHECK_CACHE_MAX = 2000;

export class ChangedSince {
  readonly repo: GitRepo;
  /** Newest last; a hit moves to the end; the oldest go when there are more than `cacheMax` (M1: a long-running server must not grow with every branch tip). */
  private readonly cache = new Map<string, Promise<LinkCheck>>();
  private readonly cacheMax: number;
  constructor(repo: GitRepo, o: { cacheMax?: number } = {}) {
    this.repo = repo;
    this.cacheMax = o.cacheMax ?? CHECK_CACHE_MAX;
  }

  get cacheSize(): number {
    return this.cache.size;
  }

  /** Check one link against the tip. Paths are file keys and shas are full commit ids; anything else is refused (GitError 'refused'). */
  check(link: LinkToCheck, o: CheckOptions): Promise<LinkCheck> {
    const bad = pathProblem(link.path) ?? (link.path.startsWith('-') ? 'starts with a dash' : null);
    if (bad !== null) return Promise.reject(new GitError('refused', `path "${clean(link.path, 80)}" ${bad}`));
    for (const [what, v] of [['observed commit', link.observedAt], ['re-check commit', link.recheckedAt ?? link.observedAt], ['tip', o.tip], ...(o.fixShas ?? []).map((f) => ['fix commit', f] as const)] as [string, string][]) {
      if (!isFullSha(v)) return Promise.reject(new GitError('refused', `the ${what} must be a full commit id`));
    }
    try {
      if (link.symbol != null && !SYMBOL_RE.test(link.symbol)) refuse(`"${clean(link.symbol, 40)}" is not a function name`);
      if (link.lines != null && link.lines !== '') parseRange(link.lines);
    } catch (e) {
      return Promise.reject(e);
    }
    const key = [link.observedAt, link.recheckedAt ?? '', o.tip, link.path, link.lines ?? '', link.symbol ?? '', o.fixed === true ? 'f' : '', [...(o.fixShas ?? [])].sort().join(',')].join('|');
    let hit = this.cache.get(key);
    if (hit) {
      this.cache.delete(key);
      this.cache.set(key, hit);
    } else {
      hit = this.compute(link, o);
      this.cache.set(key, hit);
      hit.catch(() => this.cache.delete(key));
      while (this.cache.size > this.cacheMax) this.cache.delete(this.cache.keys().next().value as string);
    }
    return hit;
  }

  private async log(args: readonly string[]): Promise<string> {
    return (await this.repo.tryRun(['log', LOG_FMT, ...args], { timeoutMs: 30_000 })) ?? '';
  }

  private async compute(link: LinkToCheck, o: CheckOptions): Promise<LinkCheck> {
    const repo = this.repo;
    const obs = link.recheckedAt ?? link.observedAt;
    const base: LinkCheck = { state: 'current', nowAt: null, deletedIn: null, lines: link.lines ?? null, mapped: null, symbolResolved: null, commits: [], fileCommits: [], prompt: false };
    if (!(await repo.existing([obs])).has(obs)) return { ...base, state: 'unchecked', lines: null };
    const path = link.path;
    // 1. the content gate: same content = current, whatever the history
    const same = await runGit(repo.path, ['diff', '--quiet', obs, o.tip, '--', lit(path)], { okCodes: [0, 1] });
    // the symbol, resolved at the observed commit
    let lines = link.lines != null && link.lines !== '' ? link.lines : null;
    if (lines === null && link.symbol) {
      // I-097: the lookup below answers "is this word in the file, and on which line". It is run ONLY in a regular file (a blob, mode 100644 or
      // 100755) at the observed commit that the read gate would not refuse by name (the deny list of src/lib/read-gate.ts, without its folder
      // rule: a code link may name any source file). `git grep` recurses, so a FOLDER is never looked in (a link to `ops` would confirm a word
      // in `ops/docker/README.md` or `ops/secrets/db.txt`), and neither is a symlink or a submodule. For every one of those the answer is the
      // same whether the word is there or not: unchecked, no lines.
      if (pathProblem(path) !== null || deniedPath(path) !== null) return { ...base, state: 'unchecked', lines: null };
      const entry = await repo.treeEntry(obs, path).catch(() => null);
      if (entry !== null && (entry.type !== 'blob' || !isRegularFileMode(entry.mode))) return { ...base, state: 'unchecked', lines: null };
      base.symbolResolved = false;
      const found = entry === null ? null : await repo.tryRun(['grep', '-n', '-w', '-F', '-e', link.symbol, obs, '--', lit(path)]);
      const first = found?.split('\n').map((l) => /^[0-9a-f]{40}:.*?:(\d+):/.exec(l)).find((m) => m !== null && m !== undefined);
      if (first) {
        const at = Number(first[1]);
        const blob = (await repo.catBlobs([{ sha: obs, path }])).get(`${obs}:${path}`) ?? '';
        lines = `${at}-${blockEnd(blob, at)}`;
        base.symbolResolved = true;
      }
    }
    base.lines = lines;
    if (same.code === 0) {
      if (lines !== null) base.mapped = lines;
      return base;
    }
    const obsAt = Number((await repo.tryRun(['log', '-1', '--format=%ct', obs]))?.trim() ?? '0') || 0;
    const fixes = new Set(o.fixShas ?? []);
    // 2. where is the file now
    let tipPath: string | null = path;
    let renamedWithEdits = false;
    if (!(await repo.hasFileAt(o.tip, path))) {
      tipPath = null;
      const names = (await repo.tryRun(['diff', '-M', '--name-status', '-z', obs, o.tip], { timeoutMs: 60_000 })) ?? '';
      const parts = names.split('\0');
      for (let i = 0; i < parts.length; ) {
        const code = parts[i] ?? '';
        if (code.startsWith('R')) {
          if (parts[i + 1] === path && pathProblem(parts[i + 2]) === null) {
            tipPath = parts[i + 2]!;
            renamedWithEdits = code !== 'R100';
          }
          i += 3;
        } else i += 2;
      }
    }
    const pathspec = (tipPath === null || tipPath === path ? [path] : [path, tipPath]).map(lit);
    const fileLog = parseCommits(await this.log(['--cherry-pick', '--right-only', `${obs}...${o.tip}`, '--', ...pathspec]), obsAt, fixes);
    const finish = (r: LinkCheck): LinkCheck => ({ ...r, prompt: o.fixed === true ? false : r.state !== 'current' && r.state !== 'moved' });
    if (tipPath === null) {
      const del = (await this.log(['--diff-filter=D', '-1', `${obs}..${o.tip}`, '--', lit(path)])).split(US)[0]?.replace(/^\n+/, '') ?? '';
      return finish({ ...base, state: 'deleted', deletedIn: isFullSha(del) ? del : null, mapped: null, commits: fileLog });
    }
    const nowAt = tipPath === path ? null : tipPath;
    if (nowAt !== null && !renamedWithEdits) return finish({ ...base, state: 'moved', nowAt, commits: [], mapped: lines });
    if (lines === null) return finish({ ...base, state: 'changed-elsewhere', nowAt, commits: fileLog });
    // 3. the range, mapped by one two-point diff
    const [A, B] = parseRange(lines);
    const diff = (await repo.tryRun(['diff', '-U0', '-M', obs, o.tip, '--', ...pathspec], { timeoutMs: 60_000 })) ?? '';
    const hunks = parseHunks(diff);
    // no hunk: either nothing but header lines (a mode change: the lines are the same) or a diff this check cannot read
    // (a binary file, an unexpected format): that is "unchecked", never "current" (L1)
    if (hunks.length === 0) return unreadable(diff) ? { ...base, state: 'unchecked', mapped: null } : base;
    const m = mapRange(hunks, A, B);
    if (m.kind === 'removed') return finish({ ...base, state: 'lines-removed', nowAt, mapped: null, commits: fileLog });
    const mapped = `${m.mapped[0]}-${m.mapped[1]}`;
    let rangeShas: Set<string>;
    {
      const [mA, mB] = m.mapped;
      const out = await this.repo.tryRun(['log', '-s', '-L', `${mA},${mB}:${tipPath}`, '--format=%H', `${obs}..${o.tip}`], { timeoutMs: 60_000 });
      const hits = (out ?? '').split('\n').filter(isFullSha);
      const candidates = new Set(fileLog.map((c) => c.sha));
      rangeShas = new Set(hits.filter((h) => candidates.has(h)));
    }
    if (m.kind === 'changed' && rangeShas.size === 0) for (const c of fileLog) rangeShas.add(c.sha);
    const commits = fileLog.filter((c) => rangeShas.has(c.sha));
    const fileCommits = fileLog.filter((c) => !rangeShas.has(c.sha));
    return finish({ ...base, state: m.kind === 'changed' ? 'lines-changed' : 'changed-elsewhere', nowAt, mapped, commits, fileCommits });
  }
}

export interface FixOnBranch {
  onBranch: boolean;
  /** `ancestor`: the fix commit is in the branch's history; `cherry`: the same patch is there under another id. */
  via: 'ancestor' | 'cherry' | null;
  /** The commit on the branch that carries the fix: the fix commit itself for `ancestor`, null for `cherry`. */
  sha: string | null;
}

/** Is the fix on the comparison branch: `merge-base --is-ancestor`, else `git cherry` (the patch is already there). */
export async function fixOnBranch(repo: GitRepo, fixSha: string, tip: string): Promise<FixOnBranch> {
  if (!isFullSha(fixSha) || !isFullSha(tip)) throw new GitError('refused', 'fixOnBranch takes full commit ids');
  if (!(await repo.existing([fixSha])).has(fixSha)) return { onBranch: false, via: null, sha: null };
  if (await repo.isAncestor(fixSha, tip)) return { onBranch: true, via: 'ancestor', sha: fixSha };
  const out = (await repo.tryRun(['cherry', tip, fixSha], { timeoutMs: 60_000 })) ?? '';
  if (out.split('\n').some((l) => l === `- ${fixSha}`)) return { onBranch: true, via: 'cherry', sha: null };
  return { onBranch: false, via: null, sha: null };
}
