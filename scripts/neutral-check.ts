// `pnpm neutral`: product code names no machine, person or product. It fails on an absolute home path, a drive path under the
// system's volumes folder, a local host name, a word of the small built-in list, and a word of a private list.
//
//   node scripts/neutral-check.ts [--tests] [--allow <file>]
//
// Default: the product folders (src, bin, web/src, scripts, graphql). Exit 0 = clean, 1 = findings, 2 = the check could not run.
// --tests: the same rules over test/ instead. That mode is allowed to fail for now (the fixtures are replaced by the synthetic
// test data of slice 5); it prints the count and the files and is not part of the gate.
//
// The private list: when the environment variable DRAGSILK_NEUTRAL_WORDS names a file (one word or phrase per line, `#` starts a
// comment), every word in it is searched too, whole words, any case. The list holds product names, people and drive names; it is
// NOT committed. Not set: the check says so and runs the built-in rules only. Set but unreadable: exit 2.
//
// Reasoned exceptions: scripts/neutral-allow.json, a list of { path, rule?, reason }. `path` is a file, or a folder ending in `/`;
// `rule` is one of home | volumes | host | word | private (absent: every rule); `reason` is required.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

export type Rule = 'home' | 'volumes' | 'host' | 'word' | 'private';
export const RULES: readonly Rule[] = ['home', 'volumes', 'host', 'word', 'private'];

export interface Finding {
  file: string;
  line: number;
  rule: Rule;
  /** The text that matched (cut to 60 characters). */
  match: string;
}

export interface AllowEntry {
  path: string;
  rule?: Rule | undefined;
  reason: string;
}

/** Folder names after the home-folder prefix that are placeholders, not a person. */
const PLACEHOLDER_USERS = new Set(['me', 'you', 'name', 'user', 'username', 'someone', 'example', 'runner', 'node', 'app', 'x']);

/** Words that name a kind of personal machine. Small on purpose; product, person and drive names go in the private list. */
export const BUILT_IN_WORDS: readonly string[] = ['mac' + 'book', 'i' + 'mac', 'mac' + ' mini', 'mac' + '-mini', 'mac' + 'mini'];

const HOME_RE = /(?:\/Users|\/home)\/([A-Za-z0-9][A-Za-z0-9._-]*)/g;
const VOLUMES_RE = /\/Volumes\/([A-Za-z0-9][A-Za-z0-9._ -]*)/g;
// a name before the suffix of local network names: one with a hyphen, or one that starts a string, a URL or an address; a
// member access (an object's field called local) is not a host.
export const HOST_RE = /(?:(?<![\w.-])([A-Za-z0-9]+-[A-Za-z0-9-]*)|(?<=['"`\/@])([A-Za-z0-9][A-Za-z0-9-]*))\.local(?![\w.-])/g;

const escapeRe = (w: string): string => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A case-insensitive whole-word matcher for a list of words; null for an empty list. */
export function wordMatcher(words: readonly string[]): RegExp | null {
  const w = words.map((x) => x.trim()).filter((x) => x !== '');
  if (w.length === 0) return null;
  return new RegExp(`(?<![A-Za-z0-9])(?:${w.map(escapeRe).join('|')})(?![A-Za-z0-9])`, 'gi');
}

/** The words of a private list file's text. */
export function parseWordList(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.replace(/#.*$/, '').trim())
    .filter((l) => l !== '');
}

/** Every finding of the rules in one file's text. `privateWords` is searched too when given. */
export function scanText(file: string, text: string, privateWords: readonly string[] = []): Finding[] {
  const out: Finding[] = [];
  const builtIn = wordMatcher(BUILT_IN_WORDS);
  const priv = wordMatcher(privateWords);
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const add = (rule: Rule, m: string): void => void out.push({ file, line: i + 1, rule, match: m.slice(0, 60) });
    for (const m of l.matchAll(HOME_RE)) if (!PLACEHOLDER_USERS.has(m[1]!.toLowerCase())) add('home', m[0]);
    for (const m of l.matchAll(VOLUMES_RE)) add('volumes', m[0]);
    for (const m of l.matchAll(HOST_RE)) add('host', m[0]);
    if (builtIn) for (const m of l.matchAll(builtIn)) add('word', m[0]);
    if (priv) for (const m of l.matchAll(priv)) add('private', m[0]);
  }
  return out;
}

const TEXT_EXT = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.graphql', '.css', '.html', '.sh', '.yml', '.yaml', '.md', '.txt', '.svg']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage']);

/** The text files under the given folders (relative to `root`), as paths relative to `root` with `/`. */
export function listFiles(root: string, folders: readonly string[]): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const st = statSync(full);
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(name)) walk(full);
      } else if (TEXT_EXT.has(name.slice(name.lastIndexOf('.')))) {
        out.push(relative(root, full).split(sep).join('/'));
      }
    }
  };
  for (const f of folders) walk(join(root, f));
  return out;
}

export function parseAllow(text: string): AllowEntry[] {
  const raw: unknown = JSON.parse(text);
  if (!Array.isArray(raw)) throw new Error('the allow-list must be a JSON array of { path, rule?, reason }');
  return raw.map((e: unknown, i) => {
    const o = e as { path?: unknown; rule?: unknown; reason?: unknown };
    if (typeof o.path !== 'string' || o.path === '') throw new Error(`allow-list entry ${i}: "path" is required`);
    if (typeof o.reason !== 'string' || o.reason.trim() === '') throw new Error(`allow-list entry ${i} (${o.path}): "reason" is required`);
    if (o.rule !== undefined && !RULES.includes(o.rule as Rule)) throw new Error(`allow-list entry ${i} (${o.path}): "rule" must be one of ${RULES.join(', ')}`);
    return { path: o.path, rule: o.rule as Rule | undefined, reason: o.reason };
  });
}

export const isAllowed = (f: Finding, allow: readonly AllowEntry[]): boolean =>
  allow.some((a) => (a.path.endsWith('/') ? f.file.startsWith(a.path) : f.file === a.path) && (a.rule === undefined || a.rule === f.rule));

export interface CheckResult {
  findings: Finding[];
  allowed: number;
  files: number;
  privateListRead: boolean;
}

export function check(o: { root: string; folders: readonly string[]; allow: readonly AllowEntry[]; privateWords?: readonly string[] | undefined }): CheckResult {
  const files = listFiles(o.root, o.folders);
  const findings: Finding[] = [];
  let allowed = 0;
  for (const f of files) {
    for (const x of scanText(f, readFileSync(join(o.root, f), 'utf8'), o.privateWords ?? [])) {
      if (isAllowed(x, o.allow)) allowed++;
      else findings.push(x);
    }
  }
  return { findings, allowed, files: files.length, privateListRead: o.privateWords !== undefined };
}

export const PRODUCT_FOLDERS: readonly string[] = ['src', 'bin', 'web/src', 'scripts', 'graphql'];
export const TEST_FOLDERS: readonly string[] = ['test'];

function main(argv: string[], env: NodeJS.ProcessEnv): number {
  const { values } = parseArgs({ args: argv, options: { tests: { type: 'boolean' }, allow: { type: 'string' } } });
  const root = resolve(import.meta.dirname, '..');
  const tests = values.tests === true;
  let allow: AllowEntry[];
  let privateWords: string[] | undefined;
  try {
    const allowFile = values.allow ?? join(root, 'scripts', 'neutral-allow.json');
    allow = existsSync(allowFile) ? parseAllow(readFileSync(allowFile, 'utf8')) : [];
    const listPath = env['DRAGSILK_NEUTRAL_WORDS'];
    if (listPath !== undefined && listPath !== '') privateWords = parseWordList(readFileSync(listPath, 'utf8'));
  } catch (e) {
    process.stderr.write(`neutral: cannot run: ${(e as Error).message}\n`);
    return 2;
  }
  const r = check({ root, folders: tests ? TEST_FOLDERS : PRODUCT_FOLDERS, allow, privateWords });
  const label = tests ? 'tests' : 'product code';
  for (const f of r.findings) process.stdout.write(`${f.file}:${f.line}: ${f.rule}: ${f.match}\n`);
  const byRule = RULES.map((k) => `${k} ${r.findings.filter((f) => f.rule === k).length}`).join(', ');
  const fileCount = new Set(r.findings.map((f) => f.file)).size;
  process.stdout.write(`neutral (${label}): ${r.findings.length} findings in ${fileCount} of ${r.files} files (${byRule}); ${r.allowed} allowed by the allow-list\n`);
  if (!r.privateListRead) process.stdout.write('neutral: DRAGSILK_NEUTRAL_WORDS is not set: the private word list was not read (the pre-publish gate must set it)\n');
  if (tests && r.findings.length > 0) process.stdout.write('neutral: test mode is allowed to fail until the fixtures are replaced (slice 5)\n');
  return r.findings.length === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) process.exitCode = main(process.argv.slice(2), process.env);
