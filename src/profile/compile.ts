// Compile-down (PROFILE.md 2): the profiles become the project fields of today's in-memory TrackerConfig, so the readers of
// `app.config.repos`, `reposOf` and `repoSettings` keep working. Later briefs move readers to `app.profiles` where they need it.
import { repoNamed, type ConfigRepo, type InstallationSettings, type RepoSetting, type TrackerConfig } from '../config.ts';
import type { App } from '../graph/core.ts';
import type { LoadedProfile, ProfileSourceKey } from './types.ts';

/** The source of `key` across the profiles (at most one: the loader checks it), with its profile. */
export function sourceOf<K extends ProfileSourceKey>(profiles: readonly LoadedProfile[], key: K): { profile: LoadedProfile; source: NonNullable<LoadedProfile['profile']['sources'][K]> } | null {
  for (const p of profiles) {
    const s = p.profile.sources[key];
    if (s !== undefined) return { profile: p, source: s as NonNullable<LoadedProfile['profile']['sources'][K]> };
  }
  return null;
}

/** The settings plus the project fields from the profiles. With no profile the installation has no repository at all. */
export function compileConfig(settings: TrackerConfig | InstallationSettings, profiles: readonly LoadedProfile[]): TrackerConfig {
  const research = sourceOf(profiles, 'research');
  const repos: ConfigRepo[] = profiles.flatMap((p) =>
    p.profile.repos.map((r) => ({
      name: r.name,
      path: r.path,
      project: p.id,
      tag_pattern: r.tag_pattern,
      reference_branch: r.reference_branch,
      release_branches: [...r.release_branches],
      ...(r.worktrees_folder !== undefined ? { worktrees_folder: r.worktrees_folder } : {}),
      // the research folder of the one research source; other repositories keep the folder they had before profiles (3f narrows this)
      ...(research && research.source.repo === r.name ? { research_folder: research.source.path } : {}),
    })),
  );
  const repoOf = (name: string | undefined): ConfigRepo | undefined => repos.find((r) => r.name === name);
  const bugs = sourceOf(profiles, 'bugs');
  const bugRepo = repoOf(bugs?.source.repo);
  const bugProfileRepo = bugs?.profile.profile.repos.find((r) => r.name === bugs.source.repo);
  const features = sourceOf(profiles, 'features');
  const runs = sourceOf(profiles, 'runs');
  const {
    repo: _repo,
    reference_checkouts: _rc,
    worktrees_folder: _wf,
    code_reference: _cr,
    repos: _repos,
    release_tag_pattern: _rtp,
    not_on_screen_areas: _nos,
    generated_documents: _gd,
    shared_file_features: _sff,
    bugs_repo: _br,
    registry_repo: _rr,
    runs_repo: _rur,
    ...installation
  } = settings as TrackerConfig;
  const out: TrackerConfig = {
    ...installation,
    repos,
    reference_checkouts: bugProfileRepo ? bugProfileRepo.checkouts.map((c) => ({ ...c })) : [],
    ...(bugRepo ? { repo: bugRepo.path, code_reference: bugRepo.reference_branch, bugs_repo: bugRepo.name, ...(bugRepo.worktrees_folder !== undefined ? { worktrees_folder: bugRepo.worktrees_folder } : {}) } : {}),
    ...(bugs ? { not_on_screen_areas: [...bugs.source.areas_without_picture] } : {}),
    ...(features ? { registry_repo: features.source.repo, generated_documents: [...features.source.generated_documents], shared_file_features: features.source.shared_file_features } : {}),
    ...(runs?.source.repo !== undefined ? { runs_repo: runs.source.repo } : {}),
  };
  return Object.freeze(out);
}

const LEGACY_KEY: Record<Exclude<ProfileSourceKey, 'research'>, 'bugs_repo' | 'registry_repo' | 'runs_repo'> = { bugs: 'bugs_repo', features: 'registry_repo', runs: 'runs_repo' };

/**
 * The repository a source reads: the profile's `sources.<key>.repo`, or null when no profile configures the source. A config built in
 * memory with no profiles (tests) keeps the old answer: the flat setting, else the first repository; research is read of the feature repository.
 */
export function sourceRepoOf(app: Pick<App, 'config' | 'profiles'>, key: ProfileSourceKey): RepoSetting | null {
  if (app.profiles && app.profiles.length > 0) {
    const name = sourceOf(app.profiles, key)?.source.repo;
    return name === undefined ? null : (repoNamed(app.config, name) ?? null);
  }
  return repoNamed(app.config, app.config[LEGACY_KEY[key === 'research' ? 'features' : key]]) ?? null;
}
