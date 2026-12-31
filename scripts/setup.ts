// `pnpm bootstrap` (and the first half of `pnpm start`): check the requirements, build the page when it is not built, make the data home and the
// settings file, make the database container with a generated password the user never sees, and wait until it answers. Safe to run again.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv, repoRoot } from '../src/env.ts';
import { requirementProblems, requirementsText } from '../src/install/requirements.ts';
import { ensureHome } from '../src/home.ts';
import { dbUp } from './db-up.ts';
import { parseDbEnv } from './dbenv.ts';

const say = (s: string): void => void process.stdout.write(`setup: ${s}\n`);

function build(): Promise<void> {
  return new Promise((done, fail) => {
    const p = spawn('pnpm', ['run', 'build'], { cwd: repoRoot, stdio: ['ignore', 'inherit', 'inherit'] });
    p.once('error', (e) => fail(new Error(`could not run "pnpm run build": ${e.message}. Is pnpm installed (npm install -g pnpm) and did "pnpm install" finish?`)));
    p.once('exit', (code) => (code === 0 ? done() : fail(new Error(`"pnpm run build" failed with exit code ${code}; the lines above say why`))));
  });
}

export async function setup(): Promise<void> {
  // the environment first (N-1: a checkout that names another database than the data home's record is refused before anything else)
  const home = parseEnv(process.env);
  const dbEnv = parseDbEnv(process.env);
  const problems = await requirementProblems();
  if (problems.length > 0) throw new Error(requirementsText(problems).trimEnd());
  if (!existsSync(join(repoRoot, 'node_modules', 'react'))) throw new Error('the dependencies are not installed: run "pnpm install" first');
  if (!existsSync(join(repoRoot, 'web', 'dist', 'index.html'))) {
    say('building the page (once)');
    await build();
  }
  // the data home and its settings file are made only after db:up's refusals passed (nothing is made for a database that is refused)
  await dbUp(dbEnv, (s) => say(s), { prepare: () => ensureHome(home).forEach(say) });
}

if (import.meta.main) {
  setup().catch((e: unknown) => {
    process.stderr.write(`setup: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  });
}
