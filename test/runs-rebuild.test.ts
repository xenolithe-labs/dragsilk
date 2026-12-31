// The rebuild of the run observations from the archive (run format 1): the same runs as the first import, the causes of runs untouched, and a rebuild
// that is refused, with nothing changed, when the archive is not whole (a folder with no record, a damaged file, a folder lost, a machine the settings
// do not name). A rebuild that stops part way leaves a marked, incomplete graph that running it again finishes. Synthetic records only.
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { read } from '../src/graph/core.ts';
import { buildDoctor } from '../src/graph/doctor.ts';
import { importRunsMutation, setRunCause } from '../src/graph/runs.ts';
import { readIdentity, writeIdentity } from '../src/runs/files.ts';
import { importRuns, rebuildObservations } from '../src/runs/import.ts';
import { asOf } from '../src/runs/read.ts';
import { RUN_RECORD_FILE } from '../src/runs/record.ts';
import { openGraph, type Graph } from './graph/helper.ts';
import { cleanup, tmp } from './helpers.ts';
import { appOf as appFor, freshGraph, inboxWith, observations, putRun, runCount, runRecord } from './runs-fixtures.ts';

const OWNER = { by: 'owner' };
const AGENT = { by: 'agent-x' };

let g: Graph;
beforeAll(() => {
  g = openGraph();
});
afterAll(async () => {
  await g.close();
  cleanup();
});
beforeEach(() => freshGraph(g));

const appOf = (inbox: string, over: Record<string, unknown> = {}): Graph['app'] => appFor(g, inbox, over);
const archiveDir = (app: Graph['app'], machine: string, id: string): string => join(app.runsDir!, machine, id);
const ITEMS: [string, string][] = [['main', 'run-001'], ['main', 'run-002'], ['lane', 'run-003']];
const importedFolders = (): Promise<unknown[]> => g.cypher(`MATCH (f:RunFile {state: 'imported'}) RETURN f.id AS id ORDER BY id`);

describe('a rebuild from the archive', () => {
  it('gives the same runs as the first import, with the causes still attached to their runs', async () => {
    const app = appOf(inboxWith(ITEMS));
    await importRuns(app);
    await setRunCause(app, { machine: 'main', runId: 'run-001', class: 'test', note: 'a stale expectation', caller: AGENT });
    const before = await observations(g);
    const judgements = await g.cypher(`MATCH (j:Judgement {kind: 'run-cause'}) RETURN properties(j) AS p ORDER BY j.id`);
    expect(before.length).toBeGreaterThan(20);
    expect(await rebuildObservations(app, OWNER)).toMatchObject({ imported: 3, refused: [] });
    expect(await observations(g)).toEqual(before);
    expect(await g.cypher(`MATCH (j:Judgement {kind: 'run-cause'}) RETURN properties(j) AS p ORDER BY j.id`)).toEqual(judgements);
    const run = await g.gql(`{ run(machine: "main", runId: "run-001") { run { cause { class } } } }`);
    expect(run.errors).toBeUndefined();
    expect(run.data).toEqual({ run: { run: { cause: { class: 'test' } } } });
  });

  it('a read after a rebuild finds nothing new: the archive and the inbox agree', async () => {
    const app = appOf(inboxWith(ITEMS));
    await importRuns(app);
    await rebuildObservations(app, OWNER);
    expect(await importRuns(app)).toMatchObject({ imported: 0, replaced: 0, unchanged: 3, refused: [] });
  });

  it('only the owner can rebuild, by the call and by the mutation; a plain import stays open; the rebuild leaves a Change row', async () => {
    const app = appOf(inboxWith(ITEMS));
    await importRuns(app);
    await expect(rebuildObservations(app, AGENT)).rejects.toThrow(/only the owner/);
    await expect(importRunsMutation(app, { rebuild: true, caller: AGENT })).rejects.toThrow(/only the owner/);
    expect(await importRunsMutation(app, { caller: AGENT })).toMatchObject({ ok: true });
    await rebuildObservations(app, OWNER);
    expect(await g.cypher(`MATCH (c:Change {action: 'runs.rebuild'}) RETURN c.by AS by`)).toEqual([{ by: 'owner' }]);
  });

  it('with no archive folder in the settings it says so', async () => {
    const app = appOf(inboxWith(ITEMS));
    await expect(rebuildObservations({ ...app, runsDir: null }, OWNER)).rejects.toThrow('no run archive');
  });
});

describe('a rebuild is refused, and changes nothing, when the archive is not whole', () => {
  async function imported(): Promise<{ app: Graph['app']; before: string[] }> {
    const app = appOf(inboxWith(ITEMS));
    await importRuns(app);
    return { app, before: await observations(g) };
  }
  const refusedAndUnchanged = async (app: Graph['app'], before: string[], folder: string): Promise<void> => {
    await expect(rebuildObservations(app, OWNER)).rejects.toThrow(new RegExp(`the rebuild was refused and nothing was changed: ${folder}`));
    expect(await observations(g)).toEqual(before);
    expect(await importedFolders()).toHaveLength(3);
    expect(await g.cypher(`MATCH (c:Change {action: 'runs.rebuild'}) RETURN count(c) AS n`)).toEqual([{ n: 0 }]);
  };

  it('an archived folder whose record file is gone', async () => {
    const { app, before } = await imported();
    rmSync(join(archiveDir(app, 'main', 'run-002'), 'dragsilk-run.json.gz'));
    await refusedAndUnchanged(app, before, 'main/run-002');
  });

  it('an archived folder whose identity file does not list a record and holds none', async () => {
    const { app, before } = await imported();
    const dir = archiveDir(app, 'main', 'run-002');
    rmSync(join(dir, 'dragsilk-run.json.gz'));
    const id = readIdentity(dir, 1 << 20)!;
    delete id.files;
    writeIdentity(dir, id);
    await expect(rebuildObservations(app, OWNER)).rejects.toThrow(`main/run-002: the archived folder holds no ${RUN_RECORD_FILE}`);
    expect(await observations(g)).toEqual(before);
  });

  it('an archived record that is not gzip', async () => {
    const { app, before } = await imported();
    writeFileSync(join(archiveDir(app, 'lane', 'run-003'), 'dragsilk-run.json.gz'), 'not gzip');
    await refusedAndUnchanged(app, before, 'lane/run-003');
  });

  it('an archived record that is whole but is not a record any more (its identity hash and size still match)', async () => {
    const { app, before } = await imported();
    const dir = archiveDir(app, 'main', 'run-001');
    const record = JSON.parse(gunzipSync(readFileSync(join(dir, 'dragsilk-run.json.gz'))).toString()) as Record<string, unknown>;
    record['format'] = 2;
    const gz = gzipSync(Buffer.from(JSON.stringify(record)));
    writeFileSync(join(dir, 'dragsilk-run.json.gz'), gz);
    const id = readIdentity(dir, 1 << 20)!;
    id.files = { [RUN_RECORD_FILE]: { bytes: gz.length, sha256: createHash('sha256').update(gz).digest('hex') } };
    writeIdentity(dir, id);
    await expect(rebuildObservations(app, OWNER)).rejects.toThrow('main/run-001: dragsilk-run.json has format 2');
    expect(await observations(g)).toEqual(before);
  });

  it('a folder the graph imported and the archive lacks is named; --accept-loss gives it up (owner only) and records it; a folder that is not missing cannot be named', async () => {
    const { app } = await imported();
    rmSync(archiveDir(app, 'main', 'run-002'), { recursive: true });
    await expect(rebuildObservations(app, OWNER)).rejects.toThrow(/the archive lacks main\/run-002.*--accept-loss "main\/run-002"/);
    await expect(rebuildObservations(app, OWNER, undefined, { acceptLoss: ['main/run-001'] })).rejects.toThrow(/main\/run-001: that folder is not missing/);
    await expect(rebuildObservations(app, AGENT, undefined, { acceptLoss: ['main/run-002'] })).rejects.toThrow(/only the owner/);
    expect(await runCount(g)).toBe(3);
    const s = await rebuildObservations(app, OWNER, 'the owner said so', { acceptLoss: ['main/run-002'] });
    expect(s.message).toContain('gave up the lost folders main/run-002');
    expect(await runCount(g)).toBe(2);
    const loss = (await buildDoctor(app)).lists.find((l) => l.key === 'runs-rebuild-loss')!;
    expect(loss.information).toBe(true);
    expect(loss.lines[0]!.text).toContain('main/run-002');
    // the next rebuild is not blocked
    expect(await rebuildObservations(app, OWNER)).toMatchObject({ imported: 2 });
  });

  it('an empty archive when the graph holds runs', async () => {
    const { app, before } = await imported();
    rmSync(app.runsDir!, { recursive: true });
    await expect(rebuildObservations(app, OWNER)).rejects.toThrow(/the archive lacks/);
    expect(await observations(g)).toEqual(before);
  });

  it('a machine folder the settings do not name', async () => {
    const { app, before } = await imported();
    const narrower = { ...app, config: { ...app.config, machines: [{ name: 'main', os: 'macos' as const }] } };
    await expect(rebuildObservations(narrower, OWNER)).rejects.toThrow('lane/run-003: the machine is not in the settings');
    expect(await observations(g)).toEqual(before);
  });
});

describe('a rebuild that stops part way', () => {
  it('leaves a marked, incomplete graph the doctor and every read say so about; running it again finishes it', async () => {
    const inbox = inboxWith([]);
    for (let i = 0; i < 12; i++) putRun(inbox, 'main', `run-${String(i).padStart(3, '0')}`);
    const app = appOf(inbox);
    await importRuns(app);
    const before = await observations(g);
    let othersWrite = false;
    await expect(rebuildObservations(app, OWNER, undefined, {
      afterFolder: async (n) => {
        // a write of anybody else goes through while the rebuild runs: it holds no lock between folders
        if (n === 3) {
          await setRunCause(app, { machine: 'main', runId: 'run-001', class: 'test', caller: AGENT });
          othersWrite = true;
        }
        if (n === 5) throw new Error('the disk went away');
      },
    })).rejects.toThrow('the disk went away');
    expect(othersWrite).toBe(true);
    expect(await runCount(g)).toBe(5);
    expect((await buildDoctor(app)).lists.find((l) => l.key === 'runs-rebuild-unfinished')!.lines[0]!.text).toContain('did not finish');
    expect((await read(app, (tx) => asOf(app, tx))).notRecorded[0]).toContain('THE RUNS BELOW ARE INCOMPLETE');
    await rebuildObservations(app, OWNER);
    expect(await runCount(g)).toBe(12);
    expect(await observations(g)).toEqual(before);
    expect((await buildDoctor(app)).lists.find((l) => l.key === 'runs-rebuild-unfinished')!.count).toBe(0);
    expect(await g.cypher(`MATCH (c:Change {action: 'runs.rebuild'}) RETURN count(c) AS n`)).toEqual([{ n: 1 }]);
    expect(await g.cypher(`MATCH (j:Judgement {kind: 'run-cause', runId: 'run-001'}) RETURN j.class AS c`)).toEqual([{ c: 'test' }]);
  });
});

describe('what the rebuild reads is what the first import wrote', () => {
  it('a record changed in the inbox is rebuilt as the archive holds it, until the next read replaces it', async () => {
    const inbox = inboxWith([['main', 'run-001']]);
    const app = appOf(inbox);
    await importRuns(app);
    putRun(inbox, 'main', 'run-001', runRecord('run-001', { duration_ms: 77 }));
    await rebuildObservations(app, OWNER);
    expect(await g.cypher(`MATCH (r:Run) RETURN r.durationMs AS d`)).toEqual([{ d: 9000 }]);
    expect(await importRuns(app)).toMatchObject({ replaced: 1 });
    expect(await g.cypher(`MATCH (r:Run) RETURN r.durationMs AS d`)).toEqual([{ d: 77 }]);
    expect(readdirSync(archiveDir(app, 'main', 'run-001')).sort()).toEqual(['_identity.json.gz', '_raw.zst', 'dragsilk-run.json.gz']);
  });
});
