// Reading the profiles at start (PROFILE.md 1): one folder per project under `<data home>/projects`, each with `project.json`.
// Any problem stops the start with one line naming the file and the setting: nothing starts half-configured.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join, sep } from 'node:path';
import { loadConfig, type TrackerConfig } from '../config.ts';
import { realish, type Env } from '../env.ts';
import { compileConfig } from './compile.ts';
import { profilesDir } from './paths.ts';
import { parseProfile } from './schema.ts';
import { PROFILE_SOURCE_KEYS, type LoadedProfile, type ProfileLoad } from './types.ts';

const inside = (child: string, dir: string): boolean => child === dir || child.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/** Every `<dir>/<id>/project.json`, checked one by one and then together. No folder at all is an empty installation: no profile, no warning. */
export function loadProfiles(dir: string): ProfileLoad {
  if (!existsSync(dir)) return { profiles: [], warnings: [] };
  const warnings: string[] = [];
  const profiles: LoadedProfile[] = [];
  const entries = readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort();
  for (const folder of entries) {
    const file = join(dir, folder, 'project.json');
    if (!existsSync(file)) {
      warnings.push(`${join(dir, folder)} has no project.json: the folder is ignored`);
      continue;
    }
    const bytes = readFileSync(file);
    let raw: unknown;
    try {
      raw = JSON.parse(bytes.toString('utf8'));
    } catch (e) {
      throw new Error(`${file}: is not JSON (${(e as Error).message})`);
    }
    const profile = parseProfile(raw, file);
    if (profile.id !== folder) throw new Error(`${file}: id: "${profile.id}" must equal the folder name "${folder}"`);
    profiles.push({ id: profile.id, dir: join(dir, folder), file, sha256: createHash('sha256').update(bytes).digest('hex'), profile });
  }
  checkTogether(dir, profiles);
  return { profiles, warnings };
}

/** The rules across files and the ones a file alone cannot show (PROFILE_RULES in schema.ts). */
function checkTogether(dir: string, profiles: readonly LoadedProfile[]): void {
  const owner = new Map<string, string>();
  const realDir = realish(dir);
  for (const p of profiles) {
    p.profile.repos.forEach((r, i) => {
      const at = `${p.file}: repos[${i}]`;
      const had = owner.get(r.name);
      if (had !== undefined) throw new Error(`${at}.name: "${r.name}" is also a repository of ${had === p.id ? 'this profile' : `projects/${had}`}: a repository name is unique across all profiles`);
      owner.set(r.name, p.id);
      if (!isAbsolute(r.path)) throw new Error(`${at}.path: "${r.path}" must be an absolute folder`);
      const real = realish(r.path);
      if (inside(realDir, real)) throw new Error(`${at}.path: the profiles folder ${dir} is inside this repository; the data home must be outside every repository the tracker reads`);
    });
    const names = p.profile.repos.map((r) => r.name);
    for (const key of PROFILE_SOURCE_KEYS) {
      const s = p.profile.sources[key];
      if (!s || s.repo === undefined) continue;
      if (!names.includes(s.repo)) throw new Error(`${p.file}: sources.${key}.repo: "${s.repo}" is not a repos[].name of this profile (allowed: ${names.length ? names.join(', ') : 'none: add the repository to repos first'})`);
    }
  }
  for (const key of PROFILE_SOURCE_KEYS) {
    const having = profiles.filter((p) => p.profile.sources[key] !== undefined).map((p) => p.id);
    if (having.length > 1) throw new Error(`${profiles.find((p) => p.id === having[1])!.file}: sources.${key}: only one \`sources.${key}\` per installation in this version (projects/${having[0]} and projects/${having[1]} both have one)`);
  }
}

/** The installation as the server and `dragsilk` use it: the settings file, the profiles, and the config compiled from both. */
export interface Installation {
  readonly config: TrackerConfig;
  readonly profiles: readonly LoadedProfile[];
  readonly warnings: readonly string[];
  /** The profiles folder that was read. */
  readonly profilesDir: string;
}

export function loadInstallation(env: Pick<Env, 'configPath' | 'homeDir'>): Installation {
  if (!existsSync(env.configPath)) throw new Error(`no installation was found at ${env.homeDir}: there is no settings file ${env.configPath}. Make one with "pnpm bootstrap" in the tracker's folder (with DRAGSILK_HOME set to this data folder), or set DRAGSILK_HOME to a data folder that has one.`);
  const settings = loadConfig(env.configPath);
  const dir = profilesDir(env);
  const { profiles, warnings } = loadProfiles(dir);
  return { config: compileConfig(settings, profiles), profiles, warnings, profilesDir: dir };
}

/** The start line of one profile: `profile <id>: <n> repositories, sources: bugs, features`. */
export function profileLine(p: LoadedProfile): string {
  const keys = PROFILE_SOURCE_KEYS.filter((k) => p.profile.sources[k] !== undefined);
  const n = p.profile.repos.length;
  return `profile ${p.id}: ${n} ${n === 1 ? 'repository' : 'repositories'}, sources: ${keys.length ? keys.join(', ') : 'none'}`;
}
