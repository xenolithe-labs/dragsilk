// The run archive (run format 1): an imported run folder is archived whole before the graph holds it (the record, gzip, plus the identity file
// that names it), a changed record replaces its archive, a damaged or missing archive is found and written again from the inbox, and the backup
// copies the archive. Synthetic records only (test/runs-fixtures.ts).
import { createHash } from 'node:crypto';
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildDoctor } from '../src/graph/doctor.ts';
import { claimBackupDir, runBackup } from '../src/ops/backup.ts';
import { archiveDamage, archiveProblem, readIdentity } from '../src/runs/files.ts';
import { importRuns, rebuildObservations } from '../src/runs/import.ts';
import { RUN_RECORD_FILE } from '../src/runs/record.ts';
import { RAW_FILE } from '../src/runs/raw.ts';
import { openGraph, reset, TEST_CONFIG, type Graph } from './graph/helper.ts';
import { cleanup, tmp } from './helpers.ts';

/** A data home that already owns the backup folder (R4-3: a backup with the database down claims nothing). */
function owned(backup: string): string {
  const home = tmp();
  claimBackupDir(backup, home);
  return home;
}
import { appOf as appFor, freshGraph, inboxWith, putRun, runCount, runRecord } from './runs-fixtures.ts';

let g: Graph;
beforeAll(() => {
  g = openGraph();
});
afterAll(async () => {
  await g.close();
  cleanup();
});
beforeEach(() => freshGraph(g));

const appOf = (inbox: string, over: Record<string, unknown> = {}, runsDir?: string | null): Graph['app'] => (runsDir === undefined ? appFor(g, inbox, over) : appFor(g, inbox, over, runsDir));
const archiveDir = (app: Graph['app'], machine: string, id: string): string => join(app.runsDir!, machine, id);
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

describe('the archive of an imported run folder', () => {
  it('keeps the record (gzip) and an identity file naming it, never the attachments; the record comes back byte for byte', async () => {
    const inbox = inboxWith([['main', 'run-001']]);
    const app = appOf(inbox);
    expect(await importRuns(app)).toMatchObject({ imported: 1, refused: [] });
    const dir = archiveDir(app, 'main', 'run-001');
    expect(readdirSync(dir).sort()).toEqual(['_identity.json.gz', '_raw.zst', 'dragsilk-run.json.gz']);
    const written = readFileSync(join(inbox, 'main', 'run-001', RUN_RECORD_FILE));
    expect(gunzipSync(readFileSync(join(dir, 'dragsilk-run.json.gz'))).equals(written)).toBe(true);
    const id = readIdentity(dir, 1 << 20)!;
    expect(id).toMatchObject({ sha256: sha(written), kind: 'run-record' });
    expect(Object.keys(id.files!)).toEqual([RUN_RECORD_FILE]);
    expect(archiveProblem(app.runsDir!, 'main', 'run-001', true)).toBeNull();
  });

  it('the folders are 0700 and the files 0600', async () => {
    const app = appOf(inboxWith([['main', 'run-001']]));
    await importRuns(app);
    const dir = archiveDir(app, 'main', 'run-001');
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    for (const n of readdirSync(dir)) expect(statSync(join(dir, n)).mode & 0o777, n).toBe(0o600);
  });

  it('a second read of the same folder changes neither the graph nor the archive files', async () => {
    const app = appOf(inboxWith([['main', 'run-001']]));
    await importRuns(app);
    const dir = archiveDir(app, 'main', 'run-001');
    const before = readdirSync(dir).map((n) => [n, sha(readFileSync(join(dir, n)))]);
    expect(await importRuns(app)).toMatchObject({ imported: 0, replaced: 0, unchanged: 1 });
    expect(readdirSync(dir).map((n) => [n, sha(readFileSync(join(dir, n)))])).toEqual(before);
  });

  it('a changed record replaces that run: the archive holds the new record, the old failures are gone', async () => {
    const inbox = inboxWith([['main', 'run-001'], ['main', 'run-002']]);
    const app = appOf(inbox);
    await importRuns(app);
    const idBefore = readIdentity(archiveDir(app, 'main', 'run-001'), 1 << 20)!.sha256;
    putRun(inbox, 'main', 'run-001', runRecord('run-001', { duration_ms: 1, failures: [], result: 'passed', failed_stage: null }));
    expect(await importRuns(app)).toMatchObject({ imported: 0, replaced: 1, unchanged: 1, refused: [] });
    const dir = archiveDir(app, 'main', 'run-001');
    expect(readIdentity(dir, 1 << 20)!.sha256).not.toBe(idBefore);
    expect(JSON.parse(gunzipSync(readFileSync(join(dir, 'dragsilk-run.json.gz'))).toString())).toMatchObject({ duration_ms: 1, result: 'passed' });
    expect(await g.cypher(`MATCH (r:Run {id: 'main/run-001'}) RETURN r.durationMs AS d, r.result AS r`)).toEqual([{ d: 1, r: 'passed' }]);
    expect(await g.cypher(`MATCH (f:Failure {runKey: 'main/run-001'}) RETURN count(f) AS n`)).toEqual([{ n: 0 }]);
    // the other run keeps its failure, and the test it belongs to is counted once
    expect(await g.cypher(`MATCH (t:Test) RETURN t.fails AS f`)).toEqual([{ f: 1 }]);
  });

  it('an archive that cannot be written refuses the folder: nothing is in the graph, and the next read archives it', async () => {
    const inbox = inboxWith([['main', 'run-001']]);
    const blocker = join(tmp('blocker-'), 'file');
    writeFileSync(blocker, 'a file where the archive folder should be');
    const s = await importRuns(appOf(inbox, {}, join(blocker, 'runs')));
    expect(s.refused[0]!.reason).toContain('the archive could not be written');
    expect(await runCount(g)).toBe(0);
    const fixed = appOf(inbox);
    expect(await importRuns(fixed)).toMatchObject({ imported: 1, refused: [] });
    expect(existsSync(join(archiveDir(fixed, 'main', 'run-001'), '_identity.json.gz'))).toBe(true);
  });

  it('a run in the graph whose archive folder is gone is archived again by the next read', async () => {
    const app = appOf(inboxWith([['main', 'run-001']]));
    await importRuns(app);
    rmSync(archiveDir(app, 'main', 'run-001'), { recursive: true });
    expect(await importRuns(app)).toMatchObject({ unchanged: 1 });
    expect(archiveProblem(app.runsDir!, 'main', 'run-001', true)).toBeNull();
  });
});

describe('a damaged archive is found, and written again from the inbox', () => {
  it('a flipped byte is found by the strict check only; a person asking (force) writes it again', async () => {
    const app = appOf(inboxWith([['main', 'run-001']]));
    await importRuns(app);
    const file = join(archiveDir(app, 'main', 'run-001'), 'dragsilk-run.json.gz');
    const bytes = readFileSync(file);
    bytes[bytes.length - 12] = bytes[bytes.length - 12]! ^ 0xff; // same size, other content
    writeFileSync(file, bytes);
    expect(archiveProblem(app.runsDir!, 'main', 'run-001')).toBeNull();
    expect(archiveProblem(app.runsDir!, 'main', 'run-001', true)).toContain('damaged (hash)');
    await importRuns(app, { force: true });
    expect(archiveProblem(app.runsDir!, 'main', 'run-001', true)).toBeNull();
  });

  it('a file cut short is found by the cheap check, which every read makes, and is written again', async () => {
    const app = appOf(inboxWith([['main', 'run-001']]));
    await importRuns(app);
    truncateSync(join(archiveDir(app, 'main', 'run-001'), 'dragsilk-run.json.gz'), 20);
    expect(archiveProblem(app.runsDir!, 'main', 'run-001')).toContain('damaged (size)');
    await importRuns(app);
    expect(archiveProblem(app.runsDir!, 'main', 'run-001', true)).toBeNull();
  });

  it('with the inbox folder gone nothing repairs it: the doctor lists the folder, and a rebuild is refused', async () => {
    const inbox = inboxWith([['main', 'run-001']]);
    const app = appOf(inbox);
    await importRuns(app);
    truncateSync(join(archiveDir(app, 'main', 'run-001'), 'dragsilk-run.json.gz'), 20);
    rmSync(join(inbox, 'main', 'run-001'), { recursive: true });
    await importRuns(app);
    expect(archiveDamage(app.runsDir!)).toEqual([{ machine: 'main', folder: 'run-001', reason: expect.stringContaining('damaged (size)') }]);
    const list = (await buildDoctor(app)).lists.find((l) => l.key === 'run-archive-damaged')!;
    expect(list.information).toBe(false);
    expect(list.lines.map((l) => l.text).join('\n')).toContain('main/run-001');
    await expect(rebuildObservations(app, { by: 'owner' })).rejects.toThrow('was refused and nothing was changed');
  });

  it('a folder with no identity file is unfinished, and is not whole', async () => {
    const app = appOf(inboxWith([['main', 'run-001']]));
    await importRuns(app);
    rmSync(join(archiveDir(app, 'main', 'run-001'), '_identity.json.gz'));
    expect(archiveProblem(app.runsDir!, 'main', 'run-001')).toContain('unfinished or missing');
  });
});

describe('the backup copies the run archive', () => {
  it('copies every archived file once, raw file included by default; a second backup copies nothing; a rebuild from the copy gives the same runs', async () => {
    const app = appOf(inboxWith([['main', 'run-001'], ['lane', 'run-002']]));
    await importRuns(app);
    const backup = join(tmp(), 'backup');
    const dataDir = join(app.runsDir!, '..');
    // R4-3: a backup with the database down writes only into a folder this data home already owns
    const home = owned(backup);
    const first = await runBackup({ config: { ...TEST_CONFIG, backup_dir: backup }, dataDir, homeDir: home, driver: null });
    expect(first.text).toContain('run archive: 6 copied, 0 already there');
    expect(readdirSync(join(backup, 'runs', 'lane', 'run-002')).sort()).toEqual(['_identity.json.gz', '_raw.zst', 'dragsilk-run.json.gz']);
    const second = await runBackup({ config: { ...TEST_CONFIG, backup_dir: backup }, dataDir, homeDir: home, driver: null });
    expect(second.text).toContain('run archive: 0 copied, 6 already there');
    // the copy is a whole archive: an empty graph is rebuilt from it
    await reset(g.driver);
    expect(await rebuildObservations({ ...app, runsDir: join(backup, 'runs') }, { by: 'owner' })).toMatchObject({ imported: 2, refused: [] });
    expect(await g.cypher(`MATCH (r:Run) RETURN r.id AS id ORDER BY id`)).toEqual([{ id: 'lane/run-002' }, { id: 'main/run-001' }]);
  });

  it('the identity file is written to the drive last, so a copy that stopped part way is an unfinished folder', async () => {
    const app = appOf(inboxWith([['main', 'run-001']]));
    await importRuns(app);
    const backup = join(tmp(), 'backup');
    await runBackup({ config: { ...TEST_CONFIG, backup_dir: backup }, dataDir: join(app.runsDir!, '..'), homeDir: owned(backup), driver: null });
    const dir = join(backup, 'runs', 'main', 'run-001');
    const c = Object.fromEntries(readdirSync(dir).map((n) => [n, statSync(join(dir, n)).ctimeMs]));
    const others = Math.max(...Object.entries(c).filter(([n]) => n !== '_identity.json.gz').map(([, v]) => v));
    expect(c['_identity.json.gz']!).toBeGreaterThanOrEqual(others);
  });

  it('with runs_backup_raw false the raw file stays off the drive and the rest is copied', async () => {
    const app = appOf(inboxWith([['main', 'run-001']]));
    await importRuns(app);
    const backup = join(tmp(), 'backup');
    await runBackup({ config: { ...TEST_CONFIG, backup_dir: backup, runs_backup_raw: false }, dataDir: join(app.runsDir!, '..'), homeDir: owned(backup), driver: null });
    expect(readdirSync(join(backup, 'runs', 'main', 'run-001')).sort()).toEqual(['_identity.json.gz', 'dragsilk-run.json.gz']);
    // a restore from such a copy is a plain copy back: the rebuild reads it, the raw file is simply not there (information in the doctor, not a refusal)
    rmSync(app.runsDir!, { recursive: true, force: true });
    cpSync(join(backup, 'runs'), app.runsDir!, { recursive: true });
    expect(await rebuildObservations(app, { by: 'owner' })).toMatchObject({ imported: 1, refused: [] });
    expect(existsSync(join(archiveDir(app, 'main', 'run-001'), RAW_FILE))).toBe(false);
  });
});
