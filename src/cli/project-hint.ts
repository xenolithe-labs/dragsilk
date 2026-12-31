// Which project `dragsilk` means (DESIGN-projects.md 3.2). The first that answers wins:
//   1 --project <id>        (--project all: no filter)
//   2 the record the command names (the server checks it: a --project that disagrees is refused)
//   3 DRAGSILK_PROJECT in the environment
//   4 the folder: the git common directory of the working directory, matched against the configured repositories
//   5 default_project in the settings file
// Otherwise nothing: a list shows every project, a create is asked to say which.
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { qualifyReleaseIn } from '../lib/project-scope.ts';
import type { RepoSetting } from '../config.ts';

export interface ProjectHint {
  project: string;
  why: string;
}

function commonDir(dir: string): string | null {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).toString().trim();
  } catch {
    return null;
  }
}

/** The project of the repository whose git common directory is the working directory's (every worktree of a repository shares it). */
export function projectOfFolder(cwd: string, repos: readonly RepoSetting[]): string | null {
  const here = commonDir(cwd);
  if (!here) return null;
  for (const r of repos) {
    if (!r.project) continue;
    if (commonDir(resolve(r.path)) === here) return r.project;
  }
  return null;
}

export function findProjectHint(o: { flag: string | null; env: string | null; cwd: string; repos: readonly RepoSetting[]; defaultProject: string | null; noGit: boolean }): ProjectHint | null {
  if (o.flag !== null) return o.flag === 'all' ? null : { project: o.flag, why: 'from --project' };
  if (o.env) return { project: o.env, why: 'from DRAGSILK_PROJECT' };
  if (!o.noGit) {
    const f = projectOfFolder(o.cwd, o.repos);
    if (f) return { project: f, why: 'from the folder' };
  }
  if (o.defaultProject) return { project: o.defaultProject, why: 'from default_project in the settings' };
  return null;
}

/** A release name as the server wants it: a full id stays, a bare version gets the project. */
export function qualifyRelease(raw: string, hint: ProjectHint | null): string {
  return qualifyReleaseIn(raw, hint?.project ?? null);
}
