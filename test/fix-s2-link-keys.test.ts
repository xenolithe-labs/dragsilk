// Links of a bug are keyed by path plus lines or symbol (recheckBugFile, unlinkBugFile), the old path-only judgements still
// read, a path-only act on a path with two links is refused, and documents and tests named in the text are "also named".
// Needs the test database.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runQuery, sendMutation } from '../src/cli/client.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { releases } from './graph/kit.ts';
import { ROOT, bugText, cleanup, startTestServer, type TestServer } from './helpers.ts';
import { scratchRepo, type Scratch } from './git-fixture.ts';

const BUG_CODE = readFileSync(join(ROOT, 'graphql/queries/bug-code.graphql'), 'utf8');
const BUG = 'BUG-20261201-one-thing';
const agent = { by: 'builder' };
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
  await reset(g.driver, 145);
  await releases(g);
  R = scratchRepo({ 'README.md': 'root\n' }, 'chore: root');
});

const lines = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
interface L { path: string; kind: string; lines: string | null; recheckedAt: string | null }
const code = async (): Promise<{ links: L[]; alsoNamed: string[]; note: string | null; linesChanged: number; changedElsewhere: number }> => (await runQuery<{ bugCode: never }>(S!.url, BUG_CODE, { id: BUG })).bugCode;
const send = (name: string, vars: Record<string, unknown>): ReturnType<typeof sendMutation> => sendMutation(S!.url, name, vars, agent);
const start = async (text: string): Promise<void> => {
  R.commit('chore: code', { 'src/a.ts': lines(80), 'docs/spec.md': 'spec\n', 'e2e-real/x.spec.ts': 'test\n' });
  R.commit('chore: log the bug', { [`docs/bugs/${BUG}.md`]: bugText(BUG).replace('Something.', text) });
  S = await startTestServer({ config: { repo: R.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: R.dir }], code_reference: 'main' } });
  await S.srv.jobs.syncNow();
};

describe('a link has a kind; documents and tests named in the text are also named', () => {
  it('only code is a link and is counted; a document or test a person links keeps its kind', async () => {
    await start('Breaks in `src/a.ts:10-20`, described in `docs/spec.md`, covered by `e2e-real/x.spec.ts`.');
    const c = await code();
    expect(c.links.map((l) => `${l.path}|${l.kind}`)).toEqual(['src/a.ts|code']);
    expect(c.alsoNamed.sort()).toEqual(['docs/spec.md', 'e2e-real/x.spec.ts']);
    expect(c.note).toBeNull();
    expect((await send('linkBugFile', { id: BUG, path: 'docs/spec.md' })).kind).toBe('ok');
    expect((await code()).links.map((l) => `${l.path}|${l.kind}`).sort()).toEqual(['docs/spec.md|document', 'src/a.ts|code']);
  }, 120_000);
});

// m1 of the third review: a folder can be linked whole, but not at a line or a symbol (a symbol lookup in a folder would search every file below it).
describe('a link to a folder, a link or a submodule has no lines and no symbol', () => {
  it('the folder is linked whole; lines or a symbol on it are refused in plain words; a file below it takes both', async () => {
    await start('Breaks somewhere.');
    const sub = R.head();
    R.git('update-index', '--add', '--cacheinfo', `160000,${sub},vendor/sub`);
    R.git('commit', '--no-verify', '-m', 'chore: a gitlink');
    for (const bad of [{ path: 'src', symbol: 'inventedword' }, { path: 'src', lines: '1-5' }, { path: 'vendor/sub', symbol: 'inventedword' }]) {
      const r = await send('linkBugFile', { id: BUG, ...bad });
      expect(r.kind, JSON.stringify(bad)).not.toBe('ok');
      expect(JSON.stringify(r), JSON.stringify(bad)).toMatch(/is a folder, a link or a submodule, not a file/);
    }
    expect((await code()).links.map((l) => l.path)).not.toContain('src');
    expect((await send('linkBugFile', { id: BUG, path: 'src' })).kind).toBe('ok'); // the folder, whole
    expect((await send('linkBugFile', { id: BUG, path: 'src/a.ts', lines: '2-5' })).kind).toBe('ok');
    expect((await code()).links.map((l) => l.path).sort()).toEqual(['src', 'src/a.ts']);
  }, 120_000);
});

describe('a link is keyed by path and range', () => {
  it('two ranges on one file: a path alone is refused, a range works, unlinking one leaves the other, then the path alone means the one left', async () => {
    await start('Breaks in `src/a.ts:10-20` and in `src/a.ts:50-60`.');
    expect((await code()).links.map((l) => l.lines).sort()).toEqual(['10-20', '50-60']);
    for (const name of ['recheckBugFile', 'unlinkBugFile']) {
      const r = await send(name, { id: BUG, path: 'src/a.ts' });
      expect(r.kind, name).not.toBe('ok');
      expect(JSON.stringify(r), name).toMatch(/2 links to src\/a\.ts.*lines 10-20.*lines 50-60/);
    }
    expect((await send('unlinkBugFile', { id: BUG, path: 'src/a.ts', lines: '50-60' })).kind).toBe('ok');
    expect((await code()).links.map((l) => l.lines)).toEqual(['10-20']);
    expect((await send('recheckBugFile', { id: BUG, path: 'src/a.ts' })).kind).toBe('ok'); // one link left: the path alone means it
    expect((await code()).links[0]!.recheckedAt).toBe(R.head());
    const j = await g.cypher(`MATCH (j:Judgement {kind: 'rechecked', bug: $b}) RETURN j.lines AS lines, j.scope AS scope`, { b: BUG });
    expect(j).toEqual([{ lines: '10-20', scope: 'link' }]);
  }, 120_000);

  it('the older path-only judgements are read as before and never rewritten', async () => {
    await start('Breaks in `src/a.ts:10-20` and in `src/a.ts:50-60`.');
    const sha = R.head();
    await g.cypher(`CREATE (:Judgement {id: 'J-legacy-recheck', kind: 'rechecked', bug: $b, repo: 'acme-app', path: 'src/a.ts', sha: $sha, by: 'builder', at: datetime()})`, { b: BUG, sha });
    expect((await code()).links.map((l) => l.recheckedAt)).toEqual([sha, sha]); // the old form covers the whole path
    await g.cypher(`CREATE (:Judgement {id: 'J-legacy-remove', kind: 'bug-file', bug: $b, repo: 'acme-app', path: 'src/a.ts', lines: '', symbol: '', verdict: 'remove', by: 'builder', at: datetime()})`, { b: BUG });
    expect((await code()).links).toEqual([]); // and an old removal removes every link of the path
    expect(await g.cypher(`MATCH (j:Judgement) WHERE j.id STARTS WITH 'J-legacy' RETURN j.scope AS s`)).toEqual([{ s: null }, { s: null }]);
  }, 120_000);
});
