// Review round 2 of the data homes (REREVIEW-oss-homes-isolated, N-1 to N-12): a checkout never runs as another installation, a data home
// that holds records never gets a new empty database, one database serves one data home.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exportGraph } from '../src/ops/export.ts';
import { repoRoot } from '../src/env.ts';
import { claimDatabase, emptyDatabaseProblem, freshDatabaseProblem, homeHolds, markerProblem, readHomeMarker, writeHomeMarker } from '../src/db/home-marker.ts';
import { exportText } from '../src/ops/export.ts';
import { homeIdOf } from '../src/env.ts';
import { readDbRecord, writeDbRecord } from '../src/db/record.ts';
import { reset, testDriver, testNeo } from './graph/helper.ts';

const made: string[] = [];
const scratch = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'dragsilk-homes2-'));
  made.push(d);
  return d;
};
const driver = testDriver();
beforeAll(async () => reset(driver));
afterAll(async () => {
  await reset(driver);
  await driver.close();
  made.forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const RECORDS = [
  '{"k":"node","labels":["Decision","Record"],"id":"W1","props":{"summary":"rr-marker 1"}}',
  '{"k":"node","labels":["Decision","Record"],"id":"W2","props":{"summary":"rr-marker 2"}}',
  '{"k":"node","labels":["Meta"],"id":"meta","props":{}}',
].join('\n') + '\n';

/** A data home shaped like a moved one: settings, an export with two records, the move's marker. */
function movedHome(): string {
  const home = join(scratch(), 'home');
  mkdirSync(join(home, 'export'), { recursive: true });
  writeFileSync(join(home, 'export', 'graph.jsonl'), RECORDS);
  writeFileSync(join(home, 'dragsilk.config.json'), JSON.stringify({ next_w: 140, port: 4609, runs_inbox: join(home, "runs-inbox") }));
  writeFileSync(join(home, '.moved-from.json'), '{"from":"/old"}\n');
  return home;
}

function runMain(env: Record<string, string>): Promise<{ code: number | null; out: string; err: string }> {
  const child = spawn('node', [join(repoRoot, 'src', 'server', 'server.ts')], { env: { PATH: process.env['PATH'] ?? '', DRAGSILK_NO_GIT: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (c: Buffer) => (out += c.toString()));
  child.stderr.on('data', (c: Buffer) => (err += c.toString()));
  return new Promise((ok) => {
    const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      ok({ code, out, err });
    });
    // a server that did start is stopped at once: the test wants the refusal
    const poll = setInterval(() => {
      if (out.includes('tracker: http://')) {
        clearInterval(poll);
        child.kill('SIGTERM');
      }
    }, 100);
    child.on('exit', () => clearInterval(poll));
  });
}

function authFile(): string {
  const neo = testNeo();
  const f = join(scratch(), 'auth');
  writeFileSync(f, `${neo.user}/${neo.password}`, { mode: 0o600 });
  chmodSync(f, 0o600);
  return f;
}

describe('N-2: a data home that holds records never gets a new, empty database', () => {
  it('homeHolds names the export records, the move marker and data files; a new home holds nothing', async () => {
    expect(await homeHolds(join(scratch(), 'none'))).toBeNull();
    const fresh = scratch();
    mkdirSync(join(fresh, 'export'));
    writeFileSync(join(fresh, 'export', 'graph.jsonl'), '{"k":"node","labels":["Meta"],"id":"meta","props":{}}\n');
    expect(await homeHolds(fresh)).toBeNull(); // fixed nodes only: what a fresh db:up seeds
    const moved = movedHome();
    expect(await homeHolds(moved)).toBe('export/graph.jsonl holds 2 records; .moved-from.json: it was moved from an installation');
    const files = scratch();
    mkdirSync(join(files, 'data', 'evidence', 'files'), { recursive: true });
    writeFileSync(join(files, 'data', 'evidence', 'files', 'E-1.png'), 'x');
    expect(await homeHolds(files)).toBe('data/ holds files');
  });

  it('db:up refuses to make a database for such a home, naming db:adopt; a new home is fine', async () => {
    const home = movedHome();
    expect(freshDatabaseProblem(await homeHolds(home), home, 'dragsilk-db-abc123')).toMatch(/already holds records \(export\/graph.jsonl holds 2 records.*no volume dragsilk-db-abc123-data.*Nothing was made.*pnpm db:adopt --container <its name>/);
    expect(freshDatabaseProblem(null, home, 'dragsilk-db-abc123')).toBeNull();
  });

  it('the server refuses to start on an empty database while the export holds records, and the export is not touched', async () => {
    expect(emptyDatabaseProblem(2, 0, '/h', 'bolt://127.0.0.1:1')).toMatch(/holds no records, but this data home's export .* holds 2.*pnpm db:adopt --container/);
    expect(emptyDatabaseProblem(0, 0, '/h', 'bolt://x')).toBeNull();
    expect(emptyDatabaseProblem(2, 5, '/h', 'bolt://x')).toBeNull();
    await reset(driver);
    const home = movedHome();
    const before = readFileSync(join(home, 'export', 'graph.jsonl'), 'utf8');
    await writeHomeMarker(driver, home); // R3-2: marked for this home, so the refusal is the empty one
    const r = await runMain({ DRAGSILK_HOME: home, DRAGSILK_NEO4J_URI: testNeo().uri, DRAGSILK_NEO4J_AUTH_FILE: authFile(), DRAGSILK_PORT: '4609' });
    expect(r.code).toBe(1);
    expect(r.out).not.toContain('tracker: http://');
    expect(r.err).toMatch(/tracker: the database at bolt:\/\/127\.0\.0\.1:\d+ holds no records, but this data home's export .* holds 2: it is not this data home's database\. Nothing was started\. .*pnpm db:adopt --container/);
    expect(readFileSync(join(home, 'export', 'graph.jsonl'), 'utf8')).toBe(before);
  });

  it('second line of defence: an export of N records is never replaced by one of none (nothing is written)', async () => {
    await reset(driver);
    const f = join(movedHome(), 'export', 'graph.jsonl');
    await expect(exportGraph(driver, f, { homeDir: null })).rejects.toThrow(/the database holds no records, but .*graph\.jsonl holds 2: the export was not replaced/);
    expect(readFileSync(f, 'utf8')).toBe(RECORDS);
  });

  it('the damaged-record message says to adopt again with the container named', () => {
    const home = scratch();
    writeFileSync(join(home, 'database.json'), '{"container":');
    expect(() => readDbRecord(home)).toThrow(/Fix it, or remove it and run pnpm db:adopt --container <its name> again/);
  });
});

describe('N-1: a checkout never runs as another installation', () => {
  const ID = 'b'.repeat(64);
  /** A fake user's home folder whose default data home `~/.dragsilk` was moved and adopted (record names the container dragsilk-neo4j). */
  function adoptedDefaultHome(): { fakeHome: string; home: string } {
    const fakeHome = scratch();
    const home = join(fakeHome, '.dragsilk');
    mkdirSync(join(home, 'export'), { recursive: true });
    writeFileSync(join(home, 'export', 'graph.jsonl'), RECORDS);
    writeFileSync(join(home, 'dragsilk.config.json'), JSON.stringify({ next_w: 140, port: 4609, runs_inbox: join(home, 'runs-inbox') }));
    // written for this data home, as db:adopt writes it (R4-1: a record names the folder it was written for)
    writeDbRecord(home, { container: 'dragsilk-neo4j', project: 'dragsilk', bolt_port: 7690, http_port: 7476, container_id: ID, adopted_at: '2026-12-30T00:00:00Z' });
    return { fakeHome, home };
  }
  const run = (args: string[], env: Record<string, string>): Promise<{ code: number | null; out: string; err: string }> =>
    new Promise((ok) => {
      // no docker on the PATH: a refusal must come before any docker call
      const child = spawn(process.execPath, args, { cwd: repoRoot, env: { PATH: '/usr/bin:/bin', DRAGSILK_NO_GIT: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      child.stdout.on('data', (c: Buffer) => (out += c.toString()));
      child.stderr.on('data', (c: Buffer) => (err += c.toString()));
      const t = setTimeout(() => child.kill('SIGKILL'), 30000);
      child.on('exit', (code) => (clearTimeout(t), ok({ code, out, err })));
    });

  it('the names, project or ports given in the environment disagree with the adoption record: refused, never ignored', async () => {
    const { parseDbEnv } = await import('../scripts/dbenv.ts');
    const { parseEnv } = await import('../src/env.ts');
    const { home } = adoptedDefaultHome();
    const want = /this data home's database is dragsilk-neo4j \(bolt 7690\); you named .*\. Nothing was touched\. Set your own DRAGSILK_HOME/;
    for (const extra of [{ DRAGSILK_DB_CONTAINER: 'dragsilk-oss-x' }, { DRAGSILK_DB_PROJECT: 'dragsilk-oss-x' }, { DRAGSILK_DB_BOLT_PORT: '28111' }, { DRAGSILK_DB_HTTP_PORT: '28112' }]) {
      expect(() => parseDbEnv({ DRAGSILK_HOME: home, ...extra }), JSON.stringify(extra)).toThrow(want);
      expect(() => parseEnv({ DRAGSILK_HOME: home, ...extra }), JSON.stringify(extra)).toThrow(want);
    }
    expect(() => parseEnv({ DRAGSILK_HOME: home, DRAGSILK_NEO4J_URI: 'bolt://127.0.0.1:28111' })).toThrow(want);
    // the record's own values, given again, are fine
    expect(parseDbEnv({ DRAGSILK_HOME: home, DRAGSILK_DB_CONTAINER: 'dragsilk-neo4j', DRAGSILK_DB_BOLT_PORT: '7690' }).container).toBe('dragsilk-neo4j');
    expect(parseEnv({ DRAGSILK_HOME: home, DRAGSILK_NEO4J_URI: 'bolt://127.0.0.1:7690' }).neo4jUri).toBe('bolt://127.0.0.1:7690');
  });

  it('an agent with its own DRAGSILK_DB_* and no DRAGSILK_HOME: db:up, db:down, pnpm start and sample:load all refuse; the export stays', async () => {
    const { fakeHome, home } = adoptedDefaultHome();
    const before = readFileSync(join(home, 'export', 'graph.jsonl'), 'utf8');
    const env = { HOME: fakeHome, DRAGSILK_DB_CONTAINER: 'dragsilk-oss-homes-isolated-agent', DRAGSILK_DB_PROJECT: 'dragsilk-oss-homes-isolated-agent', DRAGSILK_DB_BOLT_PORT: '28121', DRAGSILK_DB_HTTP_PORT: '28122' };
    for (const [what, args] of [['db:up', ['scripts/db-up.ts']], ['db:down', ['scripts/db-down.ts']], ['start', ['scripts/setup.ts']], ['server', ['src/server/server.ts']], ['sample:load', ['scripts/sample.ts', 'load']]] as const) {
      const r = await run([...args], env);
      expect(r.code, `${what}: ${r.out}${r.err}`).toBe(1);
      expect(r.err, what).toMatch(/this data home's database is dragsilk-neo4j \(bolt 7690\); you named dragsilk-oss-homes-isolated-agent.*Set your own DRAGSILK_HOME/);
    }
    expect(readFileSync(join(home, 'export', 'graph.jsonl'), 'utf8')).toBe(before);
  });
});

describe('N-3: one database serves one data home (a marker in the database, written by db:adopt)', () => {
  /** A data home that exists (it has a settings file). */
  const liveHome = (): string => {
    const h = join(scratch(), 'home');
    mkdirSync(h);
    writeFileSync(join(h, 'dragsilk.config.json'), '{}');
    return h;
  };
  it('markerProblem: none or this home is fine; another home that exists is refused, also for db:adopt; a home that is gone may be taken over by db:adopt only', () => {
    const a = liveHome();
    const b = liveHome();
    const gone = join(scratch(), 'gone');
    expect(markerProblem(null, a, { what: 'x' })).toBeNull();
    expect(markerProblem({ id: homeIdOf(a), path: a }, a, { what: 'x' })).toBeNull();
    expect(markerProblem({ id: homeIdOf(b), path: b }, a, { what: 'the database of dragsilk-c', adopting: true })).toMatch(new RegExp(`^the database of dragsilk-c belongs to the data home ${b} .*not to ${realpathSync(a)}\\. Nothing was touched\\.`));
    expect(markerProblem({ id: homeIdOf(gone), path: gone }, a, { what: 'x', adopting: true })).toBeNull();
    expect(markerProblem({ id: homeIdOf(gone), path: gone }, a, { what: 'x' })).toMatch(/holds no data home any more: if this folder was moved or renamed from there on purpose, say so once from this data home: pnpm db:adopt --moved-from /);
  });

  it('claimDatabase (db:adopt): the first home writes its marker; a second home is refused while the first exists; the marker never reaches the export', async () => {
    await reset(driver);
    const a = liveHome();
    const b = liveHome();
    await claimDatabase(driver, a, 'the database of dragsilk-c');
    expect(await readHomeMarker(driver)).toEqual({ id: homeIdOf(a), path: realpathSync.native(a) });
    await claimDatabase(driver, a, 'the database of dragsilk-c'); // again from the same home: fine
    await expect(claimDatabase(driver, b, 'the database of dragsilk-c')).rejects.toThrow(/belongs to the data home .* not to /);
    expect(await readHomeMarker(driver)).toEqual({ id: homeIdOf(a), path: realpathSync.native(a) });
    expect((await exportText(driver)).text).not.toMatch(/dataHome/);
  });

  it('the server refuses to start on a database whose marker names another data home', async () => {
    await reset(driver);
    const a = liveHome();
    await writeHomeMarker(driver, a);
    const b = join(scratch(), 'b');
    mkdirSync(b);
    writeFileSync(join(b, 'dragsilk.config.json'), JSON.stringify({ next_w: 140, port: 4609, runs_inbox: join(b, 'runs-inbox') }));
    const r = await runMain({ DRAGSILK_HOME: b, DRAGSILK_NEO4J_URI: testNeo().uri, DRAGSILK_NEO4J_AUTH_FILE: authFile(), DRAGSILK_PORT: '4609' });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/tracker: the database at bolt:\/\/127\.0\.0\.1:\d+ belongs to the data home .* not to .*Nothing was touched/);
    await reset(driver);
  });
});

describe('N-10: Docker Desktop names a mounted file /host_mnt/<path>: the same file', () => {
  it('a /host_mnt source that is this data home\'s password file is no problem; another existing one is not called gone', async () => {
    const { secretMountProblem } = await import('../scripts/dbenv.ts');
    const secrets = join(scratch(), '.secrets');
    mkdirSync(secrets);
    writeFileSync(join(secrets, 'dragsilk-neo4j-auth.container'), 'x');
    const other = join(scratch(), 'old-auth.container');
    writeFileSync(other, 'x');
    const at = (source: string) => ({ mounts: [{ Type: 'bind', Source: source, Destination: '/run/secrets/neo4j_auth' }] });
    expect(secretMountProblem(at(`/host_mnt${join(secrets, 'dragsilk-neo4j-auth.container')}`), { container: 'dragsilk-c', secretsDir: secrets })).toBeNull();
    const p = secretMountProblem(at(`/host_mnt${other}`), { container: 'dragsilk-c', secretsDir: secrets });
    expect(p).toMatchObject({ gone: false, source: other });
    expect(secretMountProblem(at(`/host_mnt${join(scratch(), 'nothing')}`), { container: 'dragsilk-c', secretsDir: secrets })?.gone).toBe(true);
  });
});

describe('N-4, N-9: --recreate proves the password before it removes anything, and a failed recreate says how to recover', () => {
  it('a stopped container is started first (its password is then checked on the running database); one whose password file is gone is refused', async () => {
    const { recreateStep } = await import('../scripts/db-up.ts');
    expect(recreateStep({ status: 'running' }, null)).toBe('check');
    expect(recreateStep({ status: 'exited' }, null)).toBe('start');
    expect(recreateStep({ status: 'exited' }, { gone: false, source: '/old/x', text: '' })).toBe('start');
    // R3-9: the refusal is db:up's own "put that file back" line (secretMountProblem), never "start it once"
    expect(recreateStep({ status: 'exited' }, { gone: true, source: '/old/.secrets/dragsilk-neo4j-auth.container', text: 'the container x reads its password file from /old, which is gone' })).toBe(
      'it is not recreated: the container x reads its password file from /old, which is gone',
    );
  });
  it('compose fails after the old container was removed: the error names the volume and the one command that recovers', async () => {
    const { composeFailedText } = await import('../scripts/db-up.ts');
    expect(composeFailedText('dragsilk-c', 'boom', 'dragsilk-c-data')).toBe('docker compose could not start dragsilk-c: boom. The old container was removed; the volume dragsilk-c-data keeps the records: run pnpm db:up again (without --recreate) to make the container on it.');
    expect(composeFailedText('dragsilk-c', 'boom', null)).toBe('docker compose could not start dragsilk-c: boom');
  });
});

describe('N-5: the data home path is canonical', () => {
  const base = scratch();
  mkdirSync(join(base, 'homeA'));
  const insensitive = existsSync(join(base, 'HOMEA'));
  it.skipIf(!insensitive)('a case variant of one folder on a case-insensitive volume is the same data home (same id, names, ports)', async () => {
    const { dbDefaultsOf, homeIdOf, realish } = await import('../src/env.ts');
    const { real } = await import('../scripts/move-to-data-home.ts');
    expect(homeIdOf(join(base, 'HOMEA'))).toBe(homeIdOf(join(base, 'homeA')));
    expect(dbDefaultsOf(join(base, 'HOMEA'))).toEqual(dbDefaultsOf(join(base, 'homeA')));
    expect(realish(join(base, 'HOMEA', 'not-yet'))).toBe(join(realpathSync.native(join(base, 'homeA')), 'not-yet'));
    expect(real(join(base, 'HOMEA'))).toBe(real(join(base, 'homeA')));
  });
});

describe('N-6, N-8: every write carries the caller\'s data home; a server of another data home refuses it', () => {
  it('the server refuses a POST whose x-dragsilk-home is another data home (409, OTHER_HOME, nothing done); the same id or no header is served', async () => {
    const { startTestServer, pageHeaders, cleanup } = await import('./helpers.ts');
    await reset(driver);
    const home = scratch();
    const S = await startTestServer({ home, port: 4606 });
    try {
      const add = (title: string, extra: Record<string, string>) =>
        fetch(`${S.url}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json', ...pageHeaders(S.srv.port), ...extra }, body: JSON.stringify({ query: `mutation { addItem(title: "${title}", release: "backlog", summary: "A test record with a line that says what it is.", caller: {by: "owner"}) { ok id } }` }) });
      const r = await add('from another home', { 'x-dragsilk-home': '0123456789abcdef' });
      expect(r.status).toBe(409);
      const body = (await r.json()) as { errors: { message: string; extensions: { code: string } }[] };
      expect(body.errors[0]!.extensions.code).toBe('OTHER_HOME');
      expect(body.errors[0]!.message).toMatch(/serves another data folder.*nothing was done/);
      // the same id and no header reach GraphQL (whatever it answers on this bare database), never OTHER_HOME
      for (const extra of [{ 'x-dragsilk-home': homeIdOf(home) }, {}] as Record<string, string>[]) {
        const ok = await add('allowed', extra);
        expect(ok.status).toBe(200);
        expect(JSON.stringify(await ok.json())).not.toContain('OTHER_HOME');
      }
    } finally {
      await S.close();
      cleanup();
    }
  });

  it('the client: an OTHER_HOME answer to a write is "not reachable" (it waits in this home\'s outbox), never applied elsewhere', async () => {
    const { classify } = await import('../src/cli/ops.ts');
    expect(classify(409, { data: null, errors: [{ message: 'this server serves another data folder', extensions: { code: 'OTHER_HOME' } }] }, 'addItem')).toEqual({ kind: 'unreachable', why: 'this server serves another data folder' });
  });

  it('DRAGSILK_URL naming a server of another data home: a write is refused with the reason, nothing is sent or queued; a read still works with the warning', async () => {
    const { startTestServer, trackEnv, cleanup } = await import('./helpers.ts');
    await reset(driver);
    const S = await startTestServer({ home: scratch() }); // a port the system gives (no fixed port: another run or a rehearsal may hold one)
    try {
      const mine = scratch();
      const w = await trackEnv(S, { DRAGSILK_HOME: mine }, 'new', 'item', '--title', 'fromA-via-url', '--release', 'backlog');
      expect(w.code).toBe(1);
      expect(w.out).not.toMatch(/QUEUED/);
      expect(w.err).toMatch(new RegExp(`DRAGSILK_URL ${S.url.replace(/[.]/g, '\\.')} serves another data folder than this one.*nothing was sent and nothing was saved to the outbox`));
      expect(existsSync(join(mine, 'outbox', 'calls.jsonl'))).toBe(false);
      expect((await driver.executeQuery(`MATCH (i:Item {title: 'fromA-via-url'}) RETURN count(i) AS c`)).records[0]!.get('c').toNumber()).toBe(0);
      const r = await trackEnv(S, { DRAGSILK_HOME: mine }, 'list', 'work');
      expect(r.code).toBe(0);
      expect(r.err).toMatch(/serves another data folder/);
    } finally {
      await S.close();
      cleanup();
    }
  });

  it('a queued call keeps the data home it was made in; a replay into another data home sets it aside', async () => {
    const { Outbox, replay } = await import('../src/cli/outbox.ts');
    const box = new Outbox(join(scratch(), 'outbox'));
    await box.append([{ v: 1, at: '', command: 'new item x', mutation: 'addItem', variables: { title: 'x' }, by: 'agent', clientKey: 'k1', home: '0123456789abcdef' }]);
    let sent = 0;
    const r = await replay(box, { send: async () => (sent++, { kind: 'ok', done: { id: 'I-1' } as never }), agentOf: async () => null }, { home: 'fedcba9876543210' });
    expect(sent).toBe(0);
    expect(r.refused).toEqual([{ command: 'new item x', reason: expect.stringMatching(/saved in another data folder/) }]);
  });
});

describe('N-13, F-10: the move script\'s own words', () => {
  const move = (args: string[], env: Record<string, string> = {}) => {
    return spawnSync(process.execPath, [join(repoRoot, 'scripts', 'move-to-data-home.ts'), ...args], { encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '', ...env } });
  };
  const oldFolder = (): string => {
    const from = scratch();
    mkdirSync(join(from, 'export'));
    writeFileSync(join(from, 'export', 'graph.jsonl'), RECORDS);
    writeFileSync(join(from, 'dragsilk.config.json'), '{"port": 4698}\n');
    return from;
  };
  it('a named data home: "Next, by hand" says to give DRAGSILK_HOME to this installation\'s commands only; the .gitignore is the data home\'s own', async () => {
    const { HOME_GITIGNORE } = await import('../src/home.ts');
    const to = join(scratch(), 'dragsilk-live');
    const r = move(['--from', oldFolder(), '--to', to, '--apply']);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`give DRAGSILK_HOME=${realpathSync.native(join(to, '..'))}/dragsilk-live to every command of this installation (a shell function for track and for pnpm in the code folder, and the launcher's environment; a global export would reach every other checkout too)`);
    // going back: the old code reads DRAGSILK_HOME as the folder of its export and outbox, so it must be removed first
    expect(r.stdout).toContain('Going back: stop the server, remove DRAGSILK_HOME from those functions and the launcher (the old code finds its files in the code folder)');
    expect(readFileSync(join(to, '.gitignore'), 'utf8')).toBe(HOME_GITIGNORE);
  });
  it('the default data home: nothing to set, and going back never says to unset DRAGSILK_HOME', () => {
    const fake = scratch();
    const r = move(['--from', oldFolder(), '--to', join(fake, '.dragsilk'), '--apply'], { HOME: fake });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('is the default data home: nothing to set');
    expect(r.stdout).not.toMatch(/DRAGSILK_HOME/);
  });
  it('F-10: a folder that is not empty (an earlier copy stopped half way) says to delete it and run again', () => {
    const to = scratch();
    writeFileSync(join(to, 'half'), 'x');
    const r = move(['--from', oldFolder(), '--to', to, '--apply']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`is not empty. If an earlier --apply stopped half way, delete ${realpathSync.native(to)} and run again; otherwise use a new folder, or --verify to compare.`);
  });
});
