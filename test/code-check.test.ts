// The code check through the tracker: `bugCode` and `recordCode` on a server that reads a scratch repository (design note
// 2.2a R3, R4, R5 and section 10: first seen at an uncommitted bug file, a fixed bug, the fix on the branch, the card
// marker). The git half alone is in test/changed-since.test.ts. R6 (doctor, for information) is covered by
// test/doctor.test.ts. Nothing here reads the real Acme App repository.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runQuery, sendMutation } from '../src/cli/client.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { must, releases } from './graph/kit.ts';
import { ROOT, bugText, cleanup, putBug, startTestServer, type TestServer } from './helpers.ts';
import { msg, scratchRepo, type Scratch } from './git-fixture.ts';

const BUG_CODE = readFileSync(join(ROOT, 'graphql/queries/bug-code.graphql'), 'utf8');
const RECORD_CODE = readFileSync(join(ROOT, 'graphql/queries/record-code.graphql'), 'utf8');

interface Commit { sha: string; subject: string; row: string }
interface Link { path: string; nowAt: string | null; confidence: string; source: string; lines: string | null; symbol: string | null; observedAt: string | null; state: string; fixChangedIt: boolean; inConfirmed: boolean; recheckedAt: string | null; commits: Commit[] }
interface BugCode { id: string; checking: boolean; note: string | null; comparison: { repo: string; name: string; tip: string } | null; firstSeenHead: string | null; linesChanged: number; changedElsewhere: number; fixOnBranch: string | null; links: Link[] }

let g: Graph;
let S: TestServer | null = null;
let R: Scratch;
const BUG = 'BUG-20261201-one-thing';
const BUG2 = 'BUG-20261202-other-thing';
const BUG3 = 'BUG-20261203-third-thing';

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

const lines = (n: number, over: Record<number, string> = {}): string => Array.from({ length: n }, (_, i) => over[i + 1] ?? `line ${i + 1}`).join('\n') + '\n';
async function start(over: Record<string, unknown> = {}): Promise<TestServer> {
  S = await startTestServer({ config: { repo: R.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: R.dir }], code_reference: 'main', ...over } });
  return S;
}
const sync = (): Promise<string> => S!.srv.jobs.syncNow();
const code = async (id: string): Promise<BugCode> => (await runQuery<{ bugCode: BugCode }>(S!.url, BUG_CODE, { id })).bugCode;
const byPath = (c: BugCode): Record<string, Link> => Object.fromEntries(c.links.map((l) => [l.path, l]));
const rows = (cypher: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>[]> => g.cypher(cypher, params);
const n = async (cypher: string, params: Record<string, unknown> = {}): Promise<number> => Number((await rows(cypher, params))[0]!['n']);
const bugRow = async (id: string): Promise<Record<string, unknown>> => (await rows(`MATCH (b:Bug {id: $id}) RETURN b.status AS status, b.severity AS severity, b.effectiveSeverity AS eff`, { id }))[0]!;
/** Commit the bug file with the text naming `names`, as the bug README says: in the change that found it. */
const logBug = (id: string, names: string, o: { status?: string; fixedIn?: string } = {}): string => {
  const text = bugText(id, { status: o.status ?? 'open', ...(o.fixedIn ? { extra: ` ${o.fixedIn}` } : {}) }).replace('Something.', names);
  return R.commit('chore: log the bug', { [`docs/bugs/${id}.md`]: text });
};

describe('R3: "the file changed" is not "the bug is fixed"', () => {
  it('a fix that changes other files: status and severity are unchanged, the suspected link stays suspected, the fix files are confirmed, both lists are shown', async () => {
    R.commit('chore: code', { 'src/a.ts': lines(40), 'src/other.ts': lines(10) });
    logBug(BUG, 'It breaks in `src/a.ts`.');
    const fix = R.commit('fix: the real cause is elsewhere', { 'src/other.ts': lines(10, { 3: 'fixed' }) });
    logBug(BUG, 'It breaks in `src/a.ts`.', { status: 'fixed', fixedIn: fix.slice(0, 9) });
    await start();
    await sync();
    const before = await bugRow(BUG);
    expect(before).toMatchObject({ status: 'fixed', severity: 'major' });
    const c = await code(BUG);
    expect(c.comparison).toEqual({ repo: 'acme-app', name: 'main', tip: R.tipOf('main') });
    expect(c.links.map((l) => [l.path, l.confidence, l.source]).sort()).toEqual([['src/a.ts', 'suspected', 'bug-text'], ['src/other.ts', 'confirmed', 'fix']]);
    expect(byPath(c)['src/a.ts']).toMatchObject({ state: 'current', fixChangedIt: false });
    expect(c.fixOnBranch).toEqual(expect.any(String));
    expect(c.fixOnBranch).toMatch(new RegExp(fix.slice(0, 7)));
    expect(await bugRow(BUG)).toEqual(before);
  });

  it('an open bug whose file changed: the check prompts, the banner counts lines and elsewhere apart, and nothing is written: no status, no severity, no Change, no node, no edge', async () => {
    R.commit('chore: code', { 'src/a.ts': lines(40), 'src/b.ts': lines(30) });
    logBug(BUG2, 'It breaks in `src/a.ts:10-20` and in `src/b.ts`.');
    const e1 = R.commit('fix: inside the lines', { 'src/a.ts': lines(40, { 15: 'edited' }) });
    const e2 = R.commit('fix: another file', { 'src/b.ts': lines(30, { 1: 'edited' }) });
    await start();
    await sync();
    const before = { bug: await bugRow(BUG2), nodes: await n(`MATCH (x) RETURN count(x) AS n`), edges: await n(`MATCH ()-[r]->() RETURN count(r) AS n`), changes: await n(`MATCH (x:Change) RETURN count(x) AS n`) };
    const c = await code(BUG2);
    expect(c).toMatchObject({ checking: false, linesChanged: 1, changedElsewhere: 1 });
    const l = byPath(c);
    expect(l['src/a.ts']).toMatchObject({ state: 'lines-changed', lines: '10-20' });
    expect(l['src/a.ts']!.commits).toEqual([expect.objectContaining({ sha: e1, subject: 'fix: inside the lines', row: 'landed-after' })]);
    expect(l['src/b.ts']).toMatchObject({ state: 'changed-elsewhere' });
    expect(l['src/b.ts']!.commits.map((x) => x.sha)).toEqual([e2]);
    await code(BUG2);
    expect({ bug: await bugRow(BUG2), nodes: await n(`MATCH (x) RETURN count(x) AS n`), edges: await n(`MATCH ()-[r]->() RETURN count(r) AS n`), changes: await n(`MATCH (x:Change) RETURN count(x) AS n`) }).toEqual(before);
    expect(before.bug).toMatchObject({ status: 'open', severity: 'major' });
  });

  it('a fixed bug: its fix commit is labelled "the fix" and does not count in the banner, even when the fix changed the file the bug names', async () => {
    R.commit('chore: code', { 'src/a.ts': lines(40) });
    logBug(BUG3, 'It breaks in `src/a.ts`.');
    const fix = R.commit('fix: the thing', { 'src/a.ts': lines(40, { 5: 'fixed' }) });
    logBug(BUG3, 'It breaks in `src/a.ts`.', { status: 'fixed', fixedIn: fix.slice(0, 9) });
    await start();
    await sync();
    const c = await code(BUG3);
    // G1: the file is both a suspected link (the text names it) and a confirmed one (the fix changed it): both lists hold it, so "listed under Confirmed too" is true
    expect(c.links.map((l) => [l.path, l.confidence, l.inConfirmed]).sort()).toEqual([['src/a.ts', 'confirmed', true], ['src/a.ts', 'suspected', true]]);
    expect(c).toMatchObject({ linesChanged: 0, changedElsewhere: 0 });
    expect(byPath(c)['src/a.ts']!.commits).toEqual([expect.objectContaining({ sha: fix, row: 'the-fix' })]);
    expect(byPath(c)['src/a.ts']).toMatchObject({ fixChangedIt: true });
  });
});

describe('R5: it asks git, so history from before the commit rule works with no commit nodes', () => {
  it('a bug logged at an old commit lists the later commits that touched its file; none of them is a commit node', async () => {
    R.commit('chore: code', { 'src/a.ts': lines(40), 'src/b.ts': lines(5) });
    logBug(BUG, 'It breaks in `src/a.ts`.');
    const c1 = R.commit('chore: plain one', { 'src/a.ts': lines(40, { 1: 'one' }) });
    R.commit('chore: another file', { 'src/b.ts': lines(5, { 1: 'x' }) });
    const c2 = R.commit('chore: plain two', { 'src/a.ts': lines(40, { 1: 'one', 2: 'two' }) });
    const c3 = R.commit('chore: plain three', { 'src/a.ts': lines(40, { 1: 'one', 2: 'two', 3: 'three' }) });
    await start();
    await sync();
    expect(await n(`MATCH (c:Commit) WHERE c.sha IN $s RETURN count(c) AS n`, { s: [c1, c2, c3] })).toBe(0);
    const c = await code(BUG);
    expect(c.links).toHaveLength(1);
    expect(c.links[0]!.commits.map((x) => [x.sha, x.row])).toEqual([[c3, 'landed-after'], [c2, 'landed-after'], [c1, 'landed-after']]);
  });
});

describe('a bug file that is only in a worktree', () => {
  it('is observed at the HEAD it was first seen at (firstSeenHead, shown); later commits to its file are listed; committing the bug file moves nothing', async () => {
    R.commit('chore: code', { 'src/a.ts': lines(40) });
    const head = R.head();
    putBug(R.dir, '.', BUG, bugText(BUG).replace('Something.', 'It breaks in `src/a.ts`.')); // not committed
    await start();
    await sync();
    const edit = R.commit('fix: later', { 'src/a.ts': lines(40, { 1: 'later' }) });
    await sync();
    const c = await code(BUG);
    expect(c.firstSeenHead).toBe(head);
    expect(c.links[0]).toMatchObject({ path: 'src/a.ts', observedAt: head, state: 'changed-elsewhere' });
    expect(c.links[0]!.commits.map((x) => x.sha)).toEqual([edit]);
    R.commit('chore: the bug file is committed', { [`docs/bugs/${BUG}.md`]: bugText(BUG).replace('Something.', 'It breaks in `src/a.ts`.') });
    await sync();
    const after = await code(BUG);
    expect(after.firstSeenHead).toBe(head);
    expect(after.links[0]).toMatchObject({ observedAt: head });
    expect(after.links[0]!.commits.map((x) => x.sha)).toEqual([edit]);
  });
});

describe('the fix on the branch', () => {
  it('a fix commit that is not in main but whose patch is (cherry-picked) is "on the branch"; a fix that is nowhere says nothing', async () => {
    R.commit('chore: code', { 'src/a.ts': lines(40) });
    logBug(BUG, 'It breaks in `src/a.ts`.');
    const base = R.head();
    R.git('checkout', '-q', '-b', 'fix/the-thing');
    const fix = R.commit('fix: on a side branch', { 'src/a.ts': lines(40, { 5: 'fixed' }) });
    R.git('checkout', '-q', 'main');
    R.commit('chore: main moves, so the copy gets another parent and another id', { 'z.txt': '1\n' });
    R.git('cherry-pick', fix);
    const copy = R.head();
    logBug(BUG, 'It breaks in `src/a.ts`.', { status: 'fixed', fixedIn: fix.slice(0, 9) });
    R.git('checkout', '-q', '-b', 'fix/lost', base);
    const lost = R.commit('fix: never merged', { 'src/c.ts': lines(3) });
    R.git('checkout', '-q', 'main');
    logBug(BUG2, 'It breaks in `src/a.ts`.', { status: 'fixed', fixedIn: lost.slice(0, 9) });
    await start();
    await sync();
    expect(copy).not.toBe(fix);
    const c = await code(BUG);
    expect(c.fixOnBranch).toEqual(expect.any(String));
    expect(c.fixOnBranch).toMatch(/main/);
    expect(c.fixOnBranch).toMatch(new RegExp(fix.slice(0, 7)));
    expect((await code(BUG2)).fixOnBranch).toBeNull();
  });
});

describe('the card marker (computed in the background, "checking" until it is ready)', () => {
  it('"changed" for lines, "elsewhere" for the file, nothing for a current file', async () => {
    R.commit('chore: code', { 'src/a.ts': lines(40), 'src/b.ts': lines(30), 'src/c.ts': lines(30) });
    logBug(BUG, 'It breaks in `src/a.ts:10-20`.');
    logBug(BUG2, 'It breaks in `src/b.ts`.');
    logBug(BUG3, 'It breaks in `src/c.ts`.');
    R.commit('fix: lines', { 'src/a.ts': lines(40, { 15: 'x' }) });
    R.commit('fix: file', { 'src/b.ts': lines(30, { 1: 'x' }) });
    await start();
    await sync();
    const markers = async (): Promise<Record<string, string | null>> => Object.fromEntries((await runQuery<{ bugs: { id: string; codeMarker: string | null }[] }>(S!.url, `query { bugs { id codeMarker } }`)).bugs.map((b) => [b.id, b.codeMarker]));
    await vi.waitFor(async () => expect(Object.values(await markers())).not.toContain('checking'), { timeout: 20_000 });
    expect(await markers()).toEqual({ [BUG]: 'changed', [BUG2]: 'elsewhere', [BUG3]: null });
  });
});

describe('R4: a commit with Work: reaches the work, its item and its initiative through its files', () => {
  it('3 files and 1 commit for the work, the item and the initiative; a second commit adds its own files; the branch gives the files before the rule', async () => {
    await must(g, 'addItem', { title: 'The item', release: '0.8.0' });
    const item = (await rows(`MATCH (i:Item) RETURN i.id AS id`))[0]!['id'] as string;
    const ini = (await must(g, 'newInitiative', { title: 'The initiative', items: [item] })).id!;
    await must(g, 'newWork', { id: 'slice-one', title: 'Slice one', item });
    R.commit(msg('feat(a): three files', 'Work: slice-one'), { 'src/a.ts': lines(5), 'src/b.ts': lines(5), 'docs/c.md': 'c\n' });
    await start();
    await sync();
    const rc = async (id: string): Promise<{ kind: string; fromBranch: boolean; files: number; commits: number; packages: { name: string | null; files: number; commits: number }[] }> => (await runQuery<{ recordCode: never }>(S!.url, RECORD_CODE, { id })).recordCode;
    for (const [id, kind] of [['slice-one', 'work'], [item, 'item'], [ini, 'initiative']] as const) expect(await rc(id), id).toMatchObject({ kind, fromBranch: false, files: 3, commits: 1 });
    R.commit(msg('feat(a): one more, one new', 'Work: slice-one'), { 'src/a.ts': lines(6), 'src/d.ts': lines(2) });
    await sync();
    expect(await rc(ini)).toMatchObject({ files: 4, commits: 2 });
    expect((await rc(ini)).packages.reduce((s, p) => s + p.files, 0)).toBe(4);
    expect(await n(`MATCH (:Commit {workSlug: 'slice-one'})-[:CHANGES]->(f:File) RETURN count(DISTINCT f) AS n`)).toBe(4);
  });

  it('work with no trailers yet: the files come from the work\'s branch, and the page is told ("from the branch")', async () => {
    await must(g, 'addItem', { title: 'The item', release: '0.8.0' });
    const item = (await rows(`MATCH (i:Item) RETURN i.id AS id`))[0]!['id'] as string;
    await must(g, 'newWork', { id: 'old-style', title: 'Old style', item });
    R.git('checkout', '-q', '-b', 'feat/old-style');
    R.commit('feat: no trailer one', { 'src/a.ts': lines(5), 'src/b.ts': lines(5) });
    R.commit('feat: no trailer two', { 'src/c.ts': lines(5) });
    R.git('checkout', '-q', 'main');
    await start();
    expect((await sendMutation(S!.url, 'claimWork', { id: 'old-style', agent: 'builder', branch: 'feat/old-style' }, { by: 'builder' })).kind).toBe('ok');
    await sync();
    const rc = (await runQuery<{ recordCode: { fromBranch: boolean; files: number; commits: number } }>(S!.url, RECORD_CODE, { id: 'old-style' })).recordCode;
    expect(rc).toEqual(expect.objectContaining({ fromBranch: true, files: 3, commits: 2 }));
  });
});
