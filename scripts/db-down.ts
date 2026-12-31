// pnpm db:down [--container <name>]: stop the tracker's database container. Only stops (the volume holds the records); never removes anything.
// Refuses a container of another data home, an unlabelled one this data home did not adopt, and a compose project that holds another container
// (F-3). R4-1 (c): every container, labelled or adopted, is stopped only when its database is proven to be this data home's (this data home's
// password opens it and its mark is this data home's; scripts/db-proof.ts): a label is written by compose before any proof, so it proves
// nothing alone. When the database does not answer, the command must name the container (--container <name>) AND this data home's own
// adoption record or volume note must name that container's id (both are written only once db:up or db:adopt proved the database).
// A container labelled for this data home under another name (renamed by hand) is named, never "not running" (R3-8).
import { execFile } from 'node:child_process';
import { parseArgs, promisify } from 'node:util';
import { containerOwnerProblem, inspectContainer, labelledContainers, ownContainerProblem, parseDbEnv, projectContainers, projectProblem, stopArgs } from './dbenv.ts';
import { proveDatabase } from './db-proof.ts';
import { ownNote } from './db-volume.ts';
import { readOwnDbRecord } from '../src/db/record.ts';

const run = promisify(execFile);
try {
  const { values } = parseArgs({ args: process.argv.slice(2), options: { container: { type: 'string' } }, strict: true });
  const env = parseDbEnv(process.env);
  if (values.container !== undefined && values.container !== env.container) throw new Error(`--container names ${values.container}, but this data home's database is ${env.container}. Nothing was stopped.`);
  const c = await inspectContainer(env.container);
  const notYours = containerOwnerProblem(c, env) ?? (c ? projectProblem(await projectContainers(env.project), c, env) : null);
  if (notYours) throw new Error(notYours);
  if (!c) {
    const elsewhere = ownContainerProblem(await labelledContainers(env.homeDir), env);
    if (elsewhere) throw new Error(elsewhere);
  }
  // a paused or restarting container is not stopped either: it is handled like a running one (its database may not answer)
  if (!c || !['running', 'paused', 'restarting'].includes(c.status)) {
    process.stdout.write(`db:down ${env.container} is not running\n`);
  } else {
    const proof = await proveDatabase(env, 5000);
    if (!proof.ok) {
      if (proof.why !== 'down') throw new Error(`${proof.text} Nothing was stopped.`);
      if (values.container !== env.container) throw new Error(`${proof.text} Nothing was stopped. If it is this data home's database and it hangs, name it to stop it anyway: pnpm db:down --container ${env.container}`);
      const rec = readOwnDbRecord(env.homeDir);
      const note = ownNote(env.homeDir);
      const named = (rec?.container === env.container && rec.container_id === c.id) || (note?.container === env.container && note.container_id === c.id);
      if (!named) throw new Error(`${proof.text} Nothing was stopped: no record or note of this data home names that container's id (${c.id.slice(0, 12)}), so naming it is not enough. If you are sure it is yours, stop it by hand: docker stop ${env.container}`);
      process.stdout.write(`db:down ${proof.text} It is stopped because the command named it and this data home's ${rec?.container_id === c.id ? 'adoption record' : 'volume note'} names its id.\n`);
    }
    process.stdout.write(`db:down stopping ${env.container}\n`);
    await run('docker', stopArgs(env.container));
    process.stdout.write('db:down stopped (the data volume is kept)\n');
  }
} catch (e) {
  const issues = (e as { issues?: { path: PropertyKey[]; message: string }[] }).issues;
  process.stderr.write(`db:down: ${issues?.length ? issues.map((i) => `${i.path.map(String).join('.')}: ${i.message}`).join('; ') : e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
}
