// The raw report archive (run format 1): the record and the attachments it names are kept WHOLE in one zstd file per run (`_raw.zst`), listed in the
// graph and the identity file, within the setting runs_raw_max_mb. `dragsilk tests archive-raw --missing` adds it to runs archived without one, and only
// to runs whose record in the inbox is the one that was imported. Synthetic records only (test/runs-fixtures.ts).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, zstdCompressSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { buildDoctor } from '../src/graph/doctor.ts';
import { archiveFolder, archiveProblem, rawScan, readIdentity, writeIdentity } from '../src/runs/files.ts';
import { addMissingRaw, importRuns, rebuildObservations } from '../src/runs/import.ts';
import { buildRaw, extractRaw, openRaw, packRaw, rawProblem, RAW_FILE } from '../src/runs/raw.ts';
import { RUN_RECORD_FILE } from '../src/runs/record.ts';
import { openGraph, type Graph } from './graph/helper.ts';
import { cleanup, startTestServer, tmp, track, type TestServer } from './helpers.ts';
import { appOf as appFor, freshGraph, inboxWith, observations, putRun, runRecord } from './runs-fixtures.ts';

const OWNER = { by: 'owner' };
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
/** A made-up secret in an attachment: proof that the raw file is whole and the archive of the record is not. */
const TOKEN = 'Bearer synthetic-token-0123456789abcdefghijklmnop';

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

/** An inbox with two runs; the attachment of `main/run-001` holds the made-up token. */
function twoRuns(): string {
  const inbox = inboxWith([['lane', 'run-002']]);
  putRun(inbox, 'main', 'run-001', runRecord('run-001'), { 'out.log': `request failed: Authorization: ${TOKEN}\n` });
  return inbox;
}
/** An archive as it was before raw files were kept: no raw file, no `raw` in the identity, none on the run. */
async function makeOld(app: Graph['app']): Promise<void> {
  await importRuns(app);
  for (const m of readdirSync(app.runsDir!)) for (const f of readdirSync(join(app.runsDir!, m))) {
    const dir = join(app.runsDir!, m, f);
    rmSync(join(dir, RAW_FILE));
    const id = readIdentity(dir, 1 << 20)!;
    delete id.raw;
    writeIdentity(dir, id);
  }
  await g.cypher(`MATCH (r:Run) REMOVE r.rawState, r.rawBytes, r.rawWholeBytes, r.rawSha256, r.rawFileNames, r.rawFileSizes, r.rawAt`);
}

describe('the raw container', () => {
  const files = new Map<string, Buffer>([[RUN_RECORD_FILE, Buffer.from('{"a":1}')], ['out.log', Buffer.from('x'.repeat(5000))]]);
  it('keeps every file whole, in one compressed file; the same files give the same bytes whatever the time', () => {
    const built = buildRaw(files, 1 << 30, 128, '2026-12-30T10:00:00.000Z');
    expect(built.record).toMatchObject({ state: 'kept', wholeBytes: 5007, bytes: built.zst!.length, sha256: sha(built.zst!) });
    expect(buildRaw(files, 1 << 30, 128, '2026-12-30T11:00:00.000Z').zst!.equals(built.zst!)).toBe(true);
    const back = openRaw(built.zst!, 5007);
    expect(back.map((e) => e.name)).toEqual([RUN_RECORD_FILE, 'out.log']);
    for (const e of back) expect(e.data.equals(files.get(e.name)!)).toBe(true);
  });
  it('a name that is not a plain file name cannot be packed; over the limit nothing is compressed', () => {
    expect(() => packRaw(new Map([['../x', Buffer.from('a')]]))).toThrow('cannot be kept');
    expect(() => packRaw(new Map([['a/b', Buffer.from('a')]]))).toThrow('cannot be kept');
    expect(buildRaw(new Map([['out.log', Buffer.alloc(2000)]]), 1000, 1, 'now')).toMatchObject({ zst: null, record: { state: 'over-limit', wholeBytes: 2000, limitMb: 1 } });
  });
});

describe('the import keeps the raw files whole', () => {
  it('the raw file holds the record and its attachment as written; the archive of the record holds the record only', async () => {
    const inbox = twoRuns();
    const app = appOf(inbox);
    await importRuns(app);
    const dir = archiveDir(app, 'main', 'run-001');
    const raw = readFileSync(join(dir, RAW_FILE));
    const id = readIdentity(dir, 1 << 20)!;
    expect(id.raw).toMatchObject({ state: 'kept', file: '_raw.zst', bytes: raw.length, sha256: sha(raw) });
    const entries = openRaw(raw, (id.raw as { wholeBytes: number }).wholeBytes);
    expect(entries.map((e) => e.name)).toEqual([RUN_RECORD_FILE, 'out.log']);
    for (const e of entries) expect(e.data.equals(readFileSync(join(inbox, 'main', 'run-001', e.name))), e.name).toBe(true);
    expect(entries.find((e) => e.name === 'out.log')!.data.toString()).toContain(TOKEN);
    expect(readdirSync(dir)).not.toContain('out.log.gz');
    expect(gunzipSync(readFileSync(join(dir, 'dragsilk-run.json.gz'))).toString()).not.toContain('synthetic-token');
    expect(rawProblem(app.runsDir!, 'main', 'run-001', true)).toBeNull();
    expect(archiveProblem(app.runsDir!, 'main', 'run-001', true)).toBeNull();
  });
  it('only the files the record names go in: not a file it does not name, not a nested one, not one that is gone', async () => {
    const inbox = tmp('runs-inbox-');
    const dir = putRun(inbox, 'main', 'run-001', runRecord('run-001', { attachments: [{ name: 'out.log', kind: 'log' }, { name: 'gone.log', kind: 'log' }] }), { 'out.log': 'a', 'unnamed.log': 'b' });
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, 'sub', 'x.log'), 'c');
    const app = appOf(inbox);
    expect(await importRuns(app)).toMatchObject({ imported: 1, refused: [] });
    expect(await g.cypher(`MATCH (r:Run) RETURN r.rawFileNames AS n`)).toEqual([{ n: [RUN_RECORD_FILE, 'out.log'] }]);
  });
  it('a record that names a path above its folder or a nested file is refused whole: nothing is archived', async () => {
    const inbox = tmp('runs-inbox-');
    putRun(inbox, 'main', 'run-001', runRecord('run-001', { attachments: [{ name: '../up.log', kind: 'log' }] }));
    putRun(inbox, 'main', 'run-002', runRecord('run-002', { attachments: [{ name: 'sub/x.log', kind: 'log' }] }));
    const app = appOf(inbox);
    const s = await importRuns(app);
    expect(s.imported).toBe(0);
    expect(s.refused.map((r) => r.reason)).toEqual([expect.stringContaining('attachments.0.name: is not a plain file name'), expect.stringContaining('attachments.0.name: is not a plain file name')]);
    expect(existsSync(app.runsDir!) ? readdirSync(app.runsDir!) : []).toEqual([]);
  });
  it('the run in the graph says the raw file exists: its sizes, hash and the names and sizes of the files, never their content', async () => {
    const app = appOf(twoRuns());
    await importRuns(app);
    const rec = readIdentity(archiveDir(app, 'main', 'run-001'), 1 << 20)!.raw as { bytes: number; wholeBytes: number; sha256: string; entries: { name: string; bytes: number }[] };
    expect(await g.cypher(`MATCH (r:Run {id: 'main/run-001'}) RETURN r.rawState AS s, r.rawBytes AS b, r.rawWholeBytes AS w, r.rawSha256 AS h, r.rawFileNames AS n, r.rawFileSizes AS z`)).toEqual([
      { s: 'kept', b: rec.bytes, w: rec.wholeBytes, h: rec.sha256, n: rec.entries.map((e) => e.name), z: rec.entries.map((e) => e.bytes) },
    ]);
    const q = await g.gql(`{ run(machine: "main", runId: "run-001") { run { rawState rawSha256 rawFiles { name bytes } } } }`);
    expect(q.errors).toBeUndefined();
    expect(q.data).toMatchObject({ run: { run: { rawState: 'kept', rawSha256: rec.sha256, rawFiles: rec.entries } } });
    expect(JSON.stringify(q.data)).not.toContain('synthetic-token');
  });
  it('a changed run gets the raw file of its new files, never the old one', async () => {
    const inbox = twoRuns();
    const app = appOf(inbox);
    await importRuns(app);
    const dir = archiveDir(app, 'lane', 'run-002');
    const first = sha(readFileSync(join(dir, RAW_FILE)));
    putRun(inbox, 'lane', 'run-002', runRecord('run-002', { workers: 3 }));
    expect(await importRuns(app)).toMatchObject({ replaced: 1 });
    expect(sha(readFileSync(join(dir, RAW_FILE)))).not.toBe(first);
    const whole = (readIdentity(dir, 1 << 20)!.raw as { wholeBytes: number }).wholeBytes;
    expect(JSON.parse(openRaw(readFileSync(join(dir, RAW_FILE)), whole).find((e) => e.name === RUN_RECORD_FILE)!.data.toString())).toMatchObject({ workers: 3 });
  });
});

describe('a rebuild never needs the raw file', () => {
  it('gives the same graph, also when a raw file is gone or damaged; a damaged record file still refuses it', async () => {
    const app = appOf(twoRuns());
    await importRuns(app);
    const before = await observations(g);
    expect(before.filter((l) => l.includes('"rawState":"kept"'))).toHaveLength(2);
    rmSync(join(archiveDir(app, 'lane', 'run-002'), RAW_FILE));
    writeFileSync(join(archiveDir(app, 'main', 'run-001'), RAW_FILE), 'damaged');
    expect(await rebuildObservations(app, OWNER)).toMatchObject({ imported: 2, refused: [] });
    expect(await observations(g)).toEqual(before);
    writeFileSync(join(archiveDir(app, 'main', 'run-001'), 'dragsilk-run.json.gz'), 'damaged');
    await expect(rebuildObservations(app, OWNER)).rejects.toThrow('was refused and nothing was changed');
  });
  it('a missing or damaged raw file is information in the doctor and never an error; the sync writes it again while the inbox folder is there', async () => {
    const inbox = twoRuns();
    const app = appOf(inbox);
    await importRuns(app);
    const was = readFileSync(join(archiveDir(app, 'lane', 'run-002'), RAW_FILE));
    rmSync(join(archiveDir(app, 'lane', 'run-002'), RAW_FILE));
    writeFileSync(join(archiveDir(app, 'main', 'run-001'), RAW_FILE), 'damaged');
    expect(rawScan(app.runsDir!).missing).toEqual([{ machine: 'lane', folder: 'run-002' }]);
    expect(rawScan(app.runsDir!).damaged.map((d) => d.reason)).toEqual(['the raw file is damaged (size)']);
    const gone = { ...app, config: { ...app.config, runs_inbox: join(tmp(), 'nowhere') } };
    const d = await buildDoctor(gone);
    expect(d.lists.find((l) => l.key === 'run-raw-missing')).toMatchObject({ information: true, count: 1 });
    expect(d.lists.find((l) => l.key === 'run-raw-damaged')).toMatchObject({ information: true, count: 1 });
    expect(d.lists.find((l) => l.key === 'run-archive-damaged')?.count ?? 0).toBe(0);
    // with the folder in the inbox the next read writes both again (the bytes of the missing one are the same as before)
    await importRuns(app);
    expect(readFileSync(join(archiveDir(app, 'lane', 'run-002'), RAW_FILE)).equals(was)).toBe(true);
    expect(rawProblem(app.runsDir!, 'main', 'run-001', true)).toBeNull();
  });
});

describe('the size cap is the setting runs_raw_max_mb', () => {
  /** A run whose attachment is 1.3 MB of text that does not compress away: over a cap of 1 MB. */
  function bigInbox(): string {
    const inbox = tmp('runs-inbox-');
    let seed = 1;
    const noise = Buffer.alloc(1_300_000);
    for (let i = 0; i < noise.length; i++) noise[i] = (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16;
    putRun(inbox, 'lane', 'big-1', runRecord('big-1'), { 'out.log': noise });
    return inbox;
  }
  it('above the cap the run is archived with the record only; the graph and the doctor say so naming the setting; a rebuild is fine', async () => {
    const app = appOf(bigInbox(), { runs_raw_max_mb: 1 });
    expect(await importRuns(app)).toMatchObject({ imported: 1, refused: [] });
    const dir = archiveDir(app, 'lane', 'big-1');
    expect(existsSync(join(dir, RAW_FILE))).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(['_identity.json.gz', 'dragsilk-run.json.gz']);
    expect(readIdentity(dir, 1 << 20)!.raw).toMatchObject({ state: 'over-limit', limitMb: 1 });
    expect(await g.cypher(`MATCH (r:Run) RETURN r.rawState AS s, r.rawLimitMb AS l`)).toEqual([{ s: 'over-limit', l: 1 }]);
    const list = (await buildDoctor(app)).lists.find((l) => l.key === 'run-raw-over-limit')!;
    expect(list).toMatchObject({ information: true, count: 1 });
    expect(list.lines[0]!.text).toContain('lane/big-1');
    expect(list.lines[0]!.text).toContain('runs_raw_max_mb');
    expect(await rebuildObservations(app, OWNER)).toMatchObject({ imported: 1, refused: [] });
  });
  it('under the cap the same run is kept; raising the cap and running archive-raw --missing adds the raw file to the run that was over it', async () => {
    const inbox = bigInbox();
    const app = appOf(inbox, { runs_raw_max_mb: 1 });
    await importRuns(app);
    const raised = { ...app, config: { ...app.config, runs_raw_max_mb: 5 } };
    expect(await addMissingRaw(raised)).toMatchObject({ added: 1, overLimit: 0 });
    expect(existsSync(join(archiveDir(app, 'lane', 'big-1'), RAW_FILE))).toBe(true);
    expect(await g.cypher(`MATCH (r:Run) RETURN r.rawState AS s`)).toEqual([{ s: 'kept' }]);
    expect(rawProblem(app.runsDir!, 'lane', 'big-1', true)).toBeNull();
  });
  it('the default cap is 128 MB: a run of 1.3 MB is kept with no setting', async () => {
    const app = appOf(bigInbox());
    await importRuns(app);
    expect(await g.cypher(`MATCH (r:Run) RETURN r.rawState AS s`)).toEqual([{ s: 'kept' }]);
  });
  it('the setting is checked when the settings are read: 0 and more than 2000 are refused, 64 is read', () => {
    const file = (extra: Record<string, unknown>): string => {
      const p = join(tmp('cfg-'), 'dragsilk.config.json');
      writeFileSync(p, JSON.stringify({ next_w: 1, port: 4601, ...extra }));
      return p;
    };
    expect(() => loadConfig(file({ runs_raw_max_mb: 0 }))).toThrow('runs_raw_max_mb');
    expect(() => loadConfig(file({ runs_raw_max_mb: 2001 }))).toThrow('runs_raw_max_mb');
    expect(loadConfig(file({ runs_raw_max_mb: 64 })).runs_raw_max_mb).toBe(64);
  });
});

describe('archive-raw --missing', () => {
  it('an old archive stays valid and is not repaired into a raw one by a read; the doctor counts the runs with none', async () => {
    const app = appOf(twoRuns());
    await makeOld(app);
    const before = await observations(g);
    expect(await importRuns(app, { force: true })).toMatchObject({ unchanged: 2 });
    expect(readdirSync(archiveDir(app, 'lane', 'run-002'))).not.toContain(RAW_FILE);
    expect(await observations(g)).toEqual(before);
    expect(await rebuildObservations(app, OWNER)).toMatchObject({ imported: 2 });
    expect(await observations(g)).toEqual(before);
    const none = (await buildDoctor(app)).lists.find((l) => l.key === 'run-raw-none')!;
    expect(none).toMatchObject({ information: true, count: 1 });
    expect(none.lines[0]!.text).toContain('2 runs have no raw report');
  });
  it('adds the raw file for runs still in the inbox with the same record, leaves the others alone, and only adds', async () => {
    const inbox = inboxWith([['lane', 'run-002'], ['lane', 'run-003'], ['lane', 'run-004']]);
    const app = appOf(inbox);
    await makeOld(app);
    const reducedBefore = readFileSync(join(archiveDir(app, 'lane', 'run-002'), 'dragsilk-run.json.gz'));
    rmSync(join(inbox, 'lane', 'run-003'), { recursive: true });
    putRun(inbox, 'lane', 'run-004', runRecord('run-004', { workers: 2 }));
    const s = await addMissingRaw(app);
    expect(s).toMatchObject({ added: 1, noInboxFolder: 1, inboxChanged: 1, alreadyHave: 0 });
    expect(s.message).toContain('1 added');
    expect(readdirSync(archiveDir(app, 'lane', 'run-002'))).toContain(RAW_FILE);
    expect(readdirSync(archiveDir(app, 'lane', 'run-003'))).not.toContain(RAW_FILE);
    expect(readdirSync(archiveDir(app, 'lane', 'run-004'))).not.toContain(RAW_FILE);
    // the archived record is as it was; the identity gained the raw field; the run in the graph says kept for that run only
    expect(readFileSync(join(archiveDir(app, 'lane', 'run-002'), 'dragsilk-run.json.gz')).equals(reducedBefore)).toBe(true);
    expect(archiveProblem(app.runsDir!, 'lane', 'run-002', true)).toBeNull();
    expect(rawProblem(app.runsDir!, 'lane', 'run-002', true)).toBeNull();
    expect(await g.cypher(`MATCH (r:Run {rawState: 'kept'}) RETURN r.id AS id`)).toEqual([{ id: 'lane/run-002' }]);
    // a second pass adds nothing and rewrites nothing
    const raw1 = readFileSync(join(archiveDir(app, 'lane', 'run-002'), RAW_FILE));
    expect(await addMissingRaw(app)).toMatchObject({ added: 0, alreadyHave: 1 });
    expect(readFileSync(join(archiveDir(app, 'lane', 'run-002'), RAW_FILE)).equals(raw1)).toBe(true);
    await rebuildObservations(app, OWNER);
    expect(await g.cypher(`MATCH (r:Run {rawState: 'kept'}) RETURN r.id AS id`)).toEqual([{ id: 'lane/run-002' }]);
  });
  it('a record changed in the inbox since it was imported is not packed and is named; the unchanged one is', async () => {
    const inbox = inboxWith([['lane', 'run-002'], ['main', 'run-001']]);
    const app = appOf(inbox);
    await makeOld(app);
    putRun(inbox, 'lane', 'run-002', runRecord('run-002', { workers: 9 }));
    const s = await addMissingRaw(app);
    expect(s).toMatchObject({ added: 1, inboxChanged: 1, changed: ['lane/run-002'] });
    expect(s.message).toContain('changed in the inbox since they were imported (left alone: lane/run-002)');
    expect(readdirSync(archiveDir(app, 'lane', 'run-002'))).not.toContain(RAW_FILE);
    expect(readdirSync(archiveDir(app, 'main', 'run-001'))).toContain(RAW_FILE);
  });
});

describe('opening the raw file', () => {
  /** An archive folder holding the raw file of one record and one attachment. */
  function archived(): { runsDir: string; h: string } {
    const runsDir = tmp('raw-open-');
    const files = new Map<string, Buffer>([[RUN_RECORD_FILE, Buffer.from('{"format":1}')], ['out.log', Buffer.from(`log ${TOKEN}\n`)], ['perf.json', Buffer.from('{}')]]);
    const built = buildRaw(files, 1 << 30, 128, 'now');
    archiveFolder(runsDir, 'lane', 'f1', new Map([[RUN_RECORD_FILE, Buffer.from('{}')]]), { sha256: 'x', kind: 'run-record' }, built);
    return { runsDir, h: built.record.state === 'kept' ? built.record.sha256 : '' };
  }
  it('unpacks every file, or one, with mode 0600, and says names and sizes only', () => {
    const { runsDir, h } = archived();
    const out = join(tmp('out-'), 'new');
    const r = extractRaw({ runsDir, machine: 'lane', folder: 'f1', out, expectSha: h });
    expect(r.written.map((w) => w.name)).toEqual([RUN_RECORD_FILE, 'out.log', 'perf.json']);
    expect(readFileSync(join(out, 'out.log'), 'utf8')).toContain(TOKEN);
    expect(statSync(join(out, 'out.log')).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(r)).not.toContain('synthetic-token');
    const one = tmp('one-');
    expect(extractRaw({ runsDir, machine: 'lane', folder: 'f1', out: one, only: 'perf.json' }).written).toEqual([{ name: 'perf.json', bytes: 2 }]);
    expect(readdirSync(one)).toEqual(['perf.json']);
    expect(() => extractRaw({ runsDir, machine: 'lane', folder: 'f1', out: tmp('o-'), only: 'nope.json' })).toThrow('holds no file named "nope.json"');
  });
  it('never overwrites, and refuses before it writes anything', () => {
    const { runsDir } = archived();
    const out = tmp('out-');
    writeFileSync(join(out, 'perf.json'), 'mine');
    expect(() => extractRaw({ runsDir, machine: 'lane', folder: 'f1', out })).toThrow('already exists');
    expect(readdirSync(out)).toEqual(['perf.json']);
    expect(readFileSync(join(out, 'perf.json'), 'utf8')).toBe('mine');
  });
  it('checks the hash first: a hash the graph does not know, and a changed raw file; nothing is unpacked', () => {
    const { runsDir, h } = archived();
    expect(() => extractRaw({ runsDir, machine: 'lane', folder: 'f1', out: tmp('o-'), expectSha: 'f'.repeat(64) })).toThrow('does not match the SHA-256 the graph holds');
    const p = join(runsDir, 'lane', 'f1', RAW_FILE);
    const b = readFileSync(p);
    b[b.length - 3] = b[b.length - 3]! ^ 0xff;
    writeFileSync(p, b);
    const out = tmp('o2-');
    expect(() => extractRaw({ runsDir, machine: 'lane', folder: 'f1', out, expectSha: h })).toThrow('does not match the SHA-256 in its identity file');
    expect(readdirSync(out)).toEqual([]);
  });
  it('refuses a name that would leave the output folder, whatever wrote the file', () => {
    for (const bad of ['../escape.json', '/tmp/escape.json', 'a/b.json', 'a\\b.json', '..', '.hidden', 'x\u0000y']) {
      const body = Buffer.from('payload');
      const header = Buffer.from(JSON.stringify({ files: [{ name: bad, bytes: body.length, sha256: sha(body) }] }));
      const len = Buffer.alloc(4);
      len.writeUInt32BE(header.length);
      const zst = zstdCompressSync(Buffer.concat([Buffer.from('STGRAW1\n'), len, header, body]));
      expect(() => openRaw(zst, 1000), JSON.stringify(bad)).toThrow('not a plain file name');
    }
  });
  it('a bundle larger than its identity says is not unpacked, and a run with no raw report or one over the cap says so', () => {
    const zst = buildRaw(new Map([['out.log', Buffer.alloc(5_000_000)]]), 1 << 30, 128, 'now').zst!;
    expect(() => openRaw(zst, 1000)).toThrow('larger than its identity says');
    const dir = tmp('raw-none-');
    archiveFolder(dir, 'lane', 'old', new Map([[RUN_RECORD_FILE, Buffer.from('{}')]]), { sha256: 'x', kind: 'run-record' });
    expect(() => extractRaw({ runsDir: dir, machine: 'lane', folder: 'old', out: tmp('o-') })).toThrow('no raw report');
    archiveFolder(dir, 'lane', 'big', new Map([[RUN_RECORD_FILE, Buffer.from('{}')]]), { sha256: 'x', kind: 'run-record' }, buildRaw(new Map([['out.log', Buffer.alloc(3 * 1024 * 1024)]]), 1024 * 1024, 1, 'now'));
    expect(() => extractRaw({ runsDir: dir, machine: 'lane', folder: 'big', out: tmp('o-') })).toThrow('over the limit of 1 MB (setting runs_raw_max_mb)');
  });
});

describe('the commands, through a real server', () => {
  let srv: TestServer;
  let inbox: string;
  beforeAll(async () => {
    inbox = twoRuns();
    srv = await startTestServer({ config: { runs_inbox: inbox, backup_dir: join(tmp(), 'backup') } });
  });
  afterAll(async () => {
    await srv.close();
  });
  beforeEach(async () => {
    rmSync(join(srv.data, 'runs'), { recursive: true, force: true });
    await freshGraph(g);
  });

  it('tests archive-raw needs --missing; with it, a run archived without a raw file gets one and the others are counted', async () => {
    expect((await track(srv, 'tests', 'import')).code).toBe(0);
    expect((await track(srv, 'tests', 'archive-raw')).code).toBe(64);
    const dir = join(srv.data, 'runs', 'main', 'run-001');
    rmSync(join(dir, RAW_FILE));
    const id = readIdentity(dir, 1 << 20)!;
    delete id.raw;
    writeIdentity(dir, id);
    const r = await track(srv, 'tests', 'archive-raw', '--missing');
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('1 added');
    expect(r.out).toContain('1 already had one');
    expect(existsSync(join(dir, RAW_FILE))).toBe(true);
  });
  it('run raw unpacks into the folder asked for, prints names and sizes and never content, and never overwrites', async () => {
    await track(srv, 'tests', 'import');
    const out = join(tmp('cli-out-'), 'raw');
    const r = await track(srv, 'run', 'raw', 'main/run-001', '--out', out);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('unpacked into');
    expect(r.out).toContain('out.log');
    expect(r.out).not.toContain('synthetic-token');
    expect(readFileSync(join(out, 'out.log')).equals(readFileSync(join(inbox, 'main', 'run-001', 'out.log')))).toBe(true);
    const again = await track(srv, 'run', 'raw', 'main/run-001', '--out', out);
    expect(again.code).not.toBe(0);
    expect(again.err).toContain('already exists');
  });
  it('a damaged raw file is refused plainly; the next import writes it again', async () => {
    await track(srv, 'tests', 'import');
    writeFileSync(join(srv.data, 'runs', 'lane', 'run-002', RAW_FILE), 'damaged');
    const bad = await track(srv, 'run', 'raw', 'lane/run-002', '--out', join(tmp(), 'x'));
    expect(bad.code).not.toBe(0);
    expect(bad.err).toContain('does not match the SHA-256');
    await track(srv, 'tests', 'import');
    expect((await track(srv, 'run', 'raw', 'lane/run-002', '--out', join(tmp(), 'y'))).code).toBe(0);
  });
  it('no GraphQL field serves the content of a raw file', async () => {
    await track(srv, 'tests', 'import');
    const res = await fetch(`${srv.url}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Dragsilk': '1' }, body: JSON.stringify({ query: '{ run(machine: "main", runId: "run-001") { run { rawContent } } }' }) });
    expect(await res.text()).toContain('Cannot query field');
  });
});
