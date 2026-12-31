// The one module every git call of the tracker goes through (build spec 3.1, design note 3.4). `execFile('git', argv)`,
// never a shell; a fixed set of `-c` options; the environment of `syncGitEnv()`; `--no-ext-diff --no-textconv` on every
// diff and log; ten seconds and 64 MB per call; the caller's values are data: shas, refs and paths are checked by
// `safe.ts` before they get here, refs go after `--end-of-options` and paths after `--`.
import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { syncGitEnv } from './env.ts';
import { SHA_RE } from './patterns.ts';
import { clean, isFullSha, pathProblem, refProblem } from './safe.ts';

export const GIT_TIMEOUT_MS = 10_000;
export const GIT_MAX_BYTES = 64 * 1024 * 1024;

/**
 * The options in front of every git command: no file system monitor, no hooks, no external diff driver, no pager, and no replace
 * objects (`refs/replace/*` would make `cat-file <blob>` answer another object's content; `GIT_NO_REPLACE_OBJECTS=1` says the same in the environment).
 * `--literal-pathspecs` is NOT here: `sync/git-bugs.ts` relies on the glob `<sources.bugs.path>/*.md`; a call that takes a file key as a pathspec asks for it with `RunOptions.literalPathspecs`.
 */
export const GIT_PREFIX = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'diff.external=', '-c', 'log.showSignature=false', '-c', 'core.quotePath=false', '-c', 'color.ui=false', '-c', 'color.diff=false', '--no-pager', '--no-replace-objects'] as const;

/**
 * At most this many git processes run at once in the whole server (M1): a page that asks for the code check of 300 bugs
 * queues the calls instead of starting 300 processes. Not a setting: four is plenty for one owner's repositories.
 */
export const GIT_CONCURRENCY = 4;
let running = 0;
let peak = 0;
const waiting: (() => void)[] = [];

/** What the limiter is doing now (for the test and for a doctor of the server). */
let calls = 0;
/** How many git processes this server started so far (for the test that says a sync with nothing new asks git nothing, and for the speed measurement). */
export const gitCallCount = (): number => calls;

export const gitStats = (): { running: number; peak: number; queued: number } => ({ running, peak, queued: waiting.length });

async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= GIT_CONCURRENCY) await new Promise<void>((go) => waiting.push(go));
  else running++; // a woken waiter inherits the slot of the call that finished
  peak = Math.max(peak, running);
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

/** The commands that print diffs or logs: `--no-ext-diff --no-textconv` is put after the command name. */
const DIFFING = new Set(['diff', 'log', 'show', 'diff-tree']);

/** A size in words: bytes under 1 KB, KB under 1 MB, else MB (I1: it used to read "0 MB"). */
export const sizeWords = (n: number): string => (n < 1024 ? `${n} bytes` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${Math.round(n / (1024 * 1024))} MB`);

export type GitFailure = 'timeout' | 'too-large' | 'failed' | 'refused';

export class GitError extends Error {
  readonly kind: GitFailure;
  /** git's exit code, when it exited. */
  readonly code: number | null;
  constructor(kind: GitFailure, message: string, code: number | null = null) {
    super(message);
    this.name = 'GitError';
    this.kind = kind;
    this.code = code;
  }
}

export interface RunOptions {
  timeoutMs?: number;
  maxBytes?: number;
  /** Written to git's standard input (one value per line, for `--stdin`). */
  input?: string;
  /** Exit codes that are an answer, not a failure (`merge-base --is-ancestor` exits 1 for "no"). */
  okCodes?: readonly number[];
  /** Every pathspec of this call matches literally (`--literal-pathspecs`): a file named `docs/*.md` or `:(top)x` is only itself. */
  literalPathspecs?: boolean;
}

export interface RunResult {
  stdout: string;
  code: number;
}

/** Build the full argv of a call. Exported for the test that looks at what would be run. */
export function gitArgv(repoPath: string, args: readonly string[], literalPathspecs = false): string[] {
  const [verb, ...rest] = args;
  const withDiffFlags = verb !== undefined && DIFFING.has(verb) ? [verb, '--no-ext-diff', ...(verb === 'diff-tree' || verb === 'diff' || verb === 'log' || verb === 'show' ? ['--no-textconv'] : []), ...rest] : [...args];
  return ['-C', repoPath, ...GIT_PREFIX, ...(literalPathspecs ? ['--literal-pathspecs'] : []), ...withDiffFlags];
}

/** Run git in `repoPath` (a configured repository folder, never a value from a caller's input). */
export function runGit(repoPath: string, args: readonly string[], o: RunOptions = {}): Promise<RunResult> {
  if (!isAbsolute(repoPath) || repoPath.includes('\0')) return Promise.reject(new GitError('refused', 'a repository path must be absolute'));
  for (const a of args) if (typeof a !== 'string' || a.includes('\0')) return Promise.reject(new GitError('refused', 'a git argument is not a plain string'));
  const argv = gitArgv(repoPath, args, o.literalPathspecs === true);
  calls++;
  const okCodes = o.okCodes ?? [0];
  return slot(() => new Promise<RunResult>((resolveRun, rejectRun) => {
    const child = execFile(
      'git',
      argv,
      { env: syncGitEnv(), timeout: o.timeoutMs ?? GIT_TIMEOUT_MS, maxBuffer: o.maxBytes ?? GIT_MAX_BYTES, encoding: 'utf8', windowsHide: true, killSignal: 'SIGKILL' },
      (err, stdout, stderr) => {
        if (err === null) return resolveRun({ stdout, code: 0 });
        const e = err as NodeJS.ErrnoException & { killed?: boolean; code?: number | string; signal?: string | null };
        if (typeof e.code === 'number' && okCodes.includes(e.code)) return resolveRun({ stdout: typeof stdout === 'string' ? stdout : '', code: e.code });
        if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return rejectRun(new GitError('too-large', `git ${args[0] ?? ''} printed more than ${sizeWords(o.maxBytes ?? GIT_MAX_BYTES)}`));
        if (e.killed === true || e.signal === 'SIGKILL' || e.signal === 'SIGTERM') return rejectRun(new GitError('timeout', `git ${args[0] ?? ''} took longer than ${Math.round((o.timeoutMs ?? GIT_TIMEOUT_MS) / 1000)} s`));
        const why = clean(typeof stderr === 'string' && stderr.trim() ? stderr : e.message, 300);
        return rejectRun(new GitError('failed', `git ${args[0] ?? ''} failed: ${why}`, typeof e.code === 'number' ? e.code : null));
      },
    );
    if (o.input !== undefined) child.stdin?.end(o.input);
    else child.stdin?.end();
  }));
}

export interface TreeEntry {
  mode: string;
  type: string;
  oid: string;
  size: number | null;
  name: string;
}

/** A configured repository: its name (`my-app`) and the folder of its checkout. */
export class GitRepo {
  readonly name: string;
  readonly path: string;
  constructor(name: string, path: string) {
    this.name = name;
    this.path = path;
  }

  /** Run git here; the standard output. Throws GitError. */
  async run(args: readonly string[], o: RunOptions = {}): Promise<string> {
    return (await runGit(this.path, args, o)).stdout;
  }

  /** Run git here; null when it exits non-zero (the thing asked for is not there). A timeout, a too large output and a refusal still throw. */
  async tryRun(args: readonly string[], o: RunOptions = {}): Promise<string | null> {
    try {
      return await this.run(args, o);
    } catch (e) {
      if (e instanceof GitError && e.kind === 'failed') return null;
      throw e;
    }
  }

  /** The full commit id of a sha as typed (7 to 40 hex), or null when this repository has no such commit. */
  async verifyCommit(sha: string): Promise<string | null> {
    if (typeof sha !== 'string' || !SHA_RE.test(sha)) throw new GitError('refused', `"${clean(sha, 60)}" is not a commit id`);
    if (isFullSha(sha)) {
      const out = await this.tryRun(['rev-parse', '--verify', '--quiet', '--end-of-options', `${sha}^{commit}`]);
      const full = out?.trim() ?? '';
      return isFullSha(full) ? full : null;
    }
    // an abbreviated id is looked up among objects only (`--disambiguate`), never among refs: a branch named like the
    // prefix cannot redirect it (L3). It must name exactly one commit.
    const found = ((await this.tryRun(['rev-parse', `--disambiguate=${sha}`])) ?? '').split('\n').filter(isFullSha);
    if (found.length === 0 || found.length > 50) return null;
    const commits = [...(await this.existing(found))];
    return commits.length === 1 ? commits[0]! : null;
  }

  /** The commit a branch or tag name points at, or null. The name is checked first and only passed after `--end-of-options`. */
  async resolveRef(ref: string): Promise<string | null> {
    const bad = refProblem(ref);
    if (bad !== null) throw new GitError('refused', `ref "${clean(ref, 60)}" ${bad}`);
    const out = await this.tryRun(['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
    const full = out?.trim() ?? '';
    return isFullSha(full) ? full : null;
  }

  /** Is `ancestor` an ancestor of `of` (or the same commit)? Both are full commit ids. */
  async isAncestor(ancestor: string, of: string): Promise<boolean> {
    if (!isFullSha(ancestor) || !isFullSha(of)) throw new GitError('refused', 'isAncestor takes full commit ids');
    const r = await runGit(this.path, ['merge-base', '--is-ancestor', ancestor, of], { okCodes: [0, 1] });
    return r.code === 0;
  }

  /** Does this repository hold a file at `path` in `sha`? Paths are file keys. */
  async hasFileAt(sha: string, path: string): Promise<boolean> {
    if (!isFullSha(sha)) throw new GitError('refused', 'hasFileAt takes a full commit id');
    const bad = pathProblem(path);
    if (bad !== null) throw new GitError('refused', `path "${clean(path, 80)}" ${bad}`);
    return (await this.tryRun(['cat-file', '-e', `${sha}:${path}`])) !== null;
  }

  /**
   * The tree entries of these paths at a commit (`ls-tree -r -t -z -l`, every path a LITERAL pathspec, 200 paths per process): mode, object
   * type, blob id and size, by the exact path. A path with no entry is not in the map. A symlink is mode 120000 and a submodule 160000
   * (type `commit`): the caller decides what it accepts. Every path is checked first (`pathProblem`); a bad one throws.
   */
  async treeEntries(sha: string, paths: readonly string[]): Promise<Map<string, TreeEntry>> {
    if (!isFullSha(sha)) throw new GitError('refused', 'treeEntries takes a full commit id');
    for (const path of paths) {
      const bad = pathProblem(path);
      if (bad !== null) throw new GitError('refused', `path "${clean(path, 80)}" ${bad}`);
    }
    const found = new Map<string, TreeEntry>();
    const wanted = new Set(paths);
    for (const part of chunkOf([...wanted], 200)) {
      // `-r -t`: a path that names a folder answers with the folder's own entry (type tree) next to its files, whichever other paths are asked in the same call
      const out = await this.run(['ls-tree', '-r', '-t', '-z', '-l', '--end-of-options', sha, '--', ...part], { literalPathspecs: true });
      for (const raw of out.split('\0')) {
        if (raw === '') continue;
        // the size is `-` for a folder or a submodule, and `BAD` for a blob that is not in this clone (a partial clone, never fetched): -1
        const m = /^(\d{6}) (blob|tree|commit) ([0-9a-f]{40}) +(-|\d+|BAD)\t([\s\S]*)$/.exec(raw);
        if (m && wanted.has(m[5]!)) found.set(m[5]!, { mode: m[1]!, type: m[2]!, oid: m[3]!, size: m[4] === '-' ? null : m[4] === 'BAD' ? -1 : Number(m[4]), name: m[5]! });
      }
    }
    return found;
  }

  /** The tree entry of one path at a commit, or null when there is no such entry. */
  async treeEntry(sha: string, path: string): Promise<TreeEntry | null> {
    return (await this.treeEntries(sha, [path])).get(path) ?? null;
  }

  /**
   * The text of blobs BY OBJECT ID (`cat-file --batch`, one process per 32 MB), for ids that a tree entry returned together with the size. A
   * blob over `maxBytes`, or whose answer does not carry the id, the type `blob` and the size asked for, is null: what was checked is what
   * is read. It never reads by a path.
   */
  async readBlobsByOid(items: readonly { oid: string; size: number }[], maxBytes: number): Promise<Map<string, string | null>> {
    const res = new Map<string, string | null>();
    const want: { oid: string; size: number }[] = [];
    for (const it of items) {
      if (res.has(it.oid)) continue;
      res.set(it.oid, null);
      if (/^[0-9a-f]{40}$/.test(it.oid) && Number.isInteger(it.size) && it.size >= 0 && it.size <= maxBytes) want.push(it);
    }
    let batch: typeof want = [];
    let sum = 0;
    const flush = async (): Promise<void> => {
      if (batch.length === 0) return;
      const mine = batch;
      const bytes = sum;
      batch = [];
      sum = 0;
      try {
        const out = await runGitBuffer(this.path, ['cat-file', '--batch'], { input: `${mine.map((p) => p.oid).join('\n')}\n`, timeoutMs: 60_000, maxBytes: bytes + mine.length * 128 + 4096 });
        let at = 0;
        for (const it of mine) {
          const nl = out.indexOf(0x0a, at);
          if (nl < 0) break;
          const header = out.toString('utf8', at, nl);
          at = nl + 1;
          const m = /^([0-9a-f]{40}) (blob|tree|commit|tag) (\d+)$/.exec(header);
          if (!m) continue; // `<id> missing`: no content follows
          const size = Number(m[3]);
          if (m[1] === it.oid && m[2] === 'blob' && size === it.size) res.set(it.oid, out.toString('utf8', at, at + size));
          at += size + 1;
        }
      } catch (e) {
        if (!(e instanceof GitError)) throw e;
      }
    };
    for (const w of want) {
      if (batch.length > 0 && sum + w.size > BATCH_BYTES) await flush();
      batch.push(w);
      sum += w.size;
    }
    await flush();
    return res;
  }

  /** Which of these commit ids this repository still has (object database lookups in one process). */
  async existing(shas: readonly string[]): Promise<Set<string>> {
    const ok = new Set<string>();
    const full = shas.filter(isFullSha);
    if (full.length === 0) return ok;
    const out = await this.run(['cat-file', '--batch-check=%(objectname) %(objecttype)'], { input: `${full.join('\n')}\n`, timeoutMs: 60_000 });
    for (const line of out.split('\n')) {
      const [sha, type] = line.split(' ');
      if (sha && type === 'commit' && isFullSha(sha)) ok.add(sha);
    }
    return ok;
  }

  /**
   * Which of these (commit, path) pairs exist, in one process (`cat-file --batch-check`). Both are checked first: a full
   * commit id and a file key; a pair that fails the check is "no".
   */
  async existAt(pairs: readonly { sha: string; path: string }[]): Promise<Set<string>> {
    const ok = new Set<string>();
    const good = pairs.filter((p) => isFullSha(p.sha) && pathProblem(p.path) === null);
    if (good.length === 0) return ok;
    const out = await this.run(['cat-file', '--batch-check=%(objectname) %(objecttype)'], { input: `${good.map((p) => `${p.sha}:${p.path}`).join('\n')}\n`, timeoutMs: 60_000 });
    const lines = out.split('\n');
    // one answer line per input line, in order (a missing one reads "<input> missing")
    for (const [i, p] of good.entries()) {
      const line = lines[i] ?? '';
      if (/^[0-9a-f]{40} (blob|tree)$/.test(line)) ok.add(`${p.sha}:${p.path}`);
    }
    return ok;
  }

  // WHO MAY CALL catBlobs, and why each is safe (this is the list; a new caller adds a line or uses src/git/gated-read.ts instead).
  // A path that a client, a record or an agent supplied is NEVER read here: the text of a repository file that a page shows goes
  // through `readGatedTexts` (src/git/gated-read.ts: path rules, deny list, tree entry, read by object id, size cap, NUL, secret net).
  // The remaining callers read a path that is a constant or a name taken from the commit's own tree listing, and parse the text into
  // fields (names, ids, flags) instead of serving it:
  //   - src/registry/snapshot.ts (the suggested documents pass): names from `treeOf(sha)`; only feature ids found in the text leave it.
  //   - src/registry/manifest.ts: the configured manifest path (`sources.features.path`, a plain relative path), listed with `ls-tree -l`
  //     first; the manifest is parsed by its schema and reaches clients as parsed fields.
  //   - src/sync/git-bugs.ts: `<sources.bugs.path>/<id>.md` with a bug id that passed the profile's `issue_id_pattern`; the bug text is the tracker's own content.
  //   - src/git/commits.ts: the constant START_FILE.
  //   - src/git/changed-since.ts (the code-link check): NOT SAFE in this sense. `path` is the path an agent put in a code link, read
  //     at a commit the link names, with no folder rule and no deny list; only line numbers and a resolved/not-resolved flag leave it, never
  //     text, but it is a word-existence oracle on any repository file (the Info item of the review of the research read gate; to be filed).
  //   - src/registry/snapshot.ts `readResearch` does NOT call it any more (the research import uses readGatedTexts).
  /**
   * The text of files at commits (`<sha>:<path>`), at most `maxBytes` each (a larger one, or a missing one, is null). The
   * sizes are asked first (`cat-file --batch-check`, no content), so a blob over the cap is never printed (M1 of
   * SECURITY-S2); the rest is read in batches of at most `BATCH_BYTES` content each, one process per batch, and the answers
   * are read by their byte length, so no file content can look like a header. A batch that fails leaves its files null and
   * is named in `report.failed`; files over the cap are named in `report.tooLarge`. It never fails the whole call for one file.
   */
  async catBlobs(specs: readonly { sha: string; path: string }[], maxBytes = 1024 * 1024, report?: { tooLarge: string[]; failed: string[] }): Promise<Map<string, string | null>> {
    const res = new Map<string, string | null>();
    const good = specs.filter((p) => isFullSha(p.sha) && pathProblem(p.path) === null);
    for (const p of specs) res.set(`${p.sha}:${p.path}`, null);
    if (good.length === 0) return res;
    const sizes: (number | null)[] = [];
    for (const part of chunkOf(good, 2000)) {
      let lines: string[];
      try {
        const out = await runGitBuffer(this.path, ['cat-file', '--batch-check'], { input: `${part.map((p) => `${p.sha}:${p.path}`).join('\n')}\n`, timeoutMs: 60_000 });
        lines = out.toString('utf8').split('\n');
      } catch (e) {
        if (!(e instanceof GitError)) throw e;
        for (const p of part) report?.failed.push(p.path);
        for (let i = 0; i < part.length; i++) sizes.push(null);
        continue;
      }
      for (const [i] of part.entries()) {
        const m = /^[0-9a-f]{40} blob (\d+)$/.exec(lines[i] ?? '');
        sizes.push(m ? Number(m[1]) : null);
      }
    }
    const wanted: { sha: string; path: string; size: number }[] = [];
    for (const [i, p] of good.entries()) {
      const size = sizes[i];
      if (size === null || size === undefined) continue; // missing, not a blob, or its batch failed
      if (size > maxBytes) report?.tooLarge.push(p.path);
      else wanted.push({ ...p, size });
    }
    let batch: typeof wanted = [];
    let sum = 0;
    const flush = async (): Promise<void> => {
      if (batch.length === 0) return;
      const mine = batch;
      const bytes = sum;
      batch = [];
      sum = 0;
      try {
        const out = await runGitBuffer(this.path, ['cat-file', '--batch'], { input: `${mine.map((p) => `${p.sha}:${p.path}`).join('\n')}\n`, timeoutMs: 60_000, maxBytes: bytes + mine.length * 128 + 4096 });
        let at = 0;
        for (const p of mine) {
          const nl = out.indexOf(0x0a, at);
          if (nl < 0) break;
          const header = out.toString('utf8', at, nl);
          at = nl + 1;
          const m = /^[0-9a-f]{40} blob (\d+)$/.exec(header);
          if (!m) continue;
          const size = Number(m[1]);
          if (size <= maxBytes) res.set(`${p.sha}:${p.path}`, out.toString('utf8', at, at + size));
          at += size + 1;
        }
      } catch (e) {
        if (!(e instanceof GitError)) throw e;
        for (const p of mine) report?.failed.push(p.path);
      }
    };
    for (const w of wanted) {
      if (batch.length > 0 && sum + w.size > BATCH_BYTES) await flush();
      batch.push(w);
      sum += w.size;
    }
    await flush();
    return res;
  }
}

const BATCH_BYTES = 32 * 1024 * 1024;
function chunkOf<T>(xs: readonly T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** Like runGit, for output that is read by byte counts: the whole standard output as a Buffer. */
export function runGitBuffer(repoPath: string, args: readonly string[], o: RunOptions = {}): Promise<Buffer> {
  if (!isAbsolute(repoPath) || repoPath.includes('\0')) return Promise.reject(new GitError('refused', 'a repository path must be absolute'));
  for (const a of args) if (typeof a !== 'string' || a.includes('\0')) return Promise.reject(new GitError('refused', 'a git argument is not a plain string'));
  return slot(() => new Promise<Buffer>((resolveRun, rejectRun) => {
    const child = execFile(
      'git',
      gitArgv(repoPath, args, o.literalPathspecs === true),
      { env: syncGitEnv(), timeout: o.timeoutMs ?? GIT_TIMEOUT_MS, maxBuffer: o.maxBytes ?? GIT_MAX_BYTES, encoding: 'buffer', windowsHide: true, killSignal: 'SIGKILL' },
      (err, stdout, stderr) => {
        if (err === null) return resolveRun(stdout);
        const e = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null };
        if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return rejectRun(new GitError('too-large', `git ${args[0] ?? ''} printed too much`));
        if (e.killed === true || e.signal === 'SIGKILL') return rejectRun(new GitError('timeout', `git ${args[0] ?? ''} took too long`));
        return rejectRun(new GitError('failed', `git ${args[0] ?? ''} failed: ${clean(stderr.toString('utf8') || e.message, 300)}`));
      },
    );
    child.stdin?.end(o.input ?? '');
  }));
}
