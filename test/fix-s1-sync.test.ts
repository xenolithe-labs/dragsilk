// Round 4 fix round S1: the findings that need the graph (H2 sync, M2, L4, L5, I6, I8, L7 doctor lines, the card marker
// pass, F14, M3 in `dragsilk` output, and the catch-up after a rebase). Scratch repositories, throwaway database.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runQuery } from '../src/cli/client.ts';
import { addEvidence, comment } from '../src/graph/evidence.ts';
import { bugCode, codeMarker, markersIdle, markerStats } from '../src/graph/code-check.ts';
import { commentAlso, commentAlsoRemove, linkBugFile, recheckBugFile, removeExpectedArea, setExpectedArea, unlinkBugFile } from '../src/graph/code-links.ts';
import { buildDoctor } from '../src/graph/doctor.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { must } from './graph/kit.ts';
import { ROOT, bugText, cleanup, putBug, startTestServer, track, type TestServer } from './helpers.ts';
import { farCommit, msg, scratchRepo, type Scratch } from './git-fixture.ts';
import { readFileSync } from 'node:fs';

const BUG = 'BUG-20261201-one-thing';
const BUG2 = 'BUG-20261202-other-thing';
const OWNER = { by: 'owner' };
const AGENT = { by: 'builder' };
const OWNER_WINS = /only the owner can change the owner's judgement; ask the owner: dragsilk ask/;

let g: Graph;
let S: TestServer | null = null;
let R: Scratch;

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
  await g.cypher(`CREATE (:Release:Record {id: '0.8.0', uid: 'release:0.8.0', title: 'Release 0.8.0', status: 'in-progress', position: 1.0})`);
  R = scratchRepo({ 'README.md': 'root\n' }, 'chore: root');
});

const lines = (n: number, over: Record<number, string> = {}): string => Array.from({ length: n }, (_, i) => over[i + 1] ?? `line ${i + 1}`).join('\n') + '\n';
const rows = (cypher: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>[]> => g.cypher(cypher, params);
const n = async (cypher: string, params: Record<string, unknown> = {}): Promise<number> => Number((await rows(cypher, params))[0]!['n']);
const work = (id: string): Promise<unknown> => must(g, 'newWork', { id, title: `Work ${id}`, release: '0.8.0' }, 'orchestrator');
async function start(repos: { name: string; path: string }[] = [{ name: 'acme-app', path: R.dir }], over: Record<string, unknown> = {}): Promise<TestServer> {
  S = await startTestServer({ config: { repo: R.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos, code_reference: 'main', ...over } });
  return S;
}
const sync = (): Promise<string> => S!.srv.jobs.syncNow();
const app = () => S!.srv.app;

describe('H2: a far-dated commit does not stop the repository', () => {
  it('it is stored with no date, flagged, listed by the doctor, and the commits after it are read', async () => {
    await work('slice-one');
    const a = R.commit(msg('feat: a', 'Work: slice-one'), { 'a.txt': '1\n' });
    const far = farCommit(R, a, msg('fix: far future', 'Work: slice-one'));
    const b = R.commit(msg('feat: b', 'Work: slice-one'), { 'b.txt': '1\n' });
    await start();
    const text = await sync();
    expect(text).not.toMatch(/acme-app skipped/);
    expect(text).toMatch(/acme-app \d+ new commits read, 3 tracked/);
    expect(await rows(`MATCH (c:Commit {sha: $s}) RETURN c.at IS NULL AS noDate, c.dateBad AS bad`, { s: far })).toEqual([{ noDate: true, bad: true }]);
    expect(await n(`MATCH (c:Commit {sha: $s}) RETURN count(c) AS n`, { s: b })).toBe(1);
    expect(await n(`MATCH (r:Repository {id: 'acme-app'}) WHERE r.tips IS NOT NULL RETURN count(r) AS n`)).toBe(1); // the cursor moved
    const d = await buildDoctor(app());
    const list = d.lists.find((l) => l.key === 'commit-date-out-of-range')!;
    expect(list.lines.map((l) => l.text).join('\n')).toContain(far.slice(0, 8));
    expect(list.information).toBe(true);
  });
});

describe('M2: --since writes no hole and a bad one stops only its repository', () => {
  it('a --since on a first import leaves the cursor alone: the next plain sync reads the commits below it; with a cursor, --since is not applied', async () => {
    await work('slice-one');
    const c1 = R.commit(msg('feat: one', 'Work: slice-one'), { '1.txt': '1\n' });
    const c2 = R.commit(msg('feat: two', 'Work: slice-one'), { '2.txt': '1\n' });
    const c3 = R.commit(msg('feat: three', 'Work: slice-one'), { '3.txt': '1\n' });
    await start();
    expect((await track(S!, 'sync', '--since', c2.slice(0, 10))).code).toBe(0);
    expect((await rows(`MATCH (c:Commit {workSlug: 'slice-one'}) RETURN c.sha AS s`)).map((r) => r['s'])).toEqual([c3]);
    expect(await n(`MATCH (r:Repository {id: 'acme-app'}) WHERE r.tips IS NOT NULL AND r.tips <> '{}' RETURN count(r) AS n`)).toBe(0); // no cursor was written
    await sync();
    expect(new Set((await rows(`MATCH (c:Commit {workSlug: 'slice-one'}) RETURN c.sha AS s`)).map((r) => r['s']))).toEqual(new Set([c1, c2, c3])); // no hole
    // with a cursor, a recent --since would hide c4 and c5 for good: it is not applied
    const c4 = R.commit(msg('feat: four', 'Work: slice-one'), { '4.txt': '1\n' });
    const c5 = R.commit(msg('feat: five', 'Work: slice-one'), { '5.txt': '1\n' });
    await track(S!, 'sync', '--since', c5.slice(0, 10));
    expect(new Set((await rows(`MATCH (c:Commit {workSlug: 'slice-one'}) RETURN c.sha AS s`)).map((r) => r['s']))).toEqual(new Set([c1, c2, c3, c4, c5]));
  });

  it('a --since that the first repository lacks does not stop the second one', async () => {
    await work('slice-one');
    const B = scratchRepo({ 'README.md': 'b\n' }, 'chore: root b');
    const a1 = R.commit(msg('feat: one', 'Work: slice-one'), { '1.txt': '1\n' });
    const a2 = R.commit(msg('feat: two', 'Work: slice-one'), { '2.txt': '1\n' });
    await start([{ name: 'other', path: B.dir }, { name: 'acme-app', path: R.dir }]);
    const r = await track(S!, 'sync', '--since', a1.slice(0, 10));
    expect(r.out + r.err).toMatch(/other skipped \(other has no commit/);
    expect((await rows(`MATCH (c:Commit {workSlug: 'slice-one'}) RETURN c.sha AS s`)).map((x) => x['s'])).toEqual([a2]);
  });
});

describe('catch-up after a rebase: one sync finds every commit', () => {
  it('30 rewritten commits that carry trailers are all read by one sync', async () => {
    await work('slice-one');
    const base = R.commit(msg('feat: base', 'Work: slice-one'), { 'base.txt': '1\n' });
    R.git('checkout', '-q', '-b', 'topic');
    for (let i = 0; i < 30; i++) R.commit(msg(`feat: topic ${i}`, 'Work: slice-one'), { [`t/${i}.txt`]: '1\n' });
    await start();
    await sync();
    expect(await n(`MATCH (c:Commit {workSlug: 'slice-one'}) RETURN count(c) AS n`)).toBe(31);
    R.git('checkout', '-q', 'main');
    R.commit(msg('feat: main moved', 'Work: slice-one'), { 'm.txt': '1\n' });
    R.git('checkout', '-q', 'topic');
    R.git('rebase', 'main');
    const rewritten = R.git('rev-list', `main..topic`).split('\n');
    expect(rewritten).toHaveLength(30);
    expect(rewritten).not.toContain(base);
    await sync();
    const have = new Set((await rows(`MATCH (c:Commit {workSlug: 'slice-one'}) RETURN c.sha AS s`)).map((r) => String(r['s'])));
    for (const sha of rewritten) expect(have.has(sha), sha).toBe(true);
  });
});

describe('L4: the owner\'s judgement wins', () => {
  async function seed(): Promise<void> {
    R.commit('chore: code', { 'src/a.ts': lines(40), 'src/b.ts': lines(10) });
    await g.cypher(`CREATE (:Bug:Record {id: $b, uid: 'bug:' + $b, title: 'A bug', status: 'open', severity: 'major', effectiveSeverity: 'major', kind: 'product', area: 'app'})`, { b: BUG });
    await g.cypher(`CREATE (:Bug:Record {id: $b, uid: 'bug:' + $b, title: 'Another', status: 'open', severity: 'major', effectiveSeverity: 'major', kind: 'product', area: 'app'})`, { b: BUG2 });
    await start();
  }

  it('an agent cannot overwrite, remove or re-check what the owner linked; the owner can change an agent\'s', async () => {
    await seed();
    await linkBugFile(app(), { id: BUG, path: 'src/a.ts', lines: '1-5', confirmed: true, caller: OWNER });
    await expect(linkBugFile(app(), { id: BUG, path: 'src/a.ts', lines: '1-5', caller: AGENT })).rejects.toThrow(OWNER_WINS);
    await expect(unlinkBugFile(app(), { id: BUG, path: 'src/a.ts', caller: AGENT })).rejects.toThrow(OWNER_WINS);
    expect(await rows(`MATCH (j:Judgement {kind: 'bug-file', path: 'src/a.ts'}) RETURN j.by AS by, j.confidence AS c`)).toEqual([{ by: 'owner', c: 'confirmed' }]);
    await recheckBugFile(app(), { id: BUG, path: 'src/a.ts', caller: OWNER });
    await expect(recheckBugFile(app(), { id: BUG, path: 'src/a.ts', caller: AGENT })).rejects.toThrow(OWNER_WINS);
    // the owner removes a link: an agent cannot link it back
    await unlinkBugFile(app(), { id: BUG, path: 'src/a.ts', caller: OWNER });
    await expect(linkBugFile(app(), { id: BUG, path: 'src/a.ts', caller: AGENT })).rejects.toThrow(OWNER_WINS);
    // an agent's own link: the owner may confirm and remove it, other agents may change it
    await linkBugFile(app(), { id: BUG, path: 'src/b.ts', caller: AGENT });
    await linkBugFile(app(), { id: BUG, path: 'src/b.ts', confirmed: true, caller: { by: 'builder-2' } });
    await linkBugFile(app(), { id: BUG, path: 'src/b.ts', confirmed: true, caller: OWNER });
    await unlinkBugFile(app(), { id: BUG, path: 'src/b.ts', caller: OWNER });
  });

  it('expected areas and also-about links of the owner are the same', async () => {
    await seed();
    await must(g, 'addItem', { title: 'The item', release: '0.8.0' });
    const item = (await rows(`MATCH (i:Item) RETURN i.id AS id`))[0]!['id'] as string;
    await setExpectedArea(app(), { id: item, area: 'src/', caller: OWNER });
    await expect(removeExpectedArea(app(), { id: item, area: 'src/', caller: AGENT })).rejects.toThrow(OWNER_WINS);
    await expect(setExpectedArea(app(), { id: item, area: 'src/', caller: AGENT })).rejects.toThrow(OWNER_WINS);
    await setExpectedArea(app(), { id: item, area: 'lib/', caller: AGENT });
    await removeExpectedArea(app(), { id: item, area: 'lib/', caller: OWNER });
    // comments: the owner's comment names BUG2 by hand; an agent cannot take it off, the owner can
    const cm = (await comment(app(), { id: BUG, text: 'about it', also: [BUG2], caller: OWNER })).id!;
    await expect(commentAlsoRemove(app(), { id: cm, target: BUG2, caller: AGENT })).rejects.toThrow(OWNER_WINS);
    await commentAlsoRemove(app(), { id: cm, target: BUG2, caller: OWNER });
    await commentAlso(app(), { id: cm, target: BUG2, caller: AGENT });
    await commentAlsoRemove(app(), { id: cm, target: BUG2, caller: AGENT }); // an agent's own link: an agent may remove it
    expect(await n(`MATCH (:Comment {id: $id})-[r:ALSO_ABOUT]->() WHERE coalesce(r.removed, false) = false RETURN count(r) AS n`, { id: cm })).toBe(0);
  });
});

describe('L5: only the first 50 distinct id candidates of a comment are looked up', () => {
  it('a real id after 60 unknown ones is not linked; one before them is', async () => {
    await g.cypher(`CREATE (:Bug:Record {id: $b, uid: 'bug:' + $b, title: 'A bug', status: 'open', severity: 'major', effectiveSeverity: 'major', kind: 'product', area: 'app'})`, { b: BUG });
    await g.cypher(`CREATE (:Bug:Record {id: $b, uid: 'bug:' + $b, title: 'Another', status: 'open', severity: 'major', effectiveSeverity: 'major', kind: 'product', area: 'app'})`, { b: BUG2 });
    const noise = Array.from({ length: 60 }, (_, i) => `BUG-20260101-nope${i}`).join(' ');
    const first = (await must(g, 'comment', { id: BUG, text: `${BUG2} ${noise}` })).id!;
    const last = (await must(g, 'comment', { id: BUG, text: `${noise} ${BUG2}` })).id!;
    const also = (id: string): Promise<number> => n(`MATCH (:Comment {id: $id})-[r:ALSO_ABOUT]->(:Bug {id: $b}) RETURN count(r) AS n`, { id, b: BUG2 });
    expect(await also(first)).toBe(1);
    expect(await also(last)).toBe(0);
  });
});

describe('I6, L7: a judgement of a repository that is no longer configured', () => {
  it('the bug still reads (the link is unchecked), the doctor lists it with a quoted command', async () => {
    const hostile = 'src/a;touch pwn;.ts';
    R.commit('chore: code', { [hostile]: lines(10) });
    await g.cypher(`CREATE (:Bug:Record {id: $b, uid: 'bug:' + $b, title: 'A bug', status: 'open', severity: 'major', effectiveSeverity: 'major', kind: 'product', area: 'app'})`, { b: BUG });
    await start();
    await linkBugFile(app(), { id: BUG, path: hostile, caller: AGENT });
    await S!.close();
    const other = scratchRepo();
    await start([{ name: 'elsewhere', path: other.dir }]);
    const c = (await bugCode(app(), { id: BUG })) as { links: { path: string; state: string }[] };
    expect(c.links).toMatchObject([{ path: hostile, state: 'unchecked' }]);
    const d = await buildDoctor(app());
    const list = d.lists.find((l) => l.key === 'judgement-repo-missing')!;
    expect(list.lines).toHaveLength(1);
    expect(list.lines[0]!.command).toBe(`dragsilk bug-file '${BUG}' '${hostile}' --remove`);
  });
});

describe('I8: undo restores `at` as a datetime', () => {
  it('after an undo of an also-about removal the edge\'s at is a datetime again', async () => {
    await g.cypher(`CREATE (:Bug:Record {id: $b, uid: 'bug:' + $b, title: 'A bug', status: 'open', severity: 'major', effectiveSeverity: 'major', kind: 'product', area: 'app'})`, { b: BUG });
    await g.cypher(`CREATE (:Bug:Record {id: $b, uid: 'bug:' + $b, title: 'Another', status: 'open', severity: 'major', effectiveSeverity: 'major', kind: 'product', area: 'app'})`, { b: BUG2 });
    const cm = (await must(g, 'comment', { id: BUG, text: 'x', also: [BUG2] })).id!;
    const removed = await must(g, 'commentAlsoRemove', { id: cm, target: BUG2 });
    await must(g, 'undo', { ownerN: removed.change!.ownerN });
    expect(await rows(`MATCH (:Comment {id: $id})-[r:ALSO_ABOUT]->(:Bug {id: $b}) RETURN r.at IS :: ZONED DATETIME AS dt, r.source AS s`, { id: cm, b: BUG2 })).toEqual([{ dt: true, s: 'person' }]);
  });
});

describe('card markers: one background pass per tip move', () => {
  it('"checking" until the pass is done; one batched log, exact checks only for bugs whose file is in it; a sync that finds nothing starts no pass', async () => {
    const files: Record<string, string> = {};
    for (let i = 1; i <= 6; i++) files[`src/f${i}.ts`] = lines(30);
    R.commit('chore: code', files);
    const ids = Array.from({ length: 6 }, (_, i) => `BUG-2026120${i + 1}-bug-${i + 1}`);
    const bugsAt: Record<string, string> = {};
    for (const [i, id] of ids.entries()) {
      const t = bugText(id).replace('Something.', `It breaks in \`src/f${i + 1}.ts\`.`);
      bugsAt[`docs/bugs/${id}.md`] = t;
      putBug(R.dir, '.', id, t);
    }
    R.commit('chore: log the bugs', bugsAt);
    await start();
    await sync();
    expect(await codeMarker(app(), ids[1]!)).toBe('checking');
    await markersIdle(app());
    for (const id of ids) expect(await codeMarker(app(), id), id).toBeNull();
    expect(markerStats(app())).toMatchObject({ passes: 1, exactChecks: 0 });
    // one file changes: one batched log, one exact check, the others stay clear
    R.commit('chore: touch f2', { 'src/f2.ts': lines(30, { 4: 'edited' }) });
    await sync();
    expect(await codeMarker(app(), ids[1]!)).toBe('checking');
    await markersIdle(app());
    expect(await codeMarker(app(), ids[1]!)).toBe('elsewhere');
    for (const id of ids.filter((_, i) => i !== 1)) expect(await codeMarker(app(), id), id).toBeNull();
    const st = markerStats(app());
    expect(st).toMatchObject({ passes: 2, exactChecks: 1 });
    expect(st.batchedLogs).toBeLessThanOrEqual(2); // one per pass, however many bugs
    // a sync with nothing new does not start another pass
    await sync();
    expect(await codeMarker(app(), ids[1]!)).toBe('elsewhere');
    await markersIdle(app());
    expect(markerStats(app()).passes).toBe(2);
  });
});

describe('F14: an owner comment and an owner picture are unread owner changes', () => {
  it('both carry an owner number, are not picked up, and are in the pending query and in History', async () => {
    await g.cypher(`CREATE (:Bug:Record {id: $b, uid: 'bug:' + $b, title: 'A bug', status: 'open', severity: 'major', effectiveSeverity: 'major', kind: 'product', area: 'app'})`, { b: BUG });
    await start();
    mkdirSync(join(S!.data, 'evidence', 'files'), { recursive: true });
    writeFileSync(join(S!.data, 'evidence', 'files', 'shot.png'), 'png-bytes!');
    const c = await comment(app(), { id: BUG, text: 'the owner says', caller: OWNER });
    const p = await addEvidence(app(), { file: 'shot.png', kind: 'picture', title: 'What I saw', bytes: 10, links: [BUG], role: 'before', caller: OWNER });
    expect(c.change?.ownerN).toBeTypeOf('number');
    expect(p.change?.ownerN).toBeTypeOf('number');
    const pending = readFileSync(join(ROOT, 'graphql/queries/owner-changes-pending.graphql'), 'utf8');
    const hist = readFileSync(join(ROOT, 'graphql/queries/history.graphql'), 'utf8');
    const pend = (await runQuery<{ ownerChanges: { ownerN: number; action: string }[] }>(S!.url, pending)).ownerChanges;
    expect(pend.map((x) => x.action)).toEqual(expect.arrayContaining(['comment', 'evidence.add']));
    const h = (await runQuery<{ ownerHistory: { ownerN: number; action: string; acknowledged: boolean }[] }>(S!.url, hist, {})).ownerHistory;
    const mine = h.filter((x) => x.action === 'comment' || x.action === 'evidence.add');
    expect(mine).toHaveLength(2);
    expect(mine.every((x) => x.acknowledged === false && typeof x.ownerN === 'number')).toBe(true);
  });
});

describe('M3: the terminal shows no escape sequence from a bug file', () => {
  it('dragsilk list bugs prints a title with ESC and BEL in it without them', async () => {
    const t = bugText(BUG, { title: 'Evil \u001b]0;pwned\u0007 title ‮gnp' });
    putBug(R.dir, '.', BUG, t);
    R.commit('chore: the bug', { [`docs/bugs/${BUG}.md`]: t });
    await start();
    await sync();
    const r = await track(S!, 'list', 'bugs');
    expect(r.out).toContain('Evil');
    expect(r.out + r.err).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮]/);
  });
});
