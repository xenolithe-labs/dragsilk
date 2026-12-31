// A repository's branch lines from its profile (PROFILE.md 4.2): the release branches as one expression, the reference branch,
// the worktrees folder. Each takes the compiled RepoSetting, so code that has a repository in hand asks here and names no branch itself.
import { reposOf, type RepoSetting, type TrackerConfig } from '../config.ts';

/** What `{version}` stands for in a branch pattern (the same shape as a release version). */
export const VERSION_PART = '[0-9][A-Za-z0-9._-]{0,60}';
/** The release branches of a repository whose profile names none (and of an in-memory config that names none). */
export const DEFAULT_RELEASE_BRANCHES: readonly string[] = ['main'];
/**
 * The reference branch of a repository that names none and is not from a profile (a config built in memory): the branch checked out.
 * A profile always has one (`reference_branch`, default `main`).
 */
export const NO_PROFILE_REFERENCE = 'HEAD';

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** One pattern as a regular expression source: everything escaped, `{version}` replaced by VERSION_PART. */
export const branchPatternSource = (pattern: string): string => pattern.split('{version}').map(escape).join(VERSION_PART);

const memo = new Map<string, RegExp>();
/** `^refs/heads/(<p1>|<p2>)$` from the repository's `release_branches` (default `["main"]`): the branches a merge into makes work released. */
export function releaseRefOf(repo: Pick<RepoSetting, 'releaseBranches'> | null | undefined): RegExp {
  const pats = repo?.releaseBranches && repo.releaseBranches.length > 0 ? repo.releaseBranches : DEFAULT_RELEASE_BRANCHES;
  const key = pats.join('\u0000');
  let re = memo.get(key);
  if (!re) {
    re = new RegExp(`^refs/heads/(${pats.map(branchPatternSource).join('|')})$`);
    memo.set(key, re);
  }
  return re;
}

/** The release branches of one version (`release/{version}` with 1.2 = `release/1.2`), from the patterns that hold `{version}`. None for a version of another shape. */
export function releaseBranchesFor(repo: Pick<RepoSetting, 'releaseBranches'> | null | undefined, version: string): string[] {
  if (!new RegExp(`^${VERSION_PART}$`).test(version)) return [];
  const pats = repo?.releaseBranches ?? DEFAULT_RELEASE_BRANCHES;
  return pats.filter((p) => p.includes('{version}')).map((p) => p.replace('{version}', version));
}

/** The setting of a configured repository by name, or undefined. */
export const repoSettingNamed = (config: TrackerConfig, name: string | null | undefined): RepoSetting | undefined => (name ? reposOf(config).find((r) => r.name === name) : undefined);

/**
 * The branch a repository's code is compared with and its registry read at: the repository's `reference_branch`; for a config built in
 * memory, the old flat `code_reference`, else NO_PROFILE_REFERENCE. Callers that fall back to `main` keep doing so (`referenceTip`).
 */
export function referenceBranchOf(config: TrackerConfig, repo?: Pick<RepoSetting, 'referenceBranch'> | string | null): string {
  const r = typeof repo === 'string' ? repoSettingNamed(config, repo) : repo;
  return r?.referenceBranch ?? config.code_reference ?? NO_PROFILE_REFERENCE;
}

/** The folder (relative to the repository) whose sub-folders are its worktrees, or null: then no extra worktree is listed. */
export const worktreesFolderOf = (repo: Pick<RepoSetting, 'worktreesFolder'> | null | undefined): string | null => repo?.worktreesFolder ?? null;
