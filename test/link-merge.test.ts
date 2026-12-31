// `dragsilk link-merge` (item I-081): a merge that carries no Work: line gets its work item by hand, or is marked as having none on
// purpose. A judgement: `dragsilk doctor` leaves the merge out, `dragsilk code` and `dragsilk show` list it as linked by hand, a sync
// neither drops nor doubles it, it is in the export, and it survives a restore into an empty database.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { linkMerge } from '../src/graph/code-links.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { must, releases } from './graph/kit.ts';
import { cleanup, dbEnv, lines, startRestoreDb, startTestServer, TEST_PORTS, tmp, track, trackEnv, type RestoreDb, type TestServer } from './helpers.ts';
import { msg, scratchRepo, type Scratch } from './git-fixture.ts';

let g: Graph;
let S: TestServer | null = null;
let S2: TestServer | null = null;
let R: Scratch;
let orphan: string; // a merge nobody planned
let plain: string; // another one, a plain integration merge
let planned: string; // a merge whose branch a work item is on
let tracked: string; // an ordinary commit with a Work: line

beforeAll(() => {
  g = openGraph();
});
afterAll(async () => {
  await g.close();
  cleanup();
});
afterEach(async () => {
  await S?.close();
  await S2?.close();
  S = null;
  S2 = null;
});

const newWork = (id: string): Promise<unknown> => must(g, 'newWork', { id, title: `Work ${id}`, release: '0.8.0' }, 'orchestrator');
const rows = (cypher: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>[]> => g.cypher(cypher, params);

beforeEach(async () => {
  await reset(g.driver, 140);
  await releases(g);
  R = scratchRepo({ 'README.md': 'root\n' }, 'chore: root');
  await newWork('slice-one');
  await newWork('slice-two');
  R.commit(msg('chore: the rule starts', 'Work: slice-one'), { 'scripts/commit-structure/start.json': '{}\n' });
  tracked = R.commit(msg('feat: ordinary', 'Work: slice-one'), { 'src/a.ts': 'a\n' });
  for (const [branch, file] of [['orphan-branch', 'orphan.txt'], ['plain-branch', 'plain.txt'], ['planned-branch', 'planned.txt']] as const) {
    R.git('checkout', '-q', '-b', branch, 'main');
    R.commit('chore: a branch', { [file]: '1\n' });
    R.git('checkout', '-q', 'main');
    const m = R.merge(branch, `Merge branch '${branch}'`);
    if (branch === 'orphan-branch') orphan = m;
    else if (branch === 'plain-branch') plain = m;
    else planned = m;
  }
  await g.cypher(`MATCH (w:Work {id: 'slice-two'}) MERGE (b:Branch {id: 'planned-branch'}) CREATE (w)-[:ON_BRANCH]->(b)`);
});

async function start(): Promise<TestServer> {
  S = await startTestServer({ config: { repo: R.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: R.dir }], code_reference: 'main' } });
  return S;
}
interface Doc {
  exitCode: number;
  lists: { key: string; count: number; lines: { id: string | null; text: string; command: string | null }[] }[];
}
const doctor = async (s: TestServer = S!): Promise<Doc> => {
  await s.srv.jobs.syncNow();
  return JSON.parse((await track(s, 'doctor', '--json')).out) as Doc;
};
const unplanned = (d: Doc) => d.lists.find((l) => l.key === 'merged-no-work')!;
const judgements = (): Promise<Record<string, unknown>[]> => rows(`MATCH (j:Judgement {kind: 'merge-work'}) RETURN j.sha AS sha, j.verdict AS verdict, j.slug AS slug, j.note AS note, j.by AS by ORDER BY j.sha`);

describe('dragsilk link-merge', () => {
  it('doctor lists the merge and names the command; refusals say why and exit non-zero; a link clears the entry', async () => {
    await start();
    const d0 = await doctor();
    expect(unplanned(d0).lines.map((l) => l.id).sort()).toEqual([orphan.slice(0, 8), plain.slice(0, 8)].sort());
    const line = unplanned(d0).lines.find((l) => l.id === orphan.slice(0, 8))!;
    expect(line.command).toContain(`dragsilk link-merge ${orphan.slice(0, 8)} <work-slug> --reason`);
    expect(line.command).toContain('--none');
    expect(d0.exitCode).toBe(5);

    const reason = 'old integration merge, history cannot be rewritten';
    const refusals: [string[], number, RegExp][] = [
      [['link-merge', 'deadbeef', 'slice-one', '--reason', 'x'], 1, /acme-app has no commit deadbeef that the tracker knows/],
      [['link-merge', tracked.slice(0, 8), 'slice-one', '--reason', 'x'], 1, /is not a merge commit/],
      [['link-merge', planned.slice(0, 8), 'slice-one', '--reason', 'x'], 1, /already has a work item \(slice-two\)/],
      [['link-merge', orphan.slice(0, 8), 'no-such-work', '--reason', 'x'], 1, /unknown work item "no-such-work"/],
      [['link-merge', orphan.slice(0, 8), 'slice-one'], 64, /--reason .* is required/],
      [['link-merge', orphan.slice(0, 8), '--reason', 'x'], 64, /takes a commit and the work slug/],
      [['link-merge', orphan.slice(0, 8), 'slice-one', '--none', '--reason', 'x'], 64, /a work slug or --none, not both/],
      [['link-merge', 'xyz', 'slice-one', '--reason', 'x'], 64, /must be a commit id/],
    ];
    for (const [args, code, why] of refusals) {
      const r = await track(S!, ...args);
      expect(r.code, args.join(' ')).toBe(code);
      expect(r.err, args.join(' ')).toMatch(why);
      expect(r.out).toBe('');
    }
    expect(await judgements()).toEqual([]);
    expect(unplanned(await doctor()).count).toBe(2);

    const ok = await track(S!, 'link-merge', orphan.slice(0, 8), 'slice-one', '--reason', reason);
    expect(ok.err).toBe('');
    expect(ok.code).toBe(0);
    expect(ok.out).toBe(`merge ${orphan.slice(0, 8)} linked to slice-one\n`);
    expect((await judgements()).map((j) => ({ ...j, by: undefined }))).toEqual([{ sha: orphan, verdict: 'link', slug: 'slice-one', note: reason, by: undefined }]);
    const d1 = await doctor();
    expect(unplanned(d1).lines.map((l) => l.id)).toEqual([plain.slice(0, 8)]);

    // the second form: no work item, on purpose
    const none = await track(S!, 'link-merge', plain, '--none', '--reason', 'plain integration merge');
    expect(none.code).toBe(0);
    expect(none.out).toBe(`merge ${plain.slice(0, 8)} marked as having no work item, on purpose\n`);
    expect(unplanned(await doctor()).count).toBe(0);

    // a merge that has a link (or a mark) is refused a second time, whoever asks
    const again = await track(S!, 'link-merge', orphan.slice(0, 8), 'slice-two', '--reason', 'x');
    expect(again.code).toBe(1);
    expect(again.err).toMatch(/already linked to work slice-one by hand/);
    const againNone = await track(S!, 'link-merge', plain.slice(0, 8), 'slice-two', '--reason', 'x');
    expect(againNone.code).toBe(1);
    expect(againNone.err).toMatch(/already marked as having no work item, on purpose/);
  });

  it('doctor and link-merge agree on "has a work item": every merge doctor lists can be cleared, every merge it does not list is refused as having one', async () => {
    // merges that name their work on the merge commit itself; the work item has a MERGED_BY for one of them only (the sync makes one per work and branch)
    const own: string[] = [];
    for (const n of [1, 2, 3]) {
      R.git('checkout', '-q', '-b', `own-${n}`, 'main');
      R.commit(n === 3 ? 'chore: no trailer on the branch commit' : msg('feat: branch commit', 'Work: slice-one'), { [`own-${n}.txt`]: '1\n' });
      R.git('checkout', '-q', 'main');
      own.push(R.merge(`own-${n}`, msg(`merge(x): own ${n}`, 'Work: slice-one')));
    }
    await start();
    const d = await doctor();
    const listed = unplanned(d).lines.map((l) => l.id!).sort();
    expect(listed).toEqual([orphan.slice(0, 8), plain.slice(0, 8)].sort()); // the three with their own Work: line and the planned branch are not listed
    const withEdge = await rows(`MATCH (:Work)-[:MERGED_BY]->(c:Commit) WHERE c.sha IN $own RETURN count(DISTINCT c) AS n`, { own });
    expect(withEdge[0]!['n']).toBeLessThan(3); // at least one has FOR_WORK and no MERGED_BY: the shape of the live defect
    // every merge the doctor does not list is refused by link-merge, with the work item named
    for (const sha of [...own, planned]) {
      const r = await track(S!, 'link-merge', sha.slice(0, 8), 'slice-one', '--reason', 'x');
      expect(r.code, sha).toBe(1);
      expect(r.err, sha).toMatch(/already has a work item \(slice-/);
    }
    // every merge it lists can be cleared: with a slug, or with --none
    let i = 0;
    for (const id of unplanned(d).lines.map((l) => l.id!)) {
      const r = await track(S!, 'link-merge', id, ...(i++ % 2 === 0 ? ['slice-one'] : ['--none']), '--reason', 'cleared by the agreement test');
      expect(r.code, `${id}: ${r.err}`).toBe(0);
    }
    expect(unplanned(await doctor()).count).toBe(0);
  });

  it('dragsilk code and dragsilk show list the merge as linked by hand; a sync twice leaves one judgement and one commit', async () => {
    await start();
    await S!.srv.jobs.syncNow();
    expect((await track(S!, 'link-merge', orphan.slice(0, 8), 'slice-one', '--reason', 'integration merge of the orphan branch')).code).toBe(0);
    await track(S!, 'link-merge', plain.slice(0, 8), '--none', '--reason', 'plain integration merge');
    const before = await track(S!, 'code', 'slice-one');
    await S!.srv.jobs.syncNow();
    await S!.srv.jobs.syncNow();
    const code = await track(S!, 'code', 'slice-one');
    expect(code.code).toBe(0);
    expect(code.out).toMatch(/^slice-one \(work\): \d+ files in 3 commits/); // the two with a Work: line and the merge
    expect(code.out).toContain('Merges linked by hand (1; they carry no Work: line):');
    expect(code.out).toMatch(new RegExp(`${orphan.slice(0, 8)} \\[linked by hand\\] Merge branch 'orphan-branch' \\(into main\\): .*, \\d{4}-\\d\\d-\\d\\d: integration merge of the orphan branch`));
    expect(code.out).not.toContain(plain.slice(0, 8)); // a mark with no work item belongs to no work
    expect(before.out).toContain('Merges linked by hand (1');
    const show = await track(S!, 'show', 'slice-one');
    expect(show.out).toContain('Merges linked by hand (1');
    expect(show.out).toContain('[linked by hand]');
    const json = JSON.parse((await track(S!, 'show', 'slice-one', '--json')).out) as { merges_linked_by_hand: { sha: string; work: string; reason: string }[] };
    expect(json.merges_linked_by_hand).toMatchObject([{ sha: orphan, work: 'slice-one', reason: 'integration merge of the orphan branch' }]);
    expect((await judgements()).length).toBe(2);
    expect(await rows(`MATCH (c:Commit {sha: $s}) RETURN count(c) AS n`, { s: orphan })).toEqual([{ n: 1 }]);
    expect(await rows(`MATCH (:Commit {sha: $s})-[r]-() WHERE type(r) = 'FOR_WORK' RETURN count(r) AS n`, { s: orphan })).toEqual([{ n: 0 }]); // nothing is written to the cache
  });

  it('the judgement is in the export and survives a restore into an empty database and a fresh sync', async () => {
    const home = tmp('tracker-home-');
    S = await startTestServer({ home, config: { repo: R.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: R.dir }], code_reference: 'main' } });
    await S.srv.jobs.syncNow();
    expect((await track(S, 'link-merge', orphan.slice(0, 8), 'slice-one', '--reason', 'integration merge of the orphan branch')).code).toBe(0);
    expect((await track(S, 'link-merge', plain.slice(0, 8), '--none', '--reason', 'plain integration merge')).code).toBe(0);
    expect((await trackEnv(S, dbEnv(), 'export')).code).toBe(0);
    const file = join(home, 'export', 'graph.jsonl');
    const exported = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const mine = exported.filter((l) => l.includes('"merge-work"'));
    expect(mine).toHaveLength(2);
    expect(mine.join('\n')).toContain(orphan);
    expect(mine.join('\n')).toContain('slice-one');
    expect(exported.some((l) => l.includes('"Commit"'))).toBe(false); // the cache is not exported
    const env = { url: S.url, home: S.home, data: S.data, config: S.config };
    await S.close();
    S = null;

    const db: RestoreDb = await startRestoreDb();
    try {
      const r = await track(env, 'restore-graph', file, '--into', db.uri, '--yes-this-database', '--password-file', db.passwordFile);
      expect(r.err).toBe('');
      expect(r.code).toBe(0);
      S2 = await startTestServer({ neo: { uri: db.uri, user: db.user, password: db.password }, config: { repo: R.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: R.dir }], code_reference: 'main' } });
      // before any sync the cache is empty, and show still lists the link (from the judgement)
      const early = await track(S2, 'show', 'slice-one');
      expect(early.out).toContain(`${orphan.slice(0, 8)} [linked by hand] (commit not in the cache yet)`);
      const d = await doctor(S2);
      expect(unplanned(d).count).toBe(0);
      await S2.srv.jobs.syncNow();
      const late = await track(S2, 'show', 'slice-one');
      expect(late.out).toContain(`${orphan.slice(0, 8)} [linked by hand] Merge branch 'orphan-branch'`);
      expect(late.out.match(/\[linked by hand\]/g)).toHaveLength(1);
      const code = await track(S2, 'code', 'slice-one');
      expect(code.out).toMatch(/in 3 commits/);
      // the restored database holds one judgement of each, not two
      const { makeDriver } = await import('../src/db/driver.ts');
      const driver = makeDriver(db.uri, { user: db.user, password: db.password });
      try {
        const s = driver.session();
        try {
          expect((await s.run(`MATCH (j:Judgement {kind: 'merge-work'}) RETURN count(j) AS n`)).records[0]!.get('n').toNumber()).toBe(2);
        } finally {
          await s.close();
        }
      } finally {
        await driver.close();
      }
    } finally {
      await db.remove();
    }
  });

  it('refuses a reason that is too long, a repository that is not configured and an abbreviation that is too short; the owner\'s call is kept under the owner\'s name', async () => {
    await start();
    await S!.srv.jobs.syncNow();
    const long = await track(S!, 'link-merge', orphan.slice(0, 8), 'slice-one', '--reason', 'x'.repeat(501));
    expect(long.code).toBe(1);
    expect(long.err).toMatch(/at most 500 characters/);
    const repo = await track(S!, 'link-merge', orphan.slice(0, 8), 'slice-one', '--reason', 'x', '--repo', 'nowhere');
    expect(repo.code).toBe(1);
    expect(repo.err).toMatch(/"nowhere" is not a repository the tracker reads/);
    const short = await track(S!, 'link-merge', orphan.slice(0, 5), 'slice-one', '--reason', 'x');
    expect(short.code).toBe(64);
    // an owner's call can be undone (the judgement is removed); an agent's cannot
    const res = await linkMerge(S!.srv.app, { commit: orphan, work: 'slice-two', reason: 'by the owner', caller: { by: 'owner' } });
    expect(res.ok).toBe(true);
    expect((await judgements()).map((j) => j['slug'])).toEqual(['slice-two']);
    expect((await judgements()).map((j) => j['by'])).toEqual(['owner']);
  });

  it('while the tracker is away the call is queued (not refused) and replays once it is back', async () => {
    const home = tmp('tracker-home-');
    const data = join(tmp(), 'data');
    const config = join(tmp(), 'c.json');
    writeFileSync(config, JSON.stringify({ next_w: 140, port: 4601 }));
    const down = { url: `http://127.0.0.1:${TEST_PORTS.down}`, home, data, config };
    const r = await track(down, 'link-merge', orphan.slice(0, 8), 'slice-one', '--reason', 'integration merge');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^QUEUED link-merge [0-9a-f]{8} slice-one \(outbox: 1 waiting/);
    expect(existsSync(join(home, 'outbox', 'refused.jsonl')) ? lines(join(home, 'outbox', 'refused.jsonl')) : []).toEqual([]);
    const waiting = lines(join(home, 'outbox', 'calls.jsonl')) as { mutation: string; variables: Record<string, unknown> }[];
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ mutation: 'linkMerge', variables: { commit: orphan.slice(0, 8), work: 'slice-one', reason: 'integration merge' } });
    // the tracker has read the repository meanwhile (the commit is known), then comes up on the same home: the saved call is sent
    const cfg = { repo: R.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: R.dir }], code_reference: 'main' };
    const first = await startTestServer({ config: cfg });
    await first.srv.jobs.syncNow();
    await first.close();
    S = await startTestServer({ home, data, config: cfg });
    const replay = await trackEnv(S, {}, 'outbox', '--replay');
    expect(replay.code, replay.err).toBe(0);
    expect(existsSync(join(home, 'outbox', 'refused.jsonl')) ? lines(join(home, 'outbox', 'refused.jsonl')) : []).toEqual([]);
    expect(lines(join(home, 'outbox', 'calls.jsonl'))).toEqual([]);
    expect((await judgements()).map((j) => j['sha'])).toEqual([orphan]);
  });
});
