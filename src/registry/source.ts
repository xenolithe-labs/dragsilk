// Where the features are read from: the repository of the profile's `sources.features` (`sourceRepoOf`), its reference branch
// (`reference_branch`), the files of that commit, and where the manifest is. Nothing here touches a working tree.
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_RESEARCH_FOLDER } from '../config.ts';
import { sourceOf, sourceRepoOf } from '../profile/compile.ts';
import { referenceBranchOf } from '../profile/lines.ts';
import type { App } from '../graph/core.ts';
import { GitError, GitRepo } from '../git/run.ts';
import { isFullSha, pathProblem, refProblem } from '../git/safe.ts';
import { repoSettings } from '../sync/git.ts';
import { DEFAULT_PROFILE_MANIFEST, DEFAULT_REPO_MANIFEST } from './manifest.ts';
import { bugReadConfigOf, bugsFolderOf as bugFolderOfConfig } from '../lib/bugs.ts';

/**
 * The repository the registry lives in: the profile's `sources.features.repo` (`sourceRepoOf`). When that
 * repository is configured and only its folder is away (an unmounted drive, a moved folder) the answer is null: the import cannot run. It
 * never falls through to ANOTHER repository, whose registry would be written over this one's records (M-A 2 of the fourth review).
 */
export function registryRepoOf(app: App): GitRepo | null {
  const named = sourceRepoOf(app, 'features');
  return named && named.path !== '' && existsSync(named.path) ? new GitRepo(named.name, realpathSync(named.path)) : null;
}

/** Where the features manifest is read (PROFILE.md 4.4): from git at the reference tip (`repo`), or a file in the profile folder (`profile`). */
export function featuresSourceOf(app: Pick<App, 'profiles'>): { location: 'repo' | 'profile'; path: string; file: string | null } {
  const s = app.profiles && app.profiles.length > 0 ? sourceOf(app.profiles, 'features') : null;
  if (s && s.source.location === 'profile') {
    const path = s.source.path ?? DEFAULT_PROFILE_MANIFEST;
    return { location: 'profile', path, file: join(s.profile.dir, path) };
  }
  return { location: 'repo', path: s?.source.path ?? DEFAULT_REPO_MANIFEST, file: null };
}

/**
 * The bug folder the bug reader reads (3c's `sources.bugs.path` reader, one function: src/lib/bugs.ts), or '' when it is not a plain
 * relative folder; the features import leaves its files out of the documents it reads.
 */
export const bugsFolderOf = (app: Pick<App, 'config' | 'profiles'>): string => {
  const f = bugFolderOfConfig(bugReadConfigOf(app));
  return f.problem === null ? f.path : '';
};

/** The research folder of a configured repository (its `research_folder` setting, default `docs/research`); '' when the repository has none or is not configured: nothing of it is readable. */
export function researchFolderOf(app: App, repoName: string): string {
  const r = repoSettings(app).find((x) => x.name === repoName);
  return r === undefined ? '' : (r.researchFolder ?? DEFAULT_RESEARCH_FOLDER);
}


/** The commit of the reference (falling back to main), and the name that resolved. A git that does not answer in time is an error here, never "no branch": see `referenceTipOrThrow`. */
export async function referenceTip(app: App, repo: GitRepo): Promise<{ ref: string; sha: string } | null> {
  for (const ref of [referenceBranchOf(app.config, repo.name), 'main']) {
    const sha = await repo.resolveRef(ref).catch(() => null);
    if (sha) return { ref, sha };
  }
  return null;
}

/**
 * The same for the import: a `rev-parse` that times out (or that git cannot be asked for another reason that is not "no such ref") throws, so
 * the import fails, keeps what it proved before and the next sync tries again. Only an answer of "there is no such commit" is "no branch" (M-A of
 * the fourth review: a slow git must not blank the research and drop the key).
 */
export async function referenceTipOrThrow(app: App, repo: GitRepo): Promise<{ ref: string; sha: string } | null> {
  for (const ref of [referenceBranchOf(app.config, repo.name), 'main']) {
    const bad = refProblem(ref);
    if (bad !== null) throw new GitError('refused', `ref "${ref.slice(0, 60)}" ${bad}`);
    let out: string | null;
    try {
      out = await repo.tryRun(['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
    } catch (e) {
      if (e instanceof GitError && e.kind === 'timeout') throw e;
      out = null;
    }
    const full = out?.trim() ?? '';
    if (isFullSha(full)) return { ref, sha: full };
  }
  return null;
}

export interface Tree {
  /** Every file of the commit that is a file key (hostile names are left out and counted). */
  files: string[];
  fileSet: ReadonlySet<string>;
  refused: number;
}

const trees = new Map<string, Tree>();

/** The file list of a commit, cached by the commit's TREE id (two commits with one tree share it). */
export async function treeOf(repo: GitRepo, sha: string): Promise<Tree> {
  if (!isFullSha(sha)) throw new GitError('refused', 'treeOf takes a full commit id');
  const treeId = (await repo.run(['rev-parse', '--verify', '--end-of-options', `${sha}^{tree}`])).trim();
  const key = `${repo.path}\0${treeId}`;
  const hit = trees.get(key);
  if (hit) return hit;
  const out = await repo.run(['ls-tree', '-r', '-z', '--name-only', '--full-tree', treeId], { timeoutMs: 60_000, maxBytes: 64 * 1024 * 1024 });
  const files: string[] = [];
  let refused = 0;
  for (const p of out.split('\0')) {
    if (p === '') continue;
    if (pathProblem(p) === null) files.push(p);
    else refused++;
  }
  const t: Tree = { files, fileSet: new Set(files), refused };
  if (trees.size >= 8) trees.delete(trees.keys().next().value as string);
  trees.set(key, t);
  return t;
}
