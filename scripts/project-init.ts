// `pnpm project:init <folder> [--name <id>] [--title "<name>"] [--force]`: make a folder of yours a project of the tracker.
// It writes the minimal project profile (`<data home>/projects/<id>/project.json`: the repository and, at their standard places, its bug files, features file, research folder and run records, for each kind no other project already names), makes the project and its two
// shelves (backlog, later) in the graph, and installs the commit hook kit into the folder's git repository (a commit then needs a `Work: <slug>` line).
// The database must be up (`pnpm bootstrap` or `pnpm start`). A running server reads the settings only at its start: restart it afterwards.
import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { loadProfiles } from '../src/profile/load.ts';
import { profilesDir } from '../src/profile/paths.ts';
import { readAuthFile } from '../src/db/auth.ts';
import { DB_DOWN_LINE, failureText, isDbDown, makeDriver } from '../src/db/driver.ts';
import { bindHome } from '../src/db/ownership.ts';
import { parseEnv, realish } from '../src/env.ts';
import { gitEnv } from '../src/git/env.ts';
import { PROJECT_ID, addRepoProfile, ensureProject, freeSources, installKit, releaseSampleSources, takenSourcesNote } from '../src/install/project.ts';
import { requirementProblems, requirementsText } from '../src/install/requirements.ts';

const say = (s: string): void => void process.stdout.write(`init: ${s}\n`);

export { hooksPlan } from '../src/install/hooks-plan.ts';
import { hooksPlan } from '../src/install/hooks-plan.ts';

export async function initProject(args: { folder: string; name?: string | undefined; title?: string | undefined; force?: boolean | undefined }, env = parseEnv(process.env)): Promise<void> {
  const problems = await requirementProblems({ needDocker: false });
  if (problems.length > 0) throw new Error(requirementsText(problems).trimEnd());
  const folder = resolve(args.folder);
  if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new Error(`${folder} is not a folder`);
  let top: string;
  try {
    top = execFileSync('git', ['-C', folder, 'rev-parse', '--show-toplevel'], { env: gitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    throw new Error(`${folder} is not a git repository. Run "git init" in it (and make a first commit), then run this again.`);
  }
  const name = args.name ?? basename(top).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!PROJECT_ID.test(name)) throw new Error(`"${name}" is not a usable project id: give one with --name (lower case letters, digits and dashes, at most 40)`);
  if (name === 'sample') throw new Error('the name "sample" belongs to the sample project: choose another with --name');
  if (!existsSync(env.configPath)) throw new Error(`there is no settings file at ${env.configPath}: run "pnpm bootstrap" first`);
  const driver = bindHome(makeDriver(env.neo4jUri, readAuthFile(env.authFile)), env.homeDir); // R3-1: only this data home's database
  try {
    await ensureProject(driver, name, args.title ?? name);
  } catch (e) {
    throw isDbDown(e) ? new Error(DB_DOWN_LINE) : e;
  } finally {
    await driver.close();
  }
  say(`project "${name}" is in the tracker (shelves ${name}@backlog and ${name}@later)`);
  const dir = profilesDir(env);
  const { free, taken } = freeSources(loadProfiles(dir).profiles.map((p) => ({ id: p.id, sources: p.profile.sources })), name);
  const did = addRepoProfile(dir, { name, path: top, project: name }, { sources: free });
  say(`profile: repository ${name} ${did} in ${dir}/${name}/project.json (reads: ${free.length ? free.join(', ') : 'none'})`);
  if (taken.length > 0) say(takenSourcesNote(top, taken));
  const fromSample = releaseSampleSources(dir, free);
  if (fromSample.length > 0) say(`note: the sample project no longer reads ${fromSample.join(', ')} (they are yours now); "pnpm sample:remove" removes the sample`);
  const hooks = hooksPlan(top);
  say(`commit hook: ${installKit(hooks.dir, { force: args.force === true, home: env.homeDir })} in ${hooks.dir}`);
  if (hooks.setLocal) {
    execFileSync('git', ['-C', top, 'config', '--local', 'core.hooksPath', hooks.dir], { env: gitEnv(), stdio: 'ignore' });
    say(hooks.note!);
  }
  say(`done. Restart the server (Ctrl+C, then pnpm start) so it reads the new profile. Commits in ${top} then need a "Work: <slug>" line; make the work item first: dragsilk new work <slug> --title "..." --summary "..." --item I-n --project ${name}`);
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({ args: process.argv.slice(2), allowPositionals: true, options: { name: { type: 'string' }, title: { type: 'string' }, force: { type: 'boolean' } }, strict: true });
    if (positionals.length !== 1) {
      process.stderr.write('usage: pnpm project:init <folder of your git repository> [--name <id>] [--title "<name>"] [--force]\n');
      process.exit(64);
    }
    await initProject({ folder: positionals[0]!, name: values.name, title: values.title, force: values.force });
  } catch (e) {
    process.stderr.write(`init: ${failureText(e)}\n`);
    process.exit(1);
  }
}
