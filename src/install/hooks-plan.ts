// Where a commit hook goes (F-5, N-7), for `pnpm project:init` and `pnpm hooks:install`.
import { execFileSync } from 'node:child_process';
import { join, resolve, sep } from 'node:path';
import { realish } from '../env.ts';
import { gitEnv } from '../git/env.ts';

const inside = (child: string, dir: string): boolean => child === dir || child.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/**
 * Where the commit hook goes (F-5): the repository's OWN hooks folder (`<git common dir>/hooks`, so a worktree shares its repository's). A
 * `core.hooksPath` of the global or system git settings is never followed and never written: that folder is shared by every repository of the
 * user, and the hook would refuse commits everywhere. When one is set, the repository gets one local setting, `core.hooksPath` = its own hooks
 * folder, so git runs the hook there (git ignores `.git/hooks` while any core.hooksPath is set). A local core.hooksPath inside the repository
 * (husky's `.husky`, say) is used as it is; one that points outside is refused.
 */
export function hooksPlan(top: string, env: NodeJS.ProcessEnv = gitEnv()): { dir: string; setLocal: boolean; note: string | null } {
  const g = (...a: string[]): string => execFileSync('git', ['-C', top, ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const common = resolve(top, g('rev-parse', '--git-common-dir'));
  const own = join(common, 'hooks');
  let scope = '';
  let value = '';
  try {
    [scope = '', value = ''] = g('config', '--show-scope', '--get', 'core.hooksPath').split('\t');
  } catch {
    /* not set */
  }
  if (!value) return { dir: own, setLocal: false, note: null };
  if (scope === 'local' || scope === 'worktree') {
    const dir = resolve(top, value.replace(/^~(?=\/)/, env['HOME'] ?? '~'));
    if (inside(realish(dir), realish(top)) || inside(realish(dir), realish(common))) return { dir, setLocal: false, note: null };
    throw new Error(`this repository's own git setting core.hooksPath is ${dir}, a folder outside the repository (other repositories may share it): the hook is not put there. Point core.hooksPath to a folder inside the repository, or unset it, and run this again.`);
  }
  return {
    dir: own,
    setLocal: true,
    note: `your ${scope} git setting core.hooksPath=${value} is left alone (the hook is NOT put there: every repository of yours reads that folder). This repository gets one local setting instead, core.hooksPath=${own} in its own .git/config, so the hook runs here and nowhere else; your ${scope} hooks no longer run in this one repository. Undo: git -C ${top} config --local --unset core.hooksPath`,
  };
}

