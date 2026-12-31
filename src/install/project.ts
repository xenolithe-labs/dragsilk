// The pieces `init` and the sample project share: the project nodes in the graph, the repository in the project's profile, and the commit hook kit
// in a repository. Minimal on purpose: the project profile (slice 3 of the open source plan) adds what a project may say about itself.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Driver } from 'neo4j-driver';
import { withWrite } from '../db/access.ts';
import { homeOf, repoRoot } from '../env.ts';
import { DEFAULT_BUGS_PATH, DEFAULT_REPO_MANIFEST, DEFAULT_RESEARCH_FOLDER } from '../profile/defaults.ts';
import { PROFILE_SOURCE_KEYS, type ProfileSourceKey } from '../profile/types.ts';
import { SAMPLE_PROJECT } from './sample.ts';
import { hookText } from '../../scripts/hooks-install.ts';

const CHECKER_PLACEHOLDER = '@DRAGSILK_CHECKER@';

/** A project id: the same shape the settings file and the CLI accept. */
export const PROJECT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/**
 * Make the project and its two shelves (`<id>@backlog`, `<id>@later`) when they are missing, so the first `dragsilk new item` and `dragsilk new work`
 * have somewhere to go. Written straight to the graph like `seedFixedNodes` is (a setup step, before any caller exists); safe to run again.
 */
export async function ensureProject(driver: Driver, id: string, title: string): Promise<void> {
  if (!PROJECT_ID.test(id)) throw new Error(`"${id}" is not a project id: use lower case letters, digits and dashes (at most 40)`);
  await withWrite(driver, async (tx) => {
    const max = Number((await tx.one(`MATCH (p:Project) RETURN max(p.position) AS m`))?.['m'] ?? 0);
    await tx.exec(`MERGE (p:Project {id: $id}) ON CREATE SET p.title = $title, p.status = 'active', p.position = toInteger($pos), p.created = datetime()`, { id, title, pos: max + 1 });
    for (const [version, label, summary] of [['backlog', 'Backlog', 'Work and items that have no release yet'], ['later', 'Later', 'Work and items parked for after the next release']] as const) {
      const rid = `${id}@${version}`;
      const top = Number((await tx.one(`MATCH (r:Release) RETURN max(r.position) AS m`))?.['m'] ?? 0);
      await tx.exec(
        `MERGE (r:Release:Record {id: $rid})
           ON CREATE SET r.uid = 'release:' + $rid, r.version = $version, r.title = $label, r.summary = $summary, r.summarySource = 'rule', r.note = '', r.status = 'planned', r.kind = 'shelf', r.position = toFloat($pos)
         WITH r MATCH (p:Project {id: $id}) MERGE (r)-[:OF_PROJECT]->(p)`,
        { rid, version, label, summary, pos: top + 1, id },
      );
    }
  });
}

/** The kinds of source `project:init` writes, in the order the profile lists them (src/profile/types.ts PROFILE_SOURCE_KEYS). */
export const INIT_SOURCE_KINDS: readonly ProfileSourceKey[] = PROFILE_SOURCE_KEYS;

/** What one project's profile names, as far as `freeSources` needs it. */
export interface SourceHolder {
  id: string;
  sources: Partial<Record<ProfileSourceKey, unknown>>;
}

/**
 * Split the kinds of source into the ones `project` may name and the ones another project's profile already names (a schema rule: only one
 * `sources.<kind>` per installation, across all projects). A kind the project's own profile has is its own. The sample project never holds a kind
 * against a real project: `releaseSampleSources` takes it away from the sample when the real project is given it.
 */
export function freeSources(holders: readonly SourceHolder[], project: string): { free: ProfileSourceKey[]; taken: { kind: ProfileSourceKey; by: string }[] } {
  const free: ProfileSourceKey[] = [];
  const taken: { kind: ProfileSourceKey; by: string }[] = [];
  for (const kind of INIT_SOURCE_KINDS) {
    const other = holders.find((h) => h.id !== project && (h.id !== SAMPLE_PROJECT || project === SAMPLE_PROJECT) && h.sources[kind] !== undefined);
    if (other) taken.push({ kind, by: other.id });
    else free.push(kind);
  }
  return { free, taken };
}

/** The one line when some kinds could not be given to the project: which, who has them, why, and what it means for the files of the repository. */
export function takenSourcesNote(top: string, taken: readonly { kind: ProfileSourceKey; by: string }[]): string {
  const list = taken.map((t) => `${t.kind} (read from project ${t.by})`).join(', ');
  return `note: not given to this project: ${list}. Only one project can name each kind of source in this version, so those files in ${top} are not read.`;
}

/**
 * Take `kinds` out of the sample project's profile (the file stays, with the sources it still has), because a real project is now given them.
 * Returns the kinds it removed; nothing happens when there is no sample profile.
 */
export function releaseSampleSources(profilesFolder: string, kinds: readonly ProfileSourceKey[]): ProfileSourceKey[] {
  const file = join(profilesFolder, SAMPLE_PROJECT, 'project.json');
  if (!existsSync(file)) return [];
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  const sources = (raw['sources'] && typeof raw['sources'] === 'object' ? raw['sources'] : {}) as Record<string, unknown>;
  const gone = kinds.filter((k) => sources[k] !== undefined);
  if (gone.length === 0) return [];
  for (const k of gone) delete sources[k];
  raw['sources'] = sources;
  const tmp = `${file}.part`;
  writeFileSync(tmp, `${JSON.stringify(raw, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  return gone;
}

/** The source entry `project:init` writes for one kind: the standard place (profile/defaults.ts), read from this repository. */
function sourceEntry(kind: ProfileSourceKey, repo: string): Record<string, unknown> {
  switch (kind) {
    case 'bugs':
      return { repo, path: DEFAULT_BUGS_PATH };
    case 'features':
      return { repo, location: 'repo', path: DEFAULT_REPO_MANIFEST };
    case 'research':
      return { repo, path: DEFAULT_RESEARCH_FOLDER };
    case 'runs':
      // the run records are read from the runs inbox (setting `runs_inbox`, default `runs-inbox` in the data home): the profile only says which repository the runs are of
      return { repo };
  }
}

/**
 * Add (or replace by name) one repository in the project's profile, `<profiles folder>/<project>/project.json` (made when missing).
 * With `sources`, the profile also names those kinds of source (bugs, features, research, runs) at their standard places, read from this repository,
 * except the kinds it already names. Writes the file atomically; nothing else in it changes. Returns what it did.
 */
export function addRepoProfile(profilesFolder: string, entry: { name: string; path: string; project: string }, opts: { sources?: readonly ProfileSourceKey[] } = {}): 'added' | 'replaced' | 'unchanged' {
  const file = join(profilesFolder, entry.project, 'project.json');
  const raw = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : { format: 1, id: entry.project };
  const repos = Array.isArray(raw['repos']) ? (raw['repos'] as { name?: string; path?: string }[]) : [];
  const sources = (raw['sources'] && typeof raw['sources'] === 'object' ? raw['sources'] : {}) as Record<string, unknown>;
  const at = repos.findIndex((r) => r.name === entry.name);
  const want = (opts.sources ?? []).filter((k) => sources[k] === undefined);
  if (at >= 0 && repos[at]!.path === entry.path && want.length === 0) return 'unchanged';
  if (at >= 0) repos[at] = { ...repos[at], path: entry.path };
  else repos.push({ name: entry.name, path: entry.path });
  for (const kind of want) sources[kind] = sourceEntry(kind, entry.name);
  // the checkout the bug files are read from
  if (want.includes('bugs')) {
    const r = repos.find((x) => x.name === entry.name) as Record<string, unknown>;
    if (!Array.isArray(r['checkouts']) || r['checkouts'].length === 0) r['checkouts'] = [{ name: 'main', path: '.', release: '' }];
  }
  raw['repos'] = repos;
  raw['sources'] = sources;
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.part`;
  writeFileSync(tmp, `${JSON.stringify(raw, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  return at >= 0 ? 'replaced' : 'added';
}

/**
 * The hook text for a repository that is NOT this checkout: the template with the checker's absolute path (in this checkout) and the data home
 * `home` filled in, as `pnpm hooks:install` does.
 */
export function kitHookText(checkout: string = repoRoot, home: string = homeOf(process.env)): string {
  const template = readFileSync(join(repoRoot, 'scripts', 'git-hooks', 'commit-msg'), 'utf8');
  if (!template.includes(CHECKER_PLACEHOLDER)) throw new Error('scripts/git-hooks/commit-msg changed: kitHookText must be updated with it');
  return hookText(template, join(checkout, 'scripts', 'commit-msg-check.ts'), home);
}

/** Put the commit-msg hook into a repository's hooks folder. Refuses to replace a different hook of the user's unless `force`. */
export function installKit(hooksDir: string, opts: { force?: boolean; checkout?: string; home?: string } = {}): 'installed' | 'unchanged' {
  const target = join(hooksDir, 'commit-msg');
  const text = kitHookText(opts.checkout, opts.home);
  if (existsSync(target)) {
    const have = readFileSync(target, 'utf8');
    if (have === text) {
      chmodSync(target, 0o755);
      return 'unchanged';
    }
    if (!opts.force && !have.includes('Dragsilk')) throw new Error(`${target} already holds a commit-msg hook that is not Dragsilk's. Look at it, then run again with --force to replace it.`);
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
  chmodSync(target, 0o755);
  return 'installed';
}

/** The folder where the sample project lives: inside the data home, never in the code checkout. */
export const SAMPLE_NAME = 'sample';
export const sampleDir = (homeDir: string): string => resolve(homeDir, 'sample-project');
