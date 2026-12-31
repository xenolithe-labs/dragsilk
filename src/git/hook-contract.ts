// The commit contract as the commit-msg hook gets it (brief 3d). The hook runs inside a repository, and it must never block a commit because
// something of the tracker is down: it reads the installation's profile files itself (the same files the server reads at its start, the
// data home's `projects/<id>/project.json`), finds the profile whose repository this is, and uses its `commit` block. No server is asked, so
// a server that is down cannot matter. Anything that goes wrong (no data home, no profile for this repository, a profile that does not load)
// gives the defaults. The profiles are read from the data home, never from the repository being committed in.
import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { homeOf, realish } from '../env.ts';
import { DEFAULT_CONTRACT, contractOf, type CommitContract } from '../profile/contract.ts';
import { loadProfiles } from '../profile/load.ts';
import { profilesDir } from '../profile/paths.ts';

/** The folders that identify the repository `cwd` is in: its checkout and, for a linked worktree, the main checkout. */
function repoFolders(cwd: string): string[] {
  const git = (args: string[]): string | null => {
    try {
      return execFileSync('git', ['-c', 'core.fsmonitor=false', '-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim() || null;
    } catch {
      return null;
    }
  };
  const top = git(['rev-parse', '--show-toplevel']);
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return [top, common ? dirname(common) : null].filter((x): x is string => x !== null).map(realish);
}

/** The contract of the repository at `cwd`, from the profiles of the installation `env` names; DEFAULT_CONTRACT when anything is missing or wrong. */
export function hookContract(cwd: string, env: NodeJS.ProcessEnv = process.env): CommitContract {
  try {
    const { profiles } = loadProfiles(profilesDir({ homeDir: homeOf(env) }));
    if (profiles.length === 0) return { ...DEFAULT_CONTRACT };
    const here = repoFolders(cwd);
    for (const p of profiles) {
      const repo = p.profile.repos.find((r) => here.includes(realish(r.path)));
      if (repo) return contractOf({ profiles: [p] }, repo.name);
    }
    return { ...DEFAULT_CONTRACT };
  } catch {
    return { ...DEFAULT_CONTRACT };
  }
}
