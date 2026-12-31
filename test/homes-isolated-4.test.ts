// Review round 4 of the data homes (REVIEW4, R4-1 to R4-7): a byte copy of a data home never takes, labels, starts or stops the original's
// database; a home moved or renamed on purpose has one working way back to its database; a backup folder is claimed only with a proven
// database; the restore after a lost volume works.
import { execFile, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adopt } from '../scripts/db-adopt.ts';
import { parseDbEnv } from '../scripts/dbenv.ts';
import { ensureAuthFile, ensureContainerCopy, readAuthFile } from '../src/db/auth.ts';
import { makeDriver } from '../src/db/driver.ts';
import { readHomeMarker, writeHomeMarker } from '../src/db/home-marker.ts';
import { readDbRecord, writeDbRecord } from '../src/db/record.ts';
import { homeIdOf, parseEnv, realish, repoRoot } from '../src/env.ts';
import { docker, R3_BOLT, R3_HTTP, r3Env, r3Home, r3Name, r3OldContainer, r3Remove, scratchDir } from './r3-db.ts';

const made: string[] = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

const node = promisify(execFile);
/** A script of this repository run as a child, with exactly this environment plus PATH; never throws. */
async function script(file: string, env: Record<string, string>, ...args: string[]): Promise<{ code: number; out: string; err: string }> {
  return node(process.execPath, [join(repoRoot, file), ...args], { env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', DOCKER_CONFIG: process.env['DOCKER_CONFIG'] ?? '', DRAGSILK_NO_GIT: '1', ...env }, timeout: 300_000 }).then(
    (r) => ({ code: 0, out: r.stdout, err: r.stderr }),
    (e: { code?: number; stdout?: string; stderr?: string }) => ({ code: typeof e.code === 'number' ? e.code : -1, out: e.stdout ?? '', err: e.stderr ?? '' }),
  );
}

/** The server's real entry, run until it ends (it refuses at once in these tests). */
function serverOnce(env: Record<string, string>): Promise<{ code: number | null; out: string; err: string }> {
  const child = spawn(process.execPath, [join(repoRoot, 'src', 'server', 'server.ts')], { env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', DRAGSILK_NO_GIT: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (c: Buffer) => (out += c.toString()));
  child.stderr.on('data', (c: Buffer) => (err += c.toString()));
  return new Promise((ok) => {
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      ok({ code, out, err });
    });
  });
}

/** A record for a container this test names (as db:adopt writes it, bound to `home`). */
function recordFor(home: string, container: string, id = 'a'.repeat(64)): void {
  writeDbRecord(home, { container, project: container, bolt_port: R3_BOLT, http_port: R3_HTTP, container_id: id, adopted_at: '2026-12-30T00:00:00Z' });
}

/** cp -a of a data home, as a user makes a backup copy or a rehearsal (the server's lock left out: it is not running). */
function copyHome(from: string, to: string): string {
  cpSync(from, to, { recursive: true, preserveTimestamps: true });
  rmSync(join(to, '.server.lock'), { force: true });
  return to;
}

describe('R4-1 (a): the adoption record is bound to its data home; a copy\'s record is not the copy\'s', () => {
  it('a byte copy is refused by db:up, db:down, the server and dragsilk in one line naming both folders; nothing reads its record', async () => {
    const base = scratchDir(made, 'dragsilk-r4-1a-');
    const hO = r3Home(base, 'hO');
    recordFor(hO, 'dragsilk-test-r4-nothing');
    expect(parseDbEnv({ DRAGSILK_HOME: hO }).container).toBe('dragsilk-test-r4-nothing');
    const hOc = copyHome(hO, join(base, 'hOc'));
    const copyLine = new RegExp(`the adoption record ${realish(hOc)}/database\\.json belongs to the data home ${realish(hO)}, not to ${realish(hOc)}: this folder is a copy of it`);
    expect(() => parseDbEnv({ DRAGSILK_HOME: hOc })).toThrow(copyLine);
    expect(() => parseEnv({ DRAGSILK_HOME: hOc })).toThrow(copyLine);
    for (const f of ['scripts/db-up.ts', 'scripts/db-down.ts']) {
      const r = await script(f, { DRAGSILK_HOME: hOc });
      expect(r.code, f).toBe(1);
      expect(r.err, f).toMatch(copyLine);
      expect(r.err.trim().split('\n'), f).toHaveLength(1);
    }
    const s = await serverOnce({ DRAGSILK_HOME: hOc, DRAGSILK_PORT: '4609' });
    expect(s.code).toBe(1);
    expect(s.err).toMatch(copyLine);
    // the original is untouched by all of that
    expect(parseDbEnv({ DRAGSILK_HOME: hO }).container).toBe('dragsilk-test-r4-nothing');
  }, 120_000);

  it('a record whose folder holds no data home any more names the way on (--moved-from), with both paths; an old record without its home is not used', () => {
    const base = scratchDir(made, 'dragsilk-r4-1b-');
    const hB = r3Home(base, 'hB');
    recordFor(hB, 'dragsilk-test-r4-nothing');
    renameSync(hB, join(base, 'hB2'));
    const hB2 = join(base, 'hB2');
    expect(() => parseDbEnv({ DRAGSILK_HOME: hB2 })).toThrow(new RegExp(`written for the data home ${realish(hB)}, not for ${realish(hB2)}, and ${realish(hB)} holds no data home any more.*pnpm db:adopt --moved-from ${realish(hB)}`));
    // a record of the code before review 4 (no home in it): not used until db:adopt wrote it again for this folder
    const old = JSON.parse(readFileSync(join(hB2, 'database.json'), 'utf8')) as Record<string, unknown>;
    delete old['home_id'];
    delete old['home_path'];
    writeFileSync(join(hB2, 'database.json'), JSON.stringify(old));
    expect(() => parseDbEnv({ DRAGSILK_HOME: hB2 })).toThrow(/does not say which data home it was written for .*pnpm db:adopt --container dragsilk-test-r4-nothing/);
  });
});

describe('R4-1 (docker): a copy of an adopted home in the step-9 window takes nothing, and the original gets its database back', () => {
  const name = r3Name('w');
  let base = '';
  beforeAll(async () => {
    await r3Remove(name);
    base = scratchDir(made, 'dragsilk-r4-1w-');
  }, 30_000);
  afterAll(async () => r3Remove(name), 60_000);

  it("the copy's db:up, db:down and db:adopt are refused and leave no container; the original's db:up remakes its own", async () => {
    const hO = r3Home(base, 'hO');
    ensureAuthFile(join(hO, '.secrets', 'dragsilk-neo4j-auth'));
    ensureContainerCopy(join(hO, '.secrets', 'dragsilk-neo4j-auth'));
    await r3OldContainer(name, join(hO, '.secrets'));
    await adopt(name, { DRAGSILK_HOME: hO }, () => undefined);
    const up = await script('scripts/db-up.ts', { DRAGSILK_HOME: hO });
    expect(up.code, up.err).toBe(0);
    const hOc = copyHome(hO, join(base, 'hOc'));
    // (d) db:adopt from the copy, the database stopped: refused before anything is started
    expect((await script('scripts/db-down.ts', { DRAGSILK_HOME: hO })).code).toBe(0);
    const ca = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: hOc }, '--container', name);
    expect(ca.code).toBe(1);
    expect(ca.err).toMatch(/this folder is a copy of it.*Nothing was written or started/);
    expect(await docker('inspect', '-f', '{{.State.Status}}', name)).toBe('exited');
    // ... and from a copy whose record was moved aside: the mark refuses it, and what db:adopt started is stopped again
    renameSync(join(hOc, 'database.json'), join(hOc, 'database.json.aside'));
    const cb = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: hOc }, '--container', name);
    expect(cb.code).toBe(1);
    expect(cb.err).toMatch(new RegExp(`belongs to the data home ${realish(hO)} \\(its mark says so\\)`));
    expect(cb.err).not.toMatch(/Nothing was touched/);
    expect(cb.err).toMatch(/db:adopt had started .* only to check it: it was stopped again/);
    expect(await docker('inspect', '-f', '{{.State.Status}}', name)).toBe('exited');
    renameSync(join(hOc, 'database.json.aside'), join(hOc, 'database.json'));
    expect((await script('scripts/db-up.ts', { DRAGSILK_HOME: hO })).code).toBe(0);
    // the step-9 window: the container is gone, its volume keeps the records
    await docker('rm', '-f', '-v', name); // -v: its anonymous volumes; the named volume stays
    expect(await docker('volume', 'ls', '-q', '--filter', `name=^${name}-data$`)).toBe(`${name}-data`);
    const cu = await script('scripts/db-up.ts', { DRAGSILK_HOME: hOc });
    expect(cu.code).toBe(1);
    expect(cu.err).toMatch(/this folder is a copy of it/);
    expect(await docker('ps', '-a', '-q', '--filter', `name=^/${name}$`)).toBe('');
    // the original makes its container again on its volume (the record's id follows) and its mark is still its own
    const back = await script('scripts/db-up.ts', { DRAGSILK_HOME: hO });
    expect(back.code, back.err).toBe(0);
    expect(readDbRecord(hO)?.container_id).toBe(await docker('inspect', '-f', '{{.Id}}', name));
    expect(await docker('inspect', '-f', '{{index .Config.Labels "dragsilk.data-home"}}', name)).toBe(realish(hO));
    // the copy can neither stop it (with or without --container) nor adopt it
    for (const args of [[], ['--container', name]]) {
      const cd = await script('scripts/db-down.ts', { DRAGSILK_HOME: hOc }, ...args);
      expect(cd.code).toBe(1);
      expect(await docker('inspect', '-f', '{{.State.Status}}', name)).toBe('running');
    }
  }, 600_000);
});

describe('R4-1 (b), (c) (docker): an attached volume whose proof fails loses only the container db:up made; db:down proves the database', () => {
  const name = r3Name('x');
  let base = '';
  beforeAll(async () => {
    await r3Remove(name);
    base = scratchDir(made, 'dragsilk-r4-1x-');
  }, 30_000);
  afterAll(async () => r3Remove(name), 60_000);

  it('(b) a record names the container, its volume holds another home\'s database: the container made on it is removed, never "nothing was touched"', async () => {
    // home Z makes the database (its mark), then its container is removed: the volume keeps Z's records
    const hZ = r3Home(base, 'hZ');
    expect((await script('scripts/db-up.ts', r3Env(hZ, name))).code).toBe(0);
    await docker('rm', '-f', '-v', name); // -v: its anonymous volumes; the named volume stays
    // home A holds a record of its own that names the same container (a record restored from elsewhere, a hand edit)
    const hA = r3Home(base, 'hA');
    cpSync(join(hZ, '.secrets'), join(hA, '.secrets'), { recursive: true });
    recordFor(hA, name);
    const r = await script('scripts/db-up.ts', { DRAGSILK_HOME: hA });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(new RegExp(`belongs to the data home ${realish(hZ)} \\(its mark says so\\)`));
    expect(r.err).not.toMatch(/Nothing was touched/);
    expect(r.err).toMatch(new RegExp(`db:up removed the container ${name} it had just made; the volume ${name}-data was not touched`));
    expect(await docker('ps', '-a', '-q', '--filter', `name=^/${name}$`)).toBe('');
    // Z gets it back (its note names the volume), with its mark
    const zb = await script('scripts/db-up.ts', r3Env(hZ, name));
    expect(zb.code, zb.err).toBe(0);
  }, 400_000);

  it('(c) a container labelled for this home whose database is marked for another is not stopped; a hung one only with --container and a note naming its id', async () => {
    const hZ = join(base, 'hZ');
    const d = makeDriver(`bolt://127.0.0.1:${R3_BOLT}`, readAuthFile(join(hZ, '.secrets', 'dragsilk-neo4j-auth')));
    const other = r3Home(base, 'other');
    try {
      await writeHomeMarker(d, other);
      const r = await script('scripts/db-down.ts', r3Env(hZ, name));
      expect(r.code).toBe(1);
      expect(r.err).toMatch(new RegExp(`belongs to the data home ${realish(other)} \\(its mark says so\\).*Nothing was stopped`));
      expect(await docker('inspect', '-f', '{{.State.Status}}', name)).toBe('running');
      await writeHomeMarker(d, hZ);
      expect(await readHomeMarker(d)).toMatchObject({ id: homeIdOf(hZ) });
    } finally {
      await d.close();
    }
    // hung (paused): refused without --container; with it, stopped because the note of this home names this container's id
    await docker('pause', name);
    try {
      const h = await script('scripts/db-down.ts', r3Env(hZ, name));
      expect(h.code).toBe(1);
      expect(h.err).toMatch(new RegExp(`does not answer.*pnpm db:down --container ${name}`));
    } finally {
      await docker('unpause', name);
    }
    // a note that does not name this container's id (written before review 4, or for another container): --container is refused too
    const note = JSON.parse(readFileSync(join(hZ, '.db-volume.json'), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(hZ, '.db-volume.json'), JSON.stringify({ ...note, container_id: 'b'.repeat(64) }));
    await docker('pause', name);
    try {
      const n = await script('scripts/db-down.ts', r3Env(hZ, name), '--container', name);
      expect(n.code).toBe(1);
      expect(n.err).toMatch(/no record or note of this data home names that container's id/);
    } finally {
      await docker('unpause', name);
    }
    writeFileSync(join(hZ, '.db-volume.json'), JSON.stringify(note));
    await docker('pause', name);
    const ok = await script('scripts/db-down.ts', r3Env(hZ, name), '--container', name);
    expect(ok.code, ok.err).toBe(0);
    expect(await docker('inspect', '-f', '{{.State.Status}}', name)).toBe('exited');
  }, 400_000);
});

/** Remove a container this test derived from a scratch data home (its name printed first), with its volume and network. */
async function removeDerived(n: string): Promise<void> {
  if (!n.startsWith('dragsilk-db-')) throw new Error(`refusing to remove ${n}`);
  process.stdout.write(`removing container ${n}, volume ${n}-data, network ${n}_default\n`);
  await docker('rm', '-f', '-v', n).catch(() => undefined);
  await docker('volume', 'rm', `${n}-data`).catch(() => undefined);
  await docker('network', 'rm', `${n}_default`).catch(() => undefined);
}

const RECORDS = '{"k":"node","labels":["Decision","Record"],"id":"W1","props":{"id":"W1"}}\n{"k":"node","labels":["Decision","Record"],"id":"W2","props":{"id":"W2"}}\n';

describe('R4-2: a change of case only is the same data home; a home moved or renamed on purpose says so once (db:adopt --moved-from)', () => {
  it('a change of case only keeps the id and the derived names (on a file system that ignores case)', async () => {
    const { foldsCase } = await import('../src/home-id.ts');
    const base = scratchDir(made, 'dragsilk-r4-2c-');
    const hA = r3Home(base, 'hA');
    if (!foldsCase(realish(hA))) return; // a case-sensitive volume: hA and HA are two folders, two data homes
    const { dbDefaultsOf } = await import('../src/env.ts');
    const before = { id: homeIdOf(hA), names: dbDefaultsOf(hA) };
    renameSync(hA, join(base, 'HA'));
    const HA = join(base, 'HA');
    expect(realish(HA).endsWith('/HA')).toBe(true);
    expect(homeIdOf(HA)).toBe(before.id);
    expect(dbDefaultsOf(HA)).toEqual(before.names);
  });

  describe('(docker)', () => {
    let base = '';
    const homes: string[] = [];
    beforeAll(() => {
      base = scratchDir(made, 'dragsilk-r4-2d-');
    });
    afterAll(async () => {
      for (const h of homes) await removeDerived(h);
    }, 120_000);

    it('case only: db:up and db:down go on with the same database; the mark, note and record follow the new spelling', async () => {
      const { foldsCase } = await import('../src/home-id.ts');
      const hA = r3Home(base, 'cA');
      if (!foldsCase(realish(hA))) return;
      homes.push(parseDbEnv({ DRAGSILK_HOME: hA }).container);
      expect((await script('scripts/db-up.ts', { DRAGSILK_HOME: hA })).code).toBe(0);
      renameSync(hA, join(base, 'CA'));
      const CA = join(base, 'CA');
      const up = await script('scripts/db-up.ts', { DRAGSILK_HOME: CA });
      expect(up.code, up.err).toBe(0);
      const env = parseDbEnv({ DRAGSILK_HOME: CA });
      const d = makeDriver(`bolt://127.0.0.1:${env.boltPort}`, readAuthFile(env.authFile));
      try {
        expect(await readHomeMarker(d)).toEqual({ id: homeIdOf(CA), path: realish(CA) });
      } finally {
        await d.close();
      }
      expect(JSON.parse(readFileSync(join(CA, '.db-volume.json'), 'utf8'))).toMatchObject({ path: realish(CA) });
      const down = await script('scripts/db-down.ts', { DRAGSILK_HOME: CA });
      expect(down.code, down.err).toBe(0);
    }, 400_000);

    it('moved: refused with both paths and the way on; --moved-from proves it and rewrites everything; a copy and the same folder are refused', async () => {
      const hB = r3Home(base, 'hB');
      homes.push(parseDbEnv({ DRAGSILK_HOME: hB }).container);
      expect((await script('scripts/db-up.ts', { DRAGSILK_HOME: hB })).code).toBe(0);
      const oldName = parseDbEnv({ DRAGSILK_HOME: hB }).container;
      mkdirSync(join(hB, 'export'), { recursive: true });
      writeFileSync(join(hB, 'export', 'graph.jsonl'), RECORDS); // the home holds records (its export)
      const oldReal = realish(hB);
      renameSync(hB, join(base, 'hB2'));
      const hB2 = join(base, 'hB2');
      // before: the derived names follow the new path, so db:up wanted a new, empty database; it is refused and names the way on
      const up = await script('scripts/db-up.ts', { DRAGSILK_HOME: hB2 });
      expect(up.code).toBe(1);
      expect(up.err).toMatch(new RegExp(`pnpm db:adopt --moved-from ${oldReal}`));
      expect(up.err).toContain(realish(hB2));
      // a copy of the moved home cannot claim it was moved from hB2 while hB2 is there
      const copy = copyHome(hB2, join(base, 'hB3'));
      const c = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: copy }, '--moved-from', hB2);
      expect(c.code).toBe(1);
      expect(c.err).toMatch(new RegExp(`${realish(hB2)} still holds a data home`));
      rmSync(copy, { recursive: true, force: true });
      // the same folder is no move
      const same = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: hB2 }, '--moved-from', hB2);
      expect(same.code).toBe(1);
      expect(same.err).toMatch(/is this data home itself/);
      // the move, said once
      const mv = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: hB2 }, '--moved-from', oldReal);
      expect(mv.code, mv.err).toBe(0);
      expect(mv.out).toMatch(new RegExp(`moved from ${oldReal}`));
      expect(readDbRecord(hB2)).toMatchObject({ container: oldName, home_path: realish(hB2), label_path: oldReal });
      const env = parseDbEnv({ DRAGSILK_HOME: hB2 });
      expect(env.container).toBe(oldName);
      const d = makeDriver(`bolt://127.0.0.1:${env.boltPort}`, readAuthFile(env.authFile));
      try {
        expect(await readHomeMarker(d)).toEqual({ id: homeIdOf(hB2), path: realish(hB2) });
      } finally {
        await d.close();
      }
      // its container still reads its password from the old folder: --recreate, while it runs, is the step the command names
      expect(mv.out).toMatch(/NEXT, now: .*pnpm db:up --recreate while it runs/);
      const u = await script('scripts/db-up.ts', { DRAGSILK_HOME: hB2 });
      expect(u.code, u.err).toBe(0);
      expect(u.out).toMatch(/runs, but it reads its password file from .*which is gone/);
      expect(() => parseEnv({ DRAGSILK_HOME: hB2 })).not.toThrow();
      const re = await script('scripts/db-up.ts', { DRAGSILK_HOME: hB2 }, '--recreate');
      expect(re.code, re.err).toBe(0);
      expect(await docker('inspect', '-f', '{{index .Config.Labels "dragsilk.data-home"}}', oldName)).toBe(realish(hB2));
      expect(readDbRecord(hB2)?.label_path).toBeUndefined();
      // from now on its database is its own: db:down, db:up
      const dn = await script('scripts/db-down.ts', { DRAGSILK_HOME: hB2 });
      expect(dn.code, dn.err).toBe(0);
      const u2 = await script('scripts/db-up.ts', { DRAGSILK_HOME: hB2 });
      expect(u2.code, u2.err).toBe(0);
      // the old place gets nothing: a new folder at the old path has a database of its own
      expect((await script('scripts/db-down.ts', { DRAGSILK_HOME: hB2 })).code).toBe(0);
    }, 600_000);
  });
});

/** How many records the database on `port` holds (read with this data home's password). */
async function recordsOn(port: number, home: string): Promise<number> {
  const d = makeDriver(`bolt://127.0.0.1:${port}`, readAuthFile(join(home, '.secrets', 'dragsilk-neo4j-auth')));
  try {
    const s = d.session();
    try {
      return Number((await s.run('MATCH (n:Record) RETURN count(n) AS c')).records[0]?.get('c'));
    } finally {
      await s.close();
    }
  } finally {
    await d.close();
  }
}

describe('R4-4 (docker): the restore after a lost volume works for a home with records and a record, and for a fresh home beside a live one', () => {
  const name = r3Name('r');
  let base = '';
  let fresh = '';
  beforeAll(async () => {
    await r3Remove(name);
    base = scratchDir(made, 'dragsilk-r4-4-');
  }, 30_000);
  afterAll(async () => {
    await r3Remove(name);
    if (fresh) await removeDerived(fresh);
  }, 120_000);

  it('lost volume: db:up refuses a new database and names the restore; --no-seed makes an empty one; the server refuses it unmarked; restore, start: the same records', async () => {
    const hR = r3Home(base, 'hR');
    ensureAuthFile(join(hR, '.secrets', 'dragsilk-neo4j-auth'));
    ensureContainerCopy(join(hR, '.secrets', 'dragsilk-neo4j-auth'));
    await r3OldContainer(name, join(hR, '.secrets'));
    await adopt(name, { DRAGSILK_HOME: hR }, () => undefined);
    expect((await script('scripts/db-up.ts', { DRAGSILK_HOME: hR })).code).toBe(0);
    // three records, exported the way the server exports them
    const d = makeDriver(`bolt://127.0.0.1:${R3_BOLT}`, readAuthFile(join(hR, '.secrets', 'dragsilk-neo4j-auth')));
    try {
      const s = d.session();
      await s.run(`UNWIND ['W1','W2','W3'] AS id CREATE (:Decision:Record {id: id, title: 'restore ' + id, status: 'decided', context: 'c', created: datetime()})`);
      await s.close();
    } finally {
      await d.close();
    }
    const ex = await script('bin/dragsilk.ts', { DRAGSILK_HOME: hR }, 'export');
    expect(ex.code, ex.err).toBe(0);
    const before = await recordsOn(R3_BOLT, hR);
    expect(before).toBe(3);
    // the volume is lost
    await r3Remove(name);
    const plain = await script('scripts/db-up.ts', { DRAGSILK_HOME: hR });
    expect(plain.code).toBe(1);
    expect(plain.err).toMatch(/already holds records .*pnpm db:up --no-seed, then dragsilk restore-graph/);
    expect(await docker('ps', '-a', '-q', '--filter', `name=^/${name}$`)).toBe('');
    const empty = await script('scripts/db-up.ts', { DRAGSILK_HOME: hR }, '--no-seed');
    expect(empty.code, empty.err).toBe(0);
    expect(empty.out).toMatch(/an empty database for a restore/);
    // the server never starts on it: no mark, no records
    const s1 = await serverOnce({ DRAGSILK_HOME: hR, DRAGSILK_PORT: '4609', DRAGSILK_NO_GIT: '1' });
    expect(s1.code).toBe(1);
    const restore = await script('bin/dragsilk.ts', { DRAGSILK_HOME: hR }, 'restore-graph', join(hR, 'export', 'graph.jsonl'), '--into', `bolt://127.0.0.1:${R3_BOLT}`, '--yes-this-database');
    expect(restore.code, restore.err).toBe(0);
    // pnpm start runs db:up first: it marks the restored database for this data home
    const up = await script('scripts/db-up.ts', { DRAGSILK_HOME: hR });
    expect(up.code, up.err).toBe(0);
    expect(await recordsOn(R3_BOLT, hR)).toBe(before);
    expect(readDbRecord(hR)?.container_id).toBe(await docker('inspect', '-f', '{{.Id}}', name));
  }, 600_000);

  it('beside a live one: a new data home with the export restores into a database of its own; the live one is untouched', async () => {
    const hR = join(base, 'hR');
    const hN = r3Home(base, 'hN');
    fresh = parseDbEnv({ DRAGSILK_HOME: hN }).container;
    mkdirSync(join(hN, 'export'), { recursive: true });
    cpSync(join(hR, 'export', 'graph.jsonl'), join(hN, 'export', 'graph.jsonl'));
    const empty = await script('scripts/db-up.ts', { DRAGSILK_HOME: hN }, '--no-seed');
    expect(empty.code, empty.err).toBe(0);
    const port = parseDbEnv({ DRAGSILK_HOME: hN }).boltPort;
    expect(port).not.toBe(R3_BOLT);
    const restore = await script('bin/dragsilk.ts', { DRAGSILK_HOME: hN }, 'restore-graph', join(hN, 'export', 'graph.jsonl'), '--into', `bolt://127.0.0.1:${port}`, '--yes-this-database');
    expect(restore.code, restore.err).toBe(0);
    expect((await script('scripts/db-up.ts', { DRAGSILK_HOME: hN })).code).toBe(0);
    expect(await recordsOn(port, hN)).toBe(3);
    expect(await recordsOn(R3_BOLT, hR)).toBe(3);
  }, 600_000);
});

describe('R4-3: a backup folder is claimed only with this data home\'s database proven; a claim never replaces today\'s graph file', () => {
  it('a copy with the database down claims nothing; a copy with the database up is refused by the mark; the real home claims it and keeps today\'s file', async () => {
    const { runBackup } = await import('../src/ops/backup.ts');
    const { TEST_CONFIG, reset, testNeo } = await import('./graph/helper.ts');
    const { bindHome } = await import('../src/db/ownership.ts');
    const neo = testNeo();
    const base = scratchDir(made, 'dragsilk-r4-3-');
    const hA = r3Home(base, 'hA');
    const hAc = copyHome(hA, join(base, 'hAc'));
    mkdirSync(join(hAc, 'export'), { recursive: true });
    writeFileSync(join(hAc, 'export', 'graph.jsonl'), RECORDS); // the copy's export (stale: what a copy made days ago holds)
    // the owner's backup folder as it is after the update: graph files of earlier days and of today, no owner file yet
    const dir = join(base, 'backup');
    const now = new Date('2026-12-31T10:00:00Z');
    mkdirSync(join(dir, 'graph'), { recursive: true });
    writeFileSync(join(dir, 'graph', 'graph-2026-12-30.jsonl'), 'yesterday\n');
    writeFileSync(join(dir, 'graph', 'graph-2026-12-31.jsonl'), 'today, from the old server\n');
    const cfg = { ...TEST_CONFIG, backup_dir: dir };
    const today = (): string => readFileSync(join(dir, 'graph', 'graph-2026-12-31.jsonl'), 'utf8');
    // the copy, database down: refused before anything is written
    await expect(runBackup({ config: cfg, dataDir: join(hAc, 'data'), homeDir: hAc, driver: null, now })).rejects.toThrow(/has no owner file and already holds backups .*Nothing was copied.*dragsilk backup --claim/);
    await expect(runBackup({ config: cfg, dataDir: join(hAc, 'data'), homeDir: hAc, driver: null, now, claim: true })).rejects.toThrow(/has no owner file yet: it is claimed only by a backup with this data home's database up .*Nothing was copied/);
    expect(existsSync(join(dir, '.data-home.json'))).toBe(false);
    expect(today()).toBe('today, from the old server\n');
    // the copy, database up but marked for hA: refused by the mark
    const shared = makeDriver(neo.uri, neo);
    try {
      await reset(shared);
      await writeHomeMarker(shared, hA);
      const asCopy = bindHome(makeDriver(neo.uri, neo), hAc);
      try {
        await expect(runBackup({ config: cfg, dataDir: join(hAc, 'data'), homeDir: hAc, driver: asCopy, now, claim: true })).rejects.toThrow(new RegExp(`belongs to the data home ${realish(hA)} \\(its mark says so\\)`));
      } finally {
        await asCopy.close();
      }
      expect(existsSync(join(dir, '.data-home.json'))).toBe(false);
      expect(today()).toBe('today, from the old server\n');
      // the real home, its database proven: it claims the folder; today's file, written before the claim, is kept
      const asA = bindHome(makeDriver(neo.uri, neo), hA);
      try {
        // R5-5: the folder already holds backups and has no owner file: claimed only when told so (dragsilk backup --claim)
        await expect(runBackup({ config: cfg, dataDir: join(hA, 'data'), homeDir: hA, driver: asA, now })).rejects.toThrow(/dragsilk backup --claim/);
        const r = await runBackup({ config: cfg, dataDir: join(hA, 'data'), homeDir: hA, driver: asA, now, claim: true });
        expect(r.text).toMatch(/claimed the backup folder .* for this data home/);
        expect(r.text).toMatch(/today's graph file graph-2026-12-31\.jsonl was there before this data home claimed the folder: kept/);
      } finally {
        await asA.close();
      }
      expect(JSON.parse(readFileSync(join(dir, '.data-home.json'), 'utf8'))).toMatchObject({ home_id: homeIdOf(hA), path: realish(hA) });
      expect(today()).toBe('today, from the old server\n');
      expect(readFileSync(join(dir, 'graph', 'graph-2026-12-30.jsonl'), 'utf8')).toBe('yesterday\n');
      // from then on a backup of hA runs with its database down too (its own folder); the copy is refused before any write
      const next = await runBackup({ config: cfg, dataDir: join(hA, 'data'), homeDir: hA, driver: null, now: new Date('2027-01-01T10:00:00Z') });
      expect(next.graphFile).toBe('graph-2027-01-01.jsonl');
      await expect(runBackup({ config: cfg, dataDir: join(hAc, 'data'), homeDir: hAc, driver: null, now })).rejects.toThrow(/belongs to the data home .*Nothing was copied/);
    } finally {
      await reset(shared);
      await shared.close();
    }
  });
});

describe('R4-7 (docker): db:down lets Neo4j shut down cleanly (exit 0, not killed with 137)', () => {
  const name = r3Name('t');
  let base = '';
  beforeAll(async () => {
    await r3Remove(name);
    base = scratchDir(made, 'dragsilk-r4-7-');
  }, 30_000);
  afterAll(async () => r3Remove(name), 60_000);

  it('db:down ends the database with exit code 0', async () => {
    const h = r3Home(base, 'h');
    expect((await script('scripts/db-up.ts', r3Env(h, name))).code).toBe(0);
    const down = await script('scripts/db-down.ts', r3Env(h, name));
    expect(down.code, down.err).toBe(0);
    expect(await docker('inspect', '-f', '{{.State.ExitCode}}', name)).toBe('0');
    expect(await docker('logs', '--tail', '3', name)).toMatch(/Stopped\./);
  }, 300_000);
});

describe('R3-6 leftover, R4-7: the server lock and port file of a copy are the original\'s, never the copy\'s', () => {
  it('a copy does not queue for the original\'s port, and a copied lock of a live server does not stop the copy\'s own server from taking its lock', async () => {
    const { Tracker } = await import('../src/cli/tracker.ts');
    const { loadConfig } = await import('../src/config.ts');
    const { lockHome, processStart } = await import('../src/server/lock.ts');
    const base = scratchDir(made, 'dragsilk-r4-sp-');
    const hA = r3Home(base, 'hA');
    // hA's server listens (a live process holds hA's lock), then hA is copied byte for byte
    const sleeper = spawn('sleep', ['120'], { stdio: 'ignore' });
    try {
      const started = processStart(sleeper.pid!);
      const lock = lockHome(hA);
      lock.setPort(45999);
      const body = JSON.parse(readFileSync(join(hA, '.server.lock'), 'utf8')) as Record<string, unknown>;
      writeFileSync(join(hA, '.server.lock'), JSON.stringify({ ...body, pid: sleeper.pid, started }));
      const hAc = join(base, 'hAc');
      cpSync(hA, hAc, { recursive: true, preserveTimestamps: true });
      const envA = parseEnv({ DRAGSILK_HOME: hA });
      const envC = parseEnv({ DRAGSILK_HOME: hAc });
      expect(new Tracker(envA, loadConfig(envA.configPath)).ownPorts()).toEqual([45999]);
      expect(new Tracker(envC, loadConfig(envC.configPath)).ownPorts()).toEqual([]);
      // the copy's server takes its own lock: the one it holds was copied from hA (whose server still runs there)
      const mine = lockHome(hAc);
      expect(JSON.parse(readFileSync(join(hAc, '.server.lock'), 'utf8'))).toMatchObject({ pid: process.pid, home: realish(hAc) });
      mine.release();
      // hA's own lock is still refused while its holder lives
      expect(() => lockHome(hA)).toThrow(/a server of this data home .* already runs/);
    } finally {
      sleeper.kill();
    }
  });
});

describe('move tooling: a server is found by its lock and port file; an old-format outbox line is never sent; the move and the carry say whose a call is', () => {
  const move = (...args: string[]) => script('scripts/move-to-data-home.ts', {}, ...args);
  /** An old folder made by the code before data homes: settings, an export, one call queued with no data home in it. */
  function oldFolder(base: string): string {
    const from = join(base, 'code');
    mkdirSync(join(from, 'export'), { recursive: true });
    mkdirSync(join(from, 'outbox'), { recursive: true });
    writeFileSync(join(from, 'dragsilk.config.json'), '{"port": 4698}\n');
    writeFileSync(join(from, 'export', 'graph.jsonl'), RECORDS);
    writeFileSync(join(from, 'outbox', 'calls.jsonl'), '{"v":1,"at":"","command":"new item x","mutation":"addItem","variables":{"title":"x"},"by":"agent","clientKey":"k-old"}\n');
    return from;
  }

  it('--carry --apply refuses while a server of either side runs on a port its settings do not name (lock or port file)', async () => {
    const { createServer } = await import('node:net');
    const { processStart } = await import('../src/server/lock.ts');
    const base = scratchDir(made, 'dragsilk-r4-mv-');
    const a = oldFolder(base);
    const b = r3Home(base, 'b', 4698);
    // b's server listens on another port than its settings say (DRAGSILK_PORT, or it moved up past a taken one): its port file names it
    const srv = createServer().listen(0, '127.0.0.1');
    await new Promise((ok) => srv.once('listening', ok));
    const port = (srv.address() as { port: number }).port;
    try {
      writeFileSync(join(b, '.server-port'), JSON.stringify({ port, home_id: homeIdOf(b), path: realish(b) }));
      const r = await move('--from', a, '--to', b, '--carry', '--apply');
      expect(r.code).toBe(1);
      expect(r.err).toMatch(new RegExp(`a server of ${realish(b)} answers on 127\\.0\\.0\\.1:${port}.*nothing was carried`));
      expect(existsSync(join(b, 'outbox', 'calls.jsonl'))).toBe(false);
    } finally {
      await new Promise((ok) => srv.close(ok));
    }
    rmSync(join(b, '.server-port'));
    // its lock names a live process (a server still starting, before it listens)
    const sleeper = spawn('sleep', ['60'], { stdio: 'ignore' });
    try {
      writeFileSync(join(b, '.server.lock'), JSON.stringify({ pid: sleeper.pid, port: null, started: processStart(sleeper.pid!), home: realish(b) }));
      const r = await move('--from', a, '--to', b, '--carry', '--apply');
      expect(r.code).toBe(1);
      expect(r.err).toMatch(new RegExp(`a server of ${realish(b)} runs \\(pid ${sleeper.pid}`));
    } finally {
      sleeper.kill();
    }
  });

  it('the replay sets an old-format line (no data home in it) aside; the move and the carry write the data home into the lines they copy', async () => {
    const { Outbox, replay } = await import('../src/cli/outbox.ts');
    const base = scratchDir(made, 'dragsilk-r4-ob-');
    const box = new Outbox(join(base, 'outbox'));
    await box.append([{ v: 1, at: '', command: 'new item x', mutation: 'addItem', variables: { title: 'x' }, by: 'agent', clientKey: 'k1' }]);
    let sent = 0;
    const r = await replay(box, { send: async () => (sent++, { kind: 'ok', done: { id: 'I-1' } as never }), agentOf: async () => null }, { home: 'fedcba9876543210' });
    expect(sent).toBe(0);
    expect(r.refused).toEqual([{ command: 'new item x', reason: expect.stringMatching(/says no data folder/) }]);
    // the move: the copied outbox line names the data home it was copied into, and --verify still finds the two sides equal
    const from = oldFolder(base);
    const to = join(base, 'home');
    const ap = await move('--from', from, '--to', to, '--apply');
    expect(ap.code, ap.err).toBe(0);
    const line = JSON.parse(readFileSync(join(to, 'outbox', 'calls.jsonl'), 'utf8').trim()) as { clientKey: string; home?: string };
    expect(line).toMatchObject({ clientKey: 'k-old', home: homeIdOf(to) });
    expect(readFileSync(join(from, 'outbox', 'calls.jsonl'), 'utf8')).not.toContain('"home"');
    expect((await move('--from', from, '--to', to, '--verify')).code).toBe(0);
    // the carry: a call the old code queued later gets the data home too; carried back into the old folder, it keeps the one it has
    writeFileSync(join(from, 'outbox', 'calls.jsonl'), readFileSync(join(from, 'outbox', 'calls.jsonl'), 'utf8') + '{"v":1,"at":"","command":"new item y","mutation":"addItem","variables":{"title":"y"},"by":"agent","clientKey":"k-later"}\n');
    const c = await move('--from', from, '--to', to, '--carry', '--apply');
    expect(c.code, c.err).toBe(0);
    const lines = readFileSync(join(to, 'outbox', 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { clientKey: string; home?: string });
    expect(lines.map((l) => [l.clientKey, l.home])).toEqual([['k-old', homeIdOf(to)], ['k-later', homeIdOf(to)]]);
  });
});

describe('the move of an installation that still has the names of before the rename (renamed.json)', () => {
  it('--apply copies the old settings file and password files under the new names; --verify and --carry compare by the mapped names; db:adopt takes an old container name', async () => {
    const { renamed } = await import('../src/renamed.ts');
    const r = renamed();
    if (!r) return; // a tree without renamed.json (the public one): nobody there had other names
    const move = (...args: string[]) => script('scripts/move-to-data-home.ts', {}, ...args);
    const base = scratchDir(made, 'dragsilk-r4-rn-');
    const code = join(base, 'code');
    mkdirSync(join(code, 'export'), { recursive: true });
    mkdirSync(join(code, '.secrets'), { recursive: true, mode: 0o700 });
    writeFileSync(join(code, r.settings_file), '{"port": 4698}\n');
    writeFileSync(join(code, 'export', 'graph.jsonl'), RECORDS);
    for (const s of r.secret_files) writeFileSync(join(code, '.secrets', s.old), 'neo4j/not-a-real-one', { mode: 0o600 });
    const home = join(base, 'home');
    const ap = await move('--from', code, '--to', home, '--apply');
    expect(ap.code, ap.err).toBe(0);
    expect(ap.out).toMatch(new RegExp(`${r.settings_file} becomes dragsilk\\.config\\.json`));
    expect(existsSync(join(home, 'dragsilk.config.json'))).toBe(true);
    expect(existsSync(join(home, r.settings_file))).toBe(false);
    for (const s of r.secret_files) {
      expect(existsSync(join(home, '.secrets', s.new)), s.new).toBe(true);
      expect(existsSync(join(home, '.secrets', s.old)), s.old).toBe(false);
    }
    expect((await move('--from', code, '--to', home, '--verify')).code).toBe(0);
    expect((await move('--from', code, '--to', home, '--carry')).code).toBe(0);
    // the way back after step 10 (the old folder's .secrets deleted): the carry puts the password files back under their OLD names
    rmSync(join(code, '.secrets'), { recursive: true, force: true });
    const back = await move('--from', home, '--to', code, '--carry', '--apply');
    expect(back.code, back.err).toBe(0);
    for (const s of r.secret_files) expect(existsSync(join(code, '.secrets', s.old)), s.old).toBe(true);
    // db:adopt accepts a container of the old prefix (the owner's old container): it looks for it instead of refusing the name
    const ad = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: home }, '--container', `${r.container_prefixes[0]}neo4j-no-such-test`);
    expect(ad.code).toBe(1);
    expect(ad.err).toMatch(/there is no container/);
  });
});

describe('the adoption record takes the compose projects the old code could make', () => {
  it('an old prefix project (<old prefix>...) is a project of this installation, as the old code allowed it', async () => {
    const { renamed, recordProjectOk } = await import('../src/renamed.ts');
    const r = renamed();
    if (!r || r.container_prefixes.length === 0) return;
    const p = r.container_prefixes[0]!;
    expect(recordProjectOk(`${p}oss-rehearsal`, r)).toBe(true);
    expect(recordProjectOk(`${p}`, r)).toBe(false);
    expect(recordProjectOk('someone-else', r)).toBe(false);
  });
});

describe('the carry after step 5: the code folder keeps its old password names after its settings file left with the merge (walk, bugs 1 and 2)', () => {
  it('a folder with an old password file and no new settings file is old-named; two files for one target are never both copied', async () => {
    const { renamed } = await import('../src/renamed.ts');
    const r = renamed();
    if (!r) return;
    const move = (...args: string[]) => script('scripts/move-to-data-home.ts', {}, ...args);
    const base = scratchDir(made, 'dragsilk-r4-wk-');
    const code = join(base, 'code');
    mkdirSync(join(code, '.secrets'), { recursive: true, mode: 0o700 });
    for (const s of r.secret_files) writeFileSync(join(code, '.secrets', s.old), 'neo4j/not-a-real-one', { mode: 0o600 });
    const home = r3Home(base, 'home', 4698);
    mkdirSync(join(home, '.secrets'), { recursive: true, mode: 0o700 });
    for (const s of r.secret_files) writeFileSync(join(home, '.secrets', s.new), 'neo4j/not-a-real-one', { mode: 0o600 });
    // the code folder after the merge: no settings file of either name, its old password files still there
    const plan = await move('--from', code, '--to', home, '--carry');
    expect(plan.code, plan.out).toBe(0);
    expect(plan.out).toMatch(/nothing to carry/);
    // a data home that holds both names (a carry of the code before this fix): the way back copies one file per target
    for (const s of r.secret_files) writeFileSync(join(home, '.secrets', s.old), 'neo4j/not-a-real-one', { mode: 0o600 });
    rmSync(join(code, '.secrets'), { recursive: true, force: true });
    writeFileSync(join(code, r.settings_file), '{}\n');
    const back = await move('--from', home, '--to', code, '--carry', '--apply');
    expect(back.code, back.err).toBe(0);
    for (const s of r.secret_files) expect(existsSync(join(code, '.secrets', s.old))).toBe(true);
  });
});
