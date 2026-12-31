// The bug file sync: the files stay in Acme App's docs/bugs (read only), the graph holds a copy and the owner's judgement.
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { scanBugFiles } from '../src/lib/bugs.ts';
import { syncNow } from '../src/sync/run.ts';
import { openGraph, reset, TEST_CONFIG, type Graph } from './graph/helper.ts';
import { must, releases } from './graph/kit.ts';
import { bugText, cleanup, putBug, startTestServer, tmp, type TestServer } from './helpers.ts';

let g: Graph;
let repo: string;
let S: TestServer;
const REFS = [
  { name: 'integrate/0.7.1', path: '.claude/worktrees/integrate-071', release: '0.7.1' },
  { name: 'integrate/0.8.0', path: '.claude/worktrees/integrate-080', release: '0.8.0' },
  { name: 'main', path: '.', release: '' },
];
const A = 'BUG-20261201-in-two-refs';
const B = 'BUG-20261202-only-in-080';
const C = 'BUG-20261203-branch-only';
const BAD = 'BUG-20261204-malformed';

beforeAll(() => {
  g = openGraph();
});
afterAll(async () => {
  await g.close();
  cleanup();
});
afterEach(async () => {
  await S?.close();
});
beforeEach(async () => {
  await reset(g.driver, 140);
  await releases(g);
  repo = join(tmp(), 'repo');
  putBug(repo, '.claude/worktrees/integrate-071', A, bugText(A, { severity: 'unknown', title: 'A in 0.7.1' }));
  putBug(repo, '.', A, bugText(A, { severity: 'major', title: 'A in main' }));
  putBug(repo, '.claude/worktrees/integrate-080', B, bugText(B, { severity: 'minor' }));
  putBug(repo, '.claude/worktrees/feat-x', C, bugText(C, { severity: 'blocker' }));
  putBug(repo, '.claude/worktrees/feat-x', BAD, bugText(BAD, { severity: 'huge' }));
  writeFileSync(join(repo, '.claude/worktrees/feat-x/docs/bugs/README.md'), '# not a bug file');
  S = await startTestServer({ config: { repo, worktrees_folder: '.claude/worktrees', reference_checkouts: REFS } });
});

const sync = (): Promise<string> => S.srv.jobs.syncNow();
const syncChanges = async (): Promise<number> => (await g.cypher(`MATCH (c:Change {kind: 'sync'}) RETURN count(c) AS n`))[0]!['n'] as number;

describe('the bug sync', () => {
  it('reads new files: the deciding copy, the reference checkouts that hold it, malformed files as problems, nothing written to the repository', async () => {
    const filesBefore = readFileSync(join(repo, 'docs/bugs', `${A}.md`), 'utf8');
    const msg = await sync();
    expect(msg).toMatch(/bug sync: 3 bugs from 5 files in 4 checkouts.*3 new, 0 changed, 0 gone; 1 malformed files/);
    const a = (await g.cypher(`MATCH (b:Bug {id: $id}) OPTIONAL MATCH (b)-[s:SEEN_IN]->(w) RETURN b.title AS title, b.severity AS sev, b.path AS path, collect(w.id + ':' + s.severity) AS seen`, { id: A }))[0]!;
    // reference checkouts in the order of the settings: 0.7.1 decides, main also holds it
    expect(a).toMatchObject({ title: 'A in 0.7.1', sev: 'unknown', path: join(repo, '.claude/worktrees/integrate-071/docs/bugs', `${A}.md`) });
    expect((a['seen'] as string[]).sort()).toEqual(['integrate-071:unknown', 'main:major']);
    // a bug only in a branch worktree is held by that worktree alone, and the files stay as they were
    expect((await g.cypher(`MATCH (:Bug {id: $id})-[:SEEN_IN]->(w) RETURN collect(w.id) AS w`, { id: C }))[0]!['w']).toEqual(['feat-x']);
    expect(readFileSync(join(repo, 'docs/bugs', `${A}.md`), 'utf8')).toBe(filesBefore);
    expect((await g.cypher(`MATCH (b:Bug {id: $id}) RETURN b.text AS t`, { id: B }))[0]!['t']).toContain('## What happens');
    const h = (await g.gql(`{ health { bugSyncAt bugSyncProblems } }`)).data as { health: { bugSyncAt: string; bugSyncProblems: string[] } };
    expect(h.health.bugSyncAt).toMatch(/^20/);
    expect(h.health.bugSyncProblems).toHaveLength(1);
    expect(h.health.bugSyncProblems[0]).toMatch(/^BUG-20261204-malformed\.md \(in feat-x\): severity is not valid/);
    // the reference checkouts are worktrees of the graph with their branch and release
    expect((await g.cypher(`MATCH (w:Worktree {reference: true})-[:CARRIES]->(r) RETURN w.id AS w, r.id AS r ORDER BY w`))).toEqual([{ w: 'integrate-071', r: '0.7.1' }, { w: 'integrate-080', r: '0.8.0' }]);
  });

  it('a second sync with no file change writes no Change', async () => {
    await sync();
    const before = await syncChanges();
    const total = (await g.cypher(`MATCH (c:Change) RETURN count(c) AS n`))[0]!['n'];
    const msg = await sync();
    expect(msg).toMatch(/0 new, 0 changed, 0 gone.*nothing changed/);
    expect(await syncChanges()).toBe(before);
    expect((await g.cypher(`MATCH (c:Change) RETURN count(c) AS n`))[0]!['n']).toBe(total);
  });

  it('a changed file, a new file and a file that is gone are each one change; the owner\'s judgement stays', async () => {
    await sync();
    await must(g, 'setBugSeverity', { id: A, severity: 'minor', reason: 'rare' });
    putBug(repo, '.claude/worktrees/integrate-071', A, bugText(A, { severity: 'blocker', title: 'A in 0.7.1, edited' }));
    putBug(repo, '.claude/worktrees/integrate-080', 'BUG-20261210-new-one', bugText('BUG-20261210-new-one'));
    rmSync(join(repo, '.claude/worktrees/feat-x/docs/bugs', `${C}.md`));
    const msg = await sync();
    expect(msg).toMatch(/1 new, 1 changed, 1 gone/);
    expect((await g.cypher(`MATCH (b:Bug {id: $id}) RETURN b.title AS t, b.severity AS s, b.ownerSeverity AS o, b.effectiveSeverity AS e, b.severityPending AS p`, { id: A }))[0]).toEqual({ t: 'A in 0.7.1, edited', s: 'blocker', o: 'minor', e: 'minor', p: true });
    expect((await g.cypher(`MATCH (b:Bug {id: $id}) RETURN b.gone AS g`, { id: C }))[0]!['g']).toBe(true);
    expect((await g.cypher(`MATCH (b:Bug {id: 'BUG-20261210-new-one'}) RETURN b.id AS id`)).length).toBe(1);
    // the file comes back
    putBug(repo, '.claude/worktrees/feat-x', C, bugText(C, { severity: 'blocker' }));
    await sync();
    expect((await g.cypher(`MATCH (b:Bug {id: $id}) RETURN b.gone AS g`, { id: C }))[0]!['g']).toBe(false);
    // a malformed file that is repaired stops being a problem
    putBug(repo, '.claude/worktrees/feat-x', BAD, bugText(BAD, { severity: 'minor' }));
    await sync();
    const h = (await g.gql(`{ health { bugSyncProblems } }`)).data as { health: { bugSyncProblems: string[] } };
    expect(h.health.bugSyncProblems).toEqual([]);
  });

  it('with no docs/bugs folder to be seen it marks nothing gone', async () => {
    await sync();
    const none = await startTestServer({ config: { repo: '/nonexistent/acme-app', reference_checkouts: REFS } });
    try {
      expect(await none.srv.jobs.syncNow()).toMatch(/skipped: no docs\/bugs folder was found/);
      expect((await g.cypher(`MATCH (b:Bug) WHERE b.gone = true RETURN count(b) AS n`))[0]!['n']).toBe(0);
    } finally {
      await none.close();
    }
  });

  it('a file that cannot be read is never taken for a file that is gone', async () => {
    await sync();
    const f = join(repo, '.claude/worktrees/integrate-080/docs/bugs', `${B}.md`);
    // unreadable now, but still listed: the scan has it in its cache from the first read, so make it a new file the cache does not know
    writeFileSync(f, bugText(B, { severity: 'major' }));
    chmodSync(f, 0o000);
    try {
      const msg = await sync();
      expect(msg).toMatch(/0 gone.*a file could not be read, so no bug was marked gone/);
      expect((await g.cypher(`MATCH (b:Bug {id: $id}) RETURN b.gone AS g`, { id: B }))[0]!['g']).toBe(false);
    } finally {
      chmodSync(f, 0o644);
    }
  });

  it('two requests at once make one run', async () => {
    const [a, b] = await Promise.all([syncNow(S.srv.app), syncNow(S.srv.app)]);
    expect(a.id).toBe(b.id);
    expect(a.message).toBe(b.message);
    expect(await syncChanges()).toBe(2); // the worktrees and the bugs, once
  });

  it('the page and dragsilk ask for it with the syncNow mutation, and the server also does it on a timer', async () => {
    const post = async (q: string) => ((await (await fetch(`${S.url}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dragsilk': '1' }, body: JSON.stringify({ query: q }) })).json()) as { data: { syncNow: { ok: boolean; id: string; message: string } } }).data.syncNow;
    const r = await post(`mutation { syncNow(caller: {by: "owner"}) { ok id message } }`);
    expect(r.ok).toBe(true);
    expect(r.message).toMatch(/3 new/);
    // the sync is the sync's own change: no second Agent node named after the page's `owner`
    expect(await g.cypher(`MATCH (a:Agent {id: 'owner'}) RETURN a`)).toEqual([]);
    expect((await g.cypher(`MATCH (c:Change {kind: 'sync'})-[:MADE_BY]->(a:Agent) RETURN DISTINCT a.id AS id`))).toEqual([{ id: 'bug sync' }]);
    await S.close();
    // a server with the timer on picks up a file without being asked
    S = await startTestServer({ config: { repo, worktrees_folder: '.claude/worktrees', reference_checkouts: REFS }, jobs: { sync: true, syncIntervalMs: 300 } });
    for (let i = 0; i < 50 && (await g.cypher(`MATCH (b:Bug) RETURN count(b) AS n`))[0]!['n'] !== 3; i++) await new Promise((x) => setTimeout(x, 100));
    putBug(repo, '.claude/worktrees/integrate-080', 'BUG-20261211-by-timer', bugText('BUG-20261211-by-timer'));
    for (let i = 0; i < 80 && (await g.cypher(`MATCH (b:Bug {id: 'BUG-20261211-by-timer'}) RETURN b.id`)).length === 0; i++) await new Promise((x) => setTimeout(x, 100));
    expect((await g.cypher(`MATCH (b:Bug {id: 'BUG-20261211-by-timer'}) RETURN b.id AS id`)).length).toBe(1);
  }, 60000);

  it('a first read of thousands of files does not stop the event loop', async () => {
    // 40 worktrees with 100 bug files each (4000 files, 100 distinct bugs): the shape of the real checkouts, smaller
    const big = join(tmp(), 'big');
    for (let w = 0; w < 40; w++) for (let n = 0; n < 100; n++) putBug(big, `.claude/worktrees/wt-${w}`, `BUG-20261201-number-${n}`, bugText(`BUG-20261201-number-${n}`));
    const cfg = { repo: big, bugs_path: 'docs/bugs', worktrees_folder: '.claude/worktrees', reference_checkouts: [] };
    const h = monitorEventLoopDelay({ resolution: 5 });
    h.enable();
    const t0 = performance.now();
    const scan = await scanBugFiles(cfg, new Map());
    const ms = performance.now() - t0;
    h.disable();
    expect(scan.files).toBe(4000);
    expect(scan.bugs).toHaveLength(100);
    // the loop was free between the slices of work: the longest stop is far below the time of the whole read
    expect(h.max / 1e6).toBeLessThan(Math.max(400, ms / 2));
    // a second read with what the first one learned looks at the files but opens none
    const cache = new Map();
    await scanBugFiles(cfg, cache);
    const again = await scanBugFiles(cfg, cache);
    expect(again.files).toBe(4000);
    expect(again.reparsed).toBe(0);
  }, 60000);
});

describe('settings used by the sync', () => {
  it('TEST_CONFIG has no sync interval: the default is the old rescan (30 seconds)', () => {
    expect(TEST_CONFIG.sync_interval_seconds).toBeUndefined();
    expect(existsSync(join(import.meta.dirname, '..', 'dragsilk.config.example.json'))).toBe(true);
  });
});
