// Design note 10.1, the required test: one of every judgement, a hand link on a file that is renamed afterwards; wipe every
// cache type; rebuild with `sync`; every judgement is still attached to its target (the renamed one on the new path), the
// export holds every judgement and no cache type, and the doctor lists only what the rebuild could not find.
// Scratch repository, throwaway database, no real repository.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runQuery, sendMutation } from '../src/cli/client.ts';
import { recordJudgement } from '../src/graph/judgements.ts';
import { CACHE_EDGES, CACHE_LABELS } from '../src/lib/cache-types.ts';
import { exportText } from '../src/ops/export.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { must, releases } from './graph/kit.ts';
import { ROOT, bugText, cleanup, putBug, startTestServer, track, type TestServer } from './helpers.ts';
import { scratchRepo, type Scratch } from './git-fixture.ts';

const BUG_CODE = readFileSync(join(ROOT, 'graphql/queries/bug-code.graphql'), 'utf8');
const RECORD_CODE = readFileSync(join(ROOT, 'graphql/queries/record-code.graphql'), 'utf8');
const COMMENTS = readFileSync(join(ROOT, 'graphql/queries/comments.graphql'), 'utf8');
const BUG = 'BUG-20261201-one-thing';
const BUG2 = 'BUG-20261202-other-thing';
const FEATURE = 'visualization.select';
const DOC = 'docs/spec.md';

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
  await releases(g);
  R = scratchRepo({ 'README.md': 'root\n' }, 'chore: root');
});

const lines = (n: number, over: Record<number, string> = {}): string => Array.from({ length: n }, (_, i) => over[i + 1] ?? `line ${i + 1}`).join('\n') + '\n';
const rows = (cypher: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>[]> => g.cypher(cypher, params);
const n = async (cypher: string, params: Record<string, unknown> = {}): Promise<number> => Number((await rows(cypher, params))[0]!['n']);
const agent = { by: 'builder' };
const ok = async (name: string, vars: Record<string, unknown>): Promise<{ id: string | null }> => {
  const r = await sendMutation(S!.url, name, vars, agent);
  expect(r, `${name} ${JSON.stringify(vars)}`).toMatchObject({ kind: 'ok' });
  return (r as { done: { id: string | null } }).done;
};

interface Rec { k: string; labels?: string[]; id?: string; type?: string; from?: { label: string }; to?: { label: string }; props?: Record<string, unknown> }
const exported = async (): Promise<Rec[]> => (await exportText(g.driver)).text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Rec);
const judgementsOf = (recs: Rec[]): string[] => recs.filter((r) => r.k === 'node' && r.labels?.includes('Judgement')).map((r) => JSON.stringify(r)).sort();

/** What the page would read about every judgement. */
async function snapshot(item: string, comment: string): Promise<unknown> {
  const url = S!.url;
  const code = (await runQuery<{ bugCode: { firstSeenHead: string | null; links: { path: string; nowAt: string | null; confidence: string; source: string; lines: string | null; recheckedAt: string | null; state: string }[] } }>(url, BUG_CODE, { id: BUG })).bugCode;
  const other = (await runQuery<{ bugCode: { firstSeenHead: string | null } }>(url, BUG_CODE, { id: BUG2 })).bugCode;
  const area = (await runQuery<{ recordCode: { expectedArea: { name: string; folder: boolean }[] } }>(url, RECORD_CODE, { id: item })).recordCode.expectedArea;
  const list = (await runQuery<{ commentList: { id: string; also: { id: string; source: string }[] }[] }>(url, COMMENTS, { about: BUG })).commentList;
  const pics = (await runQuery<{ bugs: { pictures: { role: string | null }[] }[] }>(url, `query { bugs(where: { id: { eq: "${BUG}" } }) { pictures { role } } }`)).bugs[0]!.pictures;
  const bug = (await rows(`MATCH (b:Bug {id: $id}) RETURN b.effectiveSeverity AS eff, b.firstSeenHead AS head`, { id: BUG }))[0]!;
  return {
    links: code.links.map((l) => ({ path: l.path, nowAt: l.nowAt, confidence: l.confidence, source: l.source, lines: l.lines, recheckedAt: l.recheckedAt })).sort((a, b) => a.path.localeCompare(b.path)),
    firstSeenOfUncommitted: other.firstSeenHead,
    expectedArea: area.map((a) => `${a.name}|${a.folder}`),
    also: list.find((c) => c.id === comment)?.also.map((a) => `${a.id}|${a.source}`).sort(),
    pictures: pics.map((p) => p.role),
    severity: bug['eff'],
  };
}

describe('10.1: a rebuild of the cache loses no judgement', () => {
  it('one of every judgement (a link on a file that is renamed afterwards, a confirmation, a removal, a re-check, a document, also-about by text and by hand, expected area, a picture with its role, severity, firstSeenHead); wipe every cache type; rebuild; all attached; the export holds them and no cache type', async () => {
    R.commit('chore: code', { 'src/a.ts': lines(60), 'src/old.ts': lines(30), 'src/c.ts': lines(10), [DOC]: 'spec\n' });
    R.commit('chore: log the bug', { [`docs/bugs/${BUG}.md`]: bugText(BUG).replace('Something.', 'It breaks in `src/a.ts:10-20` and `src/c.ts`.') });
    const head0 = R.head();
    putBug(R.dir, '.', BUG2, bugText(BUG2)); // a bug file nobody committed: firstSeenHead
    await must(g, 'addItem', { title: 'The item', release: '0.8.0' });
    const item = (await rows(`MATCH (i:Item) RETURN i.id AS id`))[0]!['id'] as string;
    S = await startTestServer({ config: { repo: R.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: R.dir }], code_reference: 'main' } });
    await S.srv.jobs.syncNow();

    // the judgements, by agents (and the owner for the severity)
    R.commit('fix: a change the bug names', { 'src/a.ts': lines(60, { 15: 'edited' }) });
    await S.srv.jobs.syncNow();
    const recheckedAt = R.head();
    await ok('linkBugFile', { id: BUG, path: 'src/old.ts', lines: '5-9', at: head0 }); // by hand, on a file that moves
    await ok('linkBugFile', { id: BUG, path: 'src/a.ts', lines: '10-20', confirmed: true }); // a suspected link confirmed
    await ok('unlinkBugFile', { id: BUG, path: 'src/c.ts' }); // a suspected link removed
    await ok('recheckBugFile', { id: BUG, path: 'src/a.ts' });
    expect((await recordJudgement(S.srv.app, agent, { kind: 'doc-confirmed', feature: FEATURE, repo: 'acme-app', path: DOC, verdict: 'confirmed' })).ok).toBe(true);
    const cm = (await ok('comment', { id: BUG, text: `Also relevant to ${item}.` })).id!; // also about, from the text
    await ok('commentAlsoRemove', { id: cm, target: item }); // ... and removed by hand
    await ok('commentAlso', { id: cm, target: BUG2 }); // another, by hand
    await ok('setExpectedArea', { id: item, area: 'src/' });
    mkdirSync(join(S.data, 'evidence', 'files'), { recursive: true });
    writeFileSync(join(S.data, 'evidence', 'files', 'shot.png'), 'png-bytes!');
    await ok('addEvidence', { file: 'shot.png', kind: 'picture', title: 'What I saw', bytes: 10, links: [BUG], role: 'before' });
    await must(g, 'setBugSeverity', { id: BUG, severity: 'minor', reason: 'cosmetic' });
    // the file the hand link names is renamed afterwards
    R.commit('refactor: move old.ts', { 'src/old.ts': null, 'src/new.ts': lines(30) });
    await S.srv.jobs.syncNow();

    const expected = {
      links: [
        { path: 'src/a.ts', nowAt: null, confidence: 'confirmed', source: expect.any(String), lines: '10-20', recheckedAt },
        { path: 'src/old.ts', nowAt: 'src/new.ts', confidence: 'suspected', source: 'agent', lines: '5-9', recheckedAt: null },
      ],
      firstSeenOfUncommitted: head0,
      expectedArea: ['src/|true'],
      also: [`${BUG2}|person`],
      pictures: ['before'],
      severity: 'minor',
    };
    const before = await snapshot(item, cm);
    expect(before).toMatchObject(expected); // the judgements are attached before the wipe

    // the export holds every judgement and no cache type
    const a = await exported();
    const j = judgementsOf(a);
    const has = (...parts: string[]): boolean => j.some((s) => parts.every((p) => s.includes(p)));
    expect(has(BUG, 'src/old.ts', '5-9')).toBe(true); // the hand link, as written
    expect(has(BUG, 'src/a.ts', 'confirmed')).toBe(true);
    expect(has(BUG, 'src/c.ts')).toBe(true); // the removal
    expect(has(BUG, 'src/a.ts', recheckedAt)).toBe(true);
    expect(has(FEATURE, DOC, 'confirmed')).toBe(true);
    expect(has(item, 'src/')).toBe(true); // the expected area
    expect(a.some((r) => r.k === 'edge' && r.type === 'ALSO_ABOUT')).toBe(true);
    expect(a.some((r) => r.k === 'edge' && r.type === 'SHOWS' && r.props?.['role'] === 'before')).toBe(true);
    expect(a.find((r) => r.k === 'node' && r.id === BUG2)?.props).toHaveProperty('firstSeenHead', head0);
    for (const r of a) {
      if (r.k === 'node') for (const l of r.labels ?? []) expect(CACHE_LABELS as readonly string[], `node ${r.id}`).not.toContain(l);
      else {
        expect(CACHE_EDGES as readonly string[]).not.toContain(r.type);
        expect(CACHE_LABELS as readonly string[]).not.toContain(r.from!.label);
        expect(CACHE_LABELS as readonly string[]).not.toContain(r.to!.label);
      }
    }

    // wipe every cache type
    await rows(`MATCH (x) WHERE any(l IN labels(x) WHERE l IN $labels) DETACH DELETE x`, { labels: [...CACHE_LABELS] });
    for (const label of CACHE_LABELS) expect(await n(`MATCH (x) WHERE $l IN labels(x) RETURN count(x) AS n`, { l: label }), label).toBe(0);
    expect(await n(`MATCH ()-[r:ABOUT_FILE]->() RETURN count(r) AS n`)).toBe(0);
    expect(judgementsOf(await exported())).toEqual(j); // nothing a person decided went with it

    // rebuild
    await S.srv.jobs.syncNow();
    expect(await n(`MATCH (c:Commit) RETURN count(c) AS n`)).toBeGreaterThan(0);
    expect(await n(`MATCH (f:File) RETURN count(f) AS n`)).toBeGreaterThan(0);
    expect(await snapshot(item, cm)).toEqual(before); // every judgement attached again, the renamed one on the new path
    expect(await snapshot(item, cm)).toMatchObject(expected);
    expect(judgementsOf(await exported())).toEqual(j); // the rebuild wrote none and changed none

    // the doctor lists only what no rebuild could find: the document of a feature that does not exist yet
    const d = await track(S, 'doctor');
    expect(d.out).toMatch(/Judgements whose target the rebuild could not find: 1/);
    expect(d.out).toContain(FEATURE);
    expect(d.out).not.toContain('src/old.ts');
  }, 180_000);

  it('two ranges on one file: re-check one, wipe the cache, rebuild: only that one is re-checked, the other is not', async () => {
    R.commit('chore: code', { 'src/a.ts': lines(80) });
    R.commit('chore: log the bug', { [`docs/bugs/${BUG}.md`]: bugText(BUG).replace('Something.', 'It breaks in `src/a.ts:10-20` and again in `src/a.ts:50-60`.') });
    S = await startTestServer({ config: { repo: R.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: R.dir }], code_reference: 'main' } });
    await S.srv.jobs.syncNow();
    R.commit('fix: a change in the first range', { 'src/a.ts': lines(80, { 12: 'edited' }) });
    await S.srv.jobs.syncNow();
    const tip = R.head();
    const recheckedOf = async (): Promise<Record<string, string | null>> => {
      const c = (await runQuery<{ bugCode: { links: { path: string; lines: string | null; recheckedAt: string | null }[] } }>(S!.url, BUG_CODE, { id: BUG })).bugCode;
      return Object.fromEntries(c.links.filter((l) => l.path === 'src/a.ts').map((l) => [l.lines ?? '', l.recheckedAt]));
    };
    expect(Object.keys(await recheckedOf()).sort()).toEqual(['10-20', '50-60']);
    // the path alone is ambiguous now: refused in plain words, nothing written
    const amb = await sendMutation(S.url, 'recheckBugFile', { id: BUG, path: 'src/a.ts' }, agent);
    expect(amb.kind).not.toBe('ok');
    expect(JSON.stringify(amb)).toMatch(/2 links to src\/a\.ts/);
    await ok('recheckBugFile', { id: BUG, path: 'src/a.ts', lines: '10-20' });
    expect(await recheckedOf()).toEqual({ '10-20': tip, '50-60': null });
    const before = judgementsOf(await exported());
    await rows(`MATCH (x) WHERE any(l IN labels(x) WHERE l IN $labels) DETACH DELETE x`, { labels: [...CACHE_LABELS] });
    await S.srv.jobs.syncNow();
    expect(await recheckedOf()).toEqual({ '10-20': tip, '50-60': null });
    expect(judgementsOf(await exported())).toEqual(before);
  }, 180_000);

  it('the doctor says which judgement lost its target and how to remove it', async () => {
    R.commit('chore: code', { 'src/a.ts': lines(10) });
    S = await startTestServer({ config: { repo: R.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: R.dir }], code_reference: 'main' } });
    await S.srv.jobs.syncNow();
    expect((await track(S, 'doctor')).out).not.toMatch(/Judgements whose target/);
    await recordJudgement(S.srv.app, agent, { kind: 'doc-confirmed', feature: 'no.such-feature', repo: 'acme-app', path: 'docs/none.md', verdict: 'dismissed' });
    const d = await track(S, 'doctor');
    expect(d.code).toBe(5);
    expect(d.out).toMatch(/Judgements whose target the rebuild could not find: 1/);
    expect(d.out).toContain('no.such-feature');
    expect(d.out).toContain('docs/none.md');
    expect(d.out).toMatch(/dragsilk \S+/); // the command that removes or re-points it
  });
});
