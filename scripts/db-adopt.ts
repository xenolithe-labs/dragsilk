// pnpm db:adopt --container <name>: say ONCE that an existing database container, made before data homes (it has no `dragsilk.data-home`
// label), is this data home's. It proves that this data home's password opens the database (a stopped container is started with
// `docker start`, nothing else), refuses a database that another existing data home already adopted (N-3: the marker on its Meta node), then
// writes the marker and the adoption record `database.json` in the data home (container, compose project, ports, the container's id);
// `pnpm db:up`, `pnpm db:down` and the server then use those names and ports without any DRAGSILK_DB_* variable. It stops and recreates
// nothing, and never touches the volume. A container cannot be relabelled without recreating it, so the record is kept in the data home
// instead; `pnpm db:up --recreate` later remakes the container on the same volume with this data home's label and password file. A container
// already labelled for this data home only gets its record written again.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { dbDefaultsOf, parseEnv } from '../src/env.ts';
import { folderState, holdsHome, homeIdOf, homeIdsOf, namesHome, realish, sameFolder, SETTINGS_FILE, unreachableText } from '../src/home-id.ts';
import { Outbox } from '../src/cli/outbox.ts';
import { recordContainerOk, renamed } from '../src/renamed.ts';
import { readHomeMarker, writeHomeMarker } from '../src/db/home-marker.ts';
import { VOLUME_NOTE, writeVolumeNote } from './db-volume.ts';
import { readAuthFile } from '../src/db/auth.ts';
import { isAuthRefused, makeDriver } from '../src/db/driver.ts';
import { claimDatabase } from '../src/db/home-marker.ts';
import { readDbRecord, recordHomeProblem, writeDbRecord, dbRecordPath } from '../src/db/record.ts';
import { dataVolumeOf, HOME_LABEL, inspectContainer, labelIsHome, secretMountProblem, stopArgs } from './dbenv.ts';

const run = promisify(execFile);

export async function adopt(container: string, raw: NodeJS.ProcessEnv, say: (s: string) => void, o: { waitSeconds?: number } = {}): Promise<void> {
  // the record is read here, not by parseEnv: a record of the code before review 4 (no data home in it) may be written again after the proof
  const env = parseEnv(raw, { anyRecord: true });
  const had = readDbRecord(env.homeDir);
  // R4-1 (d): a record written for another folder: this folder is a copy (or was moved: --moved-from). Refused before anything is started.
  const foreign = had && (had.home_id !== undefined || had.home_path !== undefined) ? recordHomeProblem(had, env.homeDir) : null;
  if (foreign) throw new Error(foreign.replace('Nothing was touched.', 'Nothing was written or started.'));
  // a container keeps its name across the product's rename: an installation's old prefix (renamed.json) is one of the tracker's names too
  if (!recordContainerOk(container, renamed())) throw new Error(`${container} is not a container name of the tracker (it must start with dragsilk-${(renamed()?.container_prefixes ?? []).map((p) => ` or ${p}`).join('')})`);
  if (!existsSync(env.configPath)) throw new Error(`the data home ${env.homeDir} has no settings file yet: move the installation into it first (docs/move-to-data-home.md)`);
  const c = await inspectContainer(container);
  if (!c) throw new Error(`there is no container ${container}. Nothing was written.`);
  const label = c.labels[HOME_LABEL];
  // a container already labelled for this data home (made by db:up or --recreate) only gets its record written again (N-2: the record was removed)
  if (label && !labelIsHome(label, env.homeDir)) throw new Error(`the container ${container} belongs to another data home (${label}). Nothing was written.`);
  if (label) say(`the container ${container} is already labelled for this data home: its record is written again`);
  const have = had;
  if (have && have.container !== container) throw new Error(`this data home already adopted the container ${have.container} (${dbRecordPath(env.homeDir)}). Nothing was written.`);
  const bolt = Number(c.bindings['7687/tcp']?.[0]?.HostPort ?? NaN);
  const http = Number(c.bindings['7474/tcp']?.[0]?.HostPort ?? NaN);
  if (!Number.isInteger(bolt) || !Number.isInteger(http)) throw new Error(`the container ${container} publishes no bolt or http port: it is not a tracker database. Nothing was written.`);
  const project = c.labels['com.docker.compose.project'] || container;
  // N-3: this data home's password must open the database, and no other data home may have adopted it
  if (!existsSync(env.authFile)) throw new Error(`this data home has no password file ${env.authFile}: move the installation into it first (docs/move-to-data-home.md). Nothing was written.`);
  const mount = secretMountProblem(c, { container, secretsDir: `${env.homeDir}/.secrets` });
  let started = false;
  if (c.status !== 'running') {
    if (mount?.gone) throw new Error(`the container ${container} is stopped and reads its password file from ${mount.source}, which is gone, so it cannot start and its password cannot be checked. Put that file back (a copy of ${env.authFile}.container), then run this again. Nothing was written.`);
    say(`the container ${container} is stopped: starting it (docker start, nothing else) so that this data home's password can be checked`);
    await run('docker', ['start', container]);
    started = true;
  }
  // R4-1 (d): what db:adopt started only to check it is stopped again when the check fails (it is left as it was found)
  try {
    await proveAndClaim(container, bolt, env, o.waitSeconds ?? 180);
  } catch (e) {
    if (!started) throw e;
    await run('docker', stopArgs(container)).catch(() => undefined);
    throw new Error(`${(e as Error).message.replace('Nothing was touched.', 'Nothing was written.')} db:adopt had started ${container} only to check it: it was stopped again.`);
  }
  writeDbRecord(env.homeDir, { container, project, bolt_port: bolt, http_port: http, container_id: c.id, adopted_at: new Date().toISOString(), ...(have?.moved_from ? { moved_from: have.moved_from } : {}) });
  say(`adopted ${container} (compose project ${project}, bolt ${bolt}, http ${http}) for the data home ${env.homeDir}: written to ${dbRecordPath(env.homeDir)}; the database itself now names this data home (another data home cannot adopt it)`);
  say(`${started ? 'it was started; ' : ''}nothing was stopped or recreated; the volume was not touched`);
  if (mount) say(mount.text);
}

/** This data home's password opens the database, and no other existing data home claimed it: then it is marked for this data home. */
async function proveAndClaim(container: string, bolt: number, env: { authFile: string; homeDir: string }, waitSeconds: number): Promise<void> {
  const driver = makeDriver(`bolt://127.0.0.1:${bolt}`, readAuthFile(env.authFile));
  try {
    for (let until = Date.now() + waitSeconds * 1000; ; ) {
      try {
        await driver.verifyConnectivity();
        break;
      } catch (e) {
        if (isAuthRefused(e)) throw new Error(`the password in ${env.authFile} does not open the database of ${container}: it is not this data home's database, or its password file was not moved here. Nothing was written.`);
        if (Date.now() > until) throw new Error(`the database of ${container} does not answer on bolt ${bolt}, so its password cannot be checked (docker logs ${container}). Nothing was written.`);
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    await claimDatabase(driver, env.homeDir, `the database of ${container}`);
  } finally {
    await driver.close();
  }
}

/**
 * pnpm db:adopt --moved-from <old path> (review 4, R4-2): this data home is the folder that was at <old path>, moved or renamed there on
 * purpose. Every file that names a data home names <old path> until then (the database's mark, the adoption record, the volume note, the
 * container's label), so the folder is refused as a copy would be. This proves, before it writes anything:
 *   - <old path> is another folder than this one, and holds no data home any more (a copy's original is still there: refused);
 *   - the database <old path> used (its adoption record, now in this folder, or DRAGSILK_DB_CONTAINER, or the names derived from <old path>)
 *     is a container labelled for <old path>, or the unlabelled container whose id the record names;
 *   - this data home's password opens it, and its mark names <old path>.
 * Then it writes the record (container, ports, id, and `label_path`: the old label stays this data home's container until `pnpm db:up
 * --recreate` labels it anew), the volume note, and LAST this data home's mark on the database (R5-7: interrupted, it can be run again). A
 * stopped container is started for the proof and stopped again.
 * A change of case only on a file system that ignores case is the same folder: nothing to do.
 */
export async function movedFrom(oldArg: string, raw: NodeJS.ProcessEnv, say: (s: string) => void, o: { waitSeconds?: number; driveGone?: boolean } = {}): Promise<void> {
  const env = parseEnv(raw, { anyRecord: true });
  const here = realish(env.homeDir);
  const old = realish(oldArg);
  if (sameFolder(old, here)) throw new Error(`${old} is this data home itself (the same folder, perhaps under another spelling): a change of case or a link needs no step. Nothing was written.`);
  // C5-2: a folder on a drive that is not connected may be there still (a copy elsewhere must not take its database); --drive-gone says the
  // drive is gone for good (lost, broken, wiped), and then the move is proven by the database alone (its mark, the label or record, the password)
  if (folderState(old) === 'unreachable') {
    if (o.driveGone !== true) throw new Error(`${unreachableText(old)}. Nothing was written or started. Connect the drive and run this again: a folder that was moved leaves nothing behind there. If that drive is gone for good (lost, broken, wiped), say so: pnpm db:adopt --moved-from ${old} --drive-gone (the folder cannot be seen to be gone; the database's mark, its label or record and this folder's password still have to prove it).`);
    say(`--drive-gone: ${old} cannot be seen (its drive is not connected); it is taken as gone for good. If that drive comes back with the folder on it, that folder is refused as a copy.`);
  }
  if (holdsHome(old, SETTINGS_FILE)) throw new Error(`${old} still holds a data home (its settings file is there), so ${here} was not moved from it: ${here} is a copy of it. Nothing was written or started. Use ${old} (DRAGSILK_HOME=${old}); a folder that was moved leaves nothing behind.`);
  if (!existsSync(env.configPath)) throw new Error(`the data home ${here} has no settings file ${env.configPath}: it is not the folder that was moved. Nothing was written.`);
  if (!existsSync(env.authFile)) throw new Error(`this data home has no password file ${env.authFile}: a moved data home keeps its .secrets/. Nothing was written.`);
  const rec = readDbRecord(env.homeDir);
  if (rec && (rec.home_id !== undefined || rec.home_path !== undefined) && !namesHome({ id: rec.home_id, path: rec.home_path }, old) && !namesHome({ id: rec.home_id, path: rec.home_path }, env.homeDir)) {
    throw new Error(`the adoption record ${join(here, 'database.json')} was written for ${rec.home_path ?? rec.home_id}, neither for ${old} nor for ${here}. Nothing was written.`);
  }
  const container = rec?.container ?? raw['DRAGSILK_DB_CONTAINER'] ?? dbDefaultsOf(old).container;
  if (!recordContainerOk(container, renamed())) throw new Error(`${container} is not a container name of the tracker. Nothing was written.`);
  const c = await inspectContainer(container);
  if (!c) throw new Error(`there is no container ${container} (the database of ${old}), so nothing can prove that ${here} is that data home. Nothing was written. If its volume ${container}-data is still there, move the folder back to ${old}, run pnpm db:up there (it makes the container again), then move it and run this again.`);
  const label = c.labels[HOME_LABEL] ?? '';
  // a second move without a --recreate between: the label still names the first folder, which the record (written for <old>) ties by the id
  const tiedLabel = label !== '' && rec?.label_path !== undefined && labelIsHome(label, rec.label_path) && rec.container_id === c.id;
  // C5-1: a folder that claimed the database from <old> first and then ran --recreate (its label is on the container now): while it holds that
  // claim it is named with the way back; once it gave the claim back (db:adopt --undo: its record set aside as database.json.undone) its label
  // ties the container to <old> as the record of <old> would
  const claimer = label !== '' && !labelIsHome(label, old) && !tiedLabel ? claimOf(label, old, c.id) : null;
  if (claimer === 'holds') throw new Error(`the database of ${container} was claimed from ${old} by ${label}, which then made its container again (its label names it): it is that folder's database now, not this one's. Nothing was written or started. If ${label} is a copy of this folder and this folder is the one you use, give the database back: first DRAGSILK_HOME=${label} pnpm db:adopt --undo, then here: pnpm db:adopt --moved-from ${old}. If ${label} is the folder you use, use it (DRAGSILK_HOME=${label}).`);
  if (label !== '' && !labelIsHome(label, old) && !tiedLabel && claimer !== 'given-back') throw new Error(`the container ${container} is labelled for ${label}, not for ${old}. Nothing was written or started.`);
  if (label === '' && rec?.container_id !== c.id) throw new Error(`the container ${container} has no data-home label and no adoption record of ${old} names its id (${c.id.slice(0, 12)}): it is not proven to be the database of ${old}. Nothing was written or started.`);
  const bolt = Number(c.bindings['7687/tcp']?.[0]?.HostPort ?? NaN);
  const http = Number(c.bindings['7474/tcp']?.[0]?.HostPort ?? NaN);
  if (!Number.isInteger(bolt) || !Number.isInteger(http)) throw new Error(`the container ${container} publishes no bolt or http port. Nothing was written.`);
  const project = c.labels['com.docker.compose.project'] || container;
  const mount = secretMountProblem(c, { container, secretsDir: `${env.homeDir}/.secrets` });
  let started = false;
  if (c.status !== 'running') {
    if (mount?.gone) throw new Error(`the container ${container} is stopped and reads its password file from ${mount.source}, which is gone, so it cannot start. Put that file back (a copy of ${env.authFile}.container), then run this again. Nothing was written.`);
    say(`the container ${container} is stopped: starting it (docker start, nothing else) to prove it is the database of ${old}`);
    await run('docker', ['start', container]);
    started = true;
  }
  const stopAgain = async (): Promise<string> => {
    if (!started) return '';
    await run('docker', stopArgs(container)).catch(() => undefined);
    return ` db:adopt had started ${container} only to check it: it was stopped again.`;
  };
  const volume = dataVolumeOf(c);
  let carried = 0;
  let setAside = 0;
  const driver = makeDriver(`bolt://127.0.0.1:${bolt}`, readAuthFile(env.authFile));
  try {
    for (let until = Date.now() + (o.waitSeconds ?? 180) * 1000; ; ) {
      try {
        await driver.verifyConnectivity();
        break;
      } catch (e) {
        if (isAuthRefused(e)) throw new Error(`the password in ${env.authFile} does not open the database of ${container}: it is not the database this folder used at ${old}. Nothing was written.`);
        if (Date.now() > until) throw new Error(`the database of ${container} does not answer on bolt ${bolt} (docker logs ${container}). Nothing was written.`);
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    const m = await readHomeMarker(driver);
    // The container is tied to <old> already (its label, or the id the record of <old> names), and this folder's password opens it. Its mark:
    //  - names <old>: the plain move;
    //  - names this folder: R5-7, a run interrupted after its mark (the order of the code before review 5): finished now;
    //  - none, or a folder that holds no data home any more: R5-3, another folder claimed it first and gave it up (db:adopt --undo there), or
    //    was deleted after it claimed it: the same takeover db:adopt allows from a data home that no longer exists;
    //  - another folder that holds a data home: R5-3, it claimed the database first. Refused, naming it and the way back.
    // C5-1: only no mark (given back with --undo), the mark of <old>, or this folder's (R5-7): a mark naming any other folder, gone or not,
    // is another folder's completed claim, which a stale copy must never take over at that folder's next rename
    const markOk = m === null || namesHome({ id: m.id, path: m.path }, old) || namesHome({ id: m.id, path: m.path }, env.homeDir);
    if (!markOk && !holdsHome(m!.path, SETTINGS_FILE)) throw new Error(`the database of ${container} belongs to ${m!.path || `the data home with id ${m!.id}`} (its mark says so), not to ${old}: that folder claimed it. Nothing was written. If that folder was moved or renamed in turn, say so from where it is now: pnpm db:adopt --moved-from ${m!.path}; a copy of ${old} never takes it.`);
    if (!markOk) {
      const w = m!.path || `the data home with id ${m!.id}`;
      throw new Error(`the database of ${container} was claimed by ${w} (its mark names it, and ${w} holds a data home): it is that folder's database now, not this one's. Nothing was written. If ${w} is a copy of this folder (cp -a, a restore beside it) and this folder is the one you use, give the database back: first DRAGSILK_HOME=${w} pnpm db:adopt --undo (it takes that folder's mark off and sets its record aside), then here: pnpm db:adopt --moved-from ${old}. If ${w} is the folder you use, use it (DRAGSILK_HOME=${w}).`);
    }
    say(`proven: ${container} is the database of ${old}, and this folder's password opens it. Writing this folder (${here}) into ${dbRecordPath(env.homeDir)}, ${VOLUME_NOTE}, the outbox and the database's mark: from then on ${old}, if it comes back (the folder put back, a copy of it, its drive connected again), is refused as a copy.`);
    // R5-7: the files of this folder first, the database's mark last: a run that stops between them (a full disk, a kill) leaves the mark naming
    // <old>, so the same command run again does the rest (each write replaces its file whole, and none of them depends on the others)
    // R5-1: the folder this was, with the ids it had there (the mark's, proven above, and the ones its path gives): its queued calls are this one's
    const oldIds = [...new Set([...(m !== null && namesHome({ id: m.id, path: m.path }, old) ? [m.id] : []), ...homeIdsOf(old), ...(rec?.home_id !== undefined && namesHome({ path: rec.home_path }, old) ? [rec.home_id] : [])])];
    const movedFromList = [...(rec?.moved_from ?? []).filter((f) => !sameFolder(f.path, old)), { path: old, ids: oldIds }];
    writeDbRecord(env.homeDir, { container, project, bolt_port: bolt, http_port: http, container_id: c.id, adopted_at: rec?.adopted_at ?? new Date().toISOString(), ...(label !== '' ? { label_path: label } : {}), moved_from: movedFromList });
    if (volume === `${container}-data`) writeVolumeNote(env.homeDir, volume, { container, id: c.id });
    carried = await new Outbox(join(env.homeDir, 'outbox')).rehome(new Set(movedFromList.flatMap((f) => f.ids)), homeIdOf(env.homeDir));
    setAside = new Outbox(join(env.homeDir, 'outbox')).refusedLines().filter((l) => l.code === 'OTHER_HOME' && typeof l.home === 'string' && oldIds.includes(l.home)).length;
    await writeHomeMarker(driver, env.homeDir);
  } catch (e) {
    throw new Error(`${(e as Error).message}${await stopAgain()}`);
  } finally {
    await driver.close();
  }
  const again = await stopAgain();
  say(`moved from ${old}: the database ${container} (bolt ${bolt}, http ${http}) is the database of this data home ${here} now; its mark, ${dbRecordPath(env.homeDir)}${volume === `${container}-data` ? ` and ${VOLUME_NOTE}` : ''} name this folder (id ${homeIdOf(env.homeDir)}).${again} The volume was not touched.`);
  say(`to undo this (for example when this folder is a copy and the folder you use is another one): pnpm db:adopt --undo here, then pnpm db:adopt --moved-from ${old} in the folder you use.`);
  if (carried > 0) say(`${carried} call${carried === 1 ? '' : 's'} queued in ${join(here, 'outbox')} before the move now name${carried === 1 ? 's' : ''} this data home: the server sends ${carried === 1 ? 'it' : 'them'} when it starts.`);
  if (setAside > 0) say(`${setAside} call${setAside === 1 ? '' : 's'} of ${old} ${setAside === 1 ? 'was' : 'were'} set aside earlier (outbox/refused.jsonl): dragsilk outbox --resend queues ${setAside === 1 ? 'it' : 'them'} again for this data home.`);
  if (mount?.gone) say(`NEXT, now: the container reads its password file from ${mount.source}, which went with the move, so once it is stopped it cannot start again. Run pnpm db:up --recreate while it runs: it makes the container again on the same volume with this data home's password file and label (the records stay).`);
  else if (label !== '') say(`the container still carries the label of ${old}; the record ties it to this data home by its id. pnpm db:up --recreate makes it again on the same volume with this data home's label (optional; the records stay).`);
}

/**
 * C5-1: does the folder `w`, whose label is on the container, hold a claim of the database it took from `old` (`holds`: its record names that
 * container and `old` in moved_from), or did it give that claim back (`given-back`: only its record set aside by --undo is there, and it names
 * them)? null: neither (the label is another folder's).
 */
function claimOf(w: string, old: string, containerId: string): 'holds' | 'given-back' | null {
  const read = (f: string): { container_id?: unknown; moved_from?: unknown } | null => {
    try {
      return JSON.parse(readFileSync(join(w, f), 'utf8')) as { container_id?: unknown; moved_from?: unknown };
    } catch {
      return null;
    }
  };
  const ties = (r: { container_id?: unknown; moved_from?: unknown } | null): boolean =>
    r !== null && r.container_id === containerId && Array.isArray(r.moved_from) && r.moved_from.some((x: unknown) => typeof (x as { path?: unknown }).path === 'string' && sameFolder((x as { path: string }).path, old));
  if (existsSync(join(w, 'database.json'))) return ties(read('database.json')) ? 'holds' : null;
  return ties(read('database.json.undone')) ? 'given-back' : null;
}

/**
 * pnpm db:adopt --undo (review 3, L-1): before going back to the code from before data homes, take this data home's mark off the database
 * (the old export would otherwise commit `dataHome` and `dataHomeId`, a private path, into the code repository). It proves first that the
 * database is this data home's (this data home's password opens it and its mark is this data home's; a stopped container is started for that
 * and stopped again), then removes the two properties and renames the record to `database.json.undone` (never deleted). Run with the server stopped.
 */
export async function unadopt(raw: NodeJS.ProcessEnv, say: (s: string) => void): Promise<void> {
  const env = parseEnv(raw);
  const rec = readDbRecord(env.homeDir);
  if (!rec) throw new Error(`this data home has no adoption record (${dbRecordPath(env.homeDir)}): there is nothing to undo. Nothing was changed.`);
  const c = await inspectContainer(rec.container);
  if (!c) throw new Error(`there is no container ${rec.container}. Nothing was changed.`);
  const started = c.status !== 'running';
  if (started) {
    say(`the container ${rec.container} is stopped: starting it (docker start, nothing else) to prove that it is this data home's database`);
    await run('docker', ['start', rec.container]);
  }
  const { proveDatabase } = await import('./db-proof.ts');
  const proof = await proveDatabase({ container: rec.container, boltPort: rec.bolt_port, authFile: env.authFile, homeDir: env.homeDir }, 180_000);
  if (!proof.ok) {
    if (started) await run('docker', stopArgs(rec.container)).catch(() => undefined);
    throw new Error(`${proof.text} Nothing was changed.${started ? ' (It was stopped again.)' : ''}`);
  }
  const driver = makeDriver(`bolt://127.0.0.1:${rec.bolt_port}`, readAuthFile(env.authFile));
  try {
    const { runOne } = await import('../src/db/access.ts');
    await runOne(driver, `MATCH (m:Meta {id: 'meta'}) REMOVE m.dataHome, m.dataHomeId`);
  } finally {
    await driver.close();
  }
  if (started) await run('docker', stopArgs(rec.container));
  const { renameSync } = await import('node:fs');
  renameSync(dbRecordPath(env.homeDir), `${dbRecordPath(env.homeDir)}.undone`);
  say(`the database of ${rec.container} no longer names a data home (its mark was removed); the record was renamed to ${dbRecordPath(env.homeDir)}.undone (nothing was deleted). The new code refuses this database until it is adopted again (pnpm db:adopt --container ${rec.container}).${started ? ' It was stopped again.' : ''}`);
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ args: process.argv.slice(2), options: { container: { type: 'string' }, undo: { type: 'boolean' }, 'moved-from': { type: 'string' }, 'drive-gone': { type: 'boolean' } }, strict: true });
    if (values['moved-from'] !== undefined) {
      await movedFrom(values['moved-from'], process.env, (s) => process.stdout.write(`db:adopt ${s}\n`), { driveGone: values['drive-gone'] === true });
      process.exit(0);
    }
    if (values.undo) {
      await unadopt(process.env, (s) => process.stdout.write(`db:adopt ${s}\n`));
      process.exit(0);
    }
    if (!values.container) {
      process.stderr.write('usage: pnpm db:adopt --container <name of the existing database container, e.g. dragsilk-neo4j> | --moved-from <the folder this data home was moved from> [--drive-gone] | --undo\n');
      process.exit(64);
    }
    await adopt(values.container, process.env, (s) => process.stdout.write(`db:adopt ${s}\n`));
  } catch (e) {
    process.stderr.write(`db:adopt: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  }
}
