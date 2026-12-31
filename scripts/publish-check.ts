// The check before every push to the public repository: `node scripts/publish-check.ts`. It judges what a push would publish:
// the whole tree of the commit being pushed, every file that any pushed commit adds or changes (a secret added and removed again
// still sits in the history), and each pushed commit's message and identity. It works in a plain clone of the public repository; the
// private word list and the private fork are optional inputs that only a maintainer has.
//
//   node scripts/publish-check.ts [--repo <dir>] [--rev <commit>] [--range <a>..<b>] [--words <file>] [--require-words]
//                                 [--fork <dir>] [--email <address>]
//   node scripts/publish-check.ts --pre-push <remote> [--repo <dir>]      (the hook: pushed refs on stdin, as git gives them)
//   node scripts/publish-check.ts --install-hook [--repo <dir>] [--words <file>] [--fork <dir>] [--email <address>]
//
// Checks: neutral (scripts/neutral-check.ts over the product folders), secrets (scripts/secrets-scan.ts with the tree's
// scripts/secrets-allow.txt), machine (home paths, the volumes folder, local host names, this machine's name, e-mail addresses),
// words (the private word list, when given), private-path (paths a fork keeps for itself, see FORK_PATHS; with --fork also any file
// whose bytes equal a file of the fork's own paths), message (no session line) and identity (with --email: author and committer).
// Findings name the rule and the place, never the matched value. Exit 0 = clean, 1 = findings (refused), 2 = could not run.
//
// Settings that are not flags come from the repository's own git config (never committed): dragsilk.publish.words,
// dragsilk.publish.requireWords, dragsilk.publish.fork, dragsilk.publish.email; a word list also from DRAGSILK_PRIVATE_WORDS (every list
// given is read and their words joined: one never replaces another).
//
// Rule-pattern strings that name a machine are built from pieces on purpose: this file sits in scripts/, which the neutral check scans.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { HOST_RE, PRODUCT_FOLDERS, check as neutralCheck, parseAllow as parseNeutralAllow, parseWordList } from './neutral-check.ts';
import { parseAllow as parseSecretsAllow, scanFolder } from './secrets-scan.ts';

export type PublishCategory = 'neutral' | 'secrets' | 'machine' | 'words' | 'private-path' | 'message' | 'identity';

export interface PublishFinding {
  category: PublishCategory;
  /** Path in the tree, or `commit <short id>` for a message or identity finding. */
  file: string;
  line?: number;
  /** What is wrong. Never the secret or the private word itself. */
  detail: string;
}

type Of<C extends PublishCategory> = PublishFinding & { category: C };

// ---------------------------------------------------------------------------------------------------------------------
// Machine and identity: absolute home path, volumes folder, host name, e-mail address (also used by the first cut's gate).

const HOME_A = new RegExp('/' + 'Users/([A-Za-z0-9._-]+)', 'g');
const HOME_B = new RegExp('/' + 'home/([A-Za-z0-9._-]+)', 'g');
const HOME_WIN = new RegExp('[A-Za-z]:\\\\' + 'Users\\\\([A-Za-z0-9._-]+)', 'g');
const VOLUMES = new RegExp('/' + 'Volumes/[A-Za-z0-9._-]+', 'g');
const EMAIL = /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})\b/g;
const PLACEHOLDER_USERS = new Set(['me', 'you', 'name', 'user', 'username', 'someone', 'example', 'runner', 'node', 'app', 'x', 'foo', 'alice', 'bob', '<user>']);
/**
 * The upstream licence texts of the dependencies (`pnpm licences --write`): their copyright lines name the authors' own addresses, which a
 * redistribution must keep. Only the e-mail rule is skipped there; every other machine rule still applies.
 */
export const UPSTREAM_NOTICES = 'THIRD-PARTY-NOTICES.md';
// Addresses at the reserved example domains (RFC 2606 and 6761) and the GitHub no-reply address are not a person's address.
export const OK_MAIL_DOMAINS = /^((.+\.)?example\.(com|org|net)|.+\.(example|invalid|test)|localhost|users\.noreply\.github\.com|noreply\.github\.com)$/i;

export function checkMachine(path: string, text: string, hostName: string): Of<'machine'>[] {
  const out: Of<'machine'>[] = [];
  const hostRe = hostName.length >= 3 ? new RegExp(`\\b${hostName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i') : null;
  text.split('\n').forEach((line, i) => {
    const at = (detail: string): void => void out.push({ category: 'machine', file: path, line: i + 1, detail });
    for (const re of [HOME_A, HOME_B, HOME_WIN]) {
      re.lastIndex = 0;
      for (let m = re.exec(line); m; m = re.exec(line)) if (!PLACEHOLDER_USERS.has((m[1] as string).toLowerCase())) at('an absolute home path');
    }
    VOLUMES.lastIndex = 0;
    if (VOLUMES.test(line)) at('a path under the volumes folder');
    if (line.match(HOST_RE)) at('a local host name'); // the neutral check's rule: a member access called local is not a host
    if (hostRe?.test(line)) at("this machine's host name");
    EMAIL.lastIndex = 0;
    if (path !== UPSTREAM_NOTICES) for (let m = EMAIL.exec(line); m; m = EMAIL.exec(line)) if (!OK_MAIL_DOMAINS.test(m[1] as string)) at('an e-mail address');
  });
  return out;
}

export function checkWords(path: string, text: string, words: readonly string[]): Of<'words'>[] {
  const out: Of<'words'>[] = [];
  const res = words.map((w) => new RegExp(`(?<![A-Za-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'i'));
  const hay = (s: string, line: number | undefined): void =>
    res.forEach((re, k) => {
      if (re.test(s)) out.push({ category: 'words', file: path, ...(line === undefined ? {} : { line }), detail: `private word list, entry ${k + 1}` });
    });
  hay(path, undefined); // a file name is content too
  text.split('\n').forEach((l, i) => hay(l, i + 1));
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Paths a fork keeps for itself. A maintainer's private fork keeps its own files ONLY under these paths, so a merge from this
// repository never touches them; the same list refuses them here. Records, exports, seeds, backups and secrets never ship either.

export const FORK_PATHS: readonly string[] = [
  'private/', 'design/', 'round3/', 'round4/', 'round5/', 'walkthrough/', 'renamed.json', 'tsconfig.private.json',
  'public-docs/', 'public-allow.txt', 'public-package.json', 'src/migrate/',
  'data/', 'export/', 'seed/', 'backups/', '.secrets/', 'outbox/',
];

export const isForkPath = (path: string): boolean => FORK_PATHS.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p));

/** The session line agents add to their commits (a public commit carries none). */
const SESSION_LINE = new RegExp('^' + 'Claude' + '-Session:', 'mi');
/** The blob id of an empty file: many files share it, it says nothing. */
const EMPTY_BLOB = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391';

// ---------------------------------------------------------------------------------------------------------------------
// Git

const git = (repo: string, args: string[]): string => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'] });
const gitBuf = (repo: string, args: string[]): Buffer => execFileSync('git', ['-C', repo, ...args], { maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'] });
const config = (repo: string, key: string): string | undefined => {
  try {
    const v = git(repo, ['config', '--get', key]).trim();
    return v === '' ? undefined : v;
  } catch {
    return undefined;
  }
};
const ZERO = /^0+$/;

interface TreeEntry {
  sha: string;
  path: string;
  mode: string;
}

function lsTree(repo: string, rev: string): TreeEntry[] {
  return git(repo, ['ls-tree', '-r', '-z', '--full-tree', rev])
    .split('\0')
    .filter(Boolean)
    .map((l) => {
      const tab = l.indexOf('\t');
      const [mode, , sha] = l.slice(0, tab).split(' ') as [string, string, string];
      return { mode, sha, path: l.slice(tab + 1) };
    });
}

/** Files a commit adds or changes (not deletions), with their new blob. */
function changedBy(repo: string, commit: string): TreeEntry[] {
  const raw = git(repo, ['diff-tree', '-r', '-z', '--no-commit-id', '--root', '--diff-filter=ACMRT', commit]).split('\0');
  const out: TreeEntry[] = [];
  for (let i = 0; i < raw.length; i++) {
    const meta = raw[i] as string;
    if (!meta.startsWith(':')) continue;
    const [, mode, , sha, status] = meta.slice(1).split(' ') as [string, string, string, string, string];
    const path = status.startsWith('R') || status.startsWith('C') ? (raw[(i += 2)] as string) : (raw[(i += 1)] as string);
    out.push({ mode: mode as string, sha: sha as string, path });
  }
  return out;
}

function writeTree(repo: string, entries: readonly TreeEntry[], dest: string): void {
  for (const e of entries) {
    if (e.mode === '160000') continue; // a submodule: nothing to read
    const file = join(dest, ...e.path.split('/'));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, e.mode === '120000' ? `symbolic link: ${gitBuf(repo, ['cat-file', 'blob', e.sha]).toString('utf8')}` : gitBuf(repo, ['cat-file', 'blob', e.sha]));
  }
}

function walkFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name);
      if (lstatSync(abs).isDirectory()) visit(abs);
      else out.push(relative(root, abs).split(sep).join('/'));
    }
  };
  if (existsSync(root)) visit(root);
  return out;
}

const isBinary = (buf: Buffer): boolean => buf.subarray(0, 8000).includes(0);

// ---------------------------------------------------------------------------------------------------------------------
// The check

export interface CheckInput {
  repo: string;
  /** The commit whose whole tree would be published. */
  tip: string;
  /** The commits a push would send (their changes, messages and identities are read). */
  commits: readonly string[];
  /** The private word list; undefined = not given. */
  words?: readonly string[] | undefined;
  /** A private fork whose own files (under FORK_PATHS) must not appear here, even renamed. */
  fork?: string | undefined;
  /** When set, every pushed commit's author and committer must use this address. */
  email?: string | undefined;
  hostName?: string;
}

export interface CheckResult {
  findings: PublishFinding[];
  files: number;
  commits: number;
  notes: string[];
}

function scanFolderText(root: string, label: (p: string) => string, words: readonly string[], hostName: string): PublishFinding[] {
  const out: PublishFinding[] = [];
  for (const p of walkFiles(root)) {
    const buf = readFileSync(join(root, ...p.split('/')));
    const text = isBinary(buf) ? '' : buf.toString('utf8');
    for (const f of [...checkMachine(p, text, hostName), ...checkWords(p, text, words)]) out.push({ ...f, file: label(p) });
  }
  return out;
}

export function runCheck(input: CheckInput): CheckResult {
  const hostName = input.hostName ?? hostname();
  const words = input.words ?? [];
  const findings: PublishFinding[] = [];
  const notes: string[] = [];
  const work = mkdtempSync(join(tmpdir(), 'publish-check-'));
  try {
    // 1. The whole tree of the tip.
    const tipTree = lsTree(input.repo, input.tip);
    const tipDir = join(work, 'tip');
    mkdirSync(tipDir);
    writeTree(input.repo, tipTree, tipDir);
    const neutralAllowFile = join(tipDir, 'scripts', 'neutral-allow.json');
    const nr = neutralCheck({
      root: tipDir,
      folders: PRODUCT_FOLDERS,
      allow: existsSync(neutralAllowFile) ? parseNeutralAllow(readFileSync(neutralAllowFile, 'utf8')) : [],
      privateWords: input.words,
    });
    for (const f of nr.findings) findings.push({ category: 'neutral', file: f.file, line: f.line, detail: `the neutral check's rule "${f.rule}"` });
    const secretsAllowFile = join(tipDir, 'scripts', 'secrets-allow.txt');
    const secretsAllow = existsSync(secretsAllowFile) ? parseSecretsAllow(readFileSync(secretsAllowFile, 'utf8')) : [];
    const secrets = (dir: string, label: (p: string) => string): void => {
      const s = scanFolder(dir, [], secretsAllow);
      for (const h of s.hits) findings.push({ category: 'secrets', file: label(h.file), line: h.line, detail: `the secrets scanner: ${h.rule}` });
      for (const k of s.skipped) findings.push({ category: 'secrets', file: label(k.file), detail: `the secrets scanner could not read it (${k.why})` });
    };
    secrets(tipDir, (p) => p);
    findings.push(...scanFolderText(tipDir, (p) => p, words, hostName));

    // 2. What each pushed commit adds or changes (a file added and removed again is still published in the history).
    const tipBlobs = new Set(tipTree.map((e) => e.sha));
    const pushed: TreeEntry[] = [...tipTree];
    for (const c of input.commits) {
      const short = c.slice(0, 12);
      const changed = changedBy(input.repo, c);
      pushed.push(...changed);
      const extra = changed.filter((e) => !tipBlobs.has(e.sha));
      if (extra.length > 0) {
        const dir = join(work, 'history', short);
        mkdirSync(dir, { recursive: true });
        writeTree(input.repo, extra, dir);
        const label = (p: string): string => `${p} (as of commit ${short})`;
        secrets(dir, label);
        findings.push(...scanFolderText(dir, label, words, hostName));
      }
      // 3. Message and identity.
      const [an, ae, cn, ce, body] = git(input.repo, ['log', '-1', '--format=%an%x00%ae%x00%cn%x00%ce%x00%B', c]).split('\0') as [string, string, string, string, string];
      const where = `commit ${short}`;
      if (SESSION_LINE.test(body)) findings.push({ category: 'message', file: where, detail: 'the message carries a session line (a public commit has none)' });
      for (const f of [...checkMachine('message', body, hostName), ...checkWords('message', body, words)]) findings.push({ ...f, file: where, detail: `message: ${f.detail}` });
      for (const [role, name, mail] of [['author', an, ae], ['committer', cn, ce]] as const) {
        if (input.email !== undefined && mail !== input.email) findings.push({ category: 'identity', file: where, detail: `the ${role} address is not the configured public address` });
        const domain = mail.slice(mail.lastIndexOf('@') + 1);
        if (!OK_MAIL_DOMAINS.test(domain)) findings.push({ category: 'identity', file: where, detail: `the ${role} address is a personal address (use a no-reply address)` });
        for (const f of checkWords('identity', name, words)) findings.push({ ...f, category: 'identity', file: where, detail: `the ${role} name: ${f.detail}` });
      }
    }

    // 4. Paths a fork keeps for itself, and (with the fork) its files under another name.
    const seen = new Set<string>();
    for (const e of pushed) {
      if (isForkPath(e.path) && !seen.has(e.path)) {
        seen.add(e.path);
        findings.push({ category: 'private-path', file: e.path, detail: 'a path that only a private fork may hold' });
      }
    }
    if (input.fork !== undefined) {
      const own = new Map<string, string>();
      for (const e of lsTree(input.fork, 'HEAD')) if (isForkPath(e.path) && e.sha !== EMPTY_BLOB) own.set(e.sha, e.path);
      const named = new Set<string>();
      for (const e of pushed) {
        const from = own.get(e.sha);
        if (from !== undefined && !isForkPath(e.path) && !named.has(e.path)) {
          named.add(e.path);
          findings.push({ category: 'private-path', file: e.path, detail: 'the same bytes as a file of the private fork' });
        }
      }
      notes.push(`private-path: compared with ${own.size} files of the fork's own paths`);
    } else notes.push('private-path: no fork given: only the path rule ran (a copied private file under a new name is not recognised)');
    if (input.words === undefined) notes.push('words: no private word list given: the words check did not run');
    return { findings, files: tipTree.length, commits: input.commits.length, notes };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The command

const HOOK_HEADER = "# Dragsilk's pre-push hook (scripts/publish-check.ts --install-hook)";

/** `text` for the inside of single quotes in sh. */
const inQuotes = (text: string): string => text.replaceAll("'", "'\\''");

export function hookText(node: string, checker: string): string {
  return `#!/bin/sh\n${HOOK_HEADER}\n# Refuses a push that would publish a private word, a machine path, a secret, a private path or a session line.\nexec '${inQuotes(node)}' '${inQuotes(checker)}' --pre-push "$1" --repo "$(git rev-parse --show-toplevel)"\n`;
}

/** The pushed refs git gives a pre-push hook on stdin, as tip and commits to check. Deletions push nothing. */
function prePushRanges(repo: string, remote: string, stdin: string): { tip: string; commits: string[] }[] {
  const out: { tip: string; commits: string[] }[] = [];
  for (const line of stdin.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const [, localSha, , remoteSha] = line.split(/\s+/) as [string, string, string, string];
    if (ZERO.test(localSha)) continue;
    // A commit the remote already has on any branch is not being published by this push (a pull request merged on the host
    // comes back through `git merge origin/main` with the host's own committer).
    const range = [localSha, '--not', ...(ZERO.test(remoteSha) ? [] : [remoteSha]), `--remotes=${remote}`];
    out.push({ tip: localSha, commits: git(repo, ['rev-list', ...range]).split('\n').filter(Boolean) });
  }
  return out;
}

function main(argv: string[], env: NodeJS.ProcessEnv): number {
  const say = (s: string): void => void process.stdout.write(`publish-check: ${s}\n`);
  const options = {
    repo: { type: 'string' }, rev: { type: 'string' }, range: { type: 'string' }, words: { type: 'string' }, 'require-words': { type: 'boolean' },
    fork: { type: 'string' }, email: { type: 'string' }, 'pre-push': { type: 'string' }, 'install-hook': { type: 'boolean' },
  } as const;
  let parsed: ReturnType<typeof parseArgs<{ args: string[]; options: typeof options }>>;
  try {
    parsed = parseArgs({ args: argv, options });
  } catch (e) {
    say(`cannot run: ${(e as Error).message}`);
    return 2;
  }
  const values = parsed.values;
  const repo = resolve(values.repo ?? '.');
  try {
    git(repo, ['rev-parse', '--git-dir']);
  } catch {
    say(`cannot run: ${repo} is not a git repository`);
    return 2;
  }

  if (values['install-hook'] === true) {
    const hooksDir = resolve(repo, git(repo, ['rev-parse', '--git-path', 'hooks']).trim());
    const target = join(hooksDir, 'pre-push');
    if (existsSync(target) && !readFileSync(target, 'utf8').includes(HOOK_HEADER)) {
      say(`cannot install: ${target} holds a different pre-push hook; look at it first`);
      return 2;
    }
    mkdirSync(hooksDir, { recursive: true });
    writeFileSync(target, hookText(process.execPath, resolve(import.meta.filename)));
    chmodSync(target, 0o755);
    const set = (k: string, v: string | undefined): void => {
      if (v !== undefined) git(repo, ['config', `dragsilk.publish.${k}`, v]);
    };
    set('words', values.words === undefined ? undefined : resolve(values.words));
    set('requireWords', values.words === undefined ? undefined : 'true');
    set('fork', values.fork === undefined ? undefined : resolve(values.fork));
    set('email', values.email);
    say(`installed ${target} (it runs ${resolve(import.meta.filename)})`);
    return 0;
  }

  // Every list that is given is read, and their words are joined: a list in the environment adds to the clone's installed list, never
  // replaces it (so a shell variable cannot swap the hook's list for a shorter one). The installed list comes first, so its entry numbers stay.
  const wordsPaths = [...new Set([config(repo, 'dragsilk.publish.words'), values.words, env['DRAGSILK_PRIVATE_WORDS']].filter((p): p is string => p !== undefined && p !== ''))];
  const requireWords = values['require-words'] === true || config(repo, 'dragsilk.publish.requireWords') === 'true';
  let words: string[] | undefined;
  if (wordsPaths.length > 0) {
    try {
      words = [...new Set(wordsPaths.flatMap((p) => parseWordList(readFileSync(p, 'utf8'))))];
    } catch (e) {
      say(`cannot run: a private word list cannot be read (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
      return 2;
    }
  } else if (requireWords) {
    say('REFUSED: this clone requires the private word list (dragsilk.publish.requireWords) and none is given');
    return 2;
  }
  const fork = values.fork ?? config(repo, 'dragsilk.publish.fork');
  const email = values.email ?? config(repo, 'dragsilk.publish.email');

  let targets: { tip: string; commits: string[] }[];
  try {
    if (values['pre-push'] !== undefined) targets = prePushRanges(repo, values['pre-push'], readFileSync(0, 'utf8'));
    else if (values.range !== undefined) {
      const tip = git(repo, ['rev-parse', values.range.split('..')[1] || 'HEAD']).trim();
      targets = [{ tip, commits: git(repo, ['rev-list', values.range]).split('\n').filter(Boolean) }];
    } else {
      const tip = git(repo, ['rev-parse', values.rev ?? 'HEAD']).trim();
      targets = [{ tip, commits: git(repo, ['rev-list', tip, '--not', '--remotes']).split('\n').filter(Boolean) }];
    }
  } catch (e) {
    say(`cannot run: ${(e as Error).message.split('\n')[0]}`);
    return 2;
  }

  let total = 0;
  for (const t of targets) {
    const r = runCheck({ repo, tip: t.tip, commits: t.commits, words, fork, email });
    for (const f of r.findings) say(`REFUSED [${f.category}] ${f.file}${f.line === undefined ? '' : `:${f.line}`}: ${f.detail}`);
    for (const n of r.notes) say(`note: ${n}`);
    say(`${r.findings.length === 0 ? 'clean' : `${r.findings.length} findings`}: ${t.tip.slice(0, 12)} (${r.files} files, ${r.commits} new commits)`);
    total += r.findings.length;
  }
  if (total > 0) say('the push is refused: fix the findings above (rewrite the commits that hold them), then push again');
  return total === 0 ? 0 : 1;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2), process.env);
