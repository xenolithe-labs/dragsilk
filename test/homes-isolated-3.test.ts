// Review round 3 of the data homes (REVIEW3, R3-1 to R3-9): no write, job, outbox replay, export or backup ever touches a database whose
// ownership was not proven on the connection in use; every database db:up sets up carries its data home's mark; two db:up at once never
// remove a container; a checkout with no variables never maps onto an existing database.
import { spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbUp } from '../scripts/db-up.ts';
import { readAuthFile } from '../src/db/auth.ts';
import { makeDriver } from '../src/db/driver.ts';
import { readHomeMarker, writeHomeMarker } from '../src/db/home-marker.ts';
import { homeIdOf, repoRoot } from '../src/env.ts';
import { exportText } from '../src/ops/export.ts';
import { reset, testDriver, testNeo } from './graph/helper.ts';
import { docker, r3DbEnv, r3Env, r3Home, r3Name, r3OldContainer, r3Remove, scratchDir, tcpProxy } from './r3-db.ts';
import { bindHome, ForeignDatabase } from '../src/db/ownership.ts';
import { withWrite } from '../src/db/access.ts';
import { ensureAuthFile, ensureContainerCopy } from '../src/db/auth.ts';
import { adopt } from '../scripts/db-adopt.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { systemPort } from './ports.ts';
import { TEST_ENV } from '../scripts/testenv.ts';
import { readDbRecord as readRec, writeDbRecord as writeRec } from '../src/db/record.ts';

const made: string[] = [];
const shared = testDriver();

/** R4-1: the original's adoption record written again for a copy (a forged record): only the database's password and mark can refuse that copy. */
function rebindRecord(from: string, to: string): void {
  writeRec(to, readRec(from)!);
}
afterAll(async () => {
  await reset(shared);
  await shared.close();
  made.forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** Run the server's real entry; it is stopped as soon as it says it listens (the tests want the refusal, or the start). */
export function runMain(env: Record<string, string>, o: { keep?: boolean; killAfterMs?: number } = {}): { done: Promise<{ code: number | null; out: string; err: string }>; out: () => string; pid: number } {
  const child = spawn(process.execPath, [join(repoRoot, 'src', 'server', 'server.ts')], { env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', DOCKER_CONFIG: process.env['DOCKER_CONFIG'] ?? '', DRAGSILK_NO_GIT: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (c: Buffer) => (out += c.toString()));
  child.stderr.on('data', (c: Buffer) => (err += c.toString()));
  const done = new Promise<{ code: number | null; out: string; err: string }>((ok) => {
    const timer = setTimeout(() => child.kill('SIGKILL'), o.killAfterMs ?? 60_000);
    const poll = setInterval(() => {
      if (!o.keep && out.includes('tracker: http://')) child.kill('SIGTERM');
    }, 100);
    child.on('exit', (code) => {
      clearTimeout(timer);
      clearInterval(poll);
      ok({ code, out, err });
    });
  });
  return { done, out: () => out, pid: child.pid! };
}

function authFileOf(neo: { user: string; password: string }, dir: string): string {
  const f = join(dir, 'auth');
  writeFileSync(f, `${neo.user}/${neo.password}`, { mode: 0o600 });
  chmodSync(f, 0o600);
  return f;
}

describe('R3-2: every database db:up sets up carries its data home mark; the server alone needs it', () => {
  it('the server started alone on a database with no mark refuses, names db:up, and starts nothing', async () => {
    await reset(shared); // the fixed nodes only: no mark (a database made by db:up before review 3, or by hand)
    const base = scratchDir(made, 'dragsilk-r3-2-');
    const home = r3Home(base, 'h');
    const r = await runMain({ DRAGSILK_HOME: home, DRAGSILK_NEO4J_URI: testNeo().uri, DRAGSILK_NEO4J_AUTH_FILE: authFileOf(testNeo(), base), DRAGSILK_PORT: String(await systemPort()) }).done;
    expect(r.code).toBe(1);
    expect(r.out).not.toContain('tracker: http://');
    expect(r.err).toMatch(/^tracker: the database at bolt:\/\/127\.0\.0\.1:\d+ carries no data-home mark, so it is not proven to be the database of .*\. Nothing was done\. Run pnpm db:up with this DRAGSILK_HOME/m);
    // with this home's mark it starts
    await writeHomeMarker(shared, home);
    const ok = await runMain({ DRAGSILK_HOME: home, DRAGSILK_NEO4J_URI: testNeo().uri, DRAGSILK_NEO4J_AUTH_FILE: authFileOf(testNeo(), base), DRAGSILK_PORT: String(await systemPort()) }).done;
    expect(ok.out).toContain('tracker: http://');
  });

  describe('with a database of its own (docker)', () => {
    const name = r3Name('m');
    let base = '';
    beforeAll(async () => {
      await r3Remove(name);
      base = scratchDir(made, 'dragsilk-r3-2d-');
    }, 30_000);
    afterAll(async () => r3Remove(name), 60_000);

    it('db:up marks a new database for its data home; a second run keeps it; the export never carries it', async () => {
      const home = r3Home(base, 'a');
      const env = r3DbEnv(home, name);
      const said: string[] = [];
      await dbUp(env, (s) => said.push(s));
      const d = makeDriver(`bolt://127.0.0.1:${env.boltPort}`, readAuthFile(env.authFile));
      try {
        expect(await readHomeMarker(d)).toMatchObject({ id: homeIdOf(home) });
        expect(said.join('\n')).toMatch(/marked the database for this data home/);
        const { text } = await exportText(d);
        expect(text).not.toMatch(/dataHome/);
        await dbUp(env, () => undefined);
        expect(await readHomeMarker(d)).toMatchObject({ id: homeIdOf(home) });
        // a database marked for another existing data home is refused by db:up, and nothing is seeded into it
        const other = r3Home(base, 'other');
        await writeHomeMarker(d, other);
        await expect(dbUp(env, () => undefined)).rejects.toThrow(/belongs to the data home .*other \(its mark says so\), not to .*a\. Nothing was touched/);
        expect(await readHomeMarker(d)).toMatchObject({ id: homeIdOf(other) });
      } finally {
        await d.close();
      }
    }, 240_000);
  });
});


const node = promisify(execFile);
/** A script of this repository run as a child, with exactly this environment plus PATH; never throws. */
async function script(file: string, env: Record<string, string>, ...args: string[]): Promise<{ code: number; out: string; err: string }> {
  return node(process.execPath, [join(repoRoot, file), ...args], { env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', DOCKER_CONFIG: process.env['DOCKER_CONFIG'] ?? '', DRAGSILK_NO_GIT: '1', ...env }, timeout: 240_000 }).then(
    (r) => ({ code: 0, out: r.stdout, err: r.stderr }),
    (e: { code?: number; stdout?: string; stderr?: string }) => ({ code: typeof e.code === 'number' ? e.code : -1, out: e.stdout ?? '', err: e.stderr ?? '' }),
  );
}

async function records(d: ReturnType<typeof testDriver>, title?: string): Promise<number> {
  const s = d.session();
  try {
    const r = await s.run(title === undefined ? 'MATCH (n:Record) RETURN count(n) AS c' : 'MATCH (n:Record) WHERE n.title = $t RETURN count(n) AS c', { t: title ?? '' });
    return Number(r.records[0]?.get('c'));
  } finally {
    await s.close();
  }
}

describe('R3-1: no write, job, replay, export or backup on a database whose ownership is not proven on the connection in use', () => {
  it('a driver bound to a data home proves the mark in every transaction: another home\'s mark or none, and nothing of the transaction runs', async () => {
    await reset(shared);
    const base = scratchDir(made, 'dragsilk-r3-1u-');
    const a = r3Home(base, 'a');
    const b = r3Home(base, 'b');
    const neo = testNeo();
    const seen: string[] = [];
    const bound = bindHome(makeDriver(neo.uri, neo), a, (why) => seen.push(why));
    try {
      const write = (): Promise<void> => withWrite(bound, (tx) => tx.exec(`MERGE (m:Meta {id: 'meta'}) SET m.lastExportAt = datetime()`));
      await expect(write()).rejects.toThrow(ForeignDatabase); // no mark: not proven
      await writeHomeMarker(shared, b);
      await expect(write()).rejects.toThrow(/belongs to the data home .*b \(its mark says so\), not to .*a\./);
      expect(seen).toHaveLength(2);
      const s = shared.session();
      expect((await s.run(`MATCH (m:Meta {id: 'meta'}) RETURN m.lastExportAt AS t`)).records[0]?.get('t')).toBeNull();
      await s.close();
      await writeHomeMarker(shared, a);
      await expect(write()).resolves.toBeUndefined();
    } finally {
      await bound.close();
    }
  });

  it('the server refuses to start when the database does not answer within db_start_wait_seconds, and says how to start it', async () => {
    const base = scratchDir(made, 'dragsilk-r3-1w-');
    const home = r3Home(base, 'h');
    const cfg = JSON.parse(readFileSync(join(home, 'dragsilk.config.json'), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(home, 'dragsilk.config.json'), JSON.stringify({ ...cfg, db_start_wait_seconds: 2 }));
    const dead = await systemPort();
    const t0 = Date.now();
    const r = await runMain({ DRAGSILK_HOME: home, DRAGSILK_NEO4J_URI: `bolt://127.0.0.1:${dead}`, DRAGSILK_NEO4J_AUTH_FILE: authFileOf(testNeo(), base), DRAGSILK_PORT: String(await systemPort()) }).done;
    expect(r.code).toBe(1);
    expect(r.out).not.toContain('tracker: http://');
    expect(r.err.trim().split('\n')).toHaveLength(1);
    expect(r.err).toMatch(new RegExp(`^tracker: the database at bolt://127\\.0\\.0\\.1:${dead} did not answer within 2 seconds \\(db_start_wait_seconds\\)\\. Nothing was started.*Start it with "pnpm bootstrap"`));
    expect(Date.now() - t0).toBeLessThan(30_000);
  });

  it('a database that comes back as another data home\'s after a loss stops the server with one line; no write reaches it', async () => {
    await reset(shared);
    const base = scratchDir(made, 'dragsilk-r3-1p-');
    const home = r3Home(base, 'h');
    const other = r3Home(base, 'other');
    const cfg = JSON.parse(readFileSync(join(home, 'dragsilk.config.json'), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(home, 'dragsilk.config.json'), JSON.stringify({ ...cfg, db_watch_seconds: 1 }));
    await writeHomeMarker(shared, home);
    const neo = testNeo();
    const proxy = await tcpProxy(Number(/:(\d+)$/.exec(neo.uri)![1]));
    try {
      const port = await systemPort();
      const srv = runMain({ DRAGSILK_HOME: home, DRAGSILK_NEO4J_URI: `bolt://127.0.0.1:${proxy.port}`, DRAGSILK_NEO4J_AUTH_FILE: authFileOf(neo, base), DRAGSILK_PORT: String(port) }, { keep: true, killAfterMs: 90_000 });
      for (let i = 0; i < 300 && !srv.out().includes('tracker: http://'); i++) await new Promise((r) => setTimeout(r, 100));
      expect(srv.out()).toContain('tracker: http://');
      // the database goes away; while it is away it becomes another data home's (a copy's database started on the same port)
      proxy.cut();
      await new Promise((r) => setTimeout(r, 1500));
      await writeHomeMarker(shared, other);
      const before = await records(shared);
      proxy.resume();
      const end = await srv.done;
      expect(end.code).toBe(1);
      const lines = end.err.trim().split('\n').filter((l) => !/not reachable; will try again/.test(l));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^tracker: the database belongs to the data home .*other \(its mark says so\), not to .*h\. Nothing was touched\..*The server stopped\.$/);
      expect(await records(shared)).toBe(before);
      const s = shared.session();
      expect((await s.run(`MATCH (m:Meta {id: 'meta'}) RETURN m.lastExportAt AS t`)).records[0]?.get('t')).toBeNull();
      await s.close();
    } finally {
      await proxy.close();
    }
  }, 120_000);

  describe("the reviewer's sequence (docker): a copy of an adopted home, the database stopped, the copy's server started, the database started from the original", () => {
    const name = r3Name('o');
    let base = '';
    beforeAll(async () => {
      await r3Remove(name);
      base = scratchDir(made, 'dragsilk-r3-1d-');
    }, 30_000);
    afterAll(async () => r3Remove(name), 60_000);

    it('the copy never starts on the original\'s database and writes nothing into it', async () => {
      // hO: a data home that adopted a container made before data homes (no label), with its password
      const hO = r3Home(base, 'hO');
      ensureAuthFile(join(hO, '.secrets', 'dragsilk-neo4j-auth'));
      ensureContainerCopy(join(hO, '.secrets', 'dragsilk-neo4j-auth'));
      await r3OldContainer(name, join(hO, '.secrets'));
      await adopt(name, { DRAGSILK_HOME: hO }, () => undefined);
      const up = await script('scripts/db-up.ts', { DRAGSILK_HOME: hO });
      expect(up.code, up.err).toBe(0);
      const d = makeDriver(`bolt://127.0.0.1:${JSON.parse(readFileSync(join(hO, 'database.json'), 'utf8')).bolt_port}`, readAuthFile(join(hO, '.secrets', 'dragsilk-neo4j-auth')));
      try {
        // hO4 = cp -a hO: its database.json, password and settings; the copy's server is given a long wait
        const hO4 = join(base, 'hO4');
        cpSync(hO, hO4, { recursive: true, preserveTimestamps: true });
        rmSync(join(hO4, '.server.lock'), { force: true });
        // R4-1: a plain copy is refused at once by its record (it names hO); this one's record was rewritten for itself, so the mark must refuse it
        rebindRecord(hO, hO4);
        const cfg = JSON.parse(readFileSync(join(hO4, 'dragsilk.config.json'), 'utf8')) as Record<string, unknown>;
        writeFileSync(join(hO4, 'dragsilk.config.json'), JSON.stringify({ ...cfg, db_start_wait_seconds: 120 }));
        const down = await script('scripts/db-down.ts', { DRAGSILK_HOME: hO });
        expect(down.code, down.err).toBe(0);
        expect(await docker('inspect', '-f', '{{.State.Status}}', name)).toBe('exited');
        const copy = runMain({ DRAGSILK_HOME: hO4, DRAGSILK_PORT: String(await systemPort()) }, { keep: true, killAfterMs: 200_000 });
        await new Promise((r) => setTimeout(r, 3000));
        expect(copy.out()).not.toContain('tracker: http://');
        const again = await script('scripts/db-up.ts', { DRAGSILK_HOME: hO });
        expect(again.code, again.err).toBe(0);
        const end = await copy.done;
        expect(end.code).toBe(1);
        expect(end.out).not.toContain('tracker: http://');
        expect(end.err).toMatch(/^tracker: the database at bolt:\/\/127\.0\.0\.1:\d+ belongs to the data home .*hO \(its mark says so\), not to .*hO4\. Nothing was touched/m);
        // a write from the copy: nothing answers for it (no server of hO4) and nothing reaches hO's database
        const n = await records(d);
        const w = await script('bin/dragsilk.ts', { DRAGSILK_HOME: hO4, DRAGSILK_BY: 'agent-r3' }, 'new', 'initiative', '--title', 'copy-hO4-write', '--summary', 'A write from a copy of a data home.');
        expect(w.out).not.toMatch(/^P-\d+/m);
        expect(await records(d, 'copy-hO4-write')).toBe(0);
        expect(await records(d)).toBe(n);
        // and with the database up, the copy is refused at once, as before
        const late = await runMain({ DRAGSILK_HOME: hO4, DRAGSILK_PORT: String(await systemPort()) }).done;
        expect(late.code).toBe(1);
        expect(late.err).toMatch(/belongs to the data home .*hO \(its mark says so\)/);
      } finally {
        await d.close();
      }
    }, 400_000);
  });
});

describe('R3-3: two db:up at once in one compose project never remove a container (docker)', () => {
  const x = r3Name('x');
  const y = r3Name('y');
  let base = '';
  let shim = '';
  beforeAll(async () => {
    await r3Remove(x);
    await r3Remove(y);
    base = scratchDir(made, 'dragsilk-r3-3-');
    // a docker on PATH that waits before `docker compose` when asked: the reviewer's forced order "X checks, Y creates, X composes"
    shim = join(base, 'bin');
    const real = (await node('/bin/sh', ['-c', 'command -v docker'])).stdout.trim();
    mkdirSync(shim);
    writeFileSync(join(shim, 'docker'), `#!/bin/sh\nif [ "$1" = compose ] && [ -n "$R3_SLEEP_COMPOSE" ]; then sleep "$R3_SLEEP_COMPOSE"; fi\nexec ${real} "$@"\n`, { mode: 0o755 });
  }, 60_000);
  afterAll(async () => {
    await r3Remove(x);
    await r3Remove(y);
    await r3Remove(x); // the project's network (named after x) can only go once y, which joined it, is gone
  }, 60_000);

  const tmpfs = (): string => {
    const f = join(base, 'tmpfs.yml');
    writeFileSync(f, 'services:\n  neo4j:\n    volumes: !reset []\n    tmpfs:\n      - /data\n');
    return f;
  };
  /** db:up of a home whose container is `name` in the shared compose project `project`, on its own ports. */
  const up = (home: string, name: string, project: string, ports: { bolt: number; http: number }, more: Record<string, string>) =>
    script('scripts/db-up.ts', { ...r3Env(home, name, { DRAGSILK_DB_PROJECT: project, DRAGSILK_DB_BOLT_PORT: String(ports.bolt), DRAGSILK_DB_HTTP_PORT: String(ports.http), DRAGSILK_COMPOSE_OVERRIDE: tmpfs() }), PATH: `${shim}:${process.env['PATH'] ?? ''}`, ...more });
  const ids = async (): Promise<string> => docker('ps', '-a', '--filter', `label=com.docker.compose.project=${x}`, '--format', '{{.Names}}');

  it.each([
    ['one lock folder: the second start waits for the first, then is refused', true],
    ['no shared lock (two lock folders): --no-recreate still never removes the first container', false],
  ])('%s', async (_what, sharedLock) => {
    await r3Remove(x);
    await r3Remove(y);
    const hx = r3Home(base, `hx-${String(sharedLock)}`);
    const hy = r3Home(base, `hy-${String(sharedLock)}`);
    const locks = join(base, `locks-${String(sharedLock)}`);
    const portsX = { bolt: TEST_ENV.restore.bolt, http: TEST_ENV.restore.http };
    const portsY = { bolt: TEST_ENV.e2e.bolt, http: TEST_ENV.e2e.http };
    // X sleeps 12 s before its compose; Y starts 2 s later with no sleep
    const px = up(hx, x, x, portsX, { R3_SLEEP_COMPOSE: '12', DRAGSILK_DB_LOCK_DIR: locks });
    await new Promise((r) => setTimeout(r, 2000));
    const py = up(hy, y, x, portsY, { DRAGSILK_DB_LOCK_DIR: sharedLock ? locks : join(base, `locks-y-${String(sharedLock)}`) });
    const [rx, ry] = await Promise.all([px, py]);
    const left = await ids();
    // exactly one container in the project, nothing removed: the one that was made first is still there
    expect(left.split('\n').filter(Boolean)).toHaveLength(1);
    if (sharedLock) {
      expect(rx.code, rx.err).toBe(0);
      expect(ry.code).toBe(1);
      expect(ry.err).toMatch(new RegExp(`the compose project ${x} already holds the container ${x}`));
      expect(left).toBe(x);
    } else {
      // Y made its container while X slept; X's compose must neither remove nor replace it, and X says so
      expect(ry.code, ry.err).toBe(0);
      expect(left).toBe(y);
      expect(rx.code).toBe(1);
      expect(rx.err).toMatch(/Nothing was removed \(db:up never replaces a container of the project\)/);
    }
  }, 400_000);
});

describe('R3-4: a checkout with no variables never maps onto an existing database', () => {
  it('every data home, the default one included, derives its names from its path: none is a fixed name', async () => {
    const { parseDbEnv } = await import('../scripts/dbenv.ts');
    const { dbDefaultsOf } = await import('../src/env.ts');
    const fakeHome = scratchDir(made, 'dragsilk-r3-4-home-');
    const raw = { HOME: fakeHome };
    const prev = process.env['HOME'];
    process.env['HOME'] = fakeHome; // os.homedir() reads HOME
    try {
      const e = parseDbEnv(raw);
      expect(e.homeDir).toBe(join(fakeHome, '.dragsilk'));
      expect(e.container).toBe(dbDefaultsOf(e.homeDir).container);
      expect(e.container).not.toBe('dragsilk-neo4j');
      expect(e.project).toBe(e.container);
      expect(e.project).not.toBe('dragsilk');
    } finally {
      process.env['HOME'] = prev;
    }
  });

  describe('an existing volume that db:up did not make for this data home (docker)', () => {
    const name = r3Name('v');
    let base = '';
    beforeAll(async () => {
      await r3Remove(name);
      base = scratchDir(made, 'dragsilk-r3-4-');
    }, 30_000);
    afterAll(async () => r3Remove(name), 60_000);

    it('is never attached without a record or this data home\'s own note; --adopt-volume proves the password or removes only the container it made', async () => {
      // home A makes its database, writes a record into it, then its container is removed (the volume stays: step 9, a failed recreate)
      const hA = r3Home(base, 'hA');
      const envA = { ...r3Env(hA, name) };
      expect((await script('scripts/db-up.ts', envA)).code).toBe(0);
      const vol = `${name}-data`;
      const auth = readAuthFile(join(hA, '.secrets', 'dragsilk-neo4j-auth'));
      let d = makeDriver(`bolt://127.0.0.1:${envA.DRAGSILK_DB_BOLT_PORT}`, auth);
      await withWrite(bindHome(d, hA), (tx) => tx.exec(`MERGE (m:Meta {id: 'meta'}) SET m.lastExportAt = datetime()`));
      await d.close();
      await docker('rm', '-f', '-v', name);
      expect(await docker('volume', 'ls', '-q', '--filter', `name=^${vol}$`)).toBe(vol);
      // home Z, a checkout that names that container: refused, nothing made, the volume untouched
      const hZ = r3Home(base, 'hZ');
      const z = await script('scripts/db-up.ts', r3Env(hZ, name));
      expect(z.code).toBe(1);
      expect(z.err).toMatch(new RegExp(`db:up: the volume ${vol} already exists, but this data home did not make it .*Nothing was touched\\..*pnpm db:up --adopt-volume ${vol}`));
      expect(await docker('ps', '-a', '-q', '--filter', `name=^/${name}$`)).toBe('');
      // R5-10: Z has no password file and the volume exists: no password is made for it, nothing is made at all
      const zn = await script('scripts/db-up.ts', r3Env(hZ, name), '--adopt-volume', vol);
      expect(zn.code).toBe(1);
      expect(zn.err).toMatch(/is gone, but this data home already has a database \(the volume /);
      expect(existsSync(join(hZ, '.secrets', 'dragsilk-neo4j-auth'))).toBe(false);
      expect(await docker('ps', '-a', '-q', '--filter', `name=^/${name}$`)).toBe('');
      // Z with a password file of its own says the volume is its own: the container is made, Z's password does not open it, so that container
      // is removed again (the volume stays)
      ensureAuthFile(join(hZ, '.secrets', 'dragsilk-neo4j-auth'));
      const za = await script('scripts/db-up.ts', r3Env(hZ, name), '--adopt-volume', vol);
      expect(za.code).toBe(1);
      expect(za.err).toMatch(/the database refused the password/);
      expect(za.err).toMatch(new RegExp(`removed the container ${name} it had just made; the volume ${vol} was not touched`));
      expect(await docker('ps', '-a', '-q', '--filter', `name=^/${name}$`)).toBe('');
      // A, whose note names the volume, gets its database back with its records and its mark
      const back = await script('scripts/db-up.ts', envA);
      expect(back.code, back.err).toBe(0);
      d = makeDriver(`bolt://127.0.0.1:${envA.DRAGSILK_DB_BOLT_PORT}`, auth);
      try {
        expect(await readHomeMarker(d)).toMatchObject({ id: homeIdOf(hA) });
      } finally {
        await d.close();
      }
      // L-2: a record that still names a removed container's id (a failed recreate, then a plain db:up remade it): db:up writes the new id
      const { writeDbRecord, readDbRecord } = await import('../src/db/record.ts');
      writeDbRecord(hA, { container: name, project: name, bolt_port: Number(envA.DRAGSILK_DB_BOLT_PORT), http_port: Number(envA.DRAGSILK_DB_HTTP_PORT), container_id: 'f'.repeat(64), adopted_at: '2026-12-30T00:00:00Z' });
      const fixed = await script('scripts/db-up.ts', envA);
      expect(fixed.code, fixed.err).toBe(0);
      expect(readDbRecord(hA)?.container_id).toBe(await docker('inspect', '-f', '{{.Id}}', name));
    }, 400_000);
  });
});

describe('R3-5: the export and the backup refuse another data home', () => {
  const recordLines = (n: number): string => Array.from({ length: n }, (_, i) => `{"k":"node","labels":["Decision","Record"],"id":"W${i + 1}","props":{"id":"W${i + 1}"}}`).join('\n') + '\n';
  async function dbWithRecords(n: number): Promise<void> {
    await reset(shared);
    const s = shared.session();
    try {
      await s.run('UNWIND range(1, $n) AS i CREATE (:Decision:Record {id: "D" + toString(i)})', { n });
    } finally {
      await s.close();
    }
  }
  const exportFile = (home: string, text: string): string => {
    mkdirSync(join(home, 'export'), { recursive: true });
    const f = join(home, 'export', 'graph.jsonl');
    writeFileSync(f, text);
    return f;
  };

  it('the export refuses a database whose mark is not this data home\'s, before it writes', async () => {
    const { exportGraph } = await import('../src/ops/export.ts');
    const base = scratchDir(made, 'dragsilk-r3-5e-');
    const a = r3Home(base, 'a');
    const b = r3Home(base, 'b');
    await dbWithRecords(2);
    await writeHomeMarker(shared, b);
    const f = exportFile(a, recordLines(7));
    await expect(exportGraph(shared, f, { homeDir: a })).rejects.toThrow(/belongs to the data home .*b \(its mark says so\), not to .*a\..*The export was not written/);
    expect(readFileSync(f, 'utf8')).toBe(recordLines(7));
    await writeHomeMarker(shared, a);
    await expect(exportGraph(shared, f, { homeDir: a, allowShrink: true })).resolves.toMatchObject({ changed: true });
  });

  it('a fall of more than export_shrink_max_percent since the last export is refused unless confirmed; a smaller one is written', async () => {
    const { exportGraph } = await import('../src/ops/export.ts');
    const base = scratchDir(made, 'dragsilk-r3-5s-');
    const a = r3Home(base, 'a');
    await dbWithRecords(4);
    await writeHomeMarker(shared, a);
    const f = exportFile(a, recordLines(10));
    await expect(exportGraph(shared, f, { homeDir: a })).rejects.toThrow(/the database holds 4 records, but .*graph\.jsonl held 10 at the last export: a fall of 60%, more than export_shrink_max_percent \(50\)\. The export was not replaced.*dragsilk export --allow-shrink/);
    expect(readFileSync(f, 'utf8')).toBe(recordLines(10));
    await expect(exportGraph(shared, f, { homeDir: a, maxShrinkPercent: 70 })).resolves.toMatchObject({ changed: true });
    exportFile(a, recordLines(10));
    await expect(exportGraph(shared, f, { homeDir: a, allowShrink: true })).resolves.toMatchObject({ changed: true });
    exportFile(a, recordLines(6));
    await expect(exportGraph(shared, f, { homeDir: a })).resolves.toMatchObject({ changed: true }); // 6 -> 4: 33%
  });

  it('the server\'s export job puts the reason in health; dragsilk export --allow-shrink confirms', async () => {
    const { startTestServer, trackEnv, dbEnv } = await import('./helpers.ts');
    await dbWithRecords(1);
    const S = await startTestServer({ jobs: { export: true, exportDelayMs: 3_600_000 } });
    try {
      await writeHomeMarker(shared, S.home);
      exportFile(S.home, recordLines(10));
      await S.srv.jobs.exportNow();
      const h = await fetch(`${S.url}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dragsilk': '1' }, body: JSON.stringify({ query: '{ health { exportProblem } }' }) });
      const problem = ((await h.json()) as { data: { health: { exportProblem: string | null } } }).data.health.exportProblem;
      expect(problem).toMatch(/a fall of 90%, more than export_shrink_max_percent \(50\)/);
      const r = await trackEnv(S, dbEnv(), 'export', '--allow-shrink');
      expect(r.code, r.err).toBe(0);
      expect(readFileSync(join(S.home, 'export', 'graph.jsonl'), 'utf8').split('\n').filter((l) => l.includes('"Record"'))).toHaveLength(1);
    } finally {
      await S.close();
    }
  });

  it('the backup writes its owner file and refuses a folder owned by another existing data home; a gone one is taken over', async () => {
    const { runBackup } = await import('../src/ops/backup.ts');
    const { TEST_CONFIG } = await import('./graph/helper.ts');
    const base = scratchDir(made, 'dragsilk-r3-5b-');
    const a = r3Home(base, 'a');
    const b = r3Home(base, 'b');
    const dir = join(base, 'backup');
    mkdirSync(join(a, 'data'), { recursive: true });
    // R4-3: the first backup claims the folder only with the database's mark proving the data home
    await expect(runBackup({ config: { ...TEST_CONFIG, backup_dir: dir }, dataDir: join(a, 'data'), homeDir: a, driver: null })).rejects.toThrow(/has no owner file yet: it is claimed only by a backup with this data home's database up/);
    await reset(shared);
    await writeHomeMarker(shared, a);
    await runBackup({ config: { ...TEST_CONFIG, backup_dir: dir }, dataDir: join(a, 'data'), homeDir: a, driver: bindHome(makeDriver(testNeo().uri, testNeo()), a) }).then((r) => expect(r.text).toMatch(/claimed the backup folder/));
    expect(JSON.parse(readFileSync(join(dir, '.data-home.json'), 'utf8'))).toMatchObject({ home_id: homeIdOf(a) });
    await expect(runBackup({ config: { ...TEST_CONFIG, backup_dir: dir }, dataDir: join(b, 'data'), homeDir: b, driver: null })).rejects.toThrow(/the backup folder .*backup belongs to the data home .*a, not to .*b\. Nothing was copied/);
    expect(existsSync(join(dir, 'last-backup.json'))).toBe(true);
    // the owner's folder moved away (a move to another path): the new data home takes the backup folder over, with its database proven
    rmSync(a, { recursive: true, force: true });
    await expect(runBackup({ config: { ...TEST_CONFIG, backup_dir: dir }, dataDir: join(b, 'data'), homeDir: b, driver: null })).rejects.toThrow(/holds no data home any more and is not a folder this data home was, and it holds backups .*dragsilk backup --claim/);
    await expect(runBackup({ config: { ...TEST_CONFIG, backup_dir: dir }, dataDir: join(b, 'data'), homeDir: b, driver: null, claim: true })).rejects.toThrow(/holds no data home any more: it is claimed only by a backup with this data home's database up/);
    await writeHomeMarker(shared, b);
    // R5-5: b is not the folder a was moved to (its record does not say so) and the folder holds backups: only when told so
    await expect(runBackup({ config: { ...TEST_CONFIG, backup_dir: dir }, dataDir: join(b, 'data'), homeDir: b, driver: bindHome(makeDriver(testNeo().uri, testNeo()), b) })).rejects.toThrow(/dragsilk backup --claim/);
    await expect(runBackup({ config: { ...TEST_CONFIG, backup_dir: dir }, dataDir: join(b, 'data'), homeDir: b, driver: bindHome(makeDriver(testNeo().uri, testNeo()), b), claim: true })).resolves.toMatchObject({ mounted: true });
    await reset(shared);
    expect(JSON.parse(readFileSync(join(dir, '.data-home.json'), 'utf8'))).toMatchObject({ home_id: homeIdOf(b) });
  });
});

describe('R3-6: a write to a DRAGSILK_URL where nothing answers is queued only for this data home\'s own server address', () => {
  const run = (env: Record<string, string>, ...args: string[]) => script('bin/dragsilk.ts', { DRAGSILK_BY: 'agent-r3', ...env }, ...args);
  const outbox = (home: string): string => (existsSync(join(home, 'outbox', 'calls.jsonl')) ? readFileSync(join(home, 'outbox', 'calls.jsonl'), 'utf8') : '');

  it('another address: one line, rc 1, nothing queued; the address of this home\'s server (settings, DRAGSILK_PORT, its lock): queued', async () => {
    const base = scratchDir(made, 'dragsilk-r3-6-');
    const home = r3Home(base, 'h', 4607);
    const dead = await systemPort();
    const foreign = await run({ DRAGSILK_HOME: home, DRAGSILK_URL: `http://127.0.0.1:${dead}` }, 'note', 'some-slug', 'plan', 'a plan');
    expect(foreign.code).toBe(1);
    expect(foreign.out).not.toMatch(/QUEUED/);
    expect(foreign.err.trim().split('\n')).toHaveLength(1);
    expect(foreign.err).toMatch(new RegExp(`^dragsilk: nothing answers at DRAGSILK_URL http://127\\.0\\.0\\.1:${dead}, and it is not the address of this data home's own server \\(none known\\): nothing was sent and nothing was saved to the outbox\\.`));
    expect(outbox(home)).toBe('');
    // the same dead port named as this home's own server port (DRAGSILK_PORT): it waits in this home's outbox
    const own = await run({ DRAGSILK_HOME: home, DRAGSILK_URL: `http://localhost:${dead}`, DRAGSILK_PORT: String(dead) }, 'note', 'some-slug', 'plan', 'a plan');
    expect(own.code, own.err).toBe(0);
    expect(own.out).toMatch(/^QUEUED note/m);
    // the port its lock names (a server of this home that stopped): queued too
    const dead2 = await systemPort();
    writeFileSync(join(home, '.server.lock'), JSON.stringify({ pid: 999999, port: dead2, started: null, home: realpathSync(home) }));
    const locked = await run({ DRAGSILK_HOME: home, DRAGSILK_URL: `http://127.0.0.1:${dead2}` }, 'note', 'some-slug', 'plan', 'a plan');
    expect(locked.code, locked.err).toBe(0);
    expect(outbox(home).trim().split('\n')).toHaveLength(2);
  });

  it('the settings port alone is no proof (every home made from the example names 4600): only a port this home\'s server listened on, or DRAGSILK_PORT', async () => {
    const { Tracker } = await import('../src/cli/tracker.ts');
    const { parseEnv } = await import('../src/env.ts');
    const { loadConfig } = await import('../src/config.ts');
    const base = scratchDir(made, 'dragsilk-r3-6p-');
    const home = r3Home(base, 'h', 4600);
    const env = parseEnv({ DRAGSILK_HOME: home });
    const t = new Tracker(env, loadConfig(env.configPath));
    expect(t.ownPorts()).toEqual([]);
    // the reviewer's case: an agent's scratch home from the example and t()'s DRAGSILK_URL to the owner's port, while his server is stopped
    const dead = await systemPort();
    const agent = await run({ DRAGSILK_HOME: home, DRAGSILK_URL: `http://127.0.0.1:${dead}` }, 'note', 'some-slug', 'plan', 'a plan');
    expect(agent.code).toBe(1);
    expect(outbox(home)).toBe('');
    // a server of this home listened on that port once (the port file it keeps after a clean stop): queued
    writeFileSync(join(home, '.server-port'), JSON.stringify({ port: dead, home_id: homeIdOf(home), path: realpathSync(home) }));
    expect(new Tracker(env, loadConfig(env.configPath)).ownPorts()).toEqual([dead]);
    const own = await run({ DRAGSILK_HOME: home, DRAGSILK_URL: `http://127.0.0.1:${dead}` }, 'note', 'some-slug', 'plan', 'a plan');
    expect(own.code, own.err).toBe(0);
    expect(own.out).toMatch(/^QUEUED note/m);
    // the server writes that file when it listens and keeps it when it stops (the lock goes)
    const { lockHome } = await import('../src/server/lock.ts');
    const lock = lockHome(home);
    lock.setPort(4609);
    lock.release();
    expect(JSON.parse(readFileSync(join(home, '.server-port'), 'utf8'))).toEqual({ port: 4609, home_id: homeIdOf(home), path: realpathSync(home) });
    expect(existsSync(join(home, '.server.lock'))).toBe(false);
  });

  it('with no data home at all: one plain line, no stack trace, rc 1', async () => {
    const base = scratchDir(made, 'dragsilk-r3-6n-');
    const r = await run({ DRAGSILK_HOME: join(base, 'none'), DRAGSILK_URL: `http://127.0.0.1:${await systemPort()}` }, 'note', 'some-slug', 'plan', 'a plan');
    expect(r.code).toBe(1);
    expect(r.err.trim().split('\n')).toHaveLength(1);
    expect(r.err).not.toMatch(/unexpected error|\n\s+at /);
    expect(r.err).toMatch(/^dragsilk: no installation was found at .*none: there is no settings file .*dragsilk\.config\.json, so nothing was sent and nothing was saved\./);
    expect(existsSync(join(base, 'none'))).toBe(false);
  });
});

describe('R3-7: the data-home lock', () => {
  it('a holder whose pid answers counts as alive even when its start time cannot be read; a lock is removed only by its holder', async () => {
    const { lockHome, SERVER_LOCK, processStart } = await import('../src/server/lock.ts');
    const base = scratchDir(made, 'dragsilk-r3-7-');
    const home = r3Home(base, 'h');
    const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    try {
      writeFileSync(join(home, SERVER_LOCK), JSON.stringify({ pid: sleeper.pid, port: 4606, started: null }));
      expect(() => lockHome(home)).toThrow(new RegExp(`a server of this data home .* already runs: pid ${sleeper.pid} on port 4606`));
      expect(JSON.parse(readFileSync(join(home, SERVER_LOCK), 'utf8'))).toMatchObject({ pid: sleeper.pid });
    } finally {
      sleeper.kill('SIGKILL');
    }
    await new Promise((r) => setTimeout(r, 300));
    // the holder is gone: the lock is taken over; then another holder with this pid but another start writes it: release leaves it alone
    const mine = lockHome(home);
    const other = { pid: process.pid, port: 4607, started: `not ${processStart(process.pid)}` };
    writeFileSync(join(home, SERVER_LOCK), JSON.stringify(other));
    mine.release();
    expect(JSON.parse(readFileSync(join(home, SERVER_LOCK), 'utf8'))).toEqual(other);
  });

  it('the server refuses to start when its own start time cannot be read (no ps), before it takes the lock', async () => {
    const base = scratchDir(made, 'dragsilk-r3-7s-');
    const home = r3Home(base, 'h');
    const r = await runMain({ PATH: join(base, 'no-such-bin'), DRAGSILK_HOME: home, DRAGSILK_PORT: String(await systemPort()) }).done;
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^tracker: the start time of this server's own process cannot be read \(ps\), so the lock of the data home could not tell it from a later process with the same number\. Nothing was started\./m);
    expect(existsSync(join(home, '.server.lock'))).toBe(false);
  });
});

describe('integrator: every stop, start of a stopped container, recreate or remove of an adopted (unlabelled) container proves ownership (docker)', () => {
  const name = r3Name('i');
  let base = '';
  beforeAll(async () => {
    await r3Remove(name);
    base = scratchDir(made, 'dragsilk-r3-i-');
  }, 30_000);
  afterAll(async () => r3Remove(name), 60_000);
  const status = (): Promise<string> => docker('inspect', '-f', '{{.State.Status}}', name);

  it('a copy with another password, a copy with the same password, a database whose mark is gone: refused, and what db:up started is stopped again', async () => {
    const hO = r3Home(base, 'hO');
    ensureAuthFile(join(hO, '.secrets', 'dragsilk-neo4j-auth'));
    ensureContainerCopy(join(hO, '.secrets', 'dragsilk-neo4j-auth'));
    await r3OldContainer(name, join(hO, '.secrets'));
    await adopt(name, { DRAGSILK_HOME: hO }, () => undefined);
    const bolt = JSON.parse(readFileSync(join(hO, 'database.json'), 'utf8')).bolt_port as number;
    // the same password, another data home (cp -a): the mark says hO
    const same = join(base, 'same');
    cpSync(hO, same, { recursive: true });
    // R4-1: a plain copy is refused at once by its record; these copies' records were rewritten for themselves, so the proof must refuse them
    rebindRecord(hO, same);
    // another password (its own .secrets): the database refuses it
    const other = join(base, 'other');
    cpSync(hO, other, { recursive: true });
    rebindRecord(hO, other);
    rmSync(join(other, '.secrets'), { recursive: true, force: true });
    ensureAuthFile(join(other, '.secrets', 'dragsilk-neo4j-auth'));

    // db:down from a copy whose password the database refuses: not proven, so not stopped (before: the failed mark read counted as fine)
    expect(await status()).toBe('running');
    const d1 = await script('scripts/db-down.ts', { DRAGSILK_HOME: other });
    expect(d1.code).toBe(1);
    expect(d1.err).toMatch(/refused the password .*not proven to be this data home's.*Nothing was stopped/);
    expect(await status()).toBe('running');
    // ... the same password: the mark names hO
    const d2 = await script('scripts/db-down.ts', { DRAGSILK_HOME: same });
    expect(d2.code).toBe(1);
    expect(d2.err).toMatch(/belongs to the data home .*hO \(its mark says so\)/);
    expect(await status()).toBe('running');
    // the owner stops it; a copy's db:up may start it only to prove it, and stops it again when the proof fails
    expect((await script('scripts/db-down.ts', { DRAGSILK_HOME: hO })).code).toBe(0);
    expect(await status()).toBe('exited');
    for (const [home, why] of [[other, /refused the password/], [same, /belongs to the data home .*hO \(its mark says so\)/]] as const) {
      const u = await script('scripts/db-up.ts', { DRAGSILK_HOME: home });
      expect(u.code, home).toBe(1);
      expect(u.err).toMatch(why);
      expect(u.err).toMatch(new RegExp(`db:up had started ${name} only to check it: it was stopped again`));
      expect(await status()).toBe('exited');
    }
    // a database that carries no mark is not proven for an adopted container either (db:up never marks one it did not make)
    expect((await script('scripts/db-up.ts', { DRAGSILK_HOME: hO })).code).toBe(0);
    const d = makeDriver(`bolt://127.0.0.1:${bolt}`, readAuthFile(join(hO, '.secrets', 'dragsilk-neo4j-auth')));
    try {
      const s = d.session();
      await s.run(`MATCH (m:Meta {id: 'meta'}) REMOVE m.dataHomeId, m.dataHome`);
      await s.close();
      const u = await script('scripts/db-up.ts', { DRAGSILK_HOME: hO });
      expect(u.code).toBe(1);
      expect(u.err).toMatch(/carries no data-home mark/);
      expect(await readHomeMarker(d)).toBeNull();
      const dd = await script('scripts/db-down.ts', { DRAGSILK_HOME: hO });
      expect(dd.code).toBe(1);
      expect(dd.err).toMatch(/carries no data-home mark/);
      expect(await status()).toBe('running');
    } finally {
      await d.close();
    }
  }, 600_000);

  it('db:down of an adopted container whose database does not answer: refused, unless the command names the container', async () => {
    const hO = join(base, 'hO');
    const bolt = JSON.parse(readFileSync(join(hO, 'database.json'), 'utf8')).bolt_port as number;
    const d = makeDriver(`bolt://127.0.0.1:${bolt}`, readAuthFile(join(hO, '.secrets', 'dragsilk-neo4j-auth')));
    await writeHomeMarker(d, hO).finally(() => d.close()); // its mark back (the test before removed it)
    // the database stops answering while the container runs: pause it
    await docker('pause', name);
    try {
      const r = await script('scripts/db-down.ts', { DRAGSILK_HOME: hO });
      expect(r.code).toBe(1);
      expect(r.err).toMatch(new RegExp(`does not answer.*pnpm db:down --container ${name}`));
    } finally {
      await docker('unpause', name);
    }
    await docker('pause', name);
    try {
      const wrong = await script('scripts/db-down.ts', { DRAGSILK_HOME: hO }, '--container', 'dragsilk-test-r3-other');
      expect(wrong.code).toBe(1);
    } finally {
      await docker('unpause', name);
    }
    await docker('pause', name);
    const ok = await script('scripts/db-down.ts', { DRAGSILK_HOME: hO }, '--container', name);
    expect(ok.code, ok.err).toBe(0);
    expect(await status()).toBe('exited');
  }, 300_000);

  it('L-1: db:adopt --undo proves the database, takes the mark off, keeps the record as database.json.undone, and stops what it started', async () => {
    const hO = join(base, 'hO');
    const same = join(base, 'same');
    expect(await status()).toBe('exited');
    // a copy cannot undo the original's adoption
    const refused = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: same }, '--undo');
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/belongs to the data home .*hO \(its mark says so\).*Nothing was changed\. \(It was stopped again\.\)/);
    expect(await status()).toBe('exited');
    const r = await script('scripts/db-adopt.ts', { DRAGSILK_HOME: hO }, '--undo');
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/no longer names a data home .*database\.json\.undone \(nothing was deleted\).*It was stopped again\./);
    expect(existsSync(join(hO, 'database.json'))).toBe(false);
    expect(existsSync(join(hO, 'database.json.undone'))).toBe(true);
    expect(await status()).toBe('exited');
    await docker('start', name);
    const bolt = JSON.parse(readFileSync(join(hO, 'database.json.undone'), 'utf8')).bolt_port as number;
    const d = makeDriver(`bolt://127.0.0.1:${bolt}`, readAuthFile(join(hO, '.secrets', 'dragsilk-neo4j-auth')));
    try {
      for (let i = 0; i < 60; i++) {
        try {
          await d.verifyConnectivity();
          break;
        } catch {
          await new Promise((res) => setTimeout(res, 1000));
        }
      }
      expect(await readHomeMarker(d)).toBeNull();
    } finally {
      await d.close();
    }
  }, 300_000);
});

describe('R3-8, R3-9: the messages say what actually works', () => {
  it('R3-8: a container of this data home renamed by hand is named, with the way back, not "set your own DRAGSILK_HOME"', async () => {
    const { ownContainerProblem } = await import('../scripts/dbenv.ts');
    const t = ownContainerProblem(['dragsilk-db-renamed'], { container: 'dragsilk-db-abc123', homeDir: '/h', containerFrom: 'env' })!;
    expect(t).toMatch(/^this data home's database is the container dragsilk-db-renamed \(labelled for \/h\); you named dragsilk-db-abc123\. Nothing was touched\./);
    expect(t).toMatch(/docker rename dragsilk-db-renamed dragsilk-db-abc123/);
    expect(t).toMatch(/DRAGSILK_DB_CONTAINER=dragsilk-db-renamed/);
    expect(t).not.toMatch(/Set your own DRAGSILK_HOME/);
    const derived = ownContainerProblem(['dragsilk-db-renamed'], { container: 'dragsilk-db-abc123', homeDir: '/h', containerFrom: 'derived' })!;
    expect(derived).toMatch(/docker rename dragsilk-db-renamed dragsilk-db-abc123/);
  });

  it('R3-9: a stopped container whose password file is gone: both db:up and --recreate say the one thing that works (put the file back)', async () => {
    const { secretMountProblem } = await import('../scripts/dbenv.ts');
    const { recreateStep } = await import('../scripts/db-up.ts');
    const base = scratchDir(made, 'dragsilk-r3-9-');
    const gone = join(base, 'old', '.secrets', 'dragsilk-neo4j-auth.container');
    const env = { container: 'dragsilk-db-abc123', secretsDir: join(base, 'home', '.secrets') };
    const m = secretMountProblem({ mounts: [{ Type: 'bind', Source: gone, Destination: '/run/secrets/neo4j_auth' }] }, env)!;
    expect(m.gone).toBe(true);
    const want = /put that file back.*cp -p .*home\/\.secrets\/dragsilk-neo4j-auth\.container .*old\/\.secrets\/dragsilk-neo4j-auth\.container.*then run pnpm db:up again/;
    expect(m.text).toMatch(want);
    expect(m.text).not.toMatch(/Run "pnpm db:up --recreate"/);
    const r = recreateStep({ status: 'exited' }, m);
    expect(r).toMatch(want);
    expect(r).not.toMatch(/Start it once/);
  });
});

describe('M-1 to M-3: --carry copies what one side holds that the other lacks, never overwrites, never deletes', () => {
  it('lists, then carries data files and outbox calls by clientKey; a second run has nothing to carry', async () => {
    const base = scratchDir(made, 'dragsilk-r3-m-');
    const a = join(base, 'a');
    const b = join(base, 'b');
    for (const [dir, files] of [[a, { 'data/evidence/files/E-1.png': 'one', 'data/evidence/files/E-2.png': 'two', 'data/x.txt': 'mine' }], [b, { 'data/evidence/files/E-1.png': 'one', 'data/x.txt': 'theirs' }]] as const) {
      for (const [f, text] of Object.entries(files)) {
        mkdirSync(join(dir, f, '..'), { recursive: true });
        writeFileSync(join(dir, f), text);
      }
      mkdirSync(join(dir, 'outbox'), { recursive: true });
    }
    writeFileSync(join(a, 'outbox', 'calls.jsonl'), '{"v":1,"clientKey":"k1","command":"one"}\n{"v":1,"clientKey":"k2","command":"two"}\n');
    writeFileSync(join(b, 'outbox', 'calls.jsonl'), '{"v":1,"clientKey":"k1","command":"one"}\n');
    writeFileSync(join(a, 'outbox', 'resolved.json'), '{"k0":"W-1"}');
    const move = (...args: string[]) => script('scripts/move-to-data-home.ts', {}, '--from', a, '--to', b, '--carry', ...args);
    const plan = await move();
    expect(plan.code).toBe(2);
    expect(plan.out).toMatch(/data\/x\.txt: differs on the two sides; NOT overwritten/);
    expect(plan.out).toMatch(/1 file\(s\), 1 queued call\(s\), 0 refused call\(s\), 1 resolved id\(s\) or agent\(s\) to carry; 1 file\(s\) differ/);
    expect(existsSync(join(b, 'data', 'evidence', 'files', 'E-2.png'))).toBe(false);
    const done = await move('--apply');
    expect(done.code, done.err).toBe(2); // carried, but one file differs: not a full second copy
    expect(done.out).toMatch(/but 1 file\(s\) differ and were not carried/);
    expect(readFileSync(join(b, 'data', 'evidence', 'files', 'E-2.png'), 'utf8')).toBe('two');
    expect(readFileSync(join(b, 'data', 'x.txt'), 'utf8')).toBe('theirs');
    expect(readFileSync(join(b, 'outbox', 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as { clientKey: string }).clientKey)).toEqual(['k1', 'k2']);
    expect(JSON.parse(readFileSync(join(b, 'outbox', 'resolved.json'), 'utf8'))).toEqual({ k0: 'W-1' });
    expect(readFileSync(join(a, 'outbox', 'calls.jsonl'), 'utf8').trim().split('\n')).toHaveLength(2); // the source is untouched
    // the file that differs keeps the check failing until it is decided by hand; then nothing is left
    const still = await move();
    expect(still.code).toBe(2);
    expect(still.out).toMatch(/nothing to carry, but 1 file\(s\) differ: .* is NOT fully copied/);
    writeFileSync(join(b, 'data', 'x.txt'), 'mine');
    mkdirSync(join(a, '.secrets'), { recursive: true, mode: 0o700 });
    writeFileSync(join(a, '.secrets', 'f'), 'x', { mode: 0o600 });
    const secrets = await move('--apply');
    expect(secrets.code, secrets.out).toBe(0);
    expect(statSync(join(b, '.secrets', 'f')).mode & 0o777).toBe(0o600);
    const again = await move();
    expect(again.code).toBe(0);
    expect(again.out).toMatch(/nothing to carry: every file \(data\/, legacy\/, \.secrets\/\) and outbox call of .* is also in /);
    // B's server sends both calls (they leave calls.jsonl): k1 is known by sent.jsonl (new code), k2 by carried.jsonl (an old server keeps no
    // sent.jsonl); the check still passes, it does not ask for the same calls again and again (rehearsal D2)
    writeFileSync(join(b, 'outbox', 'calls.jsonl'), '');
    writeFileSync(join(b, 'outbox', 'sent.jsonl'), '{"clientKey":"k1","at":"x"}\n');
    expect(readFileSync(join(b, 'outbox', 'carried.jsonl'), 'utf8')).toMatch(/"clientKey":"k2"/);
    const sent = await move();
    expect(sent.code, sent.out).toBe(0);
  });

  it('the replay keeps the key of every call it sent (outbox/sent.jsonl)', async () => {
    const { Outbox, replay } = await import('../src/cli/outbox.ts');
    const dir = join(scratchDir(made, 'dragsilk-r3-sent-'), 'outbox');
    const box = new Outbox(dir);
    await box.append([{ v: 1, at: '', command: 'new item x', mutation: 'addItem', variables: { title: 'x' }, by: 'agent', clientKey: 'k9' }]);
    const r = await replay(box, { send: async () => ({ kind: 'ok', done: { id: 'I-1' } as never }), agentOf: async () => null });
    expect(r.sent).toBe(1);
    expect(box.count()).toBe(0);
    expect(readFileSync(join(dir, 'sent.jsonl'), 'utf8')).toMatch(/^\{"clientKey":"k9","at":"/);
  });
});
