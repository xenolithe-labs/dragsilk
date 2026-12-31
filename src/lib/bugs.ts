// Reading the bug FILES (`bug` format 1): <sources.bugs.path>/BUG-*.md of the project's repository, from the reference checkouts and every worktree. Read only:
// nothing here writes to that repository. The result is what the sync sends to the graph (src/sync/run.ts). A per-file cache
// (mtime, size, inode, ctime) keeps a repeated read cheap: an unchanged file is not opened again.
import { open, lstat, readdir, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { BugFields } from './types.ts';
import { BUG_STATUSES, SEVERITIES } from './types.ts';
import { gateText, WITHHELD_SENTENCE } from './read-gate.ts';
import { shownText } from './shown-text.ts';
import { z } from 'zod';
import type { App } from '../graph/core.ts';
import { sourceOf, sourceRepoOf } from '../profile/compile.ts';
import { contractOf } from '../profile/contract.ts';
import { worktreesFolderOf } from '../profile/lines.ts';
import { listWorktrees } from '../git/commits.ts';
import { GitRepo } from '../git/run.ts';
import { pathProblem } from '../git/safe.ts';
import { DEFAULT_ISSUE_ID_PATTERN } from '../profile/schema.ts';

/** The keys of the front matter (FORMATS.md 2.2), `format` first: the only keys a bug file may hold. */
const KEYS = ['format', 'id', 'title', 'severity', 'status', 'kind', 'area', 'found', 'source', 'fixed_in'] as const;
/** Where the bug files are when the profile names no folder (`sources.bugs.path`). */
export { DEFAULT_BUGS_PATH } from '../profile/defaults.ts';
import { DEFAULT_BUGS_PATH } from '../profile/defaults.ts';
/** A key is named in a problem line only when it looks like a key; anything else is text of the file and is not repeated. */
const PLAIN_KEY = /^[A-Za-z0-9_-]{1,40}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** What the reader takes from the project's profile: the shape of an id (`commit.issue_id_pattern`). */
export interface BugRules {
  idPattern: RegExp;
}
export const DEFAULT_BUG_RULES: Readonly<BugRules> = Object.freeze({ idPattern: new RegExp(DEFAULT_ISSUE_ID_PATTERN) });

/**
 * The front matter of a bug file, format 1, as an object of strings (the reader gives it the `key: value` lines). Generates
 * `schema/bug.schema.json` (scripts/gen-schemas.ts) with the default id pattern; a project's own pattern is applied at read time.
 */
export const bugFrontMatterSchema = (idPattern: RegExp = DEFAULT_BUG_RULES.idPattern) =>
  z.strictObject({
    format: z.enum(['1']).default('1'),
    id: z.string().regex(idPattern),
    title: z.string().min(1),
    status: z.enum(['open', 'fixed', 'wontfix']),
    found: z.string().regex(DAY),
    severity: z.enum(['blocker', 'major', 'minor', 'unknown', '']).default('unknown'),
    area: z.string().regex(/^[^\n]*$/).default(''),
    kind: z.enum(['product', 'test', '']).default('product'),
    source: z.string().regex(/^([a-z0-9][a-z0-9-]{0,39})?$/).default(''),
    fixed_in: z.string().default(''),
  });

/** One fixed sentence per key: a problem line names the key, never what the file holds. */
const KEY_PROBLEM: Record<(typeof KEYS)[number], string> = {
  format: 'format is not 1 (this reader reads format 1)',
  id: "id is missing or does not match the project's id pattern",
  title: 'no title',
  severity: 'severity is not valid',
  status: 'status is not valid',
  kind: 'kind is not product or test',
  area: 'area is not one line',
  found: 'found is not YYYY-MM-DD',
  source: 'source is not one lower case word',
  fixed_in: 'fixed_in is not valid',
};

export interface ParsedBug {
  fields: BugFields | null;
  problems: string[];
  /** Set with `fields`: lines for a file that is listed but had to be changed (a field that looks like a secret was not stored). */
  notes?: string[];
}

/** What is stored in place of a front matter field that looks like a secret (security review 2, R2). */
const FIELD_WITHHELD = 'not shown';
const SECRET_FIELDS = ['id', 'title', 'area', 'source', 'fixed_in'] as const;
export const FIELD_NOTE = 'a field looks like a secret, not stored';

/** The fixed rules of `bug` format 1 (FORMATS.md 2); the id shape is the project's. No section of the body is required. */
export function parseBugFile(name: string, text: string, rules: BugRules = DEFAULT_BUG_RULES): ParsedBug {
  const lines = text.split(/\r?\n/);
  if (lines[0] !== '---') return { fields: null, problems: ['no front-matter block (--- ... ---) at the top'] };
  const end = lines.indexOf('---', 1);
  if (end < 0) return { fields: null, problems: ['front matter is not closed'] };
  const problems: string[] = [];
  const fm: Record<string, string> = {};
  const seen = new Set<string>();
  // A problem line names the file's own key at most, never what the file says: a bug file is text anybody could write,
  // and the problem lines are shown in the page and kept in the graph.
  for (const [i, line] of lines.slice(1, end).entries()) {
    if (!line.trim()) continue;
    const at = line.indexOf(':');
    if (at < 1) {
      problems.push(`front matter line ${i + 2} is not key: value`);
      continue;
    }
    const key = line.slice(0, at).trim();
    if (!(KEYS as readonly string[]).includes(key)) problems.push(PLAIN_KEY.test(key) ? `front matter key "${key}" is not a known key` : `front matter has a key that is not a known key (line ${i + 2})`);
    if (seen.has(key)) problems.push(`front matter key "${key}" appears more than once`);
    seen.add(key);
    fm[key] = shownText(line.slice(at + 1)).trim(); // no hidden characters in any field that reaches the graph (S4)
  }
  // the secret net runs over the front matter fields that are stored too, with the key in front so a labelled value is seen (R2)
  const notes: string[] = [];
  for (const k of SECRET_FIELDS) {
    if (fm[k] && gateText(`${k}: ${fm[k]}`).finding !== null) {
      fm[k] = k === 'title' ? WITHHELD_SENTENCE : FIELD_WITHHELD;
      if (!notes.includes(FIELD_NOTE)) notes.push(FIELD_NOTE);
    }
  }
  const stem = name.replace(/\.md$/, '');
  // an absent key and an empty value are the same (the default applies); a key only the schema knows is the one it names in a problem line
  const known: Record<string, string> = {};
  for (const k of KEYS) if (fm[k] !== undefined && !(fm[k] === '' && !['id', 'title', 'status', 'found', 'format'].includes(k))) known[k] = fm[k]!;
  const parsed = bugFrontMatterSchema(rules.idPattern).safeParse(known);
  if (!parsed.success) {
    for (const key of new Set(parsed.error.issues.map((i) => i.path[0]))) if (typeof key === 'string' && (KEYS as readonly string[]).includes(key)) problems.push(KEY_PROBLEM[key as (typeof KEYS)[number]]);
  }
  if ((fm['id'] ?? '') !== stem) problems.push('id is not the file name');
  if (problems.length > 0 || !parsed.success) return { fields: null, problems };
  const d = parsed.data;
  return {
    fields: {
      id: d.id,
      title: d.title,
      severity: d.severity === '' ? 'unknown' : d.severity,
      status: d.status,
      kind: d.kind === '' ? 'product' : d.kind,
      area: d.area,
      found: d.found,
      source: d.source,
      fixed_in: d.fixed_in,
    },
    problems: [],
    notes,
  };
}

// ---- the checkouts ----

export interface CheckoutRef {
  name: string;
  /** Relative to the repository; "." is the main checkout. */
  path: string;
  release: string;
}

export interface Checkout {
  /** The folder name the graph knows it by (a Worktree id): the last part of the path, `main` for the main checkout. */
  id: string;
  /** For a reference checkout the name in dragsilk.config.json (integrate/0.7.1); otherwise the folder name. */
  name: string;
  dir: string;
  root: string;
  reference: boolean;
  release: string;
}

/** The id of a checkout in the graph: its folder name, `main` for the main checkout. */
export const checkoutId = (name: string, path: string): string => (path === '.' || name === 'main' ? 'main' : basename(path));

/** What the reader needs of the settings: the repository, its checkouts, the worktrees folder, the bug folder and the id shape. */
export interface BugReadConfig {
  repo?: string | undefined;
  reference_checkouts: CheckoutRef[];
  /** `worktrees_folder` of the repository. Absent: the worktrees are the ones git lists (`git worktree list`). */
  worktrees_folder?: string | undefined;
  /** `sources.bugs.path`, relative to a checkout. Absent: DEFAULT_BUGS_PATH. */
  bugs_path?: string | undefined;
  /** The project's id pattern (`commit.issue_id_pattern`). Absent: the default one. */
  id_pattern?: RegExp | undefined;
}

/** What the bug reader takes from the profile that owns `sources.bugs` (or, for a config built in memory, from the flat fields). */
export function bugReadConfigOf(app: Pick<App, 'config' | 'profiles'>): BugReadConfig {
  const repo = sourceRepoOf(app, 'bugs');
  const source = app.profiles && app.profiles.length > 0 ? sourceOf(app.profiles, 'bugs')?.source : undefined;
  const worktreesFolder = repo ? worktreesFolderOf(repo) : (app.config.worktrees_folder ?? null);
  return {
    repo: repo?.path ?? app.config.repo,
    reference_checkouts: app.config.reference_checkouts,
    ...(worktreesFolder ? { worktrees_folder: worktreesFolder } : {}),
    bugs_path: source?.path ?? app.config.bugs_path,
    id_pattern: contractOf(app, repo?.name ?? '').issueId,
  };
}

/** Whether the no-picture doctor list runs: `sources.bugs.require_pictures`; a config with no profile keeps the old answer (yes). */
export function bugsRequirePictures(app: Pick<App, 'config' | 'profiles'>): boolean {
  if (app.profiles && app.profiles.length > 0) return sourceOf(app.profiles, 'bugs')?.source.require_pictures === true;
  return app.config.bugs_require_pictures ?? true;
}

/** The folder of the bug files, checked once: a plain relative folder, or the reason it is not one. */
export function bugsFolderOf(config: Pick<BugReadConfig, 'bugs_path'>): { path: string; problem: string | null } {
  const path = (config.bugs_path ?? DEFAULT_BUGS_PATH).replace(/\/+$/, '');
  const problem = pathProblem(`${path}/`, true);
  return { path, problem: problem === null ? null : `the bug folder ${problem}` };
}

/** The answer of a bug pass that found no bug folder in any checkout (also: the folder setting is not a plain folder). */
export function bugsSkippedMessage(config: Pick<BugReadConfig, 'bugs_path' | 'repo'>): string {
  const { path, problem } = bugsFolderOf(config);
  return problem
    ? `bug sync skipped: ${problem}, so nothing was marked gone`
    : `bug sync skipped: no ${path} folder was found under ${config.repo || '(no repo in the project profile)'}, so nothing was marked gone`;
}

/** The other worktrees of a repository by git (read only). A worktree git lists whose folder is gone is counted, not returned. */
async function gitWorktrees(repo: string): Promise<{ dirs: string[]; skipped: number }> {
  let list;
  try {
    list = await listWorktrees(new GitRepo('bugs', realpathSyncSafe(repo)));
  } catch {
    return { dirs: [], skipped: 0 }; // not a git repository, or git cannot be run: no worktree is listed
  }
  const here = realpathSyncSafe(repo);
  const dirs: string[] = [];
  let skipped = 0;
  for (const w of list) {
    if (w.bare || realpathSyncSafe(w.path) === here) continue; // the main checkout is a reference checkout, not an extra
    try {
      if ((await lstat(w.path)).isDirectory()) dirs.push(w.path);
      else skipped++;
    } catch {
      skipped++;
    }
  }
  return { dirs, skipped };
}

function realpathSyncSafe(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

/** The reference checkouts of the profile, then every other worktree (the folder `worktrees_folder`, else the ones git lists). Nothing is read from them yet. */
async function discoverCheckouts(config: BugReadConfig): Promise<{ checkouts: Checkout[]; skipped: number }> {
  const out: Checkout[] = [];
  if (!config.repo) return { checkouts: out, skipped: 0 };
  const repo = resolve(config.repo);
  const folder = bugsFolderOf(config).path;
  const seen = new Set<string>();
  for (const r of config.reference_checkouts) {
    const root = resolve(repo, r.path);
    const id = checkoutId(r.name, r.path);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: r.name, dir: join(root, folder), root, reference: true, release: r.release });
  }
  let roots: string[] = [];
  let skipped = 0;
  if (config.worktrees_folder) {
    try {
      roots = (await readdir(join(repo, config.worktrees_folder), { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => join(repo, config.worktrees_folder ?? '', d.name));
    } catch {
      /* no worktrees */
    }
  } else {
    const g = await gitWorktrees(repo);
    roots = g.dirs;
    skipped = g.skipped;
  }
  for (const root of roots.sort((a, b) => basename(a).localeCompare(basename(b)))) {
    const n = basename(root);
    if (seen.has(n)) continue;
    seen.add(n);
    out.push({ id: n, name: n, dir: join(root, folder), root, reference: false, release: '' });
  }
  return { checkouts: out, skipped };
}

/** The checkouts the bug files are read from (see `discoverCheckouts`). */
export const listCheckouts = async (config: BugReadConfig): Promise<Checkout[]> => (await discoverCheckouts(config)).checkouts;

/**
 * The branch each worktree has checked out, by the worktree's folder name under `.claude/worktrees`. Read only: the
 * git metadata is `<repo>/.git/worktrees/<name>/{gitdir,HEAD}`. A detached HEAD gives a short commit id.
 */
export function worktreeBranches(repo: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!repo) return out;
  const admin = join(resolve(repo), '.git', 'worktrees');
  let names: string[] = [];
  try {
    names = readdirSync(admin);
  } catch {
    return out;
  }
  for (const n of names) {
    try {
      const gitdir = readFileSync(join(admin, n, 'gitdir'), 'utf8').trim();
      const folder = basename(dirname(gitdir));
      const head = readFileSync(join(admin, n, 'HEAD'), 'utf8').trim();
      const m = /^ref: refs\/heads\/(.+)$/.exec(head);
      out[folder] = m ? m[1]! : /^[0-9a-f]{7,40}$/.test(head) ? `${head.slice(0, 9)} (detached)` : head;
    } catch {
      /* a worktree whose metadata is gone */
    }
  }
  return out;
}

// ---- the scan ----

/** [mtimeMs, size, inode, ctimeMs, problem or "", the fields of a good file]. */
export type CacheEntry = [number, number, number, number, string, BugFields | null];
/** What an earlier scan learned, by absolute path. Held by the caller between scans. */
export type ScanCache = Map<string, CacheEntry>;

const MAX_BUG_FILE_BYTES = 1024 * 1024;
const MAX_PROBLEM_CHARS = 200;
const cut = (s: string): string => (s.length > MAX_PROBLEM_CHARS ? `${s.slice(0, MAX_PROBLEM_CHARS - 1)}…` : s);
const WORKTREE_ID = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,199}$/;

/**
 * Read one bug file: a regular file only (the open itself refuses a symbolic link), not larger than 1 MB. A bug file may
 * be a link that points at a secret; the file it points at is never opened.
 */
async function readRegular(path: string): Promise<string> {
  const fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new Error('not a regular file');
    if (st.size > MAX_BUG_FILE_BYTES) throw new Error(`larger than 1 MB (${st.size} bytes)`);
    return await fh.readFile('utf8');
  } finally {
    await fh.close();
  }
}

/** What is stored and shown of a bug file: the read gate's text, or the placeholder when it looks like a secret (S5, as for research). */
function bodyOf(raw: string): string {
  const g = gateText(raw);
  return g.finding === null ? g.text : WITHHELD_SENTENCE;
}

async function pool<T>(items: T[], limit: number, fn: (x: T) => Promise<void>): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const x = items[i++] as T;
      await fn(x);
    }
  });
  await Promise.all(workers);
}

export interface ScannedBug {
  id: string;
  title: string;
  severity: string;
  status: string;
  kind: string;
  area: string;
  found: string;
  source: string;
  fixedIn: string;
  text: string;
  path: string;
  seenIn: { worktree: string; severity: string; status: string }[];
}

export interface ScannedWorktree {
  id: string;
  path: string;
  reference: boolean;
  branch: string | null;
  release: string | null;
}

export interface BugScan {
  worktrees: ScannedWorktree[];
  bugs: ScannedBug[];
  /** One line per malformed or unreadable file. */
  problems: string[];
  files: number;
  reparsed: number;
  /** Checkouts whose bug folder exists. 0 = the files cannot be seen at all: the caller must not conclude that every bug is gone. */
  foldersFound: number;
  /** A deciding file could not be read: the caller must not say "complete". */
  readErrors: number;
  ms: number;
}

/** Read every bug file of every checkout (read only). `cache` is updated in place. */
export async function scanBugFiles(config: BugReadConfig, cache: ScanCache): Promise<BugScan> {
  const t0 = performance.now();
  const rules: BugRules = { idPattern: config.id_pattern ?? DEFAULT_BUG_RULES.idPattern };
  const folder = bugsFolderOf(config);
  const earlyProblems: string[] = [];
  if (folder.problem) {
    // the folder setting is not a plain relative folder: nothing is read, and the caller says so (foldersFound 0)
    return { worktrees: [], bugs: [], problems: [folder.problem], files: 0, reparsed: 0, foldersFound: 0, readErrors: 0, ms: 0 };
  }
  const { checkouts, skipped: worktreesSkipped } = await discoverCheckouts(config);
  if (worktreesSkipped > 0) earlyProblems.push(`${worktreesSkipped} worktree${worktreesSkipped === 1 ? '' : 's'} listed by git ${worktreesSkipped === 1 ? 'is' : 'are'} not a folder, not read`);
  interface Found {
    co: Checkout;
    file: string;
    path: string;
  }
  const problemMap = new Map<string, { file: string; error: string; in: string[] }>();
  const found: Found[] = [];
  let foldersFound = 0;
  await pool(checkouts, 16, async (co) => {
    let names: string[];
    try {
      if ((await lstat(co.dir)).isSymbolicLink()) {
        const key = `${folder.path}|is a symbolic link, not read`;
        const p = problemMap.get(key) ?? { file: folder.path, error: 'is a symbolic link, not read', in: [] };
        p.in.push(co.id);
        problemMap.set(key, p);
        return;
      }
      // a symlinked PARENT (`docs` -> another folder) is not caught by lstat of the last part: the real folder must stay under the checkout (S7)
      const [realDir, realRoot] = await Promise.all([realpath(co.dir), realpath(co.root)]);
      if (realDir !== realRoot && !realDir.startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep)) {
        const key = `${folder.path}|resolves outside the checkout, not read`;
        const p = problemMap.get(key) ?? { file: folder.path, error: 'resolves outside the checkout, not read', in: [] };
        p.in.push(co.id);
        problemMap.set(key, p);
        return;
      }
      names = (await readdir(co.dir)).filter((f) => f.startsWith('BUG-') && f.endsWith('.md'));
    } catch {
      return;
    }
    foldersFound++;
    for (const f of names) found.push({ co, file: f, path: join(co.dir, f) });
  });

  interface Copy {
    co: Checkout;
    path: string;
    mtimeMs: number;
    fields: BugFields;
  }
  const copiesById = new Map<string, Copy[]>();
  const seenPaths = new Set<string>();
  let reparsed = 0;
  let unreadable = 0;
  let n = 0;
  await pool(found, 64, async (f) => {
    seenPaths.add(f.path);
    if (++n % 2000 === 0) await new Promise((r) => setImmediate(r)); // let the server answer between big slices
    let st;
    try {
      st = await lstat(f.path);
    } catch {
      return;
    }
    let entry = cache.get(f.path);
    if (!entry || entry[0] !== st.mtimeMs || entry[1] !== st.size || entry[2] !== st.ino || entry[3] !== st.ctimeMs) {
      reparsed++;
      const key: [number, number, number, number] = [st.mtimeMs, st.size, st.ino, st.ctimeMs];
      let transient = false; // E3: a file that could not be opened is not remembered: the next scan tries again, whatever its stat says
      try {
        if (st.isSymbolicLink()) entry = [...key, 'is a symbolic link, not read', null];
        else if (!st.isFile()) entry = [...key, 'is not a regular file, not read', null];
        else if (st.size > MAX_BUG_FILE_BYTES) entry = [...key, `file is larger than 1 MB (${st.size} bytes), not read`, null];
        else {
          const p = parseBugFile(f.file, await readRegular(f.path), rules);
          entry = p.fields ? [...key, cut((p.notes ?? []).join('; ')), p.fields] : [...key, cut(p.problems.join('; ')), null];
        }
      } catch (e) {
        entry = [...key, cut(`cannot read: ${(e as Error).message}`), null];
        transient = true;
      }
      if (!transient) cache.set(f.path, entry);
      else cache.delete(f.path);
    }
    if (entry[4]) {
      if (entry[4].startsWith('cannot read:')) unreadable++; // a file that cannot be opened is not a file that is gone
      const key = `${f.file}|${entry[4]}`;
      const p = problemMap.get(key) ?? { file: f.file, error: entry[4], in: [] };
      p.in.push(f.co.id);
      problemMap.set(key, p);
    }
    if (!entry[5]) return; // a note on a listed file (entry[4] with fields) is a problem line, the bug is still listed
    const list = copiesById.get(entry[5].id) ?? [];
    list.push({ co: f.co, path: f.path, mtimeMs: st.mtimeMs, fields: entry[5] });
    copiesById.set(entry[5].id, list);
  });
  for (const p of cache.keys()) if (!seenPaths.has(p)) cache.delete(p); // a file that is gone is forgotten

  const refOrder = checkouts.filter((c) => c.reference).map((c) => c.id);
  const bugs: ScannedBug[] = [];
  let readErrors = unreadable;
  const ids = [...copiesById.keys()].sort();
  await pool(ids, 32, async (id) => {
    const list = copiesById.get(id)!;
    // deterministic: reference checkouts in the order of the settings, then the newest file, then the folder name
    list.sort((a, b) => {
      const ra = a.co.reference ? refOrder.indexOf(a.co.id) : 999;
      const rb = b.co.reference ? refOrder.indexOf(b.co.id) : 999;
      return ra !== rb ? ra - rb : b.mtimeMs - a.mtimeMs || a.co.id.localeCompare(b.co.id);
    });
    let text: string | null = null;
    let used: Copy | null = null;
    for (const c of list) {
      try {
        text = await readRegular(c.path);
        used = c;
        break;
      } catch {
        readErrors++;
      }
    }
    if (!used || text === null) return;
    const refs = list.filter((c) => c.co.reference);
    const holders = refs.length > 0 ? refs : list;
    const f = used.fields;
    bugs.push({
      id,
      title: f.title,
      severity: f.severity,
      status: f.status,
      kind: f.kind,
      area: f.area,
      found: f.found,
      source: f.source,
      fixedIn: f.fixed_in,
      text: bodyOf(text),
      path: used.path,
      seenIn: holders.map((c) => ({ worktree: c.co.id, severity: c.fields.severity, status: c.fields.status })).sort((a, b) => a.worktree.localeCompare(b.worktree)),
    });
  });
  bugs.sort((a, b) => a.id.localeCompare(b.id));

  const branches = config.repo ? worktreeBranches(config.repo) : {};
  const worktrees: ScannedWorktree[] = [];
  const problems: string[] = [...earlyProblems];
  const present = new Set(found.map((f) => f.co.id));
  for (const c of checkouts) {
    if (!WORKTREE_ID.test(c.id)) {
      problems.push(`worktree folder "${c.id.slice(0, 60)}" is not a plain folder name, not synced`);
      continue;
    }
    if (!c.reference && !present.has(c.id)) continue; // a worktree without bug files adds nothing
    if (worktrees.length >= 1000) {
      problems.push('more than 1000 worktrees: the rest are not synced');
      break;
    }
    worktrees.push({ id: c.id, path: c.root, reference: c.reference, branch: c.reference ? c.name : (branches[c.id] ?? null), release: c.reference && c.release ? c.release : null });
  }
  for (const p of [...problemMap.values()].sort((a, b) => a.file.localeCompare(b.file))) problems.push(`${p.file} (in ${[...new Set(p.in)].sort().join(', ')}): ${p.error}`);
  return { worktrees, bugs, problems, files: found.length, reparsed, foldersFound, readErrors, ms: Math.round(performance.now() - t0) };
}
