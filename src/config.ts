// dragsilk.config.json: the installation settings (port, network, limits, backup, run inbox, machines, vault roots, default project).
// The project facts (repositories, branch lines, sources) live in the project profiles (src/profile/, PROFILE.md); `loadInstallation`
// compiles both into the in-memory TrackerConfig, which keeps the old project fields so their readers move one brief at a time.
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { z } from 'zod';
import { homeOf } from './env.ts';
import { closestWords, editDistance } from './cli/help.ts';
import { parseCidr } from './server/network.ts';
import { DEFAULT_TAG_PATTERN, tagPatternProblem } from './git/release-tags.ts';
import { researchFolderSetting } from './lib/read-gate.ts';

/** The folder of a repository that holds research topics (`<folder>/<topic>/README.md`) when its `research_folder` setting is absent. */
export { DEFAULT_RESEARCH_FOLDER } from './profile/defaults.ts';
import { DEFAULT_RESEARCH_FOLDER } from './profile/defaults.ts';

export const PORT_MIN = 4600;
export const PORT_MAX = 4610;
const PORT_MESSAGE = `must be a whole number from ${PORT_MIN} to ${PORT_MAX} (the command line looks for the tracker on those ports)`;

const tagPatternSchema = z.string().min(3).max(60).refine((v) => tagPatternProblem(v) === null, { message: 'must hold {version} exactly once and only letters, digits, . _ - / around it' });

/** `research_folder`: a plain relative folder of the repository (`docs/research`), or empty: then the repository has no readable research. */
const researchFolderSchema = z.string().max(200).refine((v) => researchFolderSetting(v) !== null, { message: 'must be a plain relative folder (letters, digits, . _ - and /, no .. or empty parts), or empty for no research' }).transform((v) => researchFolderSetting(v)!);

const LegacyConfigSchema = z.object({
  /** The main repository (the checkout the bug files are read from). Optional, and empty = none: the settings may name only `repos`, or none. */
  repo: z.string().optional(),
  reference_checkouts: z.array(z.object({ name: z.string().min(1), path: z.string(), release: z.string() })).default([]),
  /** The number the first decision (W-number) gets when the database is first set up (`pnpm db:up`); default 1. Read nowhere else. */
  next_w: z.number().int().positive().default(1),
  /** The port of the tracker's server: a whole number from 4600 to 4610 (the command line looks on those ports); default 4600. */
  port: z.number().int(PORT_MESSAGE).min(PORT_MIN, PORT_MESSAGE).max(PORT_MAX, PORT_MESSAGE).default(PORT_MIN),
  /** The folder `dragsilk backup` writes to. Absent: no backup is made (the page and `dragsilk backup` say so). */
  backup_dir: z.string().min(1).optional(),
  /** Seconds between two reads of the bug files (default 30, as the old rescan). */
  sync_interval_seconds: z.number().int().min(5).max(86400).optional(),
  /** Seconds after the last change before the graph is exported and committed (default 30). */
  export_delay_seconds: z.number().int().min(1).max(3600).optional(),
  /** R3-1: the server's start waits this many seconds for the database to answer, then refuses to start (default 30; `pnpm start` runs db:up first, which waits up to 180). */
  db_start_wait_seconds: z.number().int().min(1).max(600).optional(),
  /** R3-1: every this many seconds the server proves the database's data-home mark, so a database that came back as another data home's stops it even with no request (default 5). */
  db_watch_seconds: z.number().int().min(1).max(300).optional(),
  /** R3-5: the export refuses when the number of records falls by more than this percent since the last export, unless confirmed (`dragsilk export --allow-shrink`; default 50, 100 = off). */
  export_shrink_max_percent: z.number().int().min(0).max(100).optional(),
  /** Phones and other devices on the home network may open the tracker (default FALSE since the first public version; the owner's settings say true). DRAGSILK_NETWORK=0|1 overrides it. */
  network_access: z.boolean().optional(),
  /** The networks the tracker opens to, as IPv4 CIDR ("192.168.68.0/24"). Empty at the first start with network access on: the networks this computer is on then become home. */
  /** Round 4: the branch the code check compares a bug's files with (moved by the release pass). Absent: `HEAD`, the branch checked out in the repository. */
  code_reference: z.string().min(1).max(255).optional(),
  /** Round 4: the repositories the code sync reads, by name. Absent: the one repository `repo` (named after its folder), or none. */
  repos: z.array(z.object({ name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/), path: z.string().min(1), project: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/).optional(), tag_pattern: tagPatternSchema.optional(), research_folder: researchFolderSchema.optional() })).max(10).optional(),
  /** Work state from facts: how a release tag is named, `{version}` once (default `v{version}`: tag v0.7.1 is release version 0.7.1). A repository's own `tag_pattern` wins; this is the default of the repositories the settings do not list. */
  release_tag_pattern: tagPatternSchema.optional(),
  /** Work state from facts: the sync sets work to released when a release tag of its own release holds every commit of it (default true). `dragsilk doctor` lists what it would do. */
  auto_release: z.boolean().optional(),
  /** Work state from facts: an open work item with no write by an agent and no commit for longer than this many hours is shown as "idle, nobody on it" and `dragsilk doctor` lists it as something to act on (default 3). */
  work_idle_hours: z.number().int().min(1).max(8760).optional(),
  /** Exclusive claims (I-121): the length in minutes of a lease a claim takes when it asks for none (default 60). */
  lease_minutes: z.number().int().min(1).max(10080).optional(),
  /** Comment turns: `dragsilk doctor` lists (for information) an owner comment that no agent has answered for longer than this many hours (default 24). */
  owner_comment_reply_hours: z.number().int().min(1).max(8760).optional(),
  /** Round 5: the project `dragsilk` uses when nothing else names one (--project, the record, the folder). */
  default_project: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/).optional(),
  /** Round 5: at most this many work items made from a commit are open at once, and at most this many are made in one sync (default 20). The rest are listed by `dragsilk doctor`. */
  stub_cap: z.number().int().min(1).max(1000).optional(),
  /** Round 4: a commit that changes more files than this gets no file links (flagged, doctor line). */
  bulk_commit_files: z.number().int().min(10).max(100000).optional(),
  /** Round 4 (slice 2): a file matched by the patterns of more features than this is "shared". */
  shared_file_features: z.number().int().min(1).max(1000).optional(),
  /** The repository (a name in `repos`) the bug files are read from. Absent: the first repository. */
  bugs_repo: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/).optional(),
  /** The repository (a name in `repos`) the feature registry is read from. Absent: the first repository. */
  registry_repo: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/).optional(),
  /** The repository (a name in `repos`) the run records are of. Absent: the first repository. */
  runs_repo: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/).optional(),
  /** Round 4: areas of a bug that are not on screen (no picture asked for). Absent: none, every product bug asks for a picture. */
  not_on_screen_areas: z.array(z.string().min(1).max(60)).max(100).optional(),
  /** Round 4 (slice 2): named roots for vault paths, by name (never an absolute path in a record). */
  vault_roots: z.record(z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/), z.string().min(1)).optional(),
  /** Round 4 (slice 2): repo-relative paths of generated documents that are not linked as documents. */
  generated_documents: z.array(z.string().min(1).max(300)).max(500).optional(),
  /** Test knowledge, S1: the folder the run records are read from (`<runs_inbox>/<machine>/<run folder>/`). Default `runs-inbox` inside the data home. */
  runs_inbox: z.string().min(1).optional(),
  /** Test knowledge, S1: the machines that run tests. Without the key: one machine, `local` (this computer). */
  machines: z.array(z.object({ name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,19}$/), os: z.enum(['macos', 'linux']) })).max(10).optional(),
  /** Test knowledge: size limits of the run import (the owner's rule: limits are settings). One report file, MB (default 120). */
  runs_max_file_mb: z.number().int().min(1).max(4096).optional(),
  /** Test knowledge: all files read of one run folder, MB (default 400). */
  runs_max_folder_mb: z.number().int().min(1).max(16384).optional(),
  /** Test knowledge: the most raw report bytes archived whole for one run, MB (default 128). A run above it is archived reduced-only and the doctor says so. Max 2000. */
  runs_raw_max_mb: z.number().int().min(1).max(2000).optional(),
  /** Test knowledge: copy the raw report files to the backup drive too (default true, D741: the drive is local, D689 has no gate while everything is local; the files are UNREDACTED, so the backup drive holds unredacted test reports; false leaves them out). */
  runs_backup_raw: z.boolean().optional(),
  /** Test knowledge: the timer's import stops starting new folders after this many seconds (default 20); what is left waits for the next pass. */
  runs_tick_budget_seconds: z.number().int().min(1).max(3600).optional(),
  /** Test knowledge: ... or after reading this many MB (default 1024). */
  runs_tick_max_mb: z.number().int().min(1).max(65536).optional(),
  /** `dragsilk research check`: one call hands at most this many files to the read gate (default 500); the rest is listed as "not checked". Limits are settings. */
  research_check_max_files: z.number().int().min(1).max(5000).optional(),
  /** `dragsilk research check`: ... and reads at most this many MB of file text in one call (default 32). */
  research_check_max_mb: z.number().int().min(1).max(1024).optional(),
  /** `dragsilk prime` (I-115): the default budget of the context read, in characters, footer included (default 1500). */
  prime_budget_chars: z.number().int().min(200).max(100000).optional(),
  /** `dragsilk prime`: the largest budget a caller may ask for; a larger one is clamped to it (default 12000). */
  prime_budget_max_chars: z.number().int().min(200).max(100000).optional(),
  /** `dragsilk prime`: the longest one line of the context read may be, in characters (default 240). */
  prime_line_chars: z.number().int().min(40).max(2000).optional(),
  /** `dragsilk mcp` (I-116): the switch of the MCP server; false makes `dragsilk mcp` refuse to start (default true). docs/mcp.md */
  mcp_enabled: z.boolean().optional(),
  /** `dragsilk mcp`: the most characters one tool answer may hold; a longer one is cut and says so (default 8000, about 2,000 tokens). Limits are settings. */
  mcp_output_max_chars: z.number().int().min(500).max(200000).optional(),
  /** `dragsilk mcp` (I-151): the rows of a list read (listWork, listBugs, ...) when it names no `limit` (default 30). */
  mcp_list_default: z.number().int().min(1).max(1000).optional(),
  /** `dragsilk mcp`: the most rows of one list read, whatever `limit` asks for (default 100). Limits are settings. */
  mcp_list_max: z.number().int().min(1).max(1000).optional(),
  /** `dragsilk mcp` (I-155): the most rows of one `feed` page, the owner's changes you have not acknowledged (default 20). */
  mcp_feed_max: z.number().int().min(1).max(200).optional(),
  /** `dragsilk mcp`: offer the `execute` tool, which runs one agent program in the sandbox (I-135) against the typed client (default false: off until the owner turns it on, CODE-EXECUTION.md 3c). */
  mcp_execute_enabled: z.boolean().optional(),
  /** The sandbox (src/sandbox/limits.ts, limits are settings): the wall time of one program, ms (default 5000). */
  sandbox_time_ms: z.number().int().min(50).max(600000).optional(),
  /** The sandbox: the memory the interpreter may allocate for one program, MB (default 32). */
  sandbox_memory_mb: z.number().int().min(1).max(1024).optional(),
  /** The sandbox: the program's printed lines plus its returned value, KB (default 64). */
  sandbox_output_kb: z.number().int().min(1).max(16384).optional(),
  /** The sandbox: the tracker calls one program may make (default 100). */
  sandbox_max_calls: z.number().int().min(0).max(100000).optional(),
  sandbox_max_writes: z.number().int().min(0).max(100000).optional(),
  home_networks: z.array(z.string().refine((v) => parseCidr(v) !== null, { message: 'must be a private IPv4 network such as 192.168.68.0/24' })).optional(),
});

/** The settings that moved to the project profile (PROFILE.md 2): a settings file holding one is refused with the way out. */
export const MOVED_KEYS = ['repo', 'reference_checkouts', 'repos', 'code_reference', 'release_tag_pattern', 'not_on_screen_areas', 'generated_documents', 'shared_file_features', 'bugs_repo', 'registry_repo', 'runs_repo'] as const;
type MovedKey = (typeof MOVED_KEYS)[number];

const SettingsSchema = LegacyConfigSchema.omit(Object.fromEntries(MOVED_KEYS.map((k) => [k, true])) as { [K in MovedKey]: true }).extend({
  /** Doctor lists (by key) that are neither shown nor counted. An unknown key is an error at doctor time that lists the known ones. */
  doctor_off: z.array(z.string().min(1).max(60)).max(100).optional(),
  /** Process rules of the doctor (src/graph/doctor.ts PROCESS_LISTS) that count toward the exit code. By default they are for information only: they encode how a team moves work, not a fault in the records. */
  doctor_strict: z.array(z.string().min(1).max(60)).max(100).optional(),
});
/** What the settings file holds after the split: installation facts only. */
export type InstallationSettings = z.infer<typeof SettingsSchema>;

/** A repository as the in-memory config holds it (compiled from a profile, or written by a test). */
export interface ConfigRepo {
  name: string;
  path: string;
  project?: string | undefined;
  tag_pattern?: string | undefined;
  research_folder?: string | undefined;
  /** From the profile: the branch the code is compared with and the registry read at. */
  reference_branch?: string | undefined;
  /** From the profile: the branch patterns a merge into makes work released (`{version}` once). Absent: `main` only. */
  release_branches?: readonly string[] | undefined;
  /** From the profile: the folder of worktrees, relative to `path`. Absent: none listed. */
  worktrees_folder?: string | undefined;
}

/**
 * The project fields of the in-memory config. They are no longer settings: `compileConfig` (src/profile/compile.ts) fills them from the
 * profiles, and tests build them by hand. Readers move to `app.profiles` one brief at a time.
 */
export interface LegacyProjectFields {
  /** The bug repository's main checkout (from `sources.bugs.repo`). */
  repo?: string | undefined;
  /** That repository's `checkouts[]`. */
  reference_checkouts: { name: string; path: string; release: string }[];
  /** That repository's `worktrees_folder`: its sub-folders are listed as worktrees. Absent: none. */
  worktrees_folder?: string | undefined;
  /** That repository's `reference_branch`. */
  code_reference?: string | undefined;
  repos?: ConfigRepo[] | undefined;
  release_tag_pattern?: string | undefined;
  /** `sources.bugs.areas_without_picture`. */
  not_on_screen_areas?: string[] | undefined;
  /** A config built in memory (tests) with no profile: the bug folder (default `.dragsilk/bugs`) and whether the no-picture list runs (default true). With profiles, `sources.bugs` is read. */
  bugs_path?: string | undefined;
  bugs_require_pictures?: boolean | undefined;
  /** `sources.features.generated_documents`, `.shared_file_features`. */
  generated_documents?: string[] | undefined;
  shared_file_features?: number | undefined;
  /** The repositories of `sources.bugs`, `sources.features` and `sources.runs`. Absent in a config built in memory: the first repository. */
  bugs_repo?: string | undefined;
  registry_repo?: string | undefined;
  runs_repo?: string | undefined;
}

export type TrackerConfig = InstallationSettings & LegacyProjectFields;

/** `dragsilk research check`: files handed to the read gate in one call, and MB of file text read in one call. */
export const DEFAULT_RESEARCH_CHECK_MAX_FILES = 500;
export const DEFAULT_RESEARCH_CHECK_MAX_MB = 32;
export const DEFAULT_BULK_COMMIT_FILES = 300;
/** Work state from facts: hours with no write by an agent and no commit before an open work item is "idle". */
export const DEFAULT_WORK_IDLE_HOURS = 3;
/** Comment turns: hours an owner comment may wait for an agent's reply before the doctor lists it. */
export const DEFAULT_OWNER_COMMENT_REPLY_HOURS = 24;
export const DEFAULT_SHARED_FILE_FEATURES = 8;
/** Test knowledge, S1: where run records are read from when `runs_inbox` is not set: `runs-inbox` inside the data home (the server's, else the environment's), never a folder of the user's home (F-6). */
export const defaultRunsInbox = (homeDir: string = homeOf(process.env)): string => join(homeDir, 'runs-inbox');

/** A repository the code sync reads: a name (`my-app`) and the folder of a checkout. */
export interface RepoSetting {
  name: string;
  path: string;
  /** The project the repository belongs to (round 5). Absent: `default_project`, else the repository's name. */
  project?: string | undefined;
  /** How a release tag of this repository is named (`v{version}`). */
  tagPattern?: string | undefined;
  /** The folder of this repository that holds research topics, from the setting `research_folder` (default `docs/research`); empty = no readable research. Read once at start. */
  researchFolder?: string | undefined;
  /** Its `reference_branch` (src/profile/lines.ts `referenceBranchOf`). */
  referenceBranch?: string | undefined;
  /** Its `release_branches` (src/profile/lines.ts `releaseRefOf`). */
  releaseBranches?: readonly string[] | undefined;
  /** Its `worktrees_folder` (src/profile/lines.ts `worktreesFolderOf`). */
  worktreesFolder?: string | undefined;
}

/**
 * The sample project (`pnpm sample:load`) lives in the data home, not in the settings: it is read while its folder exists, so loading and
 * removing it needs no restart. Looked at each time the repositories are asked for.
 */
export function sampleRepos(env: NodeJS.ProcessEnv = process.env): RepoSetting[] {
  const path = join(homeOf(env), 'sample-project');
  return existsSync(join(path, '.git')) ? [{ name: 'sample', path, project: 'sample', tagPattern: DEFAULT_TAG_PATTERN, researchFolder: DEFAULT_RESEARCH_FOLDER }] : [];
}

/** The repositories to read: `repos` when the settings name them, else the one repository `repo` (named after its folder), else none; plus the sample project when it is loaded. The name is the key of every Commit and File. */
export function reposOf(config: TrackerConfig): RepoSetting[] {
  const configured = configuredRepos(config);
  // the sample's profile (made by `pnpm sample:load`) names the repository as `sample`: then the profile's entry is the one that counts, not a second one of the same folder
  return [...configured, ...sampleRepos().filter((s) => !configured.some((r) => r.name === s.name))];
}

function configuredRepos(config: TrackerConfig): RepoSetting[] {
  const tagPattern = config.release_tag_pattern ?? DEFAULT_TAG_PATTERN;
  const projectOf = (name: string): string => config.default_project ?? name;
  if (config.repos)
    return config.repos.map(({ tag_pattern, research_folder, reference_branch, release_branches, worktrees_folder, ...r }) => ({
      ...r,
      project: r.project ?? projectOf(r.name),
      tagPattern: tag_pattern ?? tagPattern,
      researchFolder: research_folder ?? DEFAULT_RESEARCH_FOLDER,
      ...(reference_branch !== undefined ? { referenceBranch: reference_branch } : {}),
      ...(release_branches !== undefined ? { releaseBranches: release_branches } : {}),
      ...(worktrees_folder !== undefined ? { worktreesFolder: worktrees_folder } : {}),
    }));
  if (!config.repo) return [];
  const name = basename(resolve(config.repo)).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+/, '').slice(0, 40) || 'repo';
  return [{ name, path: config.repo, project: projectOf(name), tagPattern, researchFolder: DEFAULT_RESEARCH_FOLDER }];
}

/** The repository a named importer reads: the setting's name when given, else the first repository; undefined when there is none (or the name is not listed). */
export function repoNamed(config: TrackerConfig, setting: string | undefined): RepoSetting | undefined {
  const all = reposOf(config);
  return setting === undefined ? all[0] : all.find((r) => r.name === setting);
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`cannot read the settings file ${path}: ${(e as Error).message}`);
  }
}

/** The settings keys of `raw` that moved to the profile. */
export const movedKeysIn = (raw: unknown): MovedKey[] => (raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? MOVED_KEYS.filter((k) => k in raw) : []);

/** The one line for a settings file that still holds project settings (PROFILE.md 2). */
export const movedKeyMessage = (key: string): string => `"${key}" moved to projects/<id>/project.json: run node scripts/profile-split.ts (prints the profiles; --write writes them)`;

/** The settings the file may hold (the keys of the schema). */
export const SETTING_KEYS: readonly string[] = Object.keys(SettingsSchema.shape);

/**
 * A key the settings do not know is refused, not ignored (a typo would change nothing and say nothing): the line names the key and the closest known one.
 * A key that starts with `x-` is yours and is never refused (the same convention as the project files). Null when every key is known.
 */
export function unknownSettingsProblem(raw: unknown, path: string): string | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const unknown = Object.keys(raw).filter((k) => !SETTING_KEYS.includes(k) && !k.startsWith('x-'));
  if (unknown.length === 0) return null;
  const key = unknown[0]!;
  const near = closestWords(key, SETTING_KEYS, 1)[0];
  const close = near !== undefined && editDistance(key, near) <= Math.max(2, Math.floor(key.length / 2));
  const also = unknown.length > 1 ? ` Also unknown: ${unknown.slice(1, 4).map((k) => `"${k.slice(0, 60)}"`).join(', ')}${unknown.length > 4 ? ', ...' : ''}.` : '';
  return `the settings file ${path} is not valid: unknown setting "${key.slice(0, 60)}"${close ? `, did you mean "${near}"?` : ' (the settings are listed in docs/settings.md).'}${also} To keep your own data in the file, start the key with "x-".`;
}

/**
 * The installation settings file. It holds no project field: one that still does is refused with the way out. The result is the
 * in-memory config with the project fields empty; `loadInstallation` (src/profile/load.ts) fills them from the profiles.
 */
export function loadConfig(path: string): TrackerConfig {
  const raw = readJson(path);
  const moved = movedKeysIn(raw);
  if (moved.length > 0) throw new Error(`the settings file ${path}: ${movedKeyMessage(moved[0]!)}${moved.length > 1 ? ` (it also holds ${moved.slice(1).map((k) => `"${k}"`).join(', ')})` : ''}`);
  const unknown = unknownSettingsProblem(raw, path);
  if (unknown !== null) throw new Error(unknown);
  const r = SettingsSchema.safeParse(raw);
  if (!r.success) throw new Error(`the settings file ${path} is not valid: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  return Object.freeze({ ...r.data, reference_checkouts: [] });
}

/** A settings file of the old shape (project fields included), for `scripts/profile-split.ts` only. */
export function parseLegacySettings(raw: unknown, path: string): TrackerConfig {
  const r = LegacyConfigSchema.safeParse(raw);
  if (!r.success) throw new Error(`the settings file ${path} is not valid: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  return r.data;
}
