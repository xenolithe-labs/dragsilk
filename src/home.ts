// The data home: the one folder outside the code checkout that holds everything that is the user's. This file makes it exist.
import { chmodSync, copyFileSync, constants, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { gitEnv } from './git/env.ts';
import { realish, repoRoot, SETTINGS_FILE } from './env.ts';

const run = promisify(execFile);

/** The example settings file that ships with the code; a missing settings file in the data home is made from it. */
export const EXAMPLE_CONFIG = join(repoRoot, 'dragsilk.config.example.json');

/** The committer of the data home's own repository when it has none: never the user's identity (the repository holds records, not their work). */
export const HOME_IDENTITY = { name: 'Dragsilk', email: 'dragsilk@localhost' } as const;

/** What the data home's own git repository never holds: secrets, the outbox, files that can be made again. */
export const HOME_GITIGNORE = ['.secrets/', 'outbox/', 'runs-inbox/', '.server.lock', '.server-port', 'sample-project/', 'data/evidence/files/', 'data/snapshots/', 'data/runs/', 'data/cache/', 'data/.lock/', 'data/**/.*.tmp', '*.part', '.DS_Store', ''].join('\n');

/**
 * Make the data home and, when the settings file is missing and was not named explicitly (DRAGSILK_CONFIG), a copy of the example
 * settings file in it. Idempotent; never overwrites. Returns one line per thing it made.
 */
export function ensureHome(env: { homeDir: string; configPath: string; configExplicit: boolean; homeExplicit: boolean }): string[] {
  const made: string[] = [];
  const old = oldLayoutProblem(env);
  if (old) throw new Error(old);
  // F-11: a data home inside the code checkout is refused here, before anything is made (the server refuses it too, later)
  const home = realish(env.homeDir);
  const code = realish(repoRoot);
  if (home === code || home.startsWith(code + sep)) throw new Error(`the data home ${env.homeDir} is inside the code checkout ${repoRoot}. Choose a folder outside it (DRAGSILK_HOME); nothing was made.`);
  if (!existsSync(env.homeDir)) {
    mkdirSync(env.homeDir, { recursive: true, mode: 0o700 });
    made.push(`made the data home ${env.homeDir}`);
  }
  if (!env.configExplicit && !existsSync(env.configPath)) {
    copyFileSync(EXAMPLE_CONFIG, env.configPath, constants.COPYFILE_EXCL);
    made.push(`made ${env.configPath} from dragsilk.config.example.json; add a project with pnpm project:init <folder of its git repository>`);
  }
  const ignore = join(env.homeDir, '.gitignore');
  if (!existsSync(ignore) && !existsSync(join(env.homeDir, '.git'))) {
    // only for a home that is not a repository yet: an existing repository keeps its own ignore rules
    writeFileSync(ignore, HOME_GITIGNORE, { flag: 'wx' });
    chmodSync(ignore, 0o644);
  }
  return made;
}

/**
 * The export is committed in the data home's own git repository. A data home that is not inside any repository gets one
 * (`git init`, and a local committer name when none is configured, so the first commit cannot fail on a clean machine).
 * A data home that sits inside another repository is left alone: the export is then not committed and the health says so.
 * Returns what it did, or null.
 */
export async function ensureHomeRepository(home: string): Promise<string | null> {
  const { isOwnRepository } = await import('./server/jobs.ts'); // late: `pnpm db:up` needs ensureHome only
  if (await isOwnRepository(home)) return null;
  const git = (...args: string[]): Promise<{ stdout: string }> => run('git', args, { cwd: home, timeout: 30_000, env: gitEnv() });
  try {
    await git('rev-parse', '--show-toplevel');
    return null; // inside some other repository: never init here, never commit there
  } catch {
    // not inside any repository: fall through
  }
  await git('init', '-q');
  for (const [key, value] of [['user.name', HOME_IDENTITY.name], ['user.email', HOME_IDENTITY.email]] as const) {
    const have = await git('config', '--local', '--get', key).then((r) => r.stdout.trim(), () => '');
    if (!have) await git('config', '--local', key, value);
  }
  return `made the git repository of the data home in ${home} (the export is committed there)`;
}

/** What an installation of the old layout (its own files inside the code folder) has there. */
const OLD_LAYOUT = [SETTINGS_FILE, '.secrets', 'data', 'export', 'outbox'] as const;

/**
 * An old installation that starts this code without DRAGSILK_HOME would get an empty default data home, a new password file and a new settings
 * file next to its real ones. Refuse that, and say what to do. Only when DRAGSILK_HOME and DRAGSILK_CONFIG are both unset and the default home is not there yet.
 */
export function oldLayoutProblem(env: { homeDir: string; configExplicit: boolean; homeExplicit: boolean }, code: string = repoRoot): string | null {
  if (env.homeExplicit || env.configExplicit || existsSync(env.homeDir)) return null;
  const found = OLD_LAYOUT.filter((e) => existsSync(join(code, e)));
  if (found.length === 0) return null;
  return `this folder still holds the files of an installation (${found.join(', ')}). They now live in a data home: run scripts/move-to-data-home.ts (docs/move-to-data-home.md), then set DRAGSILK_HOME to it. Nothing was started or made.`;
}
