// `node scripts/profile-split.ts <settings file> [--home <data home>] [--write]`
//
// Splits a settings file of the old shape (repositories, reference checkouts and the other project settings in it) into the installation
// settings and one project profile per project (docs/project-profile.md). Dry run by default: it prints the
// installation settings, each `projects/<id>/project.json`, and one line per value it rewrote. `--write` writes the profiles into
// `<home>/projects/<id>/project.json` and the new settings beside the old file as `<name>.split.json`; it refuses when any of these
// files exists, and it never replaces the settings file itself: the last line says the `mv` to run once the result is read.
//
// Projects come from `repos[].project`, with the defaults `reposOf` used, so a file splits the way the code read it. Values that were code
// defaults are written out: the reference branch, the release branches (the old `integrate/<version>` line for a repository that has such
// branches), the worktrees folder `.claude/worktrees` where it exists, the rule start marker file where it exists, the bug folder
// `docs/bugs` and `require_pictures: true` (the no-picture list was always on).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { MOVED_KEYS, parseLegacySettings, reposOf, sampleRepos, type ConfigRepo, type TrackerConfig } from '../src/config.ts';
import { parseEnv } from '../src/env.ts';
import { gitEnv } from '../src/git/env.ts';
import { NO_PROFILE_REFERENCE } from '../src/profile/lines.ts';
import { parseProfile } from '../src/profile/schema.ts';

/** The old code's fixed lines, written into the profiles where a repository shows it used them. */
const OLD_RELEASE_BRANCHES = ['main', 'integrate/{version}'];
const OLD_WORKTREES_FOLDER = '.claude/worktrees';
const OLD_RULE_MARKER = 'scripts/commit-structure/start.json';
const OLD_BUG_FOLDER = 'docs/bugs';

/** What the split asks of a repository folder. Tests give a fixed answer; the command asks git and the file system. */
export interface RepoProbe {
  /** The repository has a branch `integrate/<something>`. */
  hasIntegrateBranches(path: string): boolean;
  /** `<path>/<rel>` exists. */
  exists(path: string, rel: string): boolean;
}

export const diskProbe: RepoProbe = {
  hasIntegrateBranches(path) {
    try {
      return execFileSync('git', ['-C', path, 'for-each-ref', '--count=1', '--format=%(refname)', 'refs/heads/integrate/'], { env: gitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() !== '';
    } catch {
      return false;
    }
  },
  exists: (path, rel) => existsSync(join(path, rel)),
};

export const noProbe: RepoProbe = { hasIntegrateBranches: () => false, exists: () => false };

export interface SplitResult {
  /** The installation settings: the old file without the moved keys. */
  settings: Record<string, unknown>;
  /** One profile per project, in the order of the repositories. */
  profiles: { id: string; json: Record<string, unknown> }[];
  /** One line per value the split rewrote or could not place. */
  notes: string[];
}

/**
 * The split of one settings value. `raw` is the file's object (its other keys are kept as they are), `config` the same value parsed (an
 * in-memory config may carry the profile fields `reference_branch`, `release_branches` and `worktrees_folder` on a repository: they win).
 */
export function splitConfig(raw: Record<string, unknown>, config: TrackerConfig, settingsDir: string, probe: RepoProbe = noProbe): SplitResult {
  const notes: string[] = [];
  const abs = (p: string, what: string): string => {
    if (isAbsolute(p)) return p;
    const r = resolve(settingsDir, p);
    notes.push(`${what}: the relative path "${p}" was resolved against ${settingsDir}: ${r}`);
    return r;
  };
  // values the file leaves out are taken from today's defaults, which may differ from the code the file was written for: each one is said
  if (config.repos === undefined && config.repo) notes.push('repos: not in the file: the one repository is the bug folder `repo` (an older code also read its own checkout; add it to a profile by hand if you want it)');
  for (const r of config.repos ?? []) if (r.project === undefined) notes.push(`repos ${r.name}: no project in the file: it goes to project ${config.default_project ?? r.name} (${config.default_project ? 'default_project' : 'its own name'})`);
  if (config.code_reference === undefined) notes.push(`code_reference: not in the file: every repository gets reference_branch "${NO_PROFILE_REFERENCE}" (the branch checked out); set it in the profile if the old default was another branch`);
  if (config.repo && config.not_on_screen_areas === undefined) notes.push('not_on_screen_areas: not in the file: sources.bugs.areas_without_picture is [] with require_pictures true, so every open blocker or major product bug without a picture is listed');
  const given = new Map<string, ConfigRepo>((config.repos ?? []).map((r) => [r.name, r]));
  // the sample project is no setting (it lives in the data home and is read while its folder exists): it is never written into a profile
  const sample = new Set(sampleRepos().map((r) => r.path));
  const repos = reposOf(config).filter((r) => r.path !== '' && !sample.has(r.path));
  const byName = (n: string | undefined): (typeof repos)[number] | undefined => (n === undefined ? undefined : repos.find((r) => r.name === n));

  // the bug repository: the one whose folder is `repo`, else the one `bugs_repo` names
  let bugRepo = config.repo ? repos.find((r) => resolve(settingsDir, r.path) === resolve(settingsDir, config.repo!)) : undefined;
  if (!bugRepo && config.bugs_repo !== undefined) bugRepo = byName(config.bugs_repo);
  if (config.repo && !bugRepo) {
    // the bug files were read from a folder that `repos` did not list: a profile's bug source names one of its repositories, so it becomes one
    const fallback = reposOf({ ...config, repos: undefined })[0]!;
    let name = fallback.name;
    for (let i = 2; repos.some((r) => r.name === name); i++) name = `${fallback.name.slice(0, 36)}-${i}`;
    bugRepo = { ...fallback, name };
    repos.push(bugRepo);
    notes.push(`repo: "${config.repo}" was not one of the repositories (repos): it is written as repository ${name} of project ${bugRepo.project}, the repository of sources.bugs (its commits are now read too)`);
  }
  const featureRepo = config.registry_repo !== undefined ? byName(config.registry_repo) : repos[0];
  const runsRepo = config.runs_repo !== undefined ? byName(config.runs_repo) : repos[0];
  if (config.registry_repo !== undefined && !featureRepo) notes.push(`registry_repo: "${config.registry_repo}" is not one of the repositories: no sources.features was written`);
  if (config.runs_repo !== undefined && !runsRepo) notes.push(`runs_repo: "${config.runs_repo}" is not one of the repositories: no sources.runs was written`);

  const profiles = new Map<string, { repos: Record<string, unknown>[]; sources: Record<string, unknown>; marker: boolean }>();
  for (const r of repos) {
    const id = r.project ?? r.name;
    const p = profiles.get(id) ?? { repos: [], sources: {}, marker: false };
    profiles.set(id, p);
    const path = abs(r.path, `repository ${r.name}`);
    const g = given.get(r.name);
    const worktrees = g?.worktrees_folder ?? (r === bugRepo ? config.worktrees_folder : undefined) ?? (probe.exists(path, OLD_WORKTREES_FOLDER) ? OLD_WORKTREES_FOLDER : undefined);
    p.repos.push({
      name: r.name,
      path,
      reference_branch: g?.reference_branch ?? config.code_reference ?? NO_PROFILE_REFERENCE,
      release_branches: g?.release_branches ? [...g.release_branches] : probe.hasIntegrateBranches(path) ? OLD_RELEASE_BRANCHES : ['main'],
      ...(r.tagPattern !== undefined ? { tag_pattern: r.tagPattern } : {}),
      ...(r === bugRepo ? { checkouts: config.reference_checkouts.map((c) => ({ name: c.name, path: c.path, release: c.release })) } : {}),
      ...(worktrees !== undefined ? { worktrees_folder: worktrees } : {}),
    });
    if (probe.exists(path, OLD_RULE_MARKER)) p.marker = true;
    if (r === bugRepo) p.sources['bugs'] = { repo: r.name, path: OLD_BUG_FOLDER, areas_without_picture: [...(config.not_on_screen_areas ?? [])], require_pictures: true };
    if (r === featureRepo) {
      p.sources['features'] = {
        repo: r.name,
        ...(config.generated_documents !== undefined ? { generated_documents: [...config.generated_documents] } : {}),
        ...(config.shared_file_features !== undefined ? { shared_file_features: config.shared_file_features } : {}),
      };
      if (r.researchFolder) p.sources['research'] = { repo: r.name, path: r.researchFolder };
    }
    if (r === runsRepo) p.sources['runs'] = { repo: r.name };
  }
  if (config.reference_checkouts.length > 0 && !bugRepo) notes.push('reference_checkouts: no bug repository, so the checkouts were not written');

  const out: SplitResult['profiles'] = [];
  for (const [id, p] of profiles) {
    const json: Record<string, unknown> = { format: 1, id, repos: p.repos, ...(p.marker ? { commit: { rule_start: { marker_file: OLD_RULE_MARKER } } } : {}), sources: p.sources };
    parseProfile(json, `projects/${id}/project.json`); // what is written must load
    out.push({ id, json });
  }
  const settings = Object.fromEntries(Object.entries(raw).filter(([k]) => !(MOVED_KEYS as readonly string[]).includes(k)));
  return { settings, profiles: out, notes };
}

/** The split of a settings file on disk. */
export function splitFile(file: string, probe: RepoProbe = diskProbe): SplitResult {
  const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${file} does not hold a JSON object`);
  return splitConfig(raw as Record<string, unknown>, parseLegacySettings(raw, file), dirname(resolve(file)), probe);
}

/** Where `--write` puts each file. */
export function targetsOf(file: string, home: string, r: SplitResult): { settings: string; profiles: { id: string; path: string }[] } {
  return { settings: join(dirname(resolve(file)), `${basename(file, '.json')}.split.json`), profiles: r.profiles.map((p) => ({ id: p.id, path: join(home, 'projects', p.id, 'project.json') })) };
}

/** Write the result. Refuses, before writing anything, when one of the files exists. */
export function writeSplit(file: string, home: string, r: SplitResult): string[] {
  const t = targetsOf(file, home, r);
  const all = [t.settings, ...t.profiles.map((p) => p.path)];
  const there = all.filter((p) => existsSync(p));
  if (there.length > 0) throw new Error(`refused: ${there.join(', ')} already ${there.length === 1 ? 'exists' : 'exist'}; nothing was written`);
  for (const p of t.profiles) {
    mkdirSync(dirname(p.path), { recursive: true });
    writeFileSync(p.path, `${JSON.stringify(r.profiles.find((x) => x.id === p.id)!.json, null, 2)}\n`, { flag: 'wx' });
  }
  writeFileSync(t.settings, `${JSON.stringify(r.settings, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  return all;
}

/** The dry-run text: what each file would hold, then the notes. */
export function splitText(file: string, home: string, r: SplitResult): string {
  const t = targetsOf(file, home, r);
  const parts = [`# installation settings (${t.settings}; replaces ${resolve(file)} after you read it)`, JSON.stringify(r.settings, null, 2), ''];
  for (const p of r.profiles) parts.push(`# ${t.profiles.find((x) => x.id === p.id)!.path}`, JSON.stringify(p.json, null, 2), '');
  parts.push(`# notes (${r.notes.length})`, ...(r.notes.length ? r.notes.map((n) => `- ${n}`) : ['- none']));
  return `${parts.join('\n')}\n`;
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { home: { type: 'string' }, write: { type: 'boolean', default: false } } });
    const file = positionals[0];
    if (!file || positionals.length > 1) throw new Error('usage: node scripts/profile-split.ts <settings file> [--home <data home>] [--write]');
    const home = resolve(values.home ?? parseEnv(process.env).homeDir);
    const r = splitFile(file);
    process.stdout.write(splitText(file, home, r));
    if (values.write) {
      const written = writeSplit(file, home, r);
      process.stdout.write(`\nwritten:\n${written.map((p) => `  ${p}`).join('\n')}\nthen, once you have read them: mv ${targetsOf(file, home, r).settings} ${resolve(file)}  (and restart the server)\n`);
    } else process.stdout.write('\ndry run: nothing was written (add --write)\n');
  } catch (e) {
    process.stderr.write(`profile-split: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  }
}
