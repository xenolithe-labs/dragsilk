// pnpm db:up [--no-seed] [--recreate] [--adopt-volume <volume>]: make the password file on the first run, start the tracker's own Neo4j container, wait until bolt
// answers, apply db/constraints.cypher, seed the fixed nodes. Safe to run again. Never prints the password. Every refusal (a container or a
// compose project of another data home, ports held by something else, a password file that is gone) comes before anything is made.
// --recreate: make this data home's container again on the same volume (records stay), e.g. after a move, when it still reads its
// password file from the old folder.
import { execFile } from 'node:child_process';
import { createServer } from 'node:net';
import { promisify } from 'node:util';
import { loadConfig } from '../src/config.ts';
import { parseEnv } from '../src/env.ts';
import { ensureHome } from '../src/home.ts';
import { containerCopyPath, ensureAuthFile, ensureContainerCopy, parseAuthText, readAuthFile, restoreFromCopy, type Auth } from '../src/db/auth.ts';
import { readFileSync, rmSync } from 'node:fs';
import { ownNote } from './db-volume.ts';
import { isAuthRefused, makeDriver } from '../src/db/driver.ts';
import { applyConstraints, seedFixedNodes } from '../src/db/setup.ts';
import { holdDbLocks } from './db-lock.ts';
import { attachProblem, noteMovedFrom, writeVolumeNote } from './db-volume.ts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { realish } from '../src/env.ts';
import { readDbRecord, recordCurrent, writeDbRecord } from '../src/db/record.ts';
import { HOME_LABEL, labelIsHome, containerOwnerProblem, dataVolumeOf, inspectContainer, labelledContainers, ownContainerProblem, parseDbEnv, projectContainers, projectProblem, secretMountProblem, stopArgs, volumeExists, type ContainerFacts, type DbEnv } from './dbenv.ts';
import { databaseRecords, freshDatabaseProblem, homeHolds, markForHome, markerProblem, ownMarkProblem, readHomeMarker, restoreFirstText } from '../src/db/home-marker.ts';
import { labelledForHome, proveDatabase } from './db-proof.ts';

const run = promisify(execFile);

/** Can this process listen on the port? (false = something holds it) */
function portFree(port: number): Promise<boolean> {
  return new Promise((done) => {
    const s = createServer();
    s.once('error', () => done(false));
    s.listen(port, '127.0.0.1', () => s.close(() => done(true)));
  });
}

/** The ports a running container with exactly this name publishes, e.g. "127.0.0.1:7690->7687/tcp". */
async function publishedPorts(name: string): Promise<string> {
  const { stdout } = await run('docker', ['ps', '--filter', `name=^/${name}$`, '--format', '{{.Ports}}']);
  return stdout.trim();
}

/**
 * A container of this name that already exists on OTHER ports would be recreated on the ports asked for by `compose up` (H3): the
 * copy of the database move (container on the copy ports while it is migrated) must not be moved by a stray `pnpm start`. `bindings`
 * is `docker inspect` HostConfig.PortBindings, or null when there is no such container.
 */
export function containerPortProblem(bindings: Record<string, { HostPort?: string }[] | null> | null, env: Pick<DbEnv, 'boltPort' | 'httpPort' | 'container'>): string | null {
  if (bindings === null) return null;
  const have = (k: string): string | null => bindings[k]?.[0]?.HostPort ?? null;
  const bolt = have('7687/tcp');
  const http = have('7474/tcp');
  if ((bolt !== null && bolt !== String(env.boltPort)) || (http !== null && http !== String(env.httpPort))) {
    return `the container ${env.container} already exists on bolt ${bolt ?? '?'} and http ${http ?? '?'}, and you asked for ${env.boltPort} and ${env.httpPort}: starting it would recreate it on other ports under whatever uses it now. Nothing was started. Ask for the ports it has (DRAGSILK_DB_BOLT_PORT and DRAGSILK_DB_HTTP_PORT), or remove the container first (docker rm -v ${env.container}) and start again.`;
  }
  return null;
}

export async function checkPorts(env: DbEnv): Promise<void> {
  const ours = await publishedPorts(env.container);
  for (const port of [env.boltPort, env.httpPort]) {
    if (await portFree(port)) continue;
    if (ours.includes(`127.0.0.1:${port}->`)) continue;
    throw new Error(`port ${port} on this computer is held by something that is not the container ${env.container}. Stop that program or choose other ports; nothing was started.`);
  }
}

/** A container that keeps restarting will never answer: say why now instead of after the timeout. */
async function containerProblem(name: string): Promise<string | null> {
  try {
    const { stdout } = await run('docker', ['inspect', '-f', '{{.State.Status}}', name]);
    const status = stdout.trim();
    if (status === 'running' || status === 'created') return null;
    const logs = await run('docker', ['logs', '--tail', '5', name]).then((r) => `${r.stdout}${r.stderr}`.trim().split('\n').slice(-3).join(' | '));
    return `the container ${name} is ${status}: ${logs}`;
  } catch {
    return null;
  }
}

async function waitForBolt(env: DbEnv, seconds: number): Promise<void> {
  const auth = readAuthFile(env.authFile);
  const driver = makeDriver(`bolt://127.0.0.1:${env.boltPort}`, auth);
  const until = Date.now() + seconds * 1000;
  try {
    for (;;) {
      try {
        await driver.verifyConnectivity();
        return;
      } catch (e) {
        if (isAuthRefused(e)) throw new Error(refusedPasswordText(env));
        const problem = Date.now() > until - (seconds - 15) * 1000 ? await containerProblem(env.container) : null;
        if (problem) throw new Error(problem);
        if (Date.now() > until) throw new Error(`the database did not answer on port ${env.boltPort} within ${seconds} seconds (docker logs ${env.container})`);
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  } finally {
    await driver.close();
  }
}

/**
 * R5-8: the database refused this data home's password. It is another installation's database (a data home at the path of a deleted one, an
 * --adopt-volume of another home's volume), or this data home lost its password file: either way its volume may hold the only copy of records.
 */
export function refusedPasswordText(env: Pick<DbEnv, 'authFile' | 'container' | 'homeDir'>): string {
  const copy = containerCopyPath(env.authFile);
  const differs = existsSync(copy) && existsSync(env.authFile) && readFileSync(copy, 'utf8') !== readFileSync(env.authFile, 'utf8');
  return `the database refused the password in ${env.authFile}: it is another installation's database, or this data home lost the password file it was made with. Do not remove the volume ${env.container}-data: it may hold the only copy of that database's records. Put back the password file that opened it${differs ? ` (its copy ${copy} holds another password, perhaps that one: cp -p ${copy} ${env.authFile} && chmod 600 ${env.authFile})` : ''}, from a backup of this data folder, then run pnpm db:up again. Before you ever remove that volume, check that what you need is elsewhere: ${join(env.homeDir, 'export', 'graph.jsonl')} and the backup folder's graph/ files (dragsilk restore-graph reads them).`;
}

/** The environment `docker compose` runs with for this data home (the names, ports and folders db/compose.yml reads). */
const composeEnv = (env: DbEnv): NodeJS.ProcessEnv => ({
  ...process.env,
  DRAGSILK_DB_CONTAINER: env.container,
  DRAGSILK_DB_BOLT_PORT: String(env.boltPort),
  DRAGSILK_DB_HTTP_PORT: String(env.httpPort),
  DRAGSILK_SECRETS_DIR: env.secretsDir,
  DRAGSILK_DATA_HOME: realish(env.homeDir),
});

/**
 * DRAGSILK_COMPOSE_OVERRIDE (review 5): an override can change any mount of the service, so the attach check (R3-4: an existing volume is
 * attached only when this data home's record or note names it) is made on the EFFECTIVE configuration (`docker compose config`, which merges the
 * files, `include`, `extends` and YAML anchors as `up` does): no named volume other than this data home's `<container>-data`, no folder of this
 * computer at /data, no `volumes_from`. The tests' override (no volume, /data on tmpfs) passes. null: fine.
 */
export async function overrideVolumeProblem(env: DbEnv): Promise<string | null> {
  if (!env.composeOverride) return null;
  const what = `DRAGSILK_COMPOSE_OVERRIDE (${env.composeOverride})`;
  type Svc = { volumes?: { type?: string; source?: string; target?: string }[]; volumes_from?: unknown[]; labels?: unknown; container_name?: unknown; ports?: unknown };
  type Cfg = { services?: Record<string, Svc>; volumes?: Record<string, { name?: string; external?: boolean }> };
  const config = async (files: string[]): Promise<Cfg> => JSON.parse((await run('docker', ['compose', ...files.flatMap((f) => ['-f', f]), '-p', env.project, 'config', '--format', 'json'], { env: composeEnv(env) })).stdout) as Cfg;
  let cfg: Cfg;
  let plain: Cfg;
  try {
    plain = await config([env.composeFile]);
    cfg = await config([env.composeFile, env.composeOverride]);
  } catch (e) {
    return `${what} cannot be read by docker compose (${String((e as { stderr?: string }).stderr ?? (e as Error).message).trim().split('\n').slice(-1)[0]}). Nothing was touched.`;
  }
  // C5-3: what ties the database to this data home stays as db/compose.yml makes it: the services, the named volume (its name, driver, options,
  // external), and the service's labels (the data-home label), container name and ports
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  if (!same(Object.keys(cfg.services ?? {}).sort(), Object.keys(plain.services ?? {}).sort())) return `${what} adds or removes a service: only the database service of db/compose.yml may run. Nothing was touched.`;
  for (const [k, v] of Object.entries(cfg.volumes ?? {})) if (!same(v, plain.volumes?.[k])) return `${what} changes the volume ${k} (its name, driver, driver_opts or external): the records of this data home are only ever kept in the volume db/compose.yml makes. Nothing was touched.`;
  for (const [name, svc] of Object.entries(cfg.services ?? {})) {
    for (const key of ['labels', 'container_name', 'ports'] as const) if (!same(svc[key], plain.services?.[name]?.[key])) return `${what} changes the service's ${key} (service ${name}): the data-home label, the container's name and its ports come from this data home only. Nothing was touched.`;
  }
  const own = `${env.container}-data`;
  for (const [name, svc] of Object.entries(cfg.services ?? {})) {
    if ((svc.volumes_from ?? []).length > 0) return `${what} gives the service ${name} the volumes of another container (volumes_from): it could attach another installation's records. Nothing was touched.`;
    for (const v of svc.volumes ?? []) {
      if (v.type === 'volume') {
        const real = cfg.volumes?.[v.source ?? '']?.name ?? v.source ?? '(anonymous)';
        if (v.source && real !== own) return `${what} mounts the volume ${real} at ${v.target ?? '?'} (service ${name}): only this data home's ${own} may be attached (it could be another installation's records). Nothing was touched.`;
      } else if (v.type === 'bind' && (v.target === '/data' || (v.target ?? '').startsWith('/data/'))) {
        return `${what} mounts the folder ${v.source ?? '?'} of this computer at ${v.target} (service ${name}): the database's records are never put on a folder an override names. Nothing was touched.`;
      }
    }
  }
  return null;
}

/** Does this password open the database on `port` now? (true / false; null = nothing answers there) */
async function passwordOpens(port: number, authFile: string | Auth): Promise<boolean | null> {
  const driver = makeDriver(`bolt://127.0.0.1:${port}`, typeof authFile === 'string' ? readAuthFile(authFile) : authFile);
  try {
    await driver.verifyConnectivity();
    return true;
  } catch (e) {
    return isAuthRefused(e) ? false : null;
  } finally {
    await driver.close();
  }
}

/** N-3: the refusal when the running database's mark is another data home's; `labelled` false (adopted): also when it has no mark (null: proven). */
async function markerOf(env: DbEnv, labelled: boolean): Promise<string | null> {
  const driver = makeDriver(`bolt://127.0.0.1:${env.boltPort}`, readAuthFile(env.authFile));
  try {
    const m = await readHomeMarker(driver);
    const what = `the database of ${env.container}`;
    return labelled ? markerProblem(m, env.homeDir, { what }) : ownMarkProblem(m, env.homeDir, what);
  } finally {
    await driver.close();
  }
}

/**
 * N-4: what --recreate does first with the container: `check` the password on the running database, `start` a stopped one first (with
 * `docker start`, nothing else) so its password can be checked, or a refusal (its password file is gone, so it cannot start).
 */
export function recreateStep(c: Pick<ContainerFacts, 'status'>, mount: { gone: boolean; source: string; text: string } | null): 'check' | 'start' | string {
  if (c.status === 'running') return 'check';
  // R3-9: the same one way on as db:up's (the container can neither start nor be proven without that file); it is not recreated
  if (mount?.gone) return `it is not recreated: ${mount.text}`;
  return 'start';
}

/**
 * R5-10: the main password file is gone while this data home already has a database: a new password would not open it, and writing it would
 * overwrite the copy the container reads, the only other copy of the old one. `why`: what is known of the copy.
 */
export function lostPasswordText(env: Pick<DbEnv, 'authFile' | 'container' | 'homeDir'>, has: string, why: 'gone' | 'refused' | 'down', touched?: string): string {
  const copy = containerCopyPath(env.authFile);
  const state = why === 'gone' ? `Its copy ${copy} is gone too.` : why === 'refused' ? `Its copy ${copy} does not open the database either.` : `The database does not answer, so its copy ${copy} cannot be checked: start it (docker start ${env.container}) and run pnpm db:up again.`;
  return `the password file ${env.authFile} is gone, but this data home already has a database (${has}): a new password would not open it, so none is made and no password file is written. ${touched || 'Nothing was touched.'} ${state} The way on: put the file back from a backup of this data folder (a copy of its .secrets/ kept elsewhere, Time Machine), then run pnpm db:up again; if no copy of the password is left, restore the records into a new data home folder (docs/install.md, "Restore the records": from ${join(env.homeDir, 'export', 'graph.jsonl')} or the backup folder's graph/ files). Do not remove the volume ${env.container}-data: it holds the records.`;
}

/** N-9: compose failed. After --recreate removed the old container, say that the volume keeps the records and the one command that recovers. */
export function composeFailedText(container: string, stderr: string, removedOnVolume: string | null): string {
  const base = `docker compose could not start ${container}: ${stderr}`;
  return removedOnVolume === null ? base : `${base}. The old container was removed; the volume ${removedOnVolume} keeps the records: run pnpm db:up again (without --recreate) to make the container on it.`;
}

/** R3-3: compose made no container of this name for this data home: another start made one in the same project meanwhile. */
export const composeRacedText = (env: Pick<DbEnv, 'container' | 'project'>): string =>
  `docker compose made no container ${env.container} for this data home: the compose project ${env.project} holds another container, made by another start at the same moment. Nothing was removed (db:up never replaces a container of the project). Each data home has its own project: unset DRAGSILK_DB_PROJECT, or name a project of your own.`;

/**
 * --recreate (F-4): remove this data home's container (never its volume) so compose makes it again on the same volume with this data home's label
 * and password file. Refused unless the records are sure to stay: the container keeps them in the volume compose will attach, and this data home's
 * password opens that database, always checked on the running database (a stopped container is started first, N-4). Returns the volume.
 */
async function recreate(c: ContainerFacts, env: DbEnv, log: (s: string) => void): Promise<string> {
  const volume = dataVolumeOf(c);
  if (volume !== `${env.container}-data`) throw new Error(`the container ${env.container} keeps its records in ${volume ?? 'no named volume'}, not in ${env.container}-data, which a new container would use: it is not recreated. Nothing was touched.`);
  if (!existsSync(env.authFile)) throw new Error(`this data home has no password file ${env.authFile}: the container is not recreated (the new one could not open the database). Nothing was touched.`);
  const step = recreateStep(c, secretMountProblem(c, env));
  if (step !== 'check' && step !== 'start') throw new Error(step);
  let ok: boolean | null;
  if (step === 'start') {
    log(`the container ${env.container} is stopped: starting it (docker start, nothing else) so that this data home's password is checked before anything is removed`);
    await run('docker', ['start', env.container]);
    ok = null;
    for (const until = Date.now() + 180_000; ok === null && Date.now() < until; ) {
      ok = await passwordOpens(env.boltPort, env.authFile);
      if (ok === null) await new Promise((r) => setTimeout(r, 1000));
    }
  } else ok = await passwordOpens(env.boltPort, env.authFile);
  const back = async (): Promise<string> => (step === 'start' ? ` ${await stopAgain(env)}` : '');
  if (ok === false) throw new Error(`the password in ${env.authFile} does not open the database of ${env.container}: it is not recreated. Nothing was touched.${await back()}`);
  if (ok === null) throw new Error(`the database of ${env.container} does not answer on bolt ${env.boltPort}, so its password cannot be checked: wait until it is up and run again. Nothing was touched.${await back()}`);
  // integrator: a container labelled for this data home is proven by its label (and refused when marked for another); an adopted one needs its mark
  const theirs = await markerOf(env, labelledForHome(c, env));
  if (theirs) throw new Error(`${theirs}${await back()}`);
  log(`recreating ${env.container} on the volume ${volume} (the records stay): docker stop, docker rm -v (the container and its anonymous volumes; the named volume stays), compose up`);
  await run('docker', stopArgs(env.container));
  await run('docker', ['rm', '-v', env.container]);
  return volume;
}

/** R3-3: db:up holds the lock of its compose project and of its data home for the whole run, so no other start checks or creates meanwhile. */
export async function dbUp(env: DbEnv, log: (s: string) => void, opts: DbUpOptions = {}): Promise<void> {
  const release = await holdDbLocks(env, log);
  try {
    await dbUpLocked(env, log, opts);
  } finally {
    release();
  }
}

export interface DbUpOptions {
  seed?: boolean;
  recreate?: boolean;
  prepare?: () => void;
  /** R3-4: `--adopt-volume <name>`: attach this existing volume that no record or note of this data home names (proven after, or undone). */
  adoptVolume?: string;
}

async function dbUpLocked(env: DbEnv, log: (s: string) => void, opts: DbUpOptions): Promise<void> {
  // ---- every refusal first: nothing is made in the data home and no container is touched before these pass (F-3, F-11, F-12) ----
  let c = await inspectContainer(env.container);
  const notYours = containerOwnerProblem(c, env);
  if (notYours) throw new Error(notYours);
  const elsewhere = ownContainerProblem(await labelledContainers(env.homeDir), env);
  if (elsewhere) throw new Error(elsewhere);
  const wrongProject = projectProblem(await projectContainers(env.project), c, env);
  if (wrongProject) throw new Error(wrongProject);
  const other = containerPortProblem(c?.bindings ?? null, env);
  if (other) throw new Error(other);
  await checkPorts(env);
  const mount = c ? secretMountProblem(c, env) : null;
  if (opts.recreate && !c) throw new Error(`there is no container ${env.container} to recreate: run pnpm db:up without --recreate`);
  // a stopped container whose password file is gone cannot start; a running one runs on (R4-2: a moved data home): it is said, and --recreate fixes it
  if (mount?.gone && !opts.recreate && c?.status !== 'running') throw new Error(mount.text);
  // N-2: a new container on a new volume is an empty database: never for a data home that already holds records
  const volume = `${env.container}-data`;
  const volumeThere = !c && (await volumeExists(volume));
  // R4-4: --no-seed asks for an empty database on purpose, for a restore (README "Restore"): it is made even when the data home holds records.
  // That is safe: the database gets no mark and no fixed nodes, the server refuses a database with no mark and one with no records while the
  // export holds some (emptyDatabaseProblem), and restore-graph fills only an empty database
  let forRestore = false;
  if (!c && !volumeThere) {
    const fresh = freshDatabaseProblem(await homeHolds(env.homeDir), env.homeDir, env.container, noteMovedFrom(env.homeDir), { recorded: env.containerFrom === 'record' });
    if (fresh && opts.seed !== false) throw new Error(fresh);
    forRestore = fresh !== null;
  }
  // R3-4: an existing volume is attached only when this data home's record or note names it, or the command names it
  const attach = volumeThere ? attachProblem(env, volume, opts.adoptVolume ?? null) : null;
  if (attach) throw new Error(attach);
  // R4-1 (b): compose attaches an existing volume to the container it makes: when the database on it is then not proven to be this data home's
  // (its password, its mark), that container is removed again (never the volume), whatever allowed the attach (record, note or --adopt-volume)
  const undoIfUnproven = volumeThere;
  const overridden = await overrideVolumeProblem(env);
  if (overridden) throw new Error(overridden);
  // R5-10: a new password is made only for a data home that has no database at all (no container, volume, adoption record or volume note)
  const has = [c ? `the container ${env.container}` : '', volumeThere ? `the volume ${volume}` : '', env.containerFrom === 'record' ? 'its database.json' : '', ownNote(env.homeDir) ? 'its .db-volume.json' : ''].filter(Boolean).join(', ');
  let restore = false;
  if (!existsSync(env.authFile) && has !== '') {
    const copy = containerCopyPath(env.authFile);
    const auth = existsSync(copy) ? parseAuthText(readFileSync(copy, 'utf8')) : null;
    if (!existsSync(copy)) throw new Error(lostPasswordText(env, has, 'gone'));
    if (auth === null) throw new Error(lostPasswordText(env, has, 'refused'));
    // a running database is asked now; a stopped one is asked once it runs (the restored file is taken away again when it refuses it)
    if (c?.status === 'running') {
      const ok = await passwordOpens(env.boltPort, auth);
      if (ok !== true) throw new Error(lostPasswordText(env, has, ok === false ? 'refused' : 'down'));
    }
    restore = true;
  }
  let restoredOk = false;
  const undoRestore = (e: unknown): never => {
    if (restore && !restoredOk) {
      rmSync(env.authFile, { force: true }); // the same bytes as the copy, which stays: nothing is lost
      if (isAuthRefused(e) || /refused the password/.test(String((e as Error).message))) {
        throw new Error(lostPasswordText(env, has, 'refused', startedToAsk ? `db:up had started ${env.container} only to check the password: it was stopped again.` : (e as Error).message.includes('db:up removed the container') ? `db:up removed the container ${env.container} it had made to check the password; the volume ${volume} was not touched.` : undefined));
      }
    }
    throw e;
  };
  // check 5 LOW: a stopped container this run starts only to ask the restored password is stopped again when it is refused
  const startedToAsk = restore && c !== null && c.status !== 'running';
  // ---- then make what is missing ----
  opts.prepare?.();
  const config = loadConfig(env.configPath);
  if (restore) {
    restoreFromCopy(env.authFile);
    log(`restored the password file ${env.authFile} from its copy ${containerCopyPath(env.authFile)}${c?.status === 'running' ? ' (it opens the database)' : ' (the database is asked with it next)'}; no new password was made`);
  } else if (has === '' && ensureAuthFile(env.authFile)) log(`made the password file ${env.authFile} (private; not shown)`);
  let removedOn: string | null = null;
  if (opts.recreate && c) {
    removedOn = await recreate(c, env, log);
    c = null;
  } else if (mount?.gone) log(`note: the container ${env.container} runs, but it reads its password file from ${mount.source}, which is gone: once it is stopped it cannot start again. Run pnpm db:up --recreate now, while it runs (it makes it again on the same volume with this data home's password file and label; the records stay).`);
  else if (mount) log(mount.text);
  // a new database is made with the copy: it must be the main file's; for an existing one a copy that differs waits for the main file's proof
  const fresh = !c && !volumeThere; // also after --recreate, which proved the main file on the database before it removed the container
  const copyState = ensureContainerCopy(env.authFile, { overwrite: fresh });
  const onProven = (): void => {
    restoredOk = true;
    if (copyState === 'differs' && ensureContainerCopy(env.authFile, { overwrite: true }) === 'written') log(`the copy ${containerCopyPath(env.authFile)} held another password than ${env.authFile}, which opened the database: the copy was set to it`);
  };
  try {
  // an adopted container (no label) is started as it is: `compose up` would recreate it with the label
  const adopted = c !== null && !labelledForHome(c, env);
  const startedHere = adopted && c!.status !== 'running';
  const files = ['-f', env.composeFile, ...(env.composeOverride ? ['-f', env.composeOverride] : [])];
  try {
    if (startedHere) {
      log(`the container ${env.container} is stopped: starting it (docker start, nothing else) to prove that it is this data home's database`);
      await run('docker', ['start', env.container]);
    }
    // --no-recreate (R3-3): compose never removes or replaces an existing container of the project (in --recreate the old one is gone already)
    if (!adopted) await run('docker', ['compose', ...files, '-p', env.project, 'up', '-d', '--no-recreate'], { env: composeEnv(env) });
  } catch (e) {
    const err = e as { stderr?: string };
    throw new Error(composeFailedText(env.container, (err.stderr ?? '').trim().split('\n').slice(-3).join(' | '), removedOn));
  }
  // integrator: an adopted container is used only once its database is proven (this data home's password and mark); what db:up started only
  // to prove it is stopped again when the proof fails
  if (adopted) {
    const proof = await proveDatabase(env, 180_000);
    if (!proof.ok) throw new Error(`${proof.text} Nothing was set up.${startedHere ? ` ${await stopAgain(env)}` : ''}`);
  }
  if (!adopted) {
    const made = await inspectContainer(env.container);
    if (!made || !labelIsHome(made.labels[HOME_LABEL] ?? '', env.homeDir)) throw new Error(composeRacedText(env));
  }
  log(`container ${env.container} is up; waiting for bolt on 127.0.0.1:${env.boltPort}`);
  try {
    await waitForBolt(env, 180);
    onProven();
  } catch (e) {
    if (undoIfUnproven) throw new Error(`${(e as Error).message} ${await removeUnproven(env, volume)}`);
    if (removedOn === null) throw e;
    throw new Error(`${(e as Error).message} The container was made again by --recreate; the volume ${removedOn} keeps the records (nothing was removed from it). Put back the password file that opened it, then run pnpm db:up --recreate again (docs/move-to-data-home.md, "Going back").`);
  }
  const driver = makeDriver(`bolt://127.0.0.1:${env.boltPort}`, readAuthFile(env.authFile));
  try {
    if (undoIfUnproven) {
      const why = markerProblem(await readHomeMarker(driver), env.homeDir, { what: `the database in ${volume}`, touched: `db:up had attached it to the container ${env.container} it made just now.` });
      if (why) throw new Error(`${why} ${await removeUnproven(env, volume)}`);
    }
    // N-3, R3-2: a database marked for another data home is never set up or seeded for this one; one with no mark gets this one's
    // --no-seed keeps the database empty for a restore (the export never carries a mark): the next db:up marks it, and the server waits for that
    // R5-4: the empty, unmarked database of a restore is not marked or seeded by a db:up that seeds (pnpm start): the restore comes first
    if (opts.seed !== false && (await readHomeMarker(driver)) === null && (await databaseRecords(driver)) === 0) {
      const holds = await homeHolds(env.homeDir);
      if (holds !== null) throw new Error(restoreFirstText(env.homeDir, env.container, env.boltPort, holds));
    }
    if (await markForHome(driver, env.homeDir, `the database of ${env.container}`, { write: opts.seed !== false })) log(`marked the database for this data home (${env.homeDir}): every other data home is refused by it`);
    const n = await applyConstraints(driver);
    if (forRestore) log(`an empty database for a restore: ${n} constraints and indexes applied, nothing else (no mark, no fixed nodes). This data home holds records, so the server refuses this database until it holds them: dragsilk restore-graph ${join(realish(env.homeDir), 'export', 'graph.jsonl')} --into bolt://127.0.0.1:${env.boltPort} --yes-this-database (or a backup's graph/graph-<date>.jsonl when the export is older), then pnpm start`);
    else if (opts.seed === false) log(`database ready: ${n} constraints and indexes applied, no fixed nodes (a restore fills it)`);
    else {
      await seedFixedNodes(driver, { nextW: config.next_w });
      log(`database ready: ${n} constraints and indexes applied, fixed nodes seeded`);
    }
  } finally {
    await driver.close();
  }
  // proven: the adoption record names the container by its id: keep it pointing at the one compose made or started, after a recreate AND after
  // a plain db:up that remade it on the volume once a recreate had failed (L-2); keep it bound to this folder as it is spelled now (R4-2)
  const made = await inspectContainer(env.container);
  const rec = readDbRecord(env.homeDir);
  if (rec && rec.container === env.container && made && (made.id !== rec.container_id || !recordCurrent(rec, env.homeDir) || (rec.label_path !== undefined && labelledForHome(made, env)))) {
    const { label_path: _tie, ...rest } = rec;
    writeDbRecord(env.homeDir, labelledForHome(made, env) ? { ...rest, container_id: made.id } : { ...rec, container_id: made.id });
  }
  // R3-4: from now on this data home may attach its own volume again (its container removed by a recreate or by hand)
  if (!adopted && made) writeVolumeNote(env.homeDir, volume, { container: env.container, id: made.id });
  } catch (e) {
    if (startedToAsk && !restoredOk) await run('docker', stopArgs(env.container)).catch(() => undefined);
    undoRestore(e);
  }
}

/** A stopped container that this run started only to prove it, and the proof failed: stop it again (it is left as it was found). */
async function stopAgain(env: Pick<DbEnv, 'container'>): Promise<string> {
  await run('docker', stopArgs(env.container)).catch(() => undefined);
  return `db:up had started ${env.container} only to check it: it was stopped again.`;
}

/** --adopt-volume that was not proven: remove the container this run made on the volume (never the volume), so its own data home is not locked out. */
async function removeUnproven(env: DbEnv, volume: string): Promise<string> {
  // stopped first (R4-7: a kill would end the database on that volume uncleanly), then removed with its anonymous volumes; never the named one
  await run('docker', stopArgs(env.container)).catch(() => undefined);
  await run('docker', ['rm', '-f', '-v', env.container]).catch(() => undefined);
  return `db:up removed the container ${env.container} it had just made; the volume ${volume} was not touched.`;
}

if (import.meta.main) {
  try {
    const home = parseEnv(process.env);
    // a fresh data home gets its settings file from the example, but only after every refusal passed
    await dbUp(parseDbEnv(process.env), (s) => process.stdout.write(`db:up ${s}\n`), {
      seed: !process.argv.includes('--no-seed'),
      recreate: process.argv.includes('--recreate'),
      ...(process.argv.includes('--adopt-volume') ? { adoptVolume: process.argv[process.argv.indexOf('--adopt-volume') + 1] ?? '' } : {}),
      prepare: () => {
        for (const line of ensureHome(home)) process.stdout.write(`db:up ${line}\n`);
      },
    });
  } catch (e) {
    const issues = (e as { issues?: { path: PropertyKey[]; message: string }[] }).issues;
    process.stderr.write(`db:up: ${issues?.length ? issues.map((i) => `${i.path.map(String).join('.')}: ${i.message}`).join('; ') : e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  }
}
