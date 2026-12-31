// The git half of `dragsilk sync` on scratch repositories (build spec 3.2, 3.8): which commits become nodes, their files,
// their links, the cursor, bulk commits, a pruned old tip, a reset branch, an uncommitted bug file, `--repo`, and that a
// git sync writes no Change row and leaves the export without a cache type.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sendMutation } from '../src/cli/client.ts';
import { syncIdle, syncRuns } from '../src/sync/run.ts';
import { exportText } from '../src/ops/export.ts';
import { CACHE_LABELS } from '../src/lib/cache-types.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { must, releases } from './graph/kit.ts';
import { bugText, cleanup, putBug, startTestServer, track, trackEnv, tmp, type TestServer } from './helpers.ts';
import { msg, scratchRepo, type Scratch } from './git-fixture.ts';

let g: Graph;
let S: TestServer | null = null;
let R: Scratch;
const BUG = 'BUG-20261201-one-thing';
const BUG2 = 'BUG-20261202-other-thing';

beforeAll(() => {
  g = openGraph();
});
afterAll(async () => {
  await g.close();
  cleanup();
});
afterEach(async () => {
  await S?.close();
  S = null;
});
beforeEach(async () => {
  await reset(g.driver, 140);
  await releases(g);
  R = scratchRepo({ 'README.md': 'root\n' }, 'chore: root');
});

/**
 * A `git` that logs its arguments and runs the real one, put first on PATH: what the tracker (and the `dragsilk` command)
 * ran is then a fact in a file, not a guess. SHIM_SLOW_DIFFTREE=1 makes `diff-tree` take half a second, so a test can
 * make a commit while a run is known to be between its reading of the log and the end.
 */
function installGitShim(): { log: () => string; restore: () => void } {
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const dir = tmp('tracker-shim-');
  const logFile = join(dir, 'git.log');
  writeFileSync(logFile, '');
  const script = join(dir, 'git');
  writeFileSync(script, `#!/bin/sh\n[ -n "$SHIM_LOG" ] && printf '%s\\n' "$*" >> "$SHIM_LOG"\ncase " $* " in *" diff-tree "*) [ -n "$SHIM_SLOW_DIFFTREE" ] && sleep 0.6;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
  const saved = { PATH: process.env['PATH'], SHIM_LOG: process.env['SHIM_LOG'], SHIM_SLOW_DIFFTREE: process.env['SHIM_SLOW_DIFFTREE'] };
  process.env['PATH'] = `${dir}:${saved.PATH ?? ''}`;
  process.env['SHIM_LOG'] = logFile;
  return {
    log: () => readFileSync(logFile, 'utf8'),
    restore: () => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    },
  };
}
const until = async (what: string, ok: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> => {
  const t0 = Date.now();
  while (!(await ok())) {
    if (Date.now() - t0 > ms) throw new Error(`waited ${ms} ms for: ${what}`);
    await new Promise((r) => setTimeout(r, 15));
  }
};

const lines = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n') + '\n';

async function start(over: Record<string, unknown> = {}, repos?: { name: string; path: string }[]): Promise<TestServer> {
  S = await startTestServer({
    config: { repo: R.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: repos ?? [{ name: 'acme-app', path: R.dir }], code_reference: 'main', ...over },
  });
  return S;
}
const sync = async (): Promise<string> => S!.srv.jobs.syncNow();
const rows = (cypher: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>[]> => g.cypher(cypher, params);
const n = async (cypher: string, params: Record<string, unknown> = {}): Promise<number> => Number((await rows(cypher, params))[0]!['n']);
const work = (id: string): Promise<unknown> => must(g, 'newWork', { id, title: `Work ${id}`, release: '0.8.0' }, 'orchestrator');
const changes = (): Promise<number> => n(`MATCH (c:Change) RETURN count(c) AS n`);

describe('which commits become nodes', () => {
  it('only a Work: or Bug: trailer, a merge into a release branch and a tagged commit; the rest of the history is not stored', async () => {
    await work('slice-one');
    const plain = R.commit('chore: no trailers', { 'plain.txt': '1\n' });
    const tracked = R.commit(msg('feat(a): tracked', 'Work: slice-one'), { 'src/a.ts': lines(30), 'src/b.ts': lines(5) });
    R.git('checkout', '-q', '-b', 'side');
    const side = R.commit(msg('feat: side', 'Work: slice-one'), { 'side.txt': '1\n' });
    R.git('checkout', '-q', 'main');
    const merge = R.merge('side', "Merge branch 'side'");
    const tagged = R.commit('chore: tagged without trailers', { 't.txt': '1\n' });
    R.git('tag', 'v0.8.0', tagged);
    await start();
    const msgText = await sync();
    expect(msgText).toMatch(/git: acme-app \d+ new commits read, 4 tracked/);
    const have = (await rows(`MATCH (c:Commit) RETURN c.sha AS sha, c.type AS type, c.merge AS merge, c.mergedInto AS into, c.mergeBranch AS branch ORDER BY c.at`)).map((r) => r['sha']);
    expect(new Set(have)).toEqual(new Set([tracked, side, merge, tagged]));
    expect(have).not.toContain(plain);
    expect(await rows(`MATCH (c:Commit {sha: $s}) RETURN c.type AS type, c.merge AS merge, c.mergedInto AS into, c.mergeBranch AS branch`, { s: merge })).toEqual([{ type: null, merge: true, into: ['main'], branch: 'side' }]);
    expect(await rows(`MATCH (c:Commit {sha: $s}) RETURN c.type AS type, c.workSlug AS work`, { s: tracked })).toEqual([{ type: 'feat', work: 'slice-one' }]);
    // the file edges of a commit, a merge gets none
    expect((await rows(`MATCH (:Commit {sha: $s})-[r:CHANGES]->(f:File) RETURN f.path AS p, r.status AS s ORDER BY p`, { s: tracked }))).toEqual([{ p: 'src/a.ts', s: 'A' }, { p: 'src/b.ts', s: 'A' }]);
    expect(await n(`MATCH (:Commit {sha: $s})-[:CHANGES]->() RETURN count(*) AS n`, { s: merge })).toBe(0);
    // the work link, the release tag
    expect(await n(`MATCH (:Commit {sha: $s})-[:FOR_WORK {source: 'trailer'}]->(:Work {id: 'slice-one'}) RETURN count(*) AS n`, { s: tracked })).toBe(1);
    expect(await rows(`MATCH (r:Release {id: '0.8.0'})-[t:TAGGED]->(c:Commit) RETURN c.sha AS sha, t.tag AS tag`)).toEqual([{ sha: tagged, tag: 'v0.8.0' }]);
    // the work was merged into main by the merge commit
    expect(await rows(`MATCH (:Work {id: 'slice-one'})-[m:MERGED_BY]->(c:Commit) RETURN m.into AS into, c.sha AS sha`)).toEqual([{ into: 'main', sha: merge }]);
  });

  it('a second sync with nothing new changes nothing and writes no Change; a first sync wrote none either', async () => {
    await work('slice-one');
    R.commit(msg('feat: one', 'Work: slice-one'), { 'a.txt': '1\n' });
    await start();
    const before = await changes();
    await sync();
    const nodes = await n(`MATCH (n) RETURN count(n) AS n`);
    const edges = await n(`MATCH ()-[r]->() RETURN count(r) AS n`);
    expect(await changes()).toBe(before);
    expect(await sync()).toMatch(/0 new commits read, 0 tracked/);
    expect(await n(`MATCH (n) RETURN count(n) AS n`)).toBe(nodes);
    expect(await n(`MATCH ()-[r]->() RETURN count(r) AS n`)).toBe(edges);
    expect(await changes()).toBe(before);
  });

  it('renames, deletes and edits become R, D and M; Bug: links a fix (FIXES) and another type only mentions (MENTIONS)', async () => {
    await work('slice-one');
    putBug(R.dir, '.', BUG, bugText(BUG));
    R.commit('chore: bug file', { [`docs/bugs/${BUG}.md`]: bugText(BUG) });
    R.commit(msg('feat: files', 'Work: slice-one'), { 'src/old.ts': lines(40), 'src/del.ts': '1\n', 'src/edit.ts': '1\n' });
    const c = R.commit(msg('refactor: move', 'Work: slice-one', `Bug: ${BUG}`), { 'src/old.ts': null, 'src/new.ts': lines(40), 'src/del.ts': null, 'src/edit.ts': '2\n' });
    const fix = R.commit(msg('fix: the thing', 'Work: slice-one', `Bug: ${BUG}`), { 'src/edit.ts': '3\n' });
    await start();
    await sync();
    expect(await rows(`MATCH (:Commit {sha: $s})-[r:CHANGES]->(f:File) RETURN f.path AS p, r.status AS s, r.from AS from ORDER BY p`, { s: c })).toEqual([
      { p: 'src/del.ts', s: 'D', from: null },
      { p: 'src/edit.ts', s: 'M', from: null },
      { p: 'src/new.ts', s: 'R', from: 'src/old.ts' },
    ]);
    expect(await rows(`MATCH (a:File)-[m:MOVED_TO]->(b:File) RETURN a.path AS from, b.path AS to, m.commit AS commit`)).toEqual([{ from: 'src/old.ts', to: 'src/new.ts', commit: c }]);
    expect(await n(`MATCH (:Commit {sha: $s})-[:FIXES {source: 'trailer'}]->(:Bug {id: $b}) RETURN count(*) AS n`, { s: fix, b: BUG })).toBe(1);
    expect(await n(`MATCH (:Commit {sha: $s})-[:MENTIONS]->(:Bug {id: $b}) RETURN count(*) AS n`, { s: c, b: BUG })).toBe(1);
    expect(await n(`MATCH (:Commit {sha: $s})-[:FIXES]->() RETURN count(*) AS n`, { s: c })).toBe(0);
  });

  it('a trailer that names work or a bug the tracker does not know is kept and linked when the record appears (the next sync heals it)', async () => {
    const sha = R.commit(msg('feat: early', 'Work: not-yet-there'), { 'a.txt': '1\n' });
    await start();
    await sync();
    expect(await n(`MATCH (c:Commit {sha: $s}) WHERE NOT (c)-[:FOR_WORK]->() RETURN count(*) AS n`, { s: sha })).toBe(1);
    await work('not-yet-there');
    await sync();
    expect(await n(`MATCH (c:Commit {sha: $s})-[:FOR_WORK]->(:Work {id: 'not-yet-there'}) RETURN count(*) AS n`, { s: sha })).toBe(1);
  });
});

describe('bulk commits', () => {
  it('a commit over bulk_commit_files gets bulk: true and filesChanged and no CHANGES; a fix that big is a doctor line', async () => {
    putBug(R.dir, '.', BUG, bugText(BUG));
    R.commit('chore: bug file', { [`docs/bugs/${BUG}.md`]: bugText(BUG) });
    await work('slice-one');
    const files = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`gen/f${i}.txt`, `${i}\n`]));
    const big = R.commit(msg('fix: regenerate everything', 'Work: slice-one', `Bug: ${BUG}`), files);
    await start({ bulk_commit_files: 10 });
    await sync();
    expect(await rows(`MATCH (c:Commit {sha: $s}) RETURN c.bulk AS bulk, c.filesChanged AS n`, { s: big })).toEqual([{ bulk: true, n: 25 }]);
    expect(await n(`MATCH (:Commit {sha: $s})-[:CHANGES]->() RETURN count(*) AS n`, { s: big })).toBe(0);
    const d = await track(S!, 'doctor');
    expect(d.code).toBe(5);
    expect(d.out).toMatch(/Fix commits too big to link their files: 1/);
    expect(d.out).toContain(`dragsilk bug-file '${BUG}' <path> --confirmed`);
    // and no confirmed link comes from it
    expect(await n(`MATCH (:Bug {id: $b})-[:ABOUT_FILE {confidence: 'confirmed'}]->() RETURN count(*) AS n`, { b: BUG })).toBe(0);
  });

  it('a commit that adds more than 20 bug files at once is a bulk import: the bugs observed there are flagged', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 22; i++) {
      const id = `BUG-20261201-bulk-${String(i).padStart(2, '0')}`;
      files[`docs/bugs/${id}.md`] = bugText(id);
    }
    const imp = R.commit('chore: import the bug log', files);
    putBug(R.dir, '.', BUG2, bugText(BUG2));
    R.commit('chore: one more', { [`docs/bugs/${BUG2}.md`]: bugText(BUG2) });
    for (const [p, t] of Object.entries(files)) putBug(R.dir, '.', p.slice(10, -3), t);
    await start();
    await sync();
    expect(await n(`MATCH (b:Bug)-[o:OBSERVED_AT {bulkImport: true}]->(c:Commit {sha: $s}) RETURN count(b) AS n`, { s: imp })).toBe(22);
    expect(await n(`MATCH (:Bug {id: $b})-[o:OBSERVED_AT {bulkImport: false}]->() RETURN count(*) AS n`, { b: BUG2 })).toBe(1);
    expect((await track(S!, 'doctor')).out).toMatch(/Bugs logged in a bulk import commit \(for information\): 1/);
  });
});

describe('the cursor', () => {
  it('a pruned old tip does not stop the next sync, and the commits made after it are all seen', async () => {
    await work('slice-one');
    R.git('checkout', '-q', '-b', 'tmp');
    const lost = R.commit(msg('feat: on a branch that will be thrown away', 'Work: slice-one'), { 'lost.txt': '1\n' });
    R.git('checkout', '-q', 'main');
    await start();
    await sync();
    expect(await n(`MATCH (c:Commit {sha: $s}) RETURN count(c) AS n`, { s: lost })).toBe(1);
    R.git('branch', '-D', 'tmp');
    R.git('reflog', 'expire', '--expire=now', '--all');
    R.git('gc', '-q', '--prune=now');
    expect(() => R.git('cat-file', '-e', lost)).toThrow(); // the old tip is really gone
    const after = R.commit(msg('feat: after the prune', 'Work: slice-one'), { 'after.txt': '1\n' });
    expect(await sync()).toMatch(/acme-app \d+ new commits read/);
    expect(await n(`MATCH (c:Commit {sha: $s}) RETURN count(c) AS n`, { s: after })).toBe(1);
    expect(JSON.parse(String((await rows(`MATCH (r:Repository {id: 'acme-app'}) RETURN r.tips AS t`))[0]!['t']))).not.toHaveProperty('refs/heads/tmp');
  });

  it('a branch reset to an older commit (the comparison branch moved back) breaks nothing; new commits on it are read', async () => {
    await work('slice-one');
    const a = R.commit(msg('feat: a', 'Work: slice-one'), { 'a.txt': '1\n' });
    R.commit(msg('feat: b', 'Work: slice-one'), { 'b.txt': '1\n' });
    await start();
    await sync();
    R.git('reset', '-q', '--hard', a);
    const c = R.commit(msg('feat: c', 'Work: slice-one'), { 'c.txt': '1\n' });
    expect(await sync()).toMatch(/acme-app 1 new commits read, 1 tracked/);
    expect(await n(`MATCH (c:Commit {sha: $s}) RETURN count(c) AS n`, { s: c })).toBe(1);
    expect(await n(`MATCH (c:Commit {workSlug: 'slice-one'}) RETURN count(c) AS n`)).toBe(3); // the commit the reset left is still known: a cache holds what it saw
  });

  it('--since starts after that commit: older ones are not read', async () => {
    await work('slice-one');
    const a = R.commit(msg('feat: a', 'Work: slice-one'), { 'a.txt': '1\n' });
    const b = R.commit(msg('feat: b', 'Work: slice-one'), { 'b.txt': '1\n' });
    await start();
    const r = await track(S!, 'sync', '--since', a.slice(0, 10));
    expect(r.code).toBe(0);
    expect(await rows(`MATCH (c:Commit {workSlug: 'slice-one'}) RETURN c.sha AS s`)).toEqual([{ s: b }]);
    const bad = await track(S!, 'sync', '--since', 'f'.repeat(12));
    expect(bad.out + bad.err).toMatch(/has no commit/);
  });

  it('50 requests while a commit arrives in the middle of a run: two runs at most, and the commit made after the first run read the log is seen only because the flag looped it', async () => {
    await work('slice-one');
    await start();
    await sync();
    const shim = installGitShim();
    try {
      const runs0 = syncRuns(S!.srv.app);
      process.env['SHIM_SLOW_DIFFTREE'] = '1'; // read by the shim through the server's environment (copied per call)
      const first = R.commit(msg('feat: first', 'Work: slice-one'), { 'one.txt': '1\n' });
      const req = (i: number): ReturnType<typeof sendMutation> => sendMutation(S!.url, 'syncNow', { quiet: true }, { by: 'bug sync', clientKey: `burst-${i}-${Math.random().toString(36).slice(2)}` }, 8000);
      const answers = [await req(0)];
      // the run has read the log (it saw `first`) and is now in the slow diff-tree of `first`: a commit made now is NOT in this run
      await until('the first run reaches diff-tree', () => shim.log().includes(' diff-tree '));
      expect(S!.srv.app && syncRuns(S!.srv.app) - runs0).toBe(1);
      const second = R.commit(msg('feat: second, made while the first run is in flight', 'Work: slice-one'), { 'two.txt': '1\n' });
      answers.push(...(await Promise.all(Array.from({ length: 49 }, (_, i) => req(i + 1)))));
      for (const o of answers) expect(o).toMatchObject({ kind: 'ok', done: { message: 'requested' } });
      await syncIdle(S!.srv.app); // waits for the flight; asks for no run of its own
      expect(syncRuns(S!.srv.app) - runs0).toBe(2);
      for (const sha of [first, second]) expect(await n(`MATCH (c:Commit {sha: $s}) RETURN count(c) AS n`, { s: sha }), sha).toBe(1);
    } finally {
      shim.restore();
    }
  });
});

describe('bugs: first seen, observed at, suspected and confirmed files', () => {
  it('a bug file only in the working tree: firstSeenHead is that worktree\'s HEAD and OBSERVED_AT is uncommitted; once committed, observed-at is the commit and firstSeenHead stays', async () => {
    const head = R.head();
    putBug(R.dir, '.', BUG, bugText(BUG)); // not committed
    await start();
    await sync();
    expect(await rows(`MATCH (b:Bug {id: $b}) RETURN b.firstSeenHead AS head, b.firstSeenAt IS NOT NULL AS at`, { b: BUG })).toEqual([{ head, at: true }]);
    expect(await rows(`MATCH (:Bug {id: $b})-[o:OBSERVED_AT]->(c:Commit) RETURN c.sha AS sha, o.uncommitted AS u`, { b: BUG })).toEqual([{ sha: head, u: true }]);
    R.commit('chore: the bug file is committed', { [`docs/bugs/${BUG}.md`]: bugText(BUG, { title: 'Title changed' }) });
    await sync();
    // the older of the first sighting (the HEAD the file was seen at: the parent of the commit that adds it) and the adding commit, by ancestry
    expect(await rows(`MATCH (:Bug {id: $b})-[o:OBSERVED_AT]->(c:Commit) RETURN c.sha AS sha, o.uncommitted AS u`, { b: BUG })).toEqual([{ sha: head, u: false }]);
    expect((await rows(`MATCH (b:Bug {id: $b}) RETURN b.firstSeenHead AS head`, { b: BUG }))[0]!['head']).toBe(head);
  });

  it('suspected links: backticked paths that exist where the bug was seen, with lines and function; a path that is not there, a document and a picture are not suspects', async () => {
    R.commit('chore: code', { 'src/a.ts': lines(40), 'src/b.ts': lines(5) });
    const text = bugText(BUG).replace('Something.', 'It breaks in `src/a.ts:10-20` and `src/b.ts::render()` and `src/missing.ts` and `docs/spec.md` and `shot.png`; see `src/a.ts:30`.');
    const added = R.commit('chore: the bug', { [`docs/bugs/${BUG}.md`]: text });
    putBug(R.dir, '.', BUG, text);
    await start();
    await sync();
    const links = await rows(`MATCH (b:Bug {id: $b})-[a:ABOUT_FILE]->(f:File) RETURN f.path AS path, a.lines AS lines, a.symbol AS symbol, a.confidence AS conf, a.source AS source, a.observedAt AS at ORDER BY path, lines`, { b: BUG });
    expect(links).toEqual([
      { path: 'src/a.ts', lines: '10-20', symbol: '', conf: 'suspected', source: 'bug-text', at: added },
      { path: 'src/a.ts', lines: '30-30', symbol: '', conf: 'suspected', source: 'bug-text', at: added },
      { path: 'src/b.ts', lines: '', symbol: 'render', conf: 'suspected', source: 'bug-text', at: added },
    ]);
  });

  it('a path added to the bug text later is observed at the commit that first named it, not at the first commit of the file', async () => {
    R.commit('chore: code', { 'src/a.ts': lines(10), 'src/later.ts': lines(10) });
    const v1 = bugText(BUG).replace('Something.', 'It breaks in `src/a.ts`.');
    const first = R.commit('chore: the bug', { [`docs/bugs/${BUG}.md`]: v1 });
    const v2 = v1.replace('`src/a.ts`.', '`src/a.ts` and `src/later.ts`.');
    const second = R.commit('chore: the bug names another file', { [`docs/bugs/${BUG}.md`]: v2 });
    putBug(R.dir, '.', BUG, v2);
    await start();
    await sync();
    expect(await rows(`MATCH (:Bug {id: $b})-[a:ABOUT_FILE]->(f:File) RETURN f.path AS path, a.observedAt AS at ORDER BY path`, { b: BUG })).toEqual([{ path: 'src/a.ts', at: first }, { path: 'src/later.ts', at: second }]);
  });

  it('fixed_in by sha and by branch name gives FIXES, and the files the fix changed that still exist are confirmed; a deleted one is not', async () => {
    R.commit('chore: code', { 'src/a.ts': lines(10), 'src/gone.ts': lines(3) });
    const text = bugText(BUG).replace('Something.', 'It breaks in `src/a.ts`.');
    R.commit('chore: the bug', { [`docs/bugs/${BUG}.md`]: text });
    R.git('checkout', '-q', '-b', 'fix/the-thing');
    const fixTip = R.commit('fix: the thing (no trailers at all)', { 'src/a.ts': lines(11), 'src/other.ts': '1\n', 'src/gone.ts': null });
    R.git('checkout', '-q', 'main');
    const merge = R.merge('fix/the-thing', "Merge branch 'fix/the-thing'");
    putBug(R.dir, '.', BUG, text.replace('fixed_in:', `fixed_in: fix/the-thing`).replace('status: open', 'status: fixed'));
    putBug(R.dir, '.', BUG2, bugText(BUG2, { extra: ` ${fixTip.slice(0, 9)}` }).replace('status: open', 'status: fixed'));
    await start();
    await sync();
    expect(await rows(`MATCH (c:Commit)-[f:FIXES]->(b:Bug {id: $b}) RETURN c.sha AS sha, f.source AS source`, { b: BUG })).toEqual([{ sha: merge, source: 'fixed_in' }]);
    expect(await rows(`MATCH (c:Commit)-[f:FIXES]->(b:Bug {id: $b}) RETURN c.sha AS sha, f.source AS source`, { b: BUG2 })).toEqual([{ sha: fixTip, source: 'fixed_in' }]);
    expect(await rows(`MATCH (:Bug {id: $b})-[a:ABOUT_FILE {confidence: 'confirmed'}]->(f:File) RETURN f.path AS p, a.source AS s ORDER BY p`, { b: BUG2 })).toEqual([{ p: 'src/a.ts', s: 'fix' }, { p: 'src/other.ts', s: 'fix' }]);
    // the bug still says open or fixed as the file says: the sync never changes it
    expect((await rows(`MATCH (b:Bug {id: $b}) RETURN b.status AS s, b.severity AS v`, { b: BUG }))[0]).toEqual({ s: 'fixed', v: 'major' });
  });
});

describe('--repo and the configured repositories', () => {
  it('a folder that is not a worktree of a configured repository is refused and git is never run in it: the log of a git placed first on PATH never names it', async () => {
    await start();
    const foreign = scratchRepo();
    const shim = installGitShim();
    try {
      // the control: the same command for a real worktree DOES run git, and the log shows it
      const wt = join(tmp(), 'wt');
      R.git('worktree', 'add', '-q', wt, '-b', 'wt-branch');
      const ok = await trackEnv(S!, { SHIM_LOG: process.env['SHIM_LOG']!, PATH: process.env['PATH']! }, 'sync', '--repo', wt);
      expect(ok.code, ok.err).toBe(0);
      expect(shim.log()).toContain(`-C ${realpathSync(R.dir)} `);
      const mark = shim.log().length;
      for (const hostile of [foreign.dir, '/etc', '/', `${R.dir}/../`, join(foreign.dir, '.git')]) {
        const r = await trackEnv(S!, { SHIM_LOG: process.env['SHIM_LOG']!, PATH: process.env['PATH']! }, 'sync', '--repo', hostile);
        expect(r.code, hostile).toBe(1);
        expect(r.err, hostile).toMatch(/not a worktree of a repository the tracker reads|is not a folder|does not exist/);
      }
      const quiet = await trackEnv(S!, { SHIM_LOG: process.env['SHIM_LOG']!, PATH: process.env['PATH']! }, 'sync', '--quiet', '--repo', foreign.dir);
      expect(quiet.code).toBe(0); // the hook never fails
      const after = shim.log().slice(mark);
      // git ran (`worktree list` of the CONFIGURED repositories), but never anywhere near the foreign folders
      expect(after).toContain('worktree list');
      for (const bad of [realpathSync(foreign.dir), foreign.dir, '/etc', ' -C / ']) expect(after, bad).not.toContain(bad);
      expect(after.split('\n').filter(Boolean).every((l) => l.startsWith(`-C ${realpathSync(R.dir)} `))).toBe(true);
    } finally {
      shim.restore();
    }
  });

  it('a worktree of a configured repository names its repository: only that one is synced', async () => {
    const other = scratchRepo({ 'o.txt': '1\n' }, 'chore: other root');
    other.commit(msg('feat: in the other repository', 'Work: slice-one'), { 'o2.txt': '1\n' });
    R.commit(msg('feat: in the first', 'Work: slice-one'), { 'a.txt': '1\n' });
    await work('slice-one');
    await start({}, [{ name: 'acme-app', path: R.dir }, { name: 'acme-tracker', path: other.dir }]);
    const wt = join(tmp(), 'wt');
    R.git('worktree', 'add', '-q', wt, '-b', 'wt-branch');
    const r = await track(S!, 'sync', '--repo', wt);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/acme-app \d+ new commits read/);
    expect(r.out).not.toMatch(/acme-tracker/);
    expect(await n(`MATCH (c:Commit {repo: 'acme-tracker'}) RETURN count(c) AS n`)).toBe(0);
    expect((await track(S!, 'sync')).out).toMatch(/acme-tracker 2 new commits read, 1 tracked/);
    expect(await n(`MATCH (c:Commit {repo: 'acme-tracker'}) RETURN count(c) AS n`)).toBe(1);
  });

  it('a configured folder that is not there or not a repository is skipped with its reason; the bug sync still runs', async () => {
    await start({}, [{ name: 'acme-app', path: R.dir }, { name: 'acme-tracker', path: '/nonexistent/nowhere' }, { name: 'plain', path: tmp() }]);
    const m = await sync();
    expect(m).toMatch(/acme-tracker skipped \(the folder is not there\)/);
    expect(m).toMatch(/plain skipped \(not a git repository\)/);
    expect(m).toMatch(/bug sync/);
  });
});

describe('the cache is not exported', () => {
  it('the export of a graph with code in it has no cache type, no cache edge, and keeps the bug\'s firstSeenHead', async () => {
    await work('slice-one');
    R.commit(msg('feat: one', 'Work: slice-one'), { 'a.txt': '1\n' });
    putBug(R.dir, '.', BUG, bugText(BUG));
    await start();
    await sync();
    expect(await n(`MATCH (c:Commit) RETURN count(c) AS n`)).toBeGreaterThan(0);
    const { text } = await exportText(g.driver);
    const recs = text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as { k: string; labels?: string[]; type?: string; from?: { label: string }; to?: { label: string }; props?: Record<string, unknown>; id?: string });
    for (const r of recs) {
      if (r.k === 'node') for (const l of r.labels ?? []) expect(CACHE_LABELS as readonly string[], `node ${r.id}`).not.toContain(l);
      else {
        expect(CACHE_LABELS as readonly string[]).not.toContain(r.from!.label);
        expect(CACHE_LABELS as readonly string[]).not.toContain(r.to!.label);
        expect(['CHANGES', 'FOR_WORK', 'OBSERVED_AT', 'ABOUT_FILE', 'IN_REPO']).not.toContain(r.type);
      }
    }
    const bug = recs.find((r) => r.k === 'node' && r.id === BUG)!;
    expect(bug.props).toHaveProperty('firstSeenHead');
    expect(text).toContain('"id":"slice-one"');
  });
});
