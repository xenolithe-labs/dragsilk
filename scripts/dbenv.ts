// What `pnpm db:up` and `pnpm db:down` may be told by the environment (the tests start a throwaway copy this way).
import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { oldSecretsProblem, renamed } from '../src/renamed.ts';
import { dbDefaultsOf, dbPortsOf, homeOf, oldNameProblem, realish, recordConflict, repoRoot, SETTINGS_FILE } from '../src/env.ts';
import { readOwnDbRecord } from '../src/db/record.ts';
import { folderState, sameFolder, unreachableText } from '../src/home-id.ts';
import { defaultLockDir } from './db-lock.ts';

const Port = z.coerce.number().int().min(1024).max(65535);
const Schema = z.object({
  // the names come from the data home (dbNamesFor, or its adoption record) and the ports too (dbPortsOf), so two data homes never share a database
  DRAGSILK_DB_CONTAINER: z.string().regex(/^dragsilk-[a-z0-9-]+$/, 'must start with dragsilk-').optional(),
  DRAGSILK_DB_BOLT_PORT: Port.optional(),
  DRAGSILK_DB_HTTP_PORT: Port.optional(),
  DRAGSILK_DB_PROJECT: z.string().regex(/^dragsilk(-[a-z0-9]+)*$/, 'must be dragsilk or start with dragsilk-').optional(),
  DRAGSILK_SECRETS_DIR: z.string().min(1).optional(),
  DRAGSILK_COMPOSE_OVERRIDE: z.string().min(1).optional(),
  DRAGSILK_CONFIG: z.string().min(1).optional(),
  DRAGSILK_HOME: z.string().min(1).optional(),
  /** R3-3: the folder of the db:up locks (one per compose project and per data home); default /tmp/dragsilk-db-locks, one for the machine. */
  DRAGSILK_DB_LOCK_DIR: z.string().min(1).optional(),
});

export interface DbEnv {
  readonly container: string;
  readonly boltPort: number;
  readonly httpPort: number;
  readonly project: string;
  /** The data home this database belongs to: written on the container as a label, and checked before db:up or db:down touch an existing one. */
  readonly homeDir: string;
  /** The id of the unlabelled container this data home adopted (`pnpm db:adopt`, its record `database.json`), when that is the container named here. */
  readonly adoptedId: string | null;
  /**
   * R4-2: the data home the container's label still names after `pnpm db:adopt --moved-from` (the record's `label_path`): that container, with
   * the id the record names, is this data home's although its label is the old path (a label cannot change without a recreate).
   */
  readonly labelTie: string | null;
  /** Where the container name came from: the adoption record, DRAGSILK_DB_CONTAINER, or the data home's path (`dbNamesFor`). */
  readonly containerFrom: 'record' | 'env' | 'derived';
  readonly secretsDir: string;
  readonly authFile: string;
  readonly composeFile: string;
  readonly composeOverride: string | null;
  readonly configPath: string;
  /** R3-3: where db:up takes its locks (scripts/db-lock.ts). */
  readonly lockDir: string;
}

/**
 * The container, its volume and its compose project come from the data home, so two checkouts with two data homes never share or replace each
 * other's database (compose replaces a container of the same project and service). Every data home, the default `~/.dragsilk` included, gets
 * `dragsilk-db-<6 hex of the home's real path>` (`dbDefaultsOf`, the same hash as its ports). An explicit DRAGSILK_DB_CONTAINER or
 * DRAGSILK_DB_PROJECT wins; a project that is not given follows the container name.
 */
export function dbNamesFor(homeDir: string, container?: string, project?: string): { container: string; project: string } {
  // R3-4: no data home (the default one included) maps onto historical names: an existing installation is tied only by its adoption record
  const c = container ?? dbDefaultsOf(homeDir).container;
  return { container: c, project: project ?? c };
}

export function parseDbEnv(raw: NodeJS.ProcessEnv): DbEnv {
  const bad = oldNameProblem(raw);
  if (bad) throw new Error(bad);
  if (raw['DRAGSILK_ADOPT_CONTAINER'] !== undefined) throw new Error('DRAGSILK_ADOPT_CONTAINER is no longer read: say once that a container is yours with "pnpm db:adopt --container <name>" (docs/move-to-data-home.md).');
  const e = Schema.parse(raw);
  const home = homeOf(raw);
  // the adoption record names the container, project and ports of a database made before data homes; other names in the environment are refused (N-1)
  const useRec = readOwnDbRecord(home);
  const conflict = recordConflict(raw, home, useRec);
  if (conflict) throw new Error(conflict);
  const names = useRec ? { container: useRec.container, project: e.DRAGSILK_DB_PROJECT ?? useRec.project } : dbNamesFor(home, e.DRAGSILK_DB_CONTAINER, e.DRAGSILK_DB_PROJECT);
  // An override file can change the volume or the ports of any service: never for the real database.
  // A real database is one this home adopted (its record) or one of this installation's old containers (renamed.json): no fixed name is real.
  if (e.DRAGSILK_COMPOSE_OVERRIDE && (useRec !== null || (renamed()?.containers ?? []).includes(names.container))) throw new Error(`DRAGSILK_COMPOSE_OVERRIDE is only for a throwaway container: it is refused for ${names.container}`);
  const secretsDir = resolve(e.DRAGSILK_SECRETS_DIR ?? join(home, '.secrets'));
  // a password file still under its old name: db:up would make NEW passwords that do not open the volume (renamed.ts)
  const oldSecrets = oldSecretsProblem(secretsDir, renamed());
  if (oldSecrets) throw new Error(oldSecrets);
  const ports = dbPortsOf(raw, home, useRec);
  return Object.freeze({
    container: names.container,
    boltPort: ports.boltPort,
    httpPort: ports.httpPort,
    project: names.project,
    homeDir: home,
    adoptedId: useRec?.container_id ?? null,
    labelTie: useRec?.label_path ?? null,
    containerFrom: useRec ? 'record' : e.DRAGSILK_DB_CONTAINER !== undefined ? 'env' : 'derived',
    secretsDir,
    // the new volume has its own password file: old code, which opens .secrets/neo4j-auth, is refused by the new container (H3)
    authFile: join(secretsDir, 'dragsilk-neo4j-auth'),
    composeFile: join(repoRoot, 'db', 'compose.yml'),
    composeOverride: e.DRAGSILK_COMPOSE_OVERRIDE ? resolve(e.DRAGSILK_COMPOSE_OVERRIDE) : null,
    configPath: resolve(e.DRAGSILK_CONFIG ?? join(home, SETTINGS_FILE)),
    lockDir: resolve(e.DRAGSILK_DB_LOCK_DIR ?? defaultLockDir()),
  });
}

/**
 * R4-7: how long `docker stop` lets Neo4j shut down before it kills it. Measured on 31 Dec with neo4j:5-community: the default stop killed
 * it after about 1 s (exit 137, an unclean shutdown); with 60 s it stopped by itself in about 11 s (exit 0, "Stopped."). Every stop of the
 * tracker's database passes it (an adopted container made before data homes has no stop timeout of its own); db/compose.yml sets the same
 * as `stop_grace_period` for a `docker stop` by hand.
 */
export const STOP_SECONDS = 60;
/** The arguments of `docker stop` for the tracker's database container. */
export const stopArgs = (name: string): string[] => ['stop', '-t', String(STOP_SECONDS), name];

/** The label key `db/compose.yml` puts on the container. */
export const HOME_LABEL = 'dragsilk.data-home';
const PROJECT_LABEL = 'com.docker.compose.project';
/** Where the container reads its password file (compose `secrets`). */
const SECRET_TARGET = '/run/secrets/neo4j_auth';

/** Is this label the data home? The same folder (`sameFolder`): a symlink spelling, a change of case where the file system ignores it (R5-2). */
export const labelIsHome = (label: string, homeDir: string): boolean => sameFolder(label, homeDir);

/** What `docker inspect` says about a container, for the guards (no environment, no secret). */
export interface ContainerFacts {
  id: string;
  status: string;
  labels: Record<string, string>;
  mounts: { Type?: string; Name?: string; Source?: string; Destination?: string }[];
  bindings: Record<string, { HostPort?: string }[] | null>;
}

/** The facts of an existing container, or null when there is no such container. */
export async function inspectContainer(name: string): Promise<ContainerFacts | null> {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  try {
    const { stdout } = await promisify(execFile)('docker', ['inspect', '--type', 'container', '-f', '{{json .Id}}|{{json .State.Status}}|{{json .Config.Labels}}|{{json .Mounts}}|{{json .HostConfig.PortBindings}}', name]);
    const [id, status, labels, mounts, bindings] = stdout.trim().split('|').map((p) => JSON.parse(p) as unknown);
    return { id: String(id), status: String(status), labels: (labels ?? {}) as Record<string, string>, mounts: (mounts ?? []) as ContainerFacts['mounts'], bindings: (bindings ?? {}) as ContainerFacts['bindings'] };
  } catch {
    return null;
  }
}

/** The names of every container (running or not) labelled for this data home, under any spelling of its path (N-2). */
export async function labelledContainers(homeDir: string): Promise<string[]> {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { stdout } = await promisify(execFile)('docker', ['ps', '-a', '--filter', `label=${HOME_LABEL}`, '--format', `{{.Names}}\t{{.Label "${HOME_LABEL}"}}`]);
  return stdout
    .split('\n')
    .map((l) => l.split('\t'))
    .filter(([n, label]) => n && label && labelIsHome(label, homeDir))
    .map(([n]) => n!.trim());
}

/** Does a Docker volume of this name exist? */
export async function volumeExists(name: string): Promise<boolean> {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  return promisify(execFile)('docker', ['volume', 'inspect', name]).then(() => true, () => false);
}

/**
 * The data home already has a container labelled for it under another name than the one this command would use (N-1, N-2): never make or
 * use a second database for it.
 */
export function ownContainerProblem(labelled: string[], env: Pick<DbEnv, 'container' | 'homeDir' | 'containerFrom'>): string | null {
  const others = labelled.filter((n) => n !== env.container);
  if (others.length === 0) return null;
  const x = others.join(', ');
  // R3-8: the label says this data home is right; only the name differs (a container renamed by hand, or another name given)
  const back = `If ${others[0]} is this data home's database under another name, rename it back: docker rename ${others[0]} ${env.container}`;
  if (env.containerFrom === 'env') return `this data home's database is the container ${x} (labelled for ${env.homeDir}); you named ${env.container}. Nothing was touched. One data home has one database: name it (DRAGSILK_DB_CONTAINER=${others[0]}), or ${back[0]!.toLowerCase()}${back.slice(1)}. If you meant a data home of your own, set DRAGSILK_HOME to it.`;
  // R5-6: directly under the root of a volume the derived name can change once the folder exists (its case is judged on the parent disk
  // first): renaming the container back is a dead end there (its volume and ports keep the old name); the adoption record works
  if (env.containerFrom === 'derived') return `this data home's database is the container ${x} (labelled for ${env.homeDir}), not ${env.container}, the name this data home gives it. Nothing was touched. ${atVolumeRoot(env.homeDir) ? `Write an adoption record for it` : `${back}; or write an adoption record for it`}: pnpm db:adopt --container ${others[0]}.`;
  return `this data home's database is the container ${x} (labelled for ${env.homeDir}), but its adoption record names ${env.container}. Nothing was touched. ${back}; or write the record again: pnpm db:adopt --container ${others[0]}.`;
}

/** Is the folder directly under the root of a volume (its parent is a mount point: another device than the parent's parent)? */
export function atVolumeRoot(home: string): boolean {
  try {
    const parent = dirname(realish(home));
    return parent !== dirname(parent) && statSync(parent).dev !== statSync(dirname(parent)).dev;
  } catch {
    return false;
  }
}

/** The names of every container (running or not) of a compose project. */
export async function projectContainers(project: string): Promise<string[]> {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { stdout } = await promisify(execFile)('docker', ['ps', '-a', '--filter', `label=${PROJECT_LABEL}=${project}`, '--format', '{{.Names}}']);
  return stdout.split('\n').map((s) => s.trim()).filter(Boolean);
}

/**
 * May this data home start or stop the container? `c` is the existing container (null: there is none). A container of another data home, or one
 * with no label that this data home did not adopt (`pnpm db:adopt`, checked by the container's id), is refused: a second checkout must never act
 * on another installation's database.
 */
export function containerOwnerProblem(c: Pick<ContainerFacts, 'id' | 'labels'> | null, env: Pick<DbEnv, 'container' | 'homeDir' | 'adoptedId'> & { labelTie?: string | null }): string | null {
  if (c === null) return null;
  const label = c.labels[HOME_LABEL] ?? '';
  if (label !== '') {
    if (labelIsHome(label, env.homeDir)) return null;
    // R4-2: the label of the folder this data home was moved from, on the container the record names by its id (db:adopt --moved-from)
    if (env.labelTie && labelIsHome(label, env.labelTie) && env.adoptedId === c.id) return null;
    const here = realish(env.homeDir);
    const state = folderState(label);
    const lead = state === 'gone' ? `${label} holds no data home any more: if this folder was moved or renamed from there on purpose, say so once: pnpm db:adopt --moved-from ${label}. Otherwise give` : state === 'unreachable' ? `${unreachableText(label)}. Otherwise give` : 'Give';
    return `the container ${env.container} belongs to another data home (${label}), not ${here}. Nothing was touched. ${lead} this data home its own database: unset DRAGSILK_DB_CONTAINER and DRAGSILK_DB_PROJECT (the names then follow the data home).`;
  }
  if (env.adoptedId === c.id) return null;
  if (env.adoptedId !== null) return `the container ${env.container} is not the one this data home adopted (its id changed: it was made again by something else). Nothing was touched. Look at it with "docker ps -a"; adopt it again only if it holds your records.`;
  return `the container ${env.container} exists but was not made for the data home ${env.homeDir} (it has no ${HOME_LABEL} label). Nothing was touched. If it is this data home's database (an installation from before data homes), say so once: pnpm db:adopt --container ${env.container} (docs/move-to-data-home.md). Otherwise unset DRAGSILK_DB_CONTAINER so this data home gets its own.`;
}

/**
 * `docker compose -p <project> up` removes or replaces any other container of that project (F-3): refuse when the project holds a container
 * that is not this one, and when this container belongs to another compose project.
 */
export function projectProblem(members: string[], c: Pick<ContainerFacts, 'labels'> | null, env: Pick<DbEnv, 'container' | 'project'>): string | null {
  const others = members.filter((n) => n !== env.container);
  if (others.length > 0) return `the compose project ${env.project} already holds the container ${others.join(', ')}, not ${env.container}: starting under the same project would remove or replace it. Nothing was touched. Unset DRAGSILK_DB_PROJECT (each data home has its own project) or name a project of your own.`;
  const has = c?.labels[PROJECT_LABEL];
  if (c && has && has !== env.project) return `the container ${env.container} belongs to the compose project ${has}, not ${env.project}. Nothing was touched. Unset DRAGSILK_DB_PROJECT, or adopt the container with pnpm db:adopt --container ${env.container}.`;
  return null;
}

/**
 * The container reads its password from a file that is not this data home's (F-4: a moved installation's container still mounts the OLD
 * `.secrets`). `gone` = that file no longer exists, so the container cannot start. `null` = it reads this data home's file, or it has no such mount.
 */
export function secretMountProblem(c: Pick<ContainerFacts, 'mounts'>, env: Pick<DbEnv, 'container' | 'secretsDir'>): { gone: boolean; source: string; text: string } | null {
  const m = c.mounts.find((x) => x.Destination === SECRET_TARGET);
  if (!m?.Source) return null;
  // N-10: Docker Desktop sometimes reports a bind mount of this computer's file as /host_mnt/<path>: the same file
  const source = m.Source.replace(/^\/host_mnt(?=\/)/, '');
  const want = join(env.secretsDir, 'dragsilk-neo4j-auth.container');
  if (realish(source) === realish(want)) return null;
  const gone = !existsSync(source);
  const fix = `run "pnpm db:up --recreate" from this data home: it remakes the container on the same volume (the records stay) with this data home's label and password file ${want}`;
  return {
    gone,
    source,
    // R3-9: a stopped container with its file gone can neither start nor be proven, so --recreate cannot help either: say only what works
    text: gone
      ? `the container ${env.container} reads its password file from ${source}, which is gone, so it cannot start and its password cannot be checked. Nothing was touched. The one way on: put that file back (it is the copy of the password the database was made with; if this data home's ${want} holds that password: mkdir -p ${dirname(source)} && cp -p ${want} ${source}), then run pnpm db:up again; once it runs, pnpm db:up --recreate moves it to this data home's file.`
      : `note: the container ${env.container} still reads its password file from ${source}, not from this data home. It works while that file exists; before you delete it, ${fix}.`,
  };
}

/** The volume the container keeps its records in (mounted at /data), or null. */
export const dataVolumeOf = (c: Pick<ContainerFacts, 'mounts'>): string | null => c.mounts.find((m) => m.Destination === '/data' && m.Type === 'volume')?.Name ?? null;
