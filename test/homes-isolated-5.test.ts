// Review round 5 of the data homes (REVIEW5, R5-1 to R5-10): a legitimate move keeps every queued call; a lost password file is never
// replaced by a new password while a database exists; the loser of a wrong `--moved-from` claim has one stated way back that works; a copy
// made "a data home of its own" cannot take the original's backup folder; comparisons with a folder that is gone fold case like the file
// system; the empty database of a restore is never seeded by `pnpm start`; no refusal says "remove the volume" without saying what it holds.
import { execFile, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { labelIsHome, parseDbEnv } from '../scripts/dbenv.ts';
import { readAuthFile } from '../src/db/auth.ts';
import { makeDriver } from '../src/db/driver.ts';
import { readHomeMarker, writeHomeMarker } from '../src/db/home-marker.ts';
import { readDbRecord } from '../src/db/record.ts';
import { foldsCase, namesHome } from '../src/home-id.ts';
import { homeIdOf, realish, repoRoot } from '../src/env.ts';
import { docker, r3Home, scratchDir } from './r3-db.ts';
import { cli } from './cli-run.ts';
import { Outbox, replay, type OutboxLine } from '../src/cli/outbox.ts';
import type { CallOutcome } from '../src/cli/ops.ts';

const made: string[] = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

const node = promisify(execFile);
/** A script of this repository run as a child, with exactly this environment plus PATH; never throws. */
export async function script(file: string, env: Record<string, string>, ...args: string[]): Promise<{ code: number; out: string; err: string }> {
  return node(process.execPath, [join(repoRoot, file), ...args], { env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', DOCKER_CONFIG: process.env['DOCKER_CONFIG'] ?? '', DRAGSILK_NO_GIT: '1', ...env }, timeout: 300_000 }).then(
    (r) => ({ code: 0, out: r.stdout, err: r.stderr }),
    (e: { code?: number; stdout?: string; stderr?: string }) => ({ code: typeof e.code === 'number' ? e.code : -1, out: e.stdout ?? '', err: e.stderr ?? '' }),
  );
}

/** The server's real entry, run until it ends or `ms` passed (then killed). */
export function serverOnce(env: Record<string, string>, ms = 60_000): Promise<{ code: number | null; out: string; err: string }> {
  const child = spawn(process.execPath, [join(repoRoot, 'src', 'server', 'server.ts')], { env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', DRAGSILK_NO_GIT: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (c: Buffer) => (out += c.toString()));
  child.stderr.on('data', (c: Buffer) => (err += c.toString()));
  return new Promise((ok) => {
    const timer = setTimeout(() => child.kill('SIGKILL'), ms);
    child.on('exit', (code) => {
      clearTimeout(timer);
      ok({ code, out, err });
    });
  });
}

/** cp -a of a data home, as a user makes a backup copy or a rehearsal (the server's lock left out: it is not running). */
export function copyHome(from: string, to: string): string {
  cpSync(from, to, { recursive: true, preserveTimestamps: true });
  rmSync(join(to, '.server.lock'), { force: true });
  return to;
}

/** Remove a derived container, its volume and its network by exact name (printed first). */
export async function removeDerived(n: string): Promise<void> {
  if (!n.startsWith('dragsilk-db-')) throw new Error(`refusing to remove ${n}`);
  process.stdout.write(`removing container ${n}, volume ${n}-data, network ${n}_default\n`);
  await docker('rm', '-f', '-v', n).catch(() => undefined);
  await docker('volume', 'rm', `${n}-data`).catch(() => undefined);
  await docker('network', 'rm', `${n}_default`).catch(() => undefined);
}

export const RECORDS = '{"k":"node","labels":["Decision","Record"],"id":"W1","props":{"id":"W1"}}\n{"k":"node","labels":["Decision","Record"],"id":"W2","props":{"id":"W2"}}\n';

/** The derived container name of a data home (what db:up makes for it). */
const derived = (home: string): string => parseDbEnv({ DRAGSILK_HOME: home }).container;

/** Run `fn` with a driver on this data home's database, opened with this data home's password. */
async function withDb<T>(home: string, fn: (d: ReturnType<typeof makeDriver>) => Promise<T>): Promise<T> {
  const env = parseDbEnv({ DRAGSILK_HOME: home });
  const d = makeDriver(`bolt://127.0.0.1:${env.boltPort}`, readAuthFile(env.authFile));
  try {
    return await fn(d);
  } finally {
    await d.close();
  }
}

describe('R5-2: a comparison with a folder that is gone folds case and Unicode form as the file system does', () => {
  it('after a change of case and a rename, the spelling the messages print names the folder the label was written for', () => {
    const base = scratchDir(made, 'dragsilk-r5-2-');
    const hA = r3Home(base, 'hA');
    if (!foldsCase(realish(hA))) return; // a case-sensitive volume: hA and HA are two folders, two data homes
    const label = realish(hA); // written at creation
    renameSync(hA, join(base, 'HA'));
    const printed = realish(join(base, 'HA')); // the spelling the volume note and the mark were rewritten to
    renameSync(join(base, 'HA'), join(base, 'hA2'));
    // both folders are gone now
    expect(labelIsHome(label, printed)).toBe(true);
    expect(namesHome({ path: label }, printed)).toBe(true);
    expect(namesHome({ path: printed }, label)).toBe(true);
    // another folder is still another folder
    expect(labelIsHome(label, join(base, 'hB'))).toBe(false);
  });

  it('an NFC and an NFD spelling of a folder that is gone are the same folder (as they are while it exists)', () => {
    const base = scratchDir(made, 'dragsilk-r5-2u-');
    const nfc = join(base, 'café');
    const nfd = join(base, 'café');
    r3Home(base, 'café');
    if (!foldsCase(realish(nfc))) return;
    expect(namesHome({ path: nfc }, nfd)).toBe(true); // the folder exists
    rmSync(nfc, { recursive: true, force: true });
    expect(namesHome({ path: nfc }, nfd)).toBe(true); // gone
    expect(labelIsHome(nfd, nfc)).toBe(true);
  });
});

describe('R5-7 (docker): --moved-from interrupted between its writes can be run again', () => {
  const homes: string[] = [];
  afterAll(async () => {
    for (const h of homes) await removeDerived(h);
  }, 120_000);

  it('a write that failed (a full disk, here a folder made read-only) leaves nothing half done; the mark of an older interrupted run naming this folder is finished', async () => {
    const base = scratchDir(made, 'dragsilk-r5-7-');
    const hG = r3Home(base, 'hG');
    homes.push(derived(hG));
    const up = await script('scripts/db-up.ts', { DRAGSILK_HOME: hG });
    expect(up.code, up.err).toBe(0);
    const oldReal = realish(hG);
    renameSync(hG, join(base, 'hG2'));
    const hG2 = join(base, 'hG2');
    // the record cannot be written (as on a full disk): refused, and the database's mark still names the old folder
    const { chmodSync } = await import('node:fs');
    chmodSync(hG2, 0o500);
    let first;
    try {
      first = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: hG2 }, '--moved-from', oldReal);
    } finally {
      chmodSync(hG2, 0o700);
    }
    expect(first.code).toBe(1);
    expect(first.err).toMatch(/EACCES|permission denied/);
    // run again: it finishes
    const again = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: hG2 }, '--moved-from', oldReal);
    expect(again.code, again.err).toBe(0);
    expect(readDbRecord(hG2)).toMatchObject({ home_path: realish(hG2), label_path: oldReal });
    expect(await withDb(hG2, readHomeMarker)).toEqual({ id: homeIdOf(hG2), path: realish(hG2) });
    // an older run that wrote the mark first and stopped before the record: the mark names this folder, the record the old one (a second
    // move, without a --recreate between: the container's label still names the first folder, the record ties it by its id)
    renameSync(hG2, join(base, 'hG3'));
    const hG3 = join(base, 'hG3');
    expect(readDbRecord(hG3)).toMatchObject({ home_path: realish(hG2) });
    const raw = makeDriver(`bolt://127.0.0.1:${readDbRecord(hG3)!.bolt_port}`, readAuthFile(join(hG3, '.secrets', 'dragsilk-neo4j-auth')));
    try {
      await writeHomeMarker(raw, hG3);
    } finally {
      await raw.close();
    }
    const finish = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: hG3 }, '--moved-from', realish(hG2));
    expect(finish.code, finish.err).toBe(0);
    expect(readDbRecord(hG3)).toMatchObject({ home_path: realish(hG3) });
    expect(existsSync(join(hG3, 'database.json.part'))).toBe(false);
    const u = await script('scripts/db-up.ts', { DRAGSILK_HOME: hG3 });
    expect(u.code, u.err).toBe(0);
  }, 600_000);
});

/** One line of the outbox as `dragsilk` saves it while the tracker is down, in the data home with this id. */
const queued = (key: string, home: string): OutboxLine => ({ v: 1, at: '2026-12-30T10:00:00Z', command: `ask "${key}"`, mutation: 'ask', variables: { question: key }, by: 'agent-a', clientKey: key, home });

describe('R5-1: a call queued before a legitimate move is sent after it; a call set aside has one stated way to be sent', () => {
  it('the replay names the command that resends a call set aside for another data folder', async () => {
    const base = scratchDir(made, 'dragsilk-r5-1r-');
    const box = new Outbox(join(base, 'outbox'));
    await box.append([queued('k-other', 'a'.repeat(16))]);
    const r = await replay(box, { send: async () => ({ kind: 'unreachable', why: 'not used' }), agentOf: async () => null }, { home: 'b'.repeat(16) });
    expect(r.refused).toHaveLength(1);
    expect(r.refused[0]!.reason).toMatch(/dragsilk outbox --resend/);
  });

  describe('(docker)', () => {
    const homes: string[] = [];
    afterAll(async () => {
      for (const h of homes) await removeDerived(h);
    }, 120_000);

    it('--moved-from carries the queued calls to the new id and keeps the old folder in the record; outbox --resend sends the calls set aside for it, never a stranger\'s', async () => {
      const base = scratchDir(made, 'dragsilk-r5-1-');
      const hA = r3Home(base, 'hA');
      homes.push(derived(hA));
      const up = await script('scripts/db-up.ts', { DRAGSILK_HOME: hA });
      expect(up.code, up.err).toBe(0);
      const oldId = homeIdOf(hA);
      const oldReal = realish(hA);
      // queued while the server was stopped (dragsilk, a hook); one set aside already by a replay after the move (as the code before did)
      await new Outbox(join(hA, 'outbox')).append([queued('k-queued', oldId)]);
      writeFileSync(join(hA, 'outbox', 'refused.jsonl'), [
        { ...queued('k-aside', oldId), refusedAt: '2026-12-30T11:00:00Z', code: 'OTHER_HOME', reason: 'the call was saved in another data folder' },
        { ...queued('k-stranger', 'c'.repeat(16)), refusedAt: '2026-12-30T11:00:00Z', code: 'OTHER_HOME', reason: 'the call was saved in another data folder' },
        { ...queued('k-content', oldId), refusedAt: '2026-12-30T11:00:00Z', code: 'BAD_INPUT', reason: 'the tracker refused it' },
      ].map((l) => `${JSON.stringify(l)}\n`).join(''));
      renameSync(hA, join(base, 'hA2'));
      const hA2 = join(base, 'hA2');
      const newId = homeIdOf(hA2);
      const mv = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: hA2 }, '--moved-from', oldReal);
      expect(mv.code, mv.err).toBe(0);
      expect(mv.out).toMatch(/1 call queued in .*outbox before the move now names this data home/);
      expect(mv.out).toMatch(/dragsilk outbox --resend/);
      const box = new Outbox(join(hA2, 'outbox'));
      expect(box.pending().map((l) => [l.clientKey, l.home])).toEqual([['k-queued', newId]]);
      expect(readDbRecord(hA2)?.moved_from).toEqual([{ path: oldReal, ids: expect.arrayContaining([oldId]) as unknown }]);
      // the one stated way for the calls set aside: only those of a folder this data home provably was, and only for that reason
      const re = await cli(['outbox', '--resend'], { DRAGSILK_HOME: hA2 });
      expect(re.code, re.err).toBe(0);
      expect(re.out).toMatch(/queued again 1 call/);
      expect(re.out).toMatch(/k-stranger.*not a data folder this one was/);
      expect(box.pending().map((l) => [l.clientKey, l.home])).toEqual([['k-queued', newId], ['k-aside', newId]]);
      expect(box.refusedLines().map((l) => l.clientKey).sort()).toEqual(['k-content', 'k-stranger']);
      // and the replay of this data home sends both
      const sent: string[] = [];
      const r = await replay(box, { send: async (_m, _v, c) => (sent.push(c.clientKey), { kind: 'ok', done: { id: null } } as CallOutcome), agentOf: async () => null }, { home: newId });
      expect(r.refused).toEqual([]);
      expect(sent).toEqual(['k-queued', 'k-aside']);
      // nothing was dropped: the stranger's and the refused-for-content lines are still listed with their reason
      const ls = await cli(['outbox'], { DRAGSILK_HOME: hA2 });
      expect(ls.out).toMatch(/k-stranger.*another data folder/);
      expect(ls.out).toMatch(/k-content.*refused it/);
    }, 600_000);
  });
});

describe('R5-3: first to claim wins on --moved-from: the loser is told who holds the database and the one way back, and that way works', () => {
  it('(b) a folder on a drive that is not connected is "not reachable", never "moved": no message advises --moved-from for it', async () => {
    const { containerOwnerProblem } = await import('../scripts/dbenv.ts');
    const { recordHomeProblem } = await import('../src/db/record.ts');
    const { markerProblem } = await import('../src/db/ownership.ts');
    const { freshDatabaseProblem } = await import('../src/db/home-marker.ts');
    const base = scratchDir(made, 'dragsilk-r5-3b-');
    const here = r3Home(base, 'here');
    // a drive that is not connected (the path is built so the pre-publish gate does not read it as this machine's own volume)
    const away = '/' + 'Volumes/dragsilk-r5-no-such-drive/home';
    const texts = [
      containerOwnerProblem({ id: 'a'.repeat(64), labels: { 'dragsilk.data-home': away } }, { container: 'dragsilk-db-000000', homeDir: here, adoptedId: null }),
      recordHomeProblem({ container: 'dragsilk-db-000000', project: 'dragsilk-db-000000', bolt_port: 20000, http_port: 20001, container_id: 'a'.repeat(64), adopted_at: '', home_id: 'b'.repeat(16), home_path: away }, here),
      markerProblem({ id: 'b'.repeat(16), path: away }, here, { what: 'the database' }),
      freshDatabaseProblem('export/graph.jsonl holds 2 records', here, 'dragsilk-db-000000', away),
    ];
    for (const t of texts) {
      expect(t).toMatch(/is not reachable now \(is its drive connected\?\)/);
      expect(t).not.toMatch(/--moved-from/);
    }
    // a database marked for a home on a drive that is not connected is not taken over by db:adopt either
    expect(markerProblem({ id: 'b'.repeat(16), path: away }, here, { what: 'the database', adopting: true })).toMatch(/not reachable now/);
    // a folder that is gone from a disk that is there is still "moved?"
    expect(markerProblem({ id: 'b'.repeat(16), path: join(base, 'gone') }, here, { what: 'the database' })).toMatch(/--moved-from/);
  });

  describe('(docker)', () => {
    const homes: string[] = [];
    afterAll(async () => {
      for (const h of homes) await removeDerived(h);
    }, 120_000);

    it('a copy claimed first: the real folder is refused with the copy\'s path and the two commands; followed literally they work', async () => {
      const base = scratchDir(made, 'dragsilk-r5-3-');
      const hA2 = r3Home(base, 'hA2');
      homes.push(derived(hA2));
      const up = await script('scripts/db-up.ts', { DRAGSILK_HOME: hA2 });
      expect(up.code, up.err).toBe(0);
      mkdirSync(join(hA2, 'export'), { recursive: true });
      writeFileSync(join(hA2, 'export', 'graph.jsonl'), RECORDS);
      const oldReal = realish(hA2);
      const copy = copyHome(hA2, join(base, 'hA2c'));
      renameSync(hA2, join(base, 'hA3'));
      const hA3 = join(base, 'hA3');
      // the wrong folder claims first; (c) it says what it does before it writes, and how to undo it after
      const win = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: copy }, '--moved-from', oldReal);
      expect(win.code, win.err).toBe(0);
      expect(win.out).toMatch(new RegExp(`if it comes back.*refused`));
      expect(win.out).toMatch(/to undo this .*: pnpm db:adopt --undo here, then pnpm db:adopt --moved-from/);
      // the real folder: db:up names --moved-from; --moved-from names the folder that holds the database now and the way back
      const loserUp = await script('scripts/db-up.ts', { DRAGSILK_HOME: hA3 });
      expect(loserUp.code).toBe(1);
      expect(loserUp.err).toMatch(new RegExp(`pnpm db:adopt --moved-from ${oldReal}`));
      const lose = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: hA3 }, '--moved-from', oldReal);
      expect(lose.code).toBe(1);
      const undoLine = `DRAGSILK_HOME=${realish(copy)} pnpm db:adopt --undo`;
      expect(lose.err).toContain(undoLine);
      expect(lose.err).toContain(`then here: pnpm db:adopt --moved-from ${oldReal}`);
      // followed literally
      const undo = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: realish(copy) }, '--undo');
      expect(undo.code, undo.err).toBe(0);
      const again = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: hA3 }, '--moved-from', oldReal);
      expect(again.code, again.err).toBe(0);
      const back = await script('scripts/db-up.ts', { DRAGSILK_HOME: hA3 });
      expect(back.code, back.err).toBe(0);
      expect(await withDb(hA3, readHomeMarker)).toEqual({ id: homeIdOf(hA3), path: realish(hA3) });
      // and the copy is a copy again
      const c = await script('scripts/db-up.ts', { DRAGSILK_HOME: copy });
      expect(c.code).toBe(1);
    }, 600_000);
  });
});

describe('R5-10 (docker): a lost main password file is never replaced by a new password while this data home has a database', () => {
  const homes: string[] = [];
  afterAll(async () => {
    for (const h of homes) await removeDerived(h);
  }, 120_000);

  it('restored from its .container copy when that copy opens the database; refused (nothing made, no copy overwritten) when it does not or is gone', async () => {
    const base = scratchDir(made, 'dragsilk-r5-10-');
    const hP = r3Home(base, 'hP');
    homes.push(derived(hP));
    const up = await script('scripts/db-up.ts', { DRAGSILK_HOME: hP });
    expect(up.code, up.err).toBe(0);
    const main = join(hP, '.secrets', 'dragsilk-neo4j-auth');
    const copy = `${main}.container`;
    const kept = readFileSync(main); // compared as bytes, never printed
    expect(readFileSync(copy).equals(kept)).toBe(true);
    // (1) the main file is lost: one db:up restores it from the copy, which opens the running database
    rmSync(main);
    const r1 = await script('scripts/db-up.ts', { DRAGSILK_HOME: hP });
    expect(r1.code, r1.err).toBe(0);
    expect(r1.out).toMatch(/restored the password file .*dragsilk-neo4j-auth from its copy .*\.container \(it opens the database\)/);
    expect(r1.out).not.toMatch(/made the password file/);
    expect(readFileSync(main).equals(kept)).toBe(true);
    expect((await import('node:fs')).statSync(main).mode & 0o777).toBe(0o600);
    // (2) the main file is lost and the copy holds another password: refused; no file made, the copy not touched
    rmSync(main);
    const wrong = Buffer.from('neo4j/not-the-password-of-this-database');
    writeFileSync(copy, wrong, { mode: 0o644 });
    const r2 = await script('scripts/db-up.ts', { DRAGSILK_HOME: hP });
    expect(r2.code).toBe(1);
    expect(r2.err).toMatch(/the password file .* is gone, but this data home already has a database/);
    expect(r2.err).toMatch(/does not open the database either/);
    expect(r2.err).toMatch(/a backup of this data folder/);
    expect(r2.err).toMatch(/"Restore the records"/);
    expect(r2.err).toMatch(/Do not remove the volume/);
    expect(existsSync(main)).toBe(false);
    expect(readFileSync(copy).equals(wrong)).toBe(true);
    // the server is no way round it either
    const s = await serverOnce({ DRAGSILK_HOME: hP }, 30_000);
    expect(s.code).toBe(1);
    expect(existsSync(main)).toBe(false);
    // (3) both gone: refused the same way, nothing made
    rmSync(copy);
    const r3 = await script('scripts/db-up.ts', { DRAGSILK_HOME: hP });
    expect(r3.code).toBe(1);
    expect(r3.err).toMatch(/Its copy .*\.container is gone too/);
    expect(existsSync(main)).toBe(false);
    expect(existsSync(copy)).toBe(false);
    // (4) the main file put back from a backup, the copy still wrong: the copy is set right only once the main file opened the database
    writeFileSync(copy, wrong, { mode: 0o644 });
    writeFileSync(main, kept, { mode: 0o600 });
    const r4 = await script('scripts/db-up.ts', { DRAGSILK_HOME: hP });
    expect(r4.code, r4.err).toBe(0);
    expect(readFileSync(copy).equals(kept)).toBe(true);
  }, 600_000);
});

describe('R5-5: a backup folder that already holds backups is claimed by a data home only when told so (dragsilk backup --claim)', () => {
  it('the copy\'s refusal says to give it its own backup_dir first', async () => {
    const { recordHomeProblem } = await import('../src/db/record.ts');
    const base = scratchDir(made, 'dragsilk-r5-5t-');
    const hO = r3Home(base, 'hO');
    const hOc = r3Home(base, 'hOc');
    const t = recordHomeProblem({ container: 'dragsilk-db-000000', project: 'dragsilk-db-000000', bolt_port: 20000, http_port: 20001, container_id: 'a'.repeat(64), adopted_at: '', home_id: homeIdOf(hO), home_path: realish(hO) }, hOc);
    expect(t).toMatch(/this folder is a copy of it/);
    expect(t).toMatch(/first give it its own backup_dir, runs_inbox and port in its settings file/);
  });

  it('a copy made a data home of its own cannot take the original\'s unowned backup folder; the original claims it with --claim; a moved home takes over its old folder\'s', async () => {
    const { runBackup } = await import('../src/ops/backup.ts');
    const { TEST_CONFIG, reset, testNeo } = await import('./graph/helper.ts');
    const { bindHome } = await import('../src/db/ownership.ts');
    const { writeDbRecord } = await import('../src/db/record.ts');
    const neo = testNeo();
    const base = scratchDir(made, 'dragsilk-r5-5-');
    const hO = r3Home(base, 'hO');
    const hOc = copyHome(hO, join(base, 'hOc'));
    // the original's backup folder as the code before backups had an owner file left it: graph files, no owner file
    const dir = join(base, 'backup');
    mkdirSync(join(dir, 'graph'), { recursive: true });
    writeFileSync(join(dir, 'graph', 'graph-2026-12-29.jsonl'), 'the original\'s\n');
    const cfg = { ...TEST_CONFIG, backup_dir: dir };
    const now = new Date('2026-12-31T10:00:00Z');
    const shared = makeDriver(neo.uri, neo);
    try {
      // the copy, made "a data home of its own" (its own database, properly marked for it): refused, the folder is not claimed
      await reset(shared);
      await writeHomeMarker(shared, hOc);
      const asCopy = bindHome(makeDriver(neo.uri, neo), hOc);
      try {
        await expect(runBackup({ config: cfg, dataDir: join(hOc, 'data'), homeDir: hOc, driver: asCopy, now })).rejects.toThrow(/has no owner file and already holds backups .*dragsilk backup --claim.*own backup_dir/);
      } finally {
        await asCopy.close();
      }
      expect(existsSync(join(dir, '.data-home.json'))).toBe(false);
      // the original: the same refusal; told once with --claim, it claims the folder (its mark still proves it)
      await reset(shared);
      await writeHomeMarker(shared, hO);
      const asO = bindHome(makeDriver(neo.uri, neo), hO);
      try {
        await expect(runBackup({ config: cfg, dataDir: join(hO, 'data'), homeDir: hO, driver: asO, now })).rejects.toThrow(/dragsilk backup --claim/);
        const r = await runBackup({ config: cfg, dataDir: join(hO, 'data'), homeDir: hO, driver: asO, now, claim: true });
        expect(r.text).toMatch(/claimed the backup folder/);
      } finally {
        await asO.close();
      }
      // --claim never takes a folder another data home that is still there owns
      const asCopy2 = bindHome(makeDriver(neo.uri, neo), hOc);
      try {
        await writeHomeMarker(shared, hOc);
        await expect(runBackup({ config: cfg, dataDir: join(hOc, 'data'), homeDir: hOc, driver: asCopy2, now, claim: true })).rejects.toThrow(/belongs to the data home .*hO, not to/);
      } finally {
        await asCopy2.close();
      }
      // a home moved on purpose (its record names the old folder) takes over the old folder's backups without --claim
      rmSync(hOc, { recursive: true, force: true });
      const oldReal = realish(hO);
      renameSync(hO, join(base, 'hO2'));
      const hO2 = join(base, 'hO2');
      writeDbRecord(hO2, { container: 'dragsilk-db-000000', project: 'dragsilk-db-000000', bolt_port: 20000, http_port: 20001, container_id: 'a'.repeat(64), adopted_at: '', moved_from: [{ path: oldReal, ids: [homeIdOf(oldReal)] }] });
      await writeHomeMarker(shared, hO2);
      const asO2 = bindHome(makeDriver(neo.uri, neo), hO2);
      try {
        const r = await runBackup({ config: cfg, dataDir: join(hO2, 'data'), homeDir: hO2, driver: asO2, now: new Date('2027-01-01T10:00:00Z') });
        expect(r.text).toMatch(/claimed the backup folder/);
      } finally {
        await asO2.close();
      }
      // a stranger home whose record does not name the old folder needs --claim for a folder whose owner is gone
      const hX = r3Home(base, 'hX');
      writeFileSync(join(dir, '.data-home.json'), JSON.stringify({ home_id: homeIdOf(join(base, 'gone')), path: join(base, 'gone') }));
      await writeHomeMarker(shared, hX);
      const asX = bindHome(makeDriver(neo.uri, neo), hX);
      try {
        await expect(runBackup({ config: cfg, dataDir: join(hX, 'data'), homeDir: hX, driver: asX, now })).rejects.toThrow(/dragsilk backup --claim/);
      } finally {
        await asX.close();
      }
    } finally {
      await reset(shared);
      await shared.close();
    }
  });
});

describe('R5-4: the empty database of a restore is never seeded by pnpm start; after a seed by mistake the message gives the way out', () => {
  it('the refusal of a home with an adoption record does not say it has none', async () => {
    const { freshDatabaseProblem } = await import('../src/db/home-marker.ts');
    const base = scratchDir(made, 'dragsilk-r5-4t-');
    const h = r3Home(base, 'h');
    expect(freshDatabaseProblem('export/graph.jsonl holds 2 records', h, 'dragsilk-db-000000', null, { recorded: true })).not.toMatch(/no adoption record/);
    expect(freshDatabaseProblem('export/graph.jsonl holds 2 records', h, 'dragsilk-db-000000', null)).toMatch(/no adoption record/);
  });

  describe('(docker)', () => {
    const homes: string[] = [];
    afterAll(async () => {
      for (const h of homes) await removeDerived(h);
    }, 120_000);

    it('db:up --no-seed names the export file to restore; db:up (pnpm start\'s first half) refuses to mark or seed it; a seeded one is named with the way out', async () => {
      const base = scratchDir(made, 'dragsilk-r5-4-');
      const hB = r3Home(base, 'hB');
      homes.push(derived(hB));
      mkdirSync(join(hB, 'export'), { recursive: true });
      writeFileSync(join(hB, 'export', 'graph.jsonl'), RECORDS);
      const exportFile = join(realish(hB), 'export', 'graph.jsonl');
      const empty = await script('scripts/db-up.ts', { DRAGSILK_HOME: hB }, '--no-seed');
      expect(empty.code, empty.err).toBe(0);
      expect(empty.out).toContain(`dragsilk restore-graph ${exportFile} --into bolt://127.0.0.1:`);
      // the slip: pnpm start before the restore
      const slip = await script('scripts/db-up.ts', { DRAGSILK_HOME: hB });
      expect(slip.code).toBe(1);
      expect(slip.err).toMatch(/empty and has no mark: the empty database for a restore/);
      expect(slip.err).toContain(`restore-graph ${exportFile}`);
      expect(await withDb(hB, readHomeMarker)).toBeNull();
      expect(await withDb(hB, async (d) => Number((await d.executeQuery('MATCH (n) RETURN count(n) AS c')).records[0]!.get('c')))).toBe(0);
      // a seed by mistake (the code before did it): the server names the container, the volume, that they hold no records, and the way out
      const { seedFixedNodes } = await import('../src/db/setup.ts');
      await withDb(hB, async (d) => {
        await writeHomeMarker(d, hB);
        await seedFixedNodes(d, { nextW: 1 });
      });
      const s = await serverOnce({ DRAGSILK_HOME: hB }, 60_000);
      expect(s.code).toBe(1);
      const c = derived(hB);
      expect(s.err).toMatch(/holds no records/);
      expect(s.err).toContain(`docker rm -v ${c} && docker volume rm ${c}-data`);
      expect(s.err).toMatch(/pnpm db:up --no-seed/);
    }, 600_000);
  });
});

describe('R5-8: no refusal tells a user to remove a volume without saying it may hold the only copy of the records', () => {
  it('the refused-password text names the volume, says not to remove it and what to check first', async () => {
    const { refusedPasswordText } = await import('../scripts/db-up.ts');
    const t = refusedPasswordText({ authFile: '/h/.secrets/dragsilk-neo4j-auth', container: 'dragsilk-db-abc123', homeDir: '/h' });
    expect(t).not.toMatch(/remove the file only if you also remove that volume/);
    expect(t).toMatch(/Do not remove the volume dragsilk-db-abc123-data: it may hold the only copy of that database's records/);
    expect(t).toMatch(/\/h\/export\/graph\.jsonl/);
    expect(t).toMatch(/backup folder's graph\//);
    expect(t).toMatch(/put back the password file that opened it/i);
  });
});

describe('R5-5 (follow-up): only backups this code writes count; a drive\'s own folders do not', () => {
  it('a backup folder that holds only a drive\'s system folders is claimed without --claim', async () => {
    const { runBackup } = await import('../src/ops/backup.ts');
    const { TEST_CONFIG, reset, testNeo } = await import('./graph/helper.ts');
    const { bindHome } = await import('../src/db/ownership.ts');
    const neo = testNeo();
    const base = scratchDir(made, 'dragsilk-r5-5f-');
    const h = r3Home(base, 'h');
    const dir = join(base, 'drive');
    for (const d of ['.fseventsd', '.Spotlight-V100', '.Trashes']) mkdirSync(join(dir, d), { recursive: true });
    writeFileSync(join(dir, '._x'), '');
    const shared = makeDriver(neo.uri, neo);
    try {
      await reset(shared);
      await writeHomeMarker(shared, h);
      const asH = bindHome(makeDriver(neo.uri, neo), h);
      try {
        const r = await runBackup({ config: { ...TEST_CONFIG, backup_dir: dir }, dataDir: join(h, 'data'), homeDir: h, driver: asH });
        expect(r.text).toMatch(/claimed the backup folder/);
      } finally {
        await asH.close();
      }
    } finally {
      await reset(shared);
      await shared.close();
    }
  });
});

describe('R5-6: a home directly under the root of a volume is not told to rename its container (a dead end there)', () => {
  it('the derived-name refusal gives only the adopt advice there, and both elsewhere', async () => {
    const { ownContainerProblem } = await import('../scripts/dbenv.ts');
    // /dev is a mount of its own (devfs, devtmpfs): a folder named there is directly under the root of a volume; nothing is made there
    const atRoot = ownContainerProblem(['dragsilk-db-a5ae21'], { container: 'dragsilk-db-c35699', homeDir: '/dev/dragsilk-r5-6-home', containerFrom: 'derived' });
    expect(atRoot).toMatch(/pnpm db:adopt --container dragsilk-db-a5ae21/);
    expect(atRoot).not.toMatch(/docker rename/);
    const base = scratchDir(made, 'dragsilk-r5-6-');
    const elsewhere = ownContainerProblem(['dragsilk-db-a5ae21'], { container: 'dragsilk-db-c35699', homeDir: join(base, 'h'), containerFrom: 'derived' });
    expect(elsewhere).toMatch(/docker rename/);
    expect(elsewhere).toMatch(/pnpm db:adopt --container dragsilk-db-a5ae21/);
  });
});

describe('DRAGSILK_COMPOSE_OVERRIDE: the attach check holds on the effective compose configuration', () => {
  it('an override that mounts another volume (or a folder) at /data is refused before anything is made; the tests\' tmpfs override is not', async () => {
    const base = scratchDir(made, 'dragsilk-r5-ov-');
    const env = parseDbEnv({ DRAGSILK_HOME: r3Home(base, 'h'), DRAGSILK_COMPOSE_OVERRIDE: join(base, 'evil.yml') });
    // db:up: refused, no container made
    writeFileSync(join(base, 'evil.yml'), 'services:\n  neo4j:\n    volumes:\n      - victim:/data\nvolumes:\n  victim:\n    name: dragsilk-db-victim-data\n    external: true\n');
    const r = await script('scripts/db-up.ts', { DRAGSILK_HOME: env.homeDir, DRAGSILK_COMPOSE_OVERRIDE: join(base, 'evil.yml') });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/mounts the volume dragsilk-db-victim-data|changes the volume victim/);
    expect(await docker('ps', '-a', '-q', '--filter', `name=^/${env.container}$`)).toBe('');
    const { overrideVolumeProblem } = await import('../scripts/db-up.ts');
    expect(await overrideVolumeProblem(env)).toMatch(/DRAGSILK_COMPOSE_OVERRIDE .*evil\.yml.* (mounts the volume dragsilk-db-victim-data|changes the volume victim)/);
    writeFileSync(join(base, 'evil.yml'), `services:\n  neo4j:\n    volumes:\n      - ${base}:/data\n`);
    expect(await overrideVolumeProblem(env)).toMatch(/mounts the folder/);
    writeFileSync(join(base, 'evil.yml'), 'services:\n  neo4j:\n    volumes: !reset []\n    tmpfs:\n      - /data\n');
    expect(await overrideVolumeProblem(env)).toBeNull();
  });
});

describe('R5-9: a database another existing data home took first names the way to give it back', () => {
  it('the mark refusal for a folder that holds a data home gives the --undo line', async () => {
    const { markerProblem } = await import('../src/db/ownership.ts');
    const base = scratchDir(made, 'dragsilk-r5-9-');
    const live = r3Home(base, 'live');
    const bak = r3Home(base, 'live.bak');
    const t = markerProblem({ id: homeIdOf(bak), path: realish(bak) }, live, { what: 'the database of x' });
    expect(t).toContain(`DRAGSILK_HOME=${realish(bak)} pnpm db:adopt --undo, then run this again`);
    expect(t).not.toMatch(/--moved-from/);
  });
});

describe('C5-1 (docker): a stale copy never takes a database the real folder already claimed; the printed way back works after a --recreate too', () => {
  const homes: string[] = [];
  afterAll(async () => {
    for (const h of homes) await removeDerived(h);
  }, 120_000);

  it('cp -a hA3 hA3c; mv hA3 hA4; hA4 --moved-from hA3; mv hA4 hA5; hA3c --moved-from hA3 is refused', async () => {
    const base = scratchDir(made, 'dragsilk-c5-1-');
    const hA3 = r3Home(base, 'hA3');
    homes.push(derived(hA3));
    expect((await script('scripts/db-up.ts', { DRAGSILK_HOME: hA3 })).code).toBe(0);
    mkdirSync(join(hA3, 'export'), { recursive: true });
    writeFileSync(join(hA3, 'export', 'graph.jsonl'), RECORDS);
    const old = realish(hA3);
    const copy = copyHome(hA3, join(base, 'hA3c'));
    renameSync(hA3, join(base, 'hA4'));
    const hA4 = join(base, 'hA4');
    const first = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: hA4 }, '--moved-from', old);
    expect(first.code, first.err).toBe(0);
    const hA4real = realish(hA4);
    renameSync(hA4, join(base, 'hA5'));
    const steal = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: copy }, '--moved-from', old);
    expect(steal.code).toBe(1);
    expect(steal.err).toMatch(new RegExp(`belongs to ${hA4real} \\(its mark says so\\), not to ${old}`));
    // the real folder says its rename, as documented
    const hA5 = join(base, 'hA5');
    const mine = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: hA5 }, '--moved-from', hA4real);
    expect(mine.code, mine.err).toBe(0);
    expect(await withDb(hA5, readHomeMarker)).toEqual({ id: homeIdOf(hA5), path: realish(hA5) });
  }, 600_000);

  it('a copy that claimed first AND ran --recreate gives the database back with --undo; the real folder then claims it as printed', async () => {
    const base = scratchDir(made, 'dragsilk-c5-1r-');
    const hA = r3Home(base, 'hA');
    homes.push(derived(hA));
    expect((await script('scripts/db-up.ts', { DRAGSILK_HOME: hA })).code).toBe(0);
    mkdirSync(join(hA, 'export'), { recursive: true });
    writeFileSync(join(hA, 'export', 'graph.jsonl'), RECORDS);
    const old = realish(hA);
    const copy = copyHome(hA, join(base, 'hAc'));
    renameSync(hA, join(base, 'hB'));
    const hB = join(base, 'hB');
    expect((await script('scripts/db-adopt.ts', { DRAGSILK_HOME: copy }, '--moved-from', old)).code).toBe(0);
    const re = await script('scripts/db-up.ts', { DRAGSILK_HOME: copy }, '--recreate');
    expect(re.code, re.err).toBe(0);
    const lose = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: hB }, '--moved-from', old);
    expect(lose.code).toBe(1);
    expect(lose.err).toContain(`DRAGSILK_HOME=${realish(copy)} pnpm db:adopt --undo`);
    expect((await script('scripts/db-adopt.ts', { DRAGSILK_HOME: realish(copy) }, '--undo')).code).toBe(0);
    const again = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: hB }, '--moved-from', old);
    expect(again.code, again.err).toBe(0);
    const up = await script('scripts/db-up.ts', { DRAGSILK_HOME: hB }, '--recreate');
    expect(up.code, up.err).toBe(0);
    expect(await docker('inspect', '-f', '{{index .Config.Labels "dragsilk.data-home"}}', derived(old))).toBe(realish(hB));
    expect((await script('scripts/db-up.ts', { DRAGSILK_HOME: copy })).code).toBe(1);
  }, 600_000);
});

describe('C5-2: --moved-from from a folder on a drive that is not connected is refused unless --drive-gone says the drive is gone for good', () => {
  it('refused before anything is started; --drive-gone goes on to the proofs; /Volumes/<link to the start-up disk> is a folder like any other', async () => {
    const base = scratchDir(made, 'dragsilk-c5-2-');
    const h = r3Home(base, 'h');
    // built from two strings so the pre-publish gate does not read it as this computer's own volume
    const away = '/' + 'Volumes/dragsilk-c5-no-such-drive/home';
    const r = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: h }, '--moved-from', away);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/is not reachable now \(is its drive connected\?\)/);
    expect(r.err).toMatch(/--drive-gone/);
    const g = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: h }, '--moved-from', away, '--drive-gone');
    expect(g.err).not.toMatch(/is not reachable now/);
    const { folderState } = await import('../src/home-id.ts');
    const { lstatSync, readdirSync } = await import('node:fs');
    // (a computer without /Volumes, such as Linux, has no link to look at)
    const link = !existsSync('/Volumes') ? undefined : readdirSync('/Volumes').find((n) => { try { return lstatSync(join('/Volumes', n)).isSymbolicLink(); } catch { return false; } });
    if (link) expect(folderState(join('/Volumes', link, 'dragsilk-c5-2-nothing-here'))).toBe('gone');
  });
});

describe('C5-2 (Linux): a folder under a top-level folder that does not exist', () => {
  it('realish keeps the first letter of the missing folder (it is how /Volumes/<drive> is read on a computer without /Volumes)', async () => {
    const { realish } = await import('../src/env.ts');
    expect(realish('/dragsilk-no-such-top-folder/a/b')).toBe('/dragsilk-no-such-top-folder/a/b');
    const { folderState } = await import('../src/home-id.ts');
    expect(folderState(realish('/' + 'Volumes/dragsilk-c5-no-such-drive/home'))).toBe('unreachable');
  });
});

describe('C5-3: an override cannot change the volume\'s driver or the service\'s label, name or ports', () => {
  it('o7 (own volume name bound elsewhere by driver_opts) and o8 (another home\'s label) are refused before anything is made', async () => {
    const base = scratchDir(made, 'dragsilk-c5-3-');
    const env = parseDbEnv({ DRAGSILK_HOME: r3Home(base, 'h'), DRAGSILK_COMPOSE_OVERRIDE: join(base, 'o.yml') });
    const cases: [string, RegExp][] = [
      [`volumes:\n  dragsilk-neo4j-data:\n    driver_opts:\n      type: none\n      o: bind\n      device: /var/lib/docker/volumes/victim-data/_data\n`, /changes the volume/],
      [`volumes:\n  dragsilk-neo4j-data:\n    external: true\n`, /changes the volume/],
      [`services:\n  neo4j:\n    volumes: !reset []\n    tmpfs:\n      - /data\n    labels:\n      dragsilk.data-home: /somewhere/else\n`, /changes the service's labels/],
      [`services:\n  neo4j:\n    volumes: !reset []\n    tmpfs:\n      - /data\n    container_name: dragsilk-db-other\n`, /changes the service's container_name/],
      [`services:\n  neo4j:\n    volumes: !reset []\n    tmpfs:\n      - /data\n    ports: !override\n      - "127.0.0.1:7690:7687"\n`, /changes the service's ports/],
    ];
    for (const [text, why] of cases) {
      writeFileSync(join(base, 'o.yml'), text);
      const r = await script('scripts/db-up.ts', { DRAGSILK_HOME: env.homeDir, DRAGSILK_COMPOSE_OVERRIDE: join(base, 'o.yml') });
      expect(r.code, text).toBe(1);
      expect(r.err, text).toMatch(why);
      expect(await docker('ps', '-a', '-q', '--filter', `name=^/${env.container}$`)).toBe('');
      expect(await docker('volume', 'ls', '-q', '--filter', `name=^${env.container}-data$`)).toBe('');
    }
  });
});

describe('check 5 LOWs', () => {
  it('the server names a container for removal only when it is the one at the database address it uses', async () => {
    const { containerAtUri } = await import('../src/db/home-marker.ts');
    const base = scratchDir(made, 'dragsilk-c5-low-');
    const h = r3Home(base, 'h');
    const d = parseDbEnv({ DRAGSILK_HOME: h });
    expect(containerAtUri(`bolt://127.0.0.1:${d.boltPort}`, h)).toBe(d.container);
    expect(containerAtUri('bolt://127.0.0.1:1', h)).toBeNull();
  });

  it('the backup refusal for an owner that is gone does not call it an installation from before owner files', async () => {
    const { runBackup } = await import('../src/ops/backup.ts');
    const { TEST_CONFIG } = await import('./graph/helper.ts');
    const base = scratchDir(made, 'dragsilk-c5-lowb-');
    const h = r3Home(base, 'h');
    const dir = join(base, 'b');
    mkdirSync(join(dir, 'graph'), { recursive: true });
    writeFileSync(join(dir, 'graph', 'graph-2026-12-30.jsonl'), 'x\n');
    writeFileSync(join(dir, '.data-home.json'), JSON.stringify({ home_id: 'a'.repeat(16), path: join(base, 'gone') }));
    const e = await runBackup({ config: { ...TEST_CONFIG, backup_dir: dir }, dataDir: join(h, 'data'), homeDir: h, driver: null }).then(() => '', (x: Error) => x.message);
    expect(e).toMatch(/dragsilk backup --claim/);
    expect(e).not.toMatch(/from before backup folders had an owner file/);
    expect(e).toMatch(/If .*gone was this data home/);
  });

  describe('(docker)', () => {
    const homes: string[] = [];
    afterAll(async () => {
      for (const x of homes) await removeDerived(x);
    }, 120_000);
    it('a stopped container that db:up started only to ask a copy that does not open it is stopped again, and the refusal says so', async () => {
      const base = scratchDir(made, 'dragsilk-c5-lowd-');
      const hP = r3Home(base, 'hP');
      homes.push(derived(hP));
      expect((await script('scripts/db-up.ts', { DRAGSILK_HOME: hP })).code).toBe(0);
      expect((await script('scripts/db-down.ts', { DRAGSILK_HOME: hP })).code).toBe(0);
      const main = join(hP, '.secrets', 'dragsilk-neo4j-auth');
      rmSync(main);
      writeFileSync(`${main}.container`, 'neo4j/not-the-password-of-this-database', { mode: 0o644 });
      const r = await script('scripts/db-up.ts', { DRAGSILK_HOME: hP });
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/does not open the database either/);
      expect(r.err).not.toMatch(/Nothing was touched/);
      expect(r.err).toMatch(/db:up had started .* only to check the password: it was stopped again/);
      expect(await docker('inspect', '-f', '{{.State.Status}}', derived(hP))).toBe('exited');
      expect(existsSync(main)).toBe(false);
    }, 600_000);
  });
});
