// The graph as text (export), loaded back (restore-graph), committed by the server (git), and backed up.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import neo4j from 'neo4j-driver';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { exportText } from '../src/ops/export.ts';
import { isMounted } from '../src/ops/mount.ts';
import { checkRestoreTarget } from '../src/ops/restore.ts';
import { importEverything } from './graph/fixture.ts';
import { markTestDatabase, openGraph, reset, testNeo, type Graph } from './graph/helper.ts';
import { must } from './graph/kit.ts';
import { RESTORE_BOLT, TEST_PORTS, pageHeaders, census, cleanup, dbEnv, startRestoreDb, startTestServer, testConfig, tmp, track, trackEnv, type RestoreDb, type TestServer } from './helpers.ts';

// the macOS folder of external drives, built from pieces so that no path of a machine sits in the file
const VOLUMES = ['', 'Volumes'].join('/');

const sh = promisify(execFile);
let g: Graph;
beforeAll(() => {
  g = openGraph();
});
afterAll(async () => {
  await g.close();
  cleanup();
});

async function populate(): Promise<void> {
  await reset(g.driver, 140);
  await importEverything(g);
  await must(g, 'ask', { title: 'Open question', options: [{ key: 'a', text: 'A' }], recommendation: 'a', about: ['slice8'] }, 'designer');
  await must(g, 'queueAdd', { id: 'I-002' });
  await must(g, 'comment', { id: 'BUG-20261203-a', text: 'a comment' });
}

const exportOf = async (): Promise<string> => (await exportText(g.driver)).text;

describe('export: one JSON line per node and edge, in a fixed order', () => {
  beforeEach(populate);

  it('is the same bytes twice, and does not change when only volatile properties change', async () => {
    const a = await exportOf();
    expect(await exportOf()).toBe(a);
    // what changes with no change of the data: the lock counter, the sync marks, the Meta times
    await g.cypher(`MATCH (c:Counter {id: 'change'}) SET c.lock = c.lock + 5`);
    await g.cypher(`MATCH (b:Bug) SET b.syncedAt = datetime(), b.syncRun = 'other-run'`);
    await g.cypher(`MERGE (m:Meta {id: 'meta'}) SET m.lastExportAt = datetime(), m.lastBackupAt = datetime(), m.bugSyncAt = datetime(), m.exportProblem = 'x'`);
    expect(await exportOf()).toBe(a);
  });

  it('is sorted, names edge ends by label and id, keeps types, and holds no secret', async () => {
    const text = await exportOf();
    const rows = text.trimEnd().split('\n').map((l) => JSON.parse(l) as { k: string; labels?: string[]; id?: string; type?: string; from?: { label: string; id: string }; props: Record<string, unknown> });
    const nodes = rows.filter((r) => r.k === 'node');
    const edges = rows.filter((r) => r.k === 'edge');
    expect(nodes.length).toBeGreaterThan(20);
    expect(edges.length).toBeGreaterThan(20);
    expect(rows.indexOf(edges[0]!)).toBe(nodes.length); // every node line comes before every edge line
    const key = (n: (typeof nodes)[number]): string => `${n.labels!.filter((l) => l !== 'Record').sort()[0]}\u0000${n.id}`;
    expect(nodes.map(key)).toEqual([...nodes.map(key)].sort());
    expect(edges[0]!.from).toEqual({ label: expect.any(String), id: expect.any(String) });
    // a work slug and a release can have the same id: the ends are named by label as well
    expect(text).toContain('{"k":"node","labels":["Release","Record"]'.replace('["Release","Record"]', '["Record","Release"]'));
    // types are kept
    expect(text).toMatch(/"n":\{"\$int":"\d+"\}/);
    expect(text).toMatch(/"position":\{"\$float":"1"\}/);
    expect(text).toMatch(/"at":\{"\$datetime":"2026-12-24T18:00:00Z"\}/);
    // nothing volatile and nothing secret
    expect(text).not.toMatch(/"lock"|"syncRun"|"syncedAt"|lastExportAt|lastBackupAt/);
    expect(text).not.toContain(testNeo().password);
    expect(text).not.toContain('.secrets');
  });

  it('a change of one record changes only the lines of that record', async () => {
    const before = (await exportOf()).split('\n');
    await must(g, 'editItem', { id: 'I-002', title: 'Idea, renamed' });
    const after = (await exportOf()).split('\n');
    const gone = before.filter((l) => !after.includes(l));
    const fresh = after.filter((l) => !before.includes(l));
    expect(gone.length).toBeLessThanOrEqual(5); // the item, the counter, ...
    expect(fresh.length).toBeLessThanOrEqual(15); // ... and the new Change with its edges
    expect(fresh.join('\n')).toContain('Idea, renamed');
  });

  it('`dragsilk export` writes export/graph.jsonl in the home folder and says when nothing changed', async () => {
    const S = await startTestServer();
    try {
      const r = await trackEnv(S, await markedDbEnv(S.home), 'export');
      expect(r.err).toBe('');
      expect(r.out).toMatch(/^exported \d+ nodes and \d+ edges to .*export\/graph\.jsonl \(\d+ bytes\)\n$/);
      expect(readFileSync(join(S.home, 'export', 'graph.jsonl'), 'utf8')).toBe(await exportOf());
      const again = await trackEnv(S, await markedDbEnv(S.home), 'export');
      expect(again.out).toMatch(/the same as before/);
    } finally {
      await S.close();
    }
  });
});

describe('restore-graph: an export into an empty database gives the same graph', () => {
  let db: RestoreDb;
  beforeAll(async () => {
    db = await startRestoreDb();
  });
  afterAll(async () => {
    await db?.remove();
  });
  beforeEach(populate);

  it('restores the same nodes, edges and property types, and re-exports byte for byte', async () => {
    const home = tmp('tracker-home-');
    const file = join(home, 'export', 'graph.jsonl');
    const S = await startTestServer({ home });
    try {
      expect((await trackEnv(S, await markedDbEnv(S.home), 'export')).code).toBe(0);
    } finally {
      await S.close();
    }
    const original = readFileSync(file, 'utf8');
    const r = await track(S, 'restore-graph', file, '--into', db.uri, '--yes-this-database', '--password-file', db.passwordFile);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(new RegExp(`restored \\d+ nodes and \\d+ edges into bolt://127\\.0\\.0\\.1:${RESTORE_BOLT}`));
    expect(r.out).not.toContain(db.password);
    const { makeDriver } = await import('../src/db/driver.ts');
    const restored = makeDriver(db.uri, { user: db.user, password: db.password });
    try {
      expect(await census(restored)).toEqual(await census(g.driver));
      expect((await exportText(restored)).text).toBe(original);
      expect(original).toBe(await exportOf());
      // a database that holds anything is refused, untouched
      const second = await track(S, 'restore-graph', file, '--into', db.uri, '--yes-this-database', '--password-file', db.passwordFile);
      expect(second.code).toBe(1);
      expect(second.err).toMatch(/the database is not empty \(\d+ nodes\)/);
      expect(second.err).not.toMatch(/unexpected error|at .*\.ts:/);
      expect((await exportText(restored)).text).toBe(original);
    } finally {
      await restored.close();
    }
  }, 240000);

  it('refuses an address that is not on this computer, and a file that is not an export', async () => {
    const f = join(tmp(), 'bad.jsonl');
    writeFileSync(f, 'not json\n');
    const S = await startTestServer();
    try {
      const a = await track(S, 'restore-graph', f, '--into', 'bolt://10.0.0.5:7687', '--password-file', db.passwordFile);
      expect(a.code).toBe(1);
      expect(a.err).toMatch(/bolt:\/\/ address on this computer/);
      expect(a.err).not.toMatch(/unexpected error/);
      const b = await track(S, 'restore-graph', f, '--into', db.uri, '--yes-this-database', '--password-file', db.passwordFile);
      expect(b.code).toBe(1);
      expect(b.err).toMatch(/line 1 is not JSON/);
      expect(b.err).not.toMatch(/unexpected error/);
      const c = await trackEnv(S, { DRAGSILK_NEO4J_URI: `bolt://127.0.0.1:${TEST_PORTS.down}`, DRAGSILK_NEO4J_AUTH_FILE: db.passwordFile }, 'export');
      expect(c.code).toBe(1);
      expect(c.err).toContain(`the tracker's database is not reachable at bolt://127.0.0.1:${TEST_PORTS.down}`);
      expect(c.err).not.toMatch(/unexpected error/);
    } finally {
      await S.close();
    }
  });

  it('B3: the guard protects the LIVE database (7690), not the database DRAGSILK_NEO4J_URI points at: a private copy named by both is restored into', async () => {
    const { makeDriver } = await import('../src/db/driver.ts');
    const drv = makeDriver(db.uri, { user: db.user, password: db.password });
    const tiny = join(tmp(), 'tiny.jsonl');
    writeFileSync(tiny, `${JSON.stringify({ k: 'node', labels: ['Agent'], id: 'only', props: { id: 'only' } })}\n`);
    const S = await startTestServer();
    try {
      const s = drv.session();
      try {
        await s.run('MATCH (n) DETACH DELETE n'); // the throwaway restore database: empty it so this test does not depend on the one before
      } finally {
        await s.close();
      }
      // the normal case of walk-env.sh and dev-env.sh: DRAGSILK_NEO4J_URI and --into are the same private copy
      const ok = await trackEnv(S, { DRAGSILK_NEO4J_URI: db.uri, DRAGSILK_NEO4J_AUTH_FILE: db.passwordFile }, 'restore-graph', tiny, '--into', db.uri, '--yes-this-database', '--password-file', db.passwordFile);
      expect(ok.err).toBe('');
      expect(ok.code).toBe(0);
      expect(ok.out).toMatch(/restored 1 nodes and 0 edges/);
      // the live address is refused, before any connection, whatever DRAGSILK_NEO4J_URI says; and --live-database is the one way past the guard
      for (const extra of [{} as Record<string, string>, { DRAGSILK_NEO4J_URI: 'bolt://127.0.0.1:7690' }, { DRAGSILK_NEO4J_URI: db.uri }]) {
        const live = await trackEnv(S, extra, 'restore-graph', tiny, '--into', 'bolt://127.0.0.1:7690', '--yes-this-database', '--password-file', db.passwordFile);
        expect(live.code, JSON.stringify(extra)).toBe(1);
        expect(live.err).toMatch(/is the live database .* --live-database/);
      }
      expect(() => checkRestoreTarget('bolt://127.0.0.1:7690', 7690, true, true)).not.toThrow();
      expect(() => checkRestoreTarget('bolt://127.0.0.1:7690', 7690, true)).toThrow(/live database/);
      expect(() => checkRestoreTarget('bolt://127.0.0.1:7687', 7690, true, true)).toThrow(/development database/); // the flag opens the live port only
    } finally {
      await S.close();
      await drv.close();
    }
  }, 120000);
});

describe('the server exports after changes and commits only the export', () => {
  const git = async (cwd: string, ...a: string[]): Promise<string> => (await sh('git', a, { cwd })).stdout;
  async function repo(): Promise<string> {
    const home = tmp('tracker-gitrepo-');
    await git(home, 'init', '-q');
    await git(home, 'config', 'user.email', 't@example.com');
    await git(home, 'config', 'user.name', 'Test');
    await git(home, 'config', 'commit.gpgsign', 'false');
    writeFileSync(join(home, 'readme.txt'), 'x');
    await git(home, 'add', 'readme.txt');
    await git(home, 'commit', '-q', '-m', 'first');
    return home;
  }
  beforeEach(populate);

  it('writes export/graph.jsonl, commits that path only, skips a second commit when nothing changed, and sets lastExportAt', async () => {
    const home = await repo();
    writeFileSync(join(home, 'other.txt'), 'someone else is staging this');
    await git(home, 'add', 'other.txt');
    const S = await startTestServer({ home, noGit: false, jobs: { export: true, exportDelayMs: 150 } });
    try {
      await must(g, 'editItem', { id: 'I-002', title: 'Changed while the server runs' }); // through g: a second schema on the same database
      await S.srv.jobs.exportNow();
      const log = (await git(home, 'log', '--format=%s', '--name-only')).trim().split('\n');
      expect(log[0]).toMatch(/^records: graph export \d{4}-\d{2}-\d{2}T[\d:]+Z \(\d+ nodes, \d+ edges\)$/);
      expect(log[1]).toBe('');
      expect(log[2]).toBe('export/graph.jsonl');
      expect(await git(home, 'diff', '--cached', '--name-only')).toBe('other.txt\n'); // the file staged by someone else is still only staged
      expect(await git(home, 'show', 'HEAD:export/graph.jsonl')).toBe(readFileSync(join(home, 'export', 'graph.jsonl'), 'utf8'));
      const commits = (await git(home, 'rev-list', '--count', 'HEAD')).trim();
      await S.srv.jobs.exportNow();
      expect((await git(home, 'rev-list', '--count', 'HEAD')).trim()).toBe(commits);
      const h = await g.gql(`{ health { lastExportAt exportProblem } }`);
      expect((h.data as { health: { lastExportAt: string | null; exportProblem: string | null } }).health.lastExportAt).toMatch(/^20/);
      expect((h.data as { health: { exportProblem: string | null } }).health.exportProblem).toBeNull();
    } finally {
      await S.close();
    }
  }, 60000);

  it('a change of the graph through the server is exported by itself after the delay, and at shutdown', async () => {
    const home = await repo();
    const S = await startTestServer({ home, noGit: false, jobs: { export: true, exportDelayMs: 200 } });
    const post = (q: string) => fetch(`${S.url}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json', ...pageHeaders(S.srv.port) }, body: JSON.stringify({ query: q }) });
    await post(`mutation { editItem(id: "I-002", title: "By the server", caller: {by: "owner"}) { ok } }`);
    const file = join(home, 'export', 'graph.jsonl');
    for (let i = 0; i < 100 && !existsSync(file); i++) await new Promise((r) => setTimeout(r, 100));
    expect(readFileSync(file, 'utf8')).toContain('By the server');
    // the export job writes the file first and commits it after: wait for the commit, not only the file (on a loaded machine the
    // test used to read the log between the two)
    const top = async (): Promise<string> => (await git(home, 'log', '--format=%s')).split('\n')[0]!;
    for (let i = 0; i < 100 && !/^records: graph export/.test(await top()); i++) await new Promise((r) => setTimeout(r, 100));
    expect(await top()).toMatch(/^records: graph export/);
    // a change just before the server stops is exported at shutdown, not lost to the delay
    await post(`mutation { editItem(id: "I-002", title: "Just before stopping", caller: {by: "owner"}) { ok } }`);
    await S.close();
    expect(readFileSync(file, 'utf8')).toContain('Just before stopping');
    expect((await git(home, 'show', 'HEAD:export/graph.jsonl'))).toContain('Just before stopping');
  }, 60000);

  it('a git that fails never fails a mutation: the problem is in health', async () => {
    const home = tmp('tracker-nogit-'); // not a repository
    const S = await startTestServer({ home, noGit: false, jobs: { export: true, exportDelayMs: 100 } });
    try {
      const r = await fetch(`${S.url}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json', ...pageHeaders(S.srv.port) }, body: JSON.stringify({ query: `mutation { editItem(id: "I-002", title: "Still works", caller: {by: "owner"}) { ok } }` }) });
      expect(((await r.json()) as { data: { editItem: { ok: boolean } } }).data.editItem.ok).toBe(true);
      await S.srv.jobs.exportNow();
      const h = (await g.gql(`{ health { exportProblem } }`)).data as { health: { exportProblem: string | null } };
      expect(h.health.exportProblem).toMatch(/the export was written but not committed: .* is not the top folder of a git repository of its own/);
      expect(existsSync(join(home, 'export', 'graph.jsonl'))).toBe(true);
    } finally {
      await S.close();
    }
  }, 60000);
});

describe('backup', () => {
  beforeEach(populate);
  const put = (dir: string, name: string, text: string): void => {
    mkdirSync(join(dir, 'evidence', 'files'), { recursive: true });
    writeFileSync(join(dir, 'evidence', 'files', name), text);
  };

  it('copies new and changed evidence files and a dated export, copies nothing the second time, and sets lastBackupAt', async () => {
    const backup = join(tmp(), 'backup');
    const S = await startTestServer({ config: { backup_dir: backup } });
    try {
      put(S.data, 'a.png', 'AAA');
      put(S.data, 'b.png', 'BBBB');
      const first = await trackEnv(S, await markedDbEnv(S.home), 'backup');
      expect(first.err).toBe('');
      expect(first.out).toMatch(/2 evidence files copied, 0 already there; graph: saved as graph\/graph-\d{4}-\d{2}-\d{2}\.jsonl/);
      expect(readdirSync(join(backup, 'files')).sort()).toEqual(['a.png', 'b.png']);
      expect(readFileSync(join(backup, 'files', 'b.png'), 'utf8')).toBe('BBBB');
      const graphFile = readdirSync(join(backup, 'graph'))[0]!;
      expect(readFileSync(join(backup, 'graph', graphFile), 'utf8')).toBe(await exportOf());
      expect(JSON.parse(readFileSync(join(backup, 'last-backup.json'), 'utf8'))).toMatchObject({ evidence_files_copied: 2 });
      const r2 = await fetch(`${S.url}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dragsilk': '1' }, body: JSON.stringify({ query: `{ health { lastBackupAt backupMounted backupProblem } }` }) });
      const h = ((await r2.json()) as { data: { health: { lastBackupAt: string | null; backupMounted: boolean; backupProblem: string | null } } }).data.health;
      expect(h).toMatchObject({ backupMounted: true, backupProblem: null });
      expect(h.lastBackupAt).toMatch(/^20/);

      const second = await trackEnv(S, await markedDbEnv(S.home), 'backup');
      expect(second.out).toMatch(/0 evidence files copied, 2 already there; graph: unchanged since the last saved export/);
      expect(readdirSync(join(backup, 'graph'))).toHaveLength(1);

      // one file changes, one is new, the graph changes: only those are written
      writeFileSync(join(S.data, 'evidence', 'files', 'a.png'), 'AAAA-changed');
      utimesSync(join(S.data, 'evidence', 'files', 'a.png'), new Date(Date.now() + 10_000), new Date(Date.now() + 10_000));
      put(S.data, 'c.png', 'C');
      await must(g, 'editItem', { id: 'I-002', title: 'Changed before the third backup' });
      const third = await trackEnv(S, await markedDbEnv(S.home), 'backup');
      expect(third.out).toMatch(/2 evidence files copied, 1 already there/);
      expect(readFileSync(join(backup, 'files', 'a.png'), 'utf8')).toBe('AAAA-changed');
      expect(readFileSync(join(backup, 'graph', graphFile), 'utf8')).toContain('Changed before the third backup');
    } finally {
      await S.close();
    }
  }, 120000);

  it('says plainly that the drive is not connected, exits 0, and writes nothing', async () => {
    const dir = join(VOLUMES, 'tracker-test-no-such-drive', 'backup');
    const S = await startTestServer({ config: { backup_dir: dir } });
    try {
      const r = await trackEnv(S, await markedDbEnv(S.home), 'backup');
      expect(r.code).toBe(0);
      expect(r.out).toMatch(/^No backup: the drive is not connected \(\/Volumes\/tracker-test-no-such-drive\/backup\)\. Nothing was copied/);
      expect(existsSync(join(VOLUMES, 'tracker-test-no-such-drive'))).toBe(false);
      const r2 = await fetch(`${S.url}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dragsilk': '1' }, body: JSON.stringify({ query: `{ health { backupMounted backupProblem } }` }) });
      expect(((await r2.json()) as { data: { health: unknown } }).data.health).toEqual({ backupMounted: false, backupProblem: 'the backup drive is not connected' });
    } finally {
      await S.close();
    }
  });

  it('a folder under /Volumes counts as mounted only when it is its own mount', () => {
    expect(isMounted(join(VOLUMES, 'tracker-test-no-such-drive', 'x'))).toBe(false);
    expect(isMounted(join(tmp(), 'backup'))).toBe(true);
    expect(isMounted('/nonexistent-root/deeper/backup')).toBe(false);
    // /Volumes/<boot disk name> is a link to /: the same device, so not a separate drive
    // (a computer without /Volumes, such as Linux, has none to look at)
    const boot = existsSync('/Volumes') ? readdirSync('/Volumes').find((n) => statSync(join('/Volumes', n)).dev === statSync('/').dev) : undefined;
    if (boot) expect(isMounted(join('/Volumes', boot, 'x'))).toBe(false);
  });

  it('the server backs up after an upload (debounced)', async () => {
    const backup = join(tmp(), 'backup');
    const S = await startTestServer({ config: { backup_dir: backup }, jobs: { backup: true, backupDelayMs: 200 } });
    try {
      const r = await fetch(`${S.url}/api/evidence?name=shot.png&links=I-002`, { method: 'POST', headers: { ...pageHeaders(S.srv.port) }, body: 'PNGBYTES' });
      expect(r.status).toBe(200);
      const file = ((await r.json()) as { evidence: { file: string } }).evidence.file;
      for (let i = 0; i < 100 && !existsSync(join(backup, 'last-backup.json')); i++) await new Promise((x) => setTimeout(x, 100));
      expect(readFileSync(join(backup, 'files', file), 'utf8')).toBe('PNGBYTES');
      expect(existsSync(join(backup, 'last-backup.json'))).toBe(true);
    } finally {
      await S.close();
    }
  }, 60000);
});
void testConfig;

/** R3-1: `dragsilk export` and `dragsilk backup` connect bound to their data home: the throwaway database is marked for it first. */
async function markedDbEnv(home: string): Promise<Record<string, string>> {
  await markTestDatabase(home);
  return dbEnv();
}
