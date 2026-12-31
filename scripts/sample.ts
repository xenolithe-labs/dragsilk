// `pnpm sample:load` and `pnpm sample:remove`: a made-up project ("sample") so a new installation has something to look at. The server must be
// running (`pnpm start`): the records are made through the `dragsilk` command line like a user would, and the sample repository is read at once
// (no restart: it sits in the data home, see sampleRepos in src/config.ts).
//   load:   a tiny git repository with three commits and one bug file, two work items, a decision waiting for you, the project and its shelves
//   remove: deletes the folder and every record of the project "sample" (the decision counter keeps counting)
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { exportGraph } from '../src/ops/export.ts';
import { promisify } from 'node:util';
import type { Driver } from 'neo4j-driver';
import { readAuthFile } from '../src/db/auth.ts';
import { failureText, makeDriver } from '../src/db/driver.ts';
import { bindHome } from '../src/db/ownership.ts';
import { homeIdOf, parseEnv, repoRoot, type Env } from '../src/env.ts';
import { findServer } from '../src/cli/client.ts';
import { requirementProblems, requirementsText } from '../src/install/requirements.ts';
import type { ProfileSourceKey } from '../src/profile/types.ts';
import { loadProfiles } from '../src/profile/load.ts';
import { profilesDir } from '../src/profile/paths.ts';
import { addRepoProfile, ensureProject, freeSources, sampleDir, takenSourcesNote } from '../src/install/project.ts';
import { removeSampleProject } from '../src/install/sample-records.ts';
import { SAMPLE_DECISION, SAMPLE_PROJECT, SAMPLE_WORK, buildSampleRepo, removeSampleRepo, sampleFolderVerdict } from '../src/install/sample.ts';

const run = promisify(execFile);
const say = (s: string): void => void process.stdout.write(`sample: ${s}\n`);

/** The server of THIS data home that the sample is written to (F-1): every `dragsilk` below is told it, so none of them looks for one itself. */
let serverUrl = '';

async function track(...args: string[]): Promise<string> {
  try {
    const r = await run(process.execPath, [`${repoRoot}/bin/dragsilk.ts`, ...args, '--project', SAMPLE_PROJECT], { env: { ...process.env, DRAGSILK_URL: serverUrl, DRAGSILK_BY: 'sample-loader', DRAGSILK_WAIT_MS: '90000' }, timeout: 60_000 });
    const out = r.stdout.trim();
    // `dragsilk` saves a write it could not send in time to the outbox and prints QUEUED: the sample needs the answer (an id), so that is a failure here
    if (out.startsWith('QUEUED')) throw new Error('the tracker was too slow to answer');
    return out;
  } catch (e) {
    const err = e as { stderr?: string; stdout?: string };
    const why = e instanceof Error && !(e as { stderr?: string }).stderr ? e.message : (err.stderr || err.stdout || String(e)).trim();
    throw new Error(`dragsilk ${args[0]} ${args[1] ?? ''} failed: ${why}. The sample is partly loaded: run "pnpm sample:remove" and then "pnpm sample:load" again (a busy computer can make the tracker slow for a moment).`);
  }
}

/**
 * The server of this data home (F-1): DRAGSILK_URL, else the one on 4600 to 4610 that says this data home's id. It may be slow for a while after
 * its start (a busy computer), so a few tries over about 40 seconds. A server of another data home is never used: the sample would land in it.
 */
async function ownServer(env: Env): Promise<string> {
  let last = '';
  for (let i = 0; i < 8; i++) {
    const found = await findServer(env.url, { homeId: homeIdOf(env.homeDir), probeMs: 5000 });
    if (found.warning) say(found.warning);
    if (found.base && (!env.url || (await fetch(`${found.base}/api/info`, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false)))) return found.base;
    last = found.reason ?? `nothing answers at ${found.base}`;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`${last}. Start it in another terminal, then run this again.`);
}

/** A server that has just started is busy with its first sync and answers a write too late (the command line then saves it as QUEUED). `dragsilk sync` joins the run in progress and returns when it is done. */
async function waitUntilAnswering(): Promise<void> {
  let last = '';
  for (let i = 0; i < 20; i++) {
    try {
      await track('sync');
      return;
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  throw new Error(`the tracker does not answer reads: ${last}`);
}

export async function load(env = parseEnv(process.env)): Promise<void> {
  const problems = await requirementProblems({ needDocker: false });
  if (problems.length > 0) throw new Error(requirementsText(problems));
  const dir = sampleDir(env.homeDir);
  const url = await ownServer(env);
  serverUrl = url;
  const driver = bindHome(makeDriver(env.neo4jUri, readAuthFile(env.authFile)), env.homeDir); // R3-1: only this data home's database
  try {
    await ensureProject(driver, SAMPLE_PROJECT, 'Sample project');
  } finally {
    await driver.close();
  }
  await waitUntilAnswering();
  buildSampleRepo(dir);
  const prof = sampleProfile(env, dir);
  say(`made the sample repository ${dir} (3 commits${prof.free.includes('bugs') ? ', 1 bug file' : ''})`);
  say(prof.line);
  for (const w of SAMPLE_WORK) {
    const item = (await track('new', 'item', '--title', w.item, '--summary', `${w.summary} (item)`, '--release', 'backlog')).split(/\s+/)[0]!;
    await track('new', 'work', w.slug, '--title', w.title, '--summary', w.summary, '--item', item);
    say(`work item ${w.slug} (${item})`);
  }
  const ask = SAMPLE_DECISION;
  const w = await track('ask', ask.question, '--summary', ask.summary, ...ask.options.flatMap((o) => ['--option', o]), '--rec', ask.rec, '--about', SAMPLE_WORK[0].slug);
  say(`a decision waiting for you: ${w.split(/\s+/)[0]}`);
  await track('sync');
  // the sample's commits are in main already: say so, so the work shows what git shows and the health check has nothing to ask about the sample
  for (const w of SAMPLE_WORK) await track('stage', w.slug, 'merged', '--state', 'done', '--note', 'Sample: its commits are in main');
  say(`done. Open ${url} and choose the project "sample". Remove it all with: pnpm sample:remove`);
}

/**
 * The sample gets a profile like any project (the same code as `project:init`): it names the kinds of source no other project names, so its bug file is read.
 * When another project already holds a kind, the sample says so in one line instead. Returns the line to print.
 */
export function sampleProfile(env: Pick<Env, 'homeDir'>, dir: string): { line: string; free: ProfileSourceKey[] } {
  const folder = profilesDir(env);
  const { free, taken } = freeSources(loadProfiles(folder).profiles.map((p) => ({ id: p.id, sources: p.profile.sources })), SAMPLE_PROJECT);
  addRepoProfile(folder, { name: SAMPLE_PROJECT, path: dir, project: SAMPLE_PROJECT }, { sources: free });
  if (taken.length === 0) return { free, line: `profile: the sample reads ${free.join(', ')} (${folder}/${SAMPLE_PROJECT}/project.json)` };
  const bug = taken.some((t) => t.kind === 'bugs') ? ' Its bug file is not shown, so the doctor lists the commits that name it; pnpm sample:remove clears that.' : '';
  return { free, line: `${takenSourcesNote(dir, taken).replace('this project', 'the sample')}${bug}` };
}

/** Delete the sample's profile (only the one named `sample`, and only when it is the sample's own: its repository is the sample folder). */
export function removeSampleProfile(env: Pick<Env, 'homeDir'>, dir: string): boolean {
  const file = join(profilesDir(env), SAMPLE_PROJECT, 'project.json');
  if (!existsSync(file)) return false;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { id?: unknown; repos?: { path?: unknown }[] };
    if (raw.id !== SAMPLE_PROJECT || !(raw.repos ?? []).every((r) => r.path === dir)) return false;
  } catch {
    return false;
  }
  rmSync(join(profilesDir(env), SAMPLE_PROJECT), { recursive: true, force: true });
  return true;
}

/** The folder is looked at first; the records go; then the folder is deleted only when it is the sample's own. It never fails after it removed the records. */
export async function removeSample(dir: string, driver: Driver, out: (s: string) => void = say): Promise<void> {
  const folder = sampleFolderVerdict(dir);
  const n = await removeSampleProject(driver);
  out(`removed ${n} records of the project "${SAMPLE_PROJECT}"`);
  if (folder.kind === 'absent') out('there was no sample folder');
  else if (folder.kind === 'kept') out(`the records are removed and the folder ${dir} is kept: ${folder.why}. Delete it yourself when you no longer need it.`);
  else out(removeSampleRepo(dir) ? `deleted ${dir}` : 'there was no sample folder');
}

export async function remove(env = parseEnv(process.env)): Promise<void> {
  const dir = sampleDir(env.homeDir);
  const driver = bindHome(makeDriver(env.neo4jUri, readAuthFile(env.authFile)), env.homeDir); // R3-1: only this data home's database
  try {
    await removeSample(dir, driver);
    // R3-5: the removal is meant, so the export is written now: the server's next export does not see a fall it must refuse
    if (existsSync(join(env.homeDir, 'export', 'graph.jsonl'))) await exportGraph(driver, join(env.homeDir, 'export', 'graph.jsonl'), { homeDir: env.homeDir, allowShrink: true });
    if (removeSampleProfile(env, dir)) say('removed the sample\'s profile (a running server keeps it until it restarts)');
  } finally {
    await driver.close();
  }
}

if (import.meta.main) {
  const cmd = process.argv[2];
  const f = cmd === 'load' ? load : cmd === 'remove' ? remove : null;
  if (!f) {
    process.stderr.write('usage: node scripts/sample.ts load | remove\n');
    process.exit(64);
  }
  f().catch((e: unknown) => {
    process.stderr.write(`sample: ${failureText(e)}\n`);
    process.exit(1);
  });
}
void rmSync;
