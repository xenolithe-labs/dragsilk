// The features import and what is read from it (design note 9 and 10, 10.4; build spec section 5; FORMATS.md 3), on a scratch
// repository with a features manifest, packages, help pages, initiative plans, documents and research topics. No real repository.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runQuery, sendMutation } from '../src/cli/client.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { must, releases } from './graph/kit.ts';
import { cleanup, startTestServer, tmp, track, type TestServer } from './helpers.ts';
import { scratchRepo, type Scratch } from './git-fixture.ts';
import { MANIFEST_PATH, manifestOf } from './registry-fixture.ts';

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
});

const F = (o: Record<string, unknown>): Record<string, unknown> => ({ edition: 'community', status: 'shipped', description: 'd', ...o });

const FEATURE_ROWS = [
  F({ id: 'alpha.one', area: 'alpha', package: '@acme/alpha', docs: 'website/docs/guide/alpha.md', since: '0.1.0', initiative: 'init-one', exercisedBy: ['packages/alpha/src/**'], description: 'Alpha one', documents: [{ path: 'docs/initiatives/init-one.md', type: 'initiative-plan' }], agent: { state: 'built', tool: 'acme_alpha' } }),
  F({ id: 'alpha.two', area: 'alpha', package: '@acme/alpha + @acme/beta', exercisedBy: ['packages/beta/src/*.ts', 'packages/shared/**'], docs: 'website/docs/guide/gone.md', description: 'Alpha two', agent: { state: 'owed', tool: 'acme_alpha_two', reason: 'wanted' } }),
  F({ id: 'schema.model', area: 'schema', package: '@acme/beta', exercisedBy: ['packages/shared/**'], description: 'In the schema domain', agent: { state: 'never', reason: 'layout only' } }),
  F({ id: 'schema-designer.model', area: 'schema-designer', package: '@acme/beta', exercisedBy: ['packages/shared/**'], description: 'In the designer domain, a near name that is not tidied' }),
  F({ id: 'tauri.sessions', area: 'tauri', package: 'src-tauri', exercisedBy: ['nothing/here/**'], status: 'planned', initiative: 'init-one', slice: 'S1', description: 'A Rust feature', documents: [{ path: 'docs/initiatives/init-one.md', type: 'initiative-plan' }] }),
  F({ id: 'odd.package', area: 'odd', package: '@acme/alpha, @acme/nope', description: 'Names a package that does not exist', documents: [{ path: 'docs/architecture/view-kit.md', type: 'architecture', note: 'the kit' }, { path: 'docs/missing.md', type: 'other' }] }),
];
const REST = {
  packages: [{ name: '@acme/alpha', folder: 'packages/alpha' }, { name: '@acme/beta', folder: 'packages/beta' }],
  commands: [{ name: 'alpha_open', features: ['alpha.one', 'alpha.two'], shared: true }, { name: 'tauri_start', features: ['tauri.sessions'] }],
  tools: [{ name: 'acme_alpha', state: 'built', title: 'Alpha tool', command: 'alpha_open' }, { name: 'acme_alpha_two', state: 'owed' }],
  initiatives: [{ id: 'init-one', title: 'Initiative one', status: 'active' }, { id: 'init-two', title: 'The second one', status: 'active' }],
};
const FEATURES = manifestOf(FEATURE_ROWS, REST);

const README_ONE = `---
about: [alpha.one, no.such-feature, alpha]
initiatives: [init-one, not-an-initiative]
bugs: [BUG-20261201-in-the-text]
---
# Alpha research

Date: 2026-12-20

## What it means

Use the layered approach for alpha.two (see alpha.one too).
It is also about P-001 and I-001.

## Other
Text that is not the summary.
`;
const README_TWO = `# Beta notes\n\nDate: 2026-11-02\n\nNothing structured here. It mentions schema.model once.\n`;

function build(): Scratch {
  const r = scratchRepo({ 'README.md': 'scratch\n' }, 'chore: root');
  r.git('checkout', '-q', '-b', 'integrate/0.8.0');
  r.commit('chore: registry and docs', {
    [MANIFEST_PATH]: FEATURES,
    'packages/alpha/package.json': JSON.stringify({ name: '@acme/alpha' }),
    'packages/alpha/src/a.ts': 'a\n',
    'packages/beta/package.json': JSON.stringify({ name: '@acme/beta' }),
    'packages/beta/src/b.ts': 'b\n',
    'packages/shared/x.ts': 'shared\n',
    'src-tauri/src/lib.rs': 'rust\n',
    'website/docs/guide/alpha.md': '# Alpha\n',
    'website/docs/guide/other.md': '---\nslug: /guide/via-slug\n---\n# Other\n',
    'docs/initiatives/init-one.md': '# plan\n',
    'docs/architecture/view-kit.md': '# kit\n',
    'docs/architecture/alpha-notes.md': '# notes\n\nThe feature alpha.one is described here. alpha.one-extra is another word.\n',
    'docs/generated-table.md': '<!-- GENERATED, do not edit -->\nalpha.one alpha.two schema.model\n',
    'docs/bugs/BUG-20261201-x.md': 'mentions alpha.one\n',
    'docs/research/README.md': '# Research\n',
    'docs/research/alpha-topic/extra.md': '# kit\n',
    'docs/research/alpha-topic/README.md': README_ONE,
    'docs/research/beta-topic/README.md': README_TWO,
  });
  return r;
}

const start = async (repoDir: string, over: Record<string, unknown> = {}): Promise<TestServer> =>
  startTestServer({ config: { repo: repoDir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: repoDir }], code_reference: 'integrate/0.8.0', shared_file_features: 2, vault_roots: { notes: '/somewhere/else/notes' }, ...over } });

const rows = (cypher: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>[]> => g.cypher(cypher, params);
const n = async (cypher: string, params: Record<string, unknown> = {}): Promise<number> => Number((await rows(cypher, params))[0]!['n']);
const gql = <T>(q: string, v: Record<string, unknown> = {}): Promise<T> => runQuery<T>(S!.url, q, v);
const agent = { by: 'builder' };
const ok = async (name: string, vars: Record<string, unknown>): Promise<{ id: string | null; message: string | null }> => {
  const r = await sendMutation(S!.url, name, vars, agent);
  expect(r, `${name} ${JSON.stringify(vars)} -> ${JSON.stringify(r).slice(0, 300)}`).toMatchObject({ kind: 'ok' });
  return (r as { done: { id: string | null; message: string | null } }).done;
};
const refused = async (name: string, vars: Record<string, unknown>): Promise<string> => {
  const r = await sendMutation(S!.url, name, vars, agent);
  expect(r.kind, `${name} ${JSON.stringify(vars)}`).not.toBe('ok');
  return JSON.stringify(r);
};

interface Row { id: string; domain: string; description: string; status: string; documents: number; noHelpPage: boolean; patternNoFiles: boolean; initiativeState: string; initiativeRecord: string | null; agent: string | null; openBugs: number; work: number; package: string }
const LIST = `query($d: String, $s: String, $q: String, $b: Boolean, $w: Boolean, $h: Boolean) { featureList(domain: $d, status: $s, search: $q, hasOpenBugs: $b, hasWork: $w, noHelpPage: $h) { ref sha source total shown note domains { name features shipped planned inProgress openBugs rows { id domain description status documents noHelpPage patternNoFiles initiativeState initiativeRecord agent openBugs work package } } } }`;
const list = async (v: Record<string, unknown> = {}): Promise<{ ref: string | null; total: number; shown: number; domains: { name: string; features: number; rows: Row[] }[] }> => (await gql<{ featureList: never }>(LIST, v)).featureList;
const PAGE = `query($id: ID!) { featurePage(id: $id) { id domain package noHelpPage notes packages { name folder note odd } patterns { glob files } files { pattern package shared sharedLimit sharedBy sample } documents { path type source state anchor note by } commands { name shared } agent { state tool reason } initiative { slug title record state } bugs { id } work { id } commits research { id title link source } } }`;
const page = async (id: string): Promise<Record<string, any>> => (await gql<{ featurePage: Record<string, any> }>(PAGE, { id })).featurePage; // eslint-disable-line @typescript-eslint/no-explicit-any
const ROW = `id title summary date state origin link source supersededBy location { kind repo path url vault vaultPath text gone } about { id kind state source by }`;

describe('the import (migrate-round4 import and the sync)', () => {
  it('reads features, domains as written, packages, patterns, commands, tools and documents from the manifest at the reference branch', async () => {
    R = build();
    S = await start(R.dir);
    await S.srv.jobs.syncNow();
    expect(await n(`MATCH (f:Feature) RETURN count(f) AS n`)).toBe(6);
    // domains are the registry's area, never tidied
    expect((await rows(`MATCH (d:Domain) RETURN d.name AS name ORDER BY name`)).map((r) => r['name'])).toEqual(['alpha', 'odd', 'schema', 'schema-designer', 'tauri']);
    expect(await n(`MATCH (:Feature {id: 'alpha.one'})-[:OWNED_BY]->(:Package {name: '@acme/alpha'}) RETURN count(*) AS n`)).toBe(1);
    expect(await n(`MATCH (:Feature {id: 'alpha.two'})-[:OWNED_BY]->(p:Package) RETURN count(p) AS n`)).toBe(2); // `a + b` is two packages
    expect(await n(`MATCH (:Feature {id: 'tauri.sessions'})-[o:OWNED_BY]->(:Package {name: 'src-tauri', folder: 'src-tauri', discovered: false}) RETURN count(*) AS n`)).toBe(1); // a folder of the commit
    expect((await rows(`MATCH (f:Feature {id: 'odd.package'}) RETURN f.oddPackages AS odd, f.package AS pkg`))[0]).toMatchObject({ odd: ['@acme/nope'], pkg: '@acme/alpha + @acme/nope' }); // no package and no folder: shown as odd
    expect(await n(`MATCH (:Feature)-[:EXERCISED_BY]->(p:FilePattern) RETURN count(DISTINCT p) AS n`)).toBe(4);
    expect(await n(`MATCH (:Command)-[:IMPLEMENTS]->(:Feature) RETURN count(*) AS n`)).toBe(3);
    expect((await rows(`MATCH (c:Command {id: 'alpha_open'})-[i:IMPLEMENTS]->(:Feature) RETURN i.shared AS s`)).every((r) => r['s'] === true)).toBe(true);
    // the agent side: a built tool of the catalogue, an owed one and a never
    const one = await page('alpha.one');
    expect(one.agent).toMatchObject({ state: 'built', tool: 'acme_alpha' });
    expect((await page('alpha.two')).agent).toMatchObject({ state: 'owed', tool: 'acme_alpha_two' });
    expect((await page('schema.model')).agent).toMatchObject({ state: 'never', reason: 'layout only' });
    // documents: the help file, the initiative plan, text-found suggestions without generated files and bug files
    const docs = (one.documents as { path: string; type: string; source: string; state: string; anchor: string | null }[]);
    expect(docs).toContainEqual(expect.objectContaining({ path: 'website/docs/guide/alpha.md', type: 'help', source: 'docs-field', state: 'linked', anchor: null }));
    expect(docs).toContainEqual(expect.objectContaining({ path: 'docs/initiatives/init-one.md', type: 'initiative-plan', source: 'registry-documents', state: 'linked' }));
    expect(docs).toContainEqual(expect.objectContaining({ path: 'docs/architecture/alpha-notes.md', type: 'architecture', source: 'text', state: 'suggested' }));
    expect(docs.map((d) => d.path)).not.toContain('docs/generated-table.md');
    expect(docs.map((d) => d.path).some((p) => p.startsWith('docs/bugs/'))).toBe(false);
    expect(one.noHelpPage).toBe(false);
    // `a.b-extra` is not `a.b`: only the file that names alpha.one itself is suggested for alpha.one, and none names alpha.two but the generated one
    expect((await page('alpha.two')).documents.filter((d: { state: string }) => d.state === 'suggested')).toEqual([]);
    // the manifest's own documents list is linked; one that is not at the reference is a doctor line
    const odd = await page('odd.package');
    expect(odd.documents).toContainEqual(expect.objectContaining({ path: 'docs/architecture/view-kit.md', state: 'linked', source: 'registry-documents', note: 'the kit' }));
    expect(odd.documents.map((d: { path: string }) => d.path)).not.toContain('docs/missing.md');
    // a help file that is not in the repository; a feature with no help at all
    expect((await page('alpha.two')).noHelpPage).toBe(true);
    const state = await rows(`MATCH (r:Repository {id: 'acme-app'}) RETURN r.registryRef AS ref, r.registrySha AS sha`);
    expect(state[0]).toMatchObject({ ref: 'integrate/0.8.0', sha: R.tipOf('integrate/0.8.0') });
  }, 120_000);

  it('the working tree is never read; a change at the reference is imported again, no change is not', async () => {
    R = build();
    S = await start(R.dir);
    const first = await S.srv.jobs.syncNow();
    expect(first).toMatch(/registry import from acme-app integrate\/0\.8\.0 \w+ \(repo\): 6 features, 5 domains/);
    R.write(MANIFEST_PATH, manifestOf([])); // uncommitted: never read
    const second = await S.srv.jobs.syncNow();
    expect(second).toMatch(/registry: unchanged/);
    expect(await n(`MATCH (f:Feature) RETURN count(f) AS n`)).toBe(6);
    R.commit('chore: another feature', { [MANIFEST_PATH]: manifestOf([...FEATURE_ROWS, F({ id: 'alpha.three', area: 'alpha', package: '@acme/beta', description: 'Added' })], REST) });
    const third = await S.srv.jobs.syncNow();
    expect(third).toMatch(/7 features/);
    expect(await n(`MATCH (f:Feature) RETURN count(f) AS n`)).toBe(7);
  }, 120_000);

  it('a manifest that is not valid is one doctor line and nothing of it is imported', async () => {
    R = scratchRepo({ 'README.md': 'x\n' }, 'chore: root');
    R.git('checkout', '-q', '-b', 'integrate/0.8.0');
    R.commit('chore: manifest', { [MANIFEST_PATH]: JSON.stringify({ format: 1, features: [{ id: 'good.one', domain: 'good', status: 'shipped', description: 'ok' }, { id: 'bad.call', domain: 'bad', status: 'shipped', description: { not: 'text' } }] }) });
    S = await start(R.dir);
    expect(await S.srv.jobs.syncNow()).toMatch(/registry import skipped \(features\[1\]\.description is not a string\)/);
    expect(await n(`MATCH (f:Feature) RETURN count(f) AS n`)).toBe(0);
    const d = await track(S, 'doctor');
    expect(d.code).toBe(5);
    expect(d.out).toMatch(/Feature manifest that could not be read \(the last import is kept\): 1/);
    expect(d.out).toContain(`${MANIFEST_PATH}: features[1].description is not a string`);
  }, 120_000);

  it('a repository with no manifest says nothing', async () => {
    R = scratchRepo({ 'README.md': 'x\n' }, 'chore: root');
    S = await start(R.dir, { code_reference: 'main' });
    const r = await S.srv.jobs.syncNow();
    expect(r).not.toMatch(/registry import from/);
    const d = await track(S, 'doctor');
    expect(d.out).not.toMatch(/Feature manifest/);
    expect(await n(`MATCH (f:Feature) RETURN count(f) AS n`)).toBe(0);
    const l = await list();
    expect(l.ref).toBeNull();
  }, 120_000);
});

describe('reads: the Features view, a feature page, the features of a record', () => {
  it('groups by domain with counts and filters; a row says no help page, a pattern with no file, the initiative mapping', async () => {
    R = build();
    S = await start(R.dir);
    await S.srv.jobs.syncNow();
    const all = await list();
    expect(all).toMatchObject({ ref: 'integrate/0.8.0', total: 6, shown: 6 });
    expect(all.domains.map((d) => d.name)).toEqual(['alpha', 'odd', 'schema', 'schema-designer', 'tauri']);
    const byId = Object.fromEntries(all.domains.flatMap((d) => d.rows).map((r) => [r.id, r]));
    expect(byId['alpha.two']).toMatchObject({ noHelpPage: true });
    expect(byId['alpha.one']).toMatchObject({ noHelpPage: false, documents: 2 });
    expect(byId['tauri.sessions']).toMatchObject({ patternNoFiles: true, status: 'planned' });
    expect(byId['alpha.one']!.initiativeState).toBe('unmapped');
    expect((await list({ d: 'alpha' })).shown).toBe(2);
    expect((await list({ s: 'planned' })).domains.flatMap((d) => d.rows.map((r) => r.id))).toEqual(['tauri.sessions']);
    expect((await list({ q: 'DESIGNER' })).shown).toBe(1);
    expect((await list({ h: true })).domains.flatMap((d) => d.rows).every((r) => r.noHelpPage)).toBe(true);
    // O19: a tracker initiative with the same title is suggested, then confirmed once
    await ok('newInitiative', { title: 'Initiative one', summary: 'A test initiative that says what it is in a line.' });
    const pid = (await rows(`MATCH (i:Initiative) RETURN i.id AS id`))[0]!['id'] as string;
    expect((await list()).domains.flatMap((d) => d.rows).find((r) => r.id === 'alpha.one')).toMatchObject({ initiativeState: 'suggested', initiativeRecord: pid });
    await ok('setInitiativeRepoSlug', { id: pid, slug: 'init-one' });
    expect((await list()).domains.flatMap((d) => d.rows).find((r) => r.id === 'alpha.one')).toMatchObject({ initiativeState: 'confirmed', initiativeRecord: pid });
    await ok('newInitiative', { title: 'Another', summary: 'A test initiative that says what it is in a line.' });
    const p2 = (await rows(`MATCH (i:Initiative) WHERE i.id <> $p RETURN i.id AS id`, { p: pid }))[0]!['id'] as string;
    expect(await refused('setInitiativeRepoSlug', { id: p2, slug: 'init-one' })).toMatch(/already holds/);
    const map = await gql<{ initiativeMap: { slug: string; record: string | null; state: string }[] }>(`{ initiativeMap { slug record state } }`);
    expect(map.initiativeMap).toContainEqual({ slug: 'init-one', record: pid, state: 'confirmed' });
    expect(map.initiativeMap).toContainEqual({ slug: 'init-two', record: null, state: 'unmapped' });
  }, 120_000);

  it('the three reaches: pattern (direct), owner package, shared by more than N features; counted, not listed twice', async () => {
    R = build();
    S = await start(R.dir); // shared_file_features = 2
    await S.srv.jobs.syncNow();
    const one = await page('alpha.one');
    expect(one.files).toMatchObject({ pattern: 1, package: 1, shared: 0, sharedLimit: 2 }); // packages/alpha/src/a.ts by pattern, packages/alpha/package.json in the owner package
    const two = await page('alpha.two');
    // packages/beta/src/b.ts by pattern; packages/shared/x.ts matched by 3 features (> 2): shared; the owner package folders add the package.json files
    expect(two.files.pattern).toBe(1);
    expect(two.files.shared).toBe(1);
    expect(two.files.sharedBy).toBe(3);
    expect(two.files.package).toBeGreaterThan(0);
    expect(two.files.sample[0]).toBe('packages/beta/src/b.ts'); // direct first
    expect(two.patterns).toEqual([{ glob: 'packages/beta/src/*.ts', files: 1 }, { glob: 'packages/shared/**', files: 1 }]);
    // a work item whose commit changed those files: direct first, the package ones folded, shared only counted
    await must(g, 'addItem', { title: 'The item', release: '0.8.0' });
    const item = (await rows(`MATCH (i:Item) RETURN i.id AS id`))[0]!['id'] as string;
    await must(g, 'newWork', { id: 'build-it', title: 'Build it', item });
    R.git('checkout', '-q', '-b', 'feature');
    R.commit('feat: touch alpha, beta and shared\n\nWork: build-it', { 'packages/alpha/src/a.ts': 'a2\n', 'packages/shared/x.ts': 'shared2\n', 'packages/beta/src/b.ts': 'b2\n' });
    R.git('checkout', '-q', 'integrate/0.8.0');
    R.git('merge', '-q', '--no-ff', '-m', 'Merge feature', 'feature');
    await S.srv.jobs.syncNow();
    const rf = (await gql<{ recordFeatures: { direct: { id: string; files: number }[]; package: { id: string }[]; shared: number; sharedLimit: number } }>(`query($id: ID!) { recordFeatures(id: $id) { direct { id files } package { id } shared sharedLimit } }`, { id: 'build-it' })).recordFeatures;
    expect(rf.direct.map((d) => d.id).sort()).toEqual(['alpha.one', 'alpha.two']);
    expect(rf.shared).toBe(0); // the two other matches of packages/shared/x.ts are owned by @acme/beta, which holds b.ts: their best reach is the owner package, not shared
    expect(rf.sharedLimit).toBe(2);
    expect(rf.package.map((p) => p.id).sort()).toEqual(['odd.package', 'schema-designer.model', 'schema.model']);
    // // owner package @acme/alpha, a feature that did not match by pattern
    const viaItem = (await gql<{ recordFeatures: { direct: { id: string }[] } }>(`query($id: ID!) { recordFeatures(id: $id) { direct { id } } }`, { id: item })).recordFeatures;
    expect(viaItem.direct.map((d) => d.id).sort()).toEqual(['alpha.one', 'alpha.two']);
    // a work that touched only the shared file reaches nothing directly: three features, counted
    await must(g, 'newWork', { id: 'only-shared', title: 'Only shared', item });
    R.commit('feat: touch shared\n\nWork: only-shared', { 'packages/shared/x.ts': 'shared3\n' });
    await S.srv.jobs.syncNow();
    const rs = (await gql<{ recordFeatures: { direct: unknown[]; package: unknown[]; shared: number } }>(`query($id: ID!) { recordFeatures(id: $id) { direct { id } package { id } shared } }`, { id: 'only-shared' })).recordFeatures;
    expect(rs).toEqual({ direct: [], package: [], shared: 3 });
    // and the feature page lists the work
    expect((await page('alpha.one')).work.map((w: { id: string }) => w.id)).toContain('build-it');
    expect((await list({ w: true })).domains.flatMap((d) => d.rows.map((r) => r.id)).sort()).toContain('alpha.one');
  }, 180_000);

  it('`dragsilk list features`, `dragsilk show <feature>` and the features on `dragsilk show` of work', async () => {
    R = build();
    S = await start(R.dir);
    await S.srv.jobs.syncNow();
    const l = await track(S, 'list', 'features', '--domain', 'alpha');
    expect(l.code).toBe(0);
    expect(l.out).toContain('alpha.one');
    expect(l.out).not.toContain('schema.model');
    const lj = JSON.parse((await track(S, 'list', 'features', '--status', 'planned', '--json')).out) as { features: { id: string }[] };
    expect(lj.features.map((f) => f.id)).toEqual(['tauri.sessions']);
    const s = await track(S, 'show', 'alpha.one');
    expect(s.code).toBe(0);
    expect(s.out).toMatch(/alpha\.one {2}shipped {2}community/);
    expect(s.out).toContain('website/docs/guide/alpha.md');
    expect(s.out).toContain('Agent tool: built (acme_alpha)');
    expect((await track(S, 'list', 'features', '--status', 'nope')).code).not.toBe(0);
    expect((await track(S, 'show', 'no.such-feature')).code).not.toBe(0);
  }, 120_000);
});

describe('documents: confirm and dismiss a suggestion (a judgement)', () => {
  it('a confirmed document is linked, a dismissed one is gone, clear brings the guess back; the owner wins over an agent', async () => {
    R = build();
    S = await start(R.dir);
    await S.srv.jobs.syncNow();
    const P = 'docs/architecture/alpha-notes.md';
    const state = async (): Promise<string | undefined> => ((await page('alpha.one')).documents as { path: string; state: string }[]).find((d) => d.path === P)?.state;
    expect(await state()).toBe('suggested');
    await ok('setFeatureDocument', { feature: 'alpha.one', path: P, verdict: 'confirmed' });
    expect(await state()).toBe('linked');
    expect((await list()).domains.flatMap((d) => d.rows).find((r) => r.id === 'alpha.one')!.documents).toBe(3);
    await ok('setFeatureDocument', { feature: 'alpha.one', path: P, verdict: 'dismissed' });
    expect(await state()).toBeUndefined();
    await ok('setFeatureDocument', { feature: 'alpha.one', path: P, verdict: 'clear' });
    expect(await state()).toBe('suggested');
    // a judgement is kept in the export and survives a re-import
    await ok('setFeatureDocument', { feature: 'alpha.one', path: P, verdict: 'confirmed' });
    await S.srv.jobs.syncNow();
    expect(await state()).toBe('linked');
    // refusals
    expect(await refused('setFeatureDocument', { feature: 'no.such-feature', path: P, verdict: 'confirmed' })).toMatch(/unknown feature/);
    expect(await refused('setFeatureDocument', { feature: 'alpha.one', path: '../x', verdict: 'confirmed' })).toMatch(/\.\./);
    expect(await refused('setFeatureDocument', { feature: 'alpha.one', path: P, verdict: 'maybe' })).toMatch(/confirmed, dismissed or clear/);
    const r = await sendMutation(S.url, 'setFeatureDocument', { feature: 'alpha.one', path: P, verdict: 'dismissed' }, { by: 'owner' });
    expect(r.kind === 'ok' || /owner/.test(JSON.stringify(r))).toBe(true);
  }, 120_000);
});

describe('research (10.4, P14)', () => {
  it('imports every topic: title, date and summary from the README; front matter links are linked, text links suggested; ids that match nothing are doctor lines; a README with no front matter imports', async () => {
    R = build();
    S = await start(R.dir);
    await S.srv.jobs.syncNow();
    const all = (await gql<{ researchList: Record<string, any>[] }>(`query { researchList { ${ROW} } }`)).researchList; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(all.map((r) => r['title']).sort()).toEqual(['Alpha research', 'Beta notes']);
    const alpha = all.find((r) => r['title'] === 'Alpha research')!;
    expect(alpha).toMatchObject({ date: '2026-12-20', origin: 'import', state: 'current', summary: expect.stringContaining('layered approach'), location: { kind: 'repo', repo: 'acme-app', path: 'docs/research/alpha-topic', gone: false } });
    expect(alpha['summary']).not.toContain('not the summary');
    expect(alpha['id']).toMatch(/^R-\d{3}$/);
    const links = (alpha['about'] as { id: string; state: string; source: string }[]).map((a) => `${a.id}|${a.state}|${a.source}`).sort();
    expect(links).toContain('alpha.one|linked|readme'); // front matter
    expect(links).toContain('alpha|linked|readme'); // a domain name
    expect(links).toContain('alpha.two|suggested|text'); // the text
    expect(links.some((l) => l.startsWith('no.such-feature'))).toBe(false); // never silently linked
    const beta = all.find((r) => r['title'] === 'Beta notes')!;
    expect(beta['date']).toBe('2026-11-02');
    expect((beta['about'] as { id: string }[]).map((a) => a.id)).toEqual(['schema.model']);
    // the ids that match nothing are listed, never dropped quietly
    const d = await track(S, 'doctor');
    expect(d.code).toBe(5);
    expect(d.out).toMatch(/Research front matter ids that match nothing: 1/);
    expect(d.out).toContain('no.such-feature');
    expect(d.out).toContain('not-an-initiative');
    expect(d.out).toContain('BUG-20261201-in-the-text'); // names a bug the tracker does not know
    // ids are stable across a re-import by repo + path
    const ids = all.map((r) => r['id']).sort();
    R.commit('docs: touch the research', { 'docs/research/beta-topic/README.md': `${README_TWO}\nMore.\n` });
    await S.srv.jobs.syncNow();
    expect((await gql<{ researchList: { id: string }[] }>(`query { researchList { id } }`)).researchList.map((r) => r.id).sort()).toEqual(ids);
    // the research shows on the feature it is about, and its README is read from git
    expect((await page('alpha.one')).research.map((r: { title: string }) => r.title)).toEqual(['Alpha research']);
    const p = (await gql<{ researchPage: { readme: string | null; badAbout: string[] } }>(`query($id: ID!) { researchPage(id: $id) { readme badAbout } }`, { id: alpha['id'] })).researchPage;
    expect(p.readme).toContain('# Alpha research');
    expect(p.badAbout.length).toBe(3);
  }, 120_000);

  it('a person adds research with ABOUT links (to records, a feature and a domain), adds and removes links, confirms and dismisses a suggestion, marks it superseded', async () => {
    R = build();
    S = await start(R.dir);
    await S.srv.jobs.syncNow();
    await must(g, 'addItem', { title: 'An item', release: '0.8.0' });
    const item = (await rows(`MATCH (i:Item) RETURN i.id AS id`))[0]!['id'] as string;
    const made = await ok('addResearch', { title: 'Outside notes', summary: 'What we learned.', location: 'https://example.com/paper', about: [item, 'alpha.one', 'domain:schema'] });
    const id = made.id!;
    expect(id).toMatch(/^R-\d{3}$/);
    const about = async (x: string): Promise<{ id: string; link: string; source: string }[]> => (await gql<{ researchAbout: { id: string; link: string; source: string }[] }>(`query($i: ID!) { researchAbout(id: $i) { id link source } }`, { i: x })).researchAbout;
    expect((await about(item)).map((r) => r.id)).toEqual([id]);
    expect((await about('alpha.one')).map((r) => r.id)).toContain(id);
    expect((await about('domain:schema')).map((r) => r.id)).toEqual([id]);
    expect((await about('0.8.0')).map((r) => r.id)).toEqual([]); // a release id with dots is a release, not a missing feature
    // also / remove, and a repeat says so
    await ok('researchAlso', { id, target: 'schema.model' });
    expect((await about('schema.model')).map((r) => r.id)).toContain(id);
    expect((await ok('researchAlso', { id, target: 'schema.model' })).message).toMatch(/already about/);
    await ok('researchRemove', { id, target: 'schema.model' });
    expect((await about('schema.model')).map((r) => r.id)).not.toContain(id);
    // a suggestion from the text is confirmed by `also` and dismissed by `remove`
    const alpha = (await gql<{ researchList: { id: string; title: string }[] }>(`query { researchList { id title } }`)).researchList.find((r) => r.title === 'Alpha research')!.id;
    expect((await about('alpha.two')).find((r) => r.id === alpha)).toMatchObject({ link: 'suggested', source: 'text' });
    await ok('researchAlso', { id: alpha, target: 'alpha.two' });
    expect((await about('alpha.two')).find((r) => r.id === alpha)).toMatchObject({ link: 'linked', source: 'person' });
    await ok('researchRemove', { id: alpha, target: 'alpha.two' });
    expect((await about('alpha.two')).map((r) => r.id)).not.toContain(alpha);
    await S.srv.jobs.syncNow(); // a re-import keeps the dismissal
    R.commit('docs: touch the research', { 'docs/research/alpha-topic/README.md': `${README_ONE}\nA line.\n` });
    await S.srv.jobs.syncNow();
    expect((await about('alpha.two')).map((r) => r.id)).not.toContain(alpha);
    // superseded
    await ok('researchSupersede', { id: alpha, by: id });
    const row = (await gql<{ researchList: { id: string; state: string; supersededBy: string | null }[] }>(`query { researchList { id state supersededBy } }`)).researchList.find((r) => r.id === alpha)!;
    expect(row).toMatchObject({ state: 'superseded', supersededBy: id });
    expect((await ok('researchSupersede', { id: alpha, by: null })).id).toBeDefined();
    // the same location twice is refused
    expect(await refused('addResearch', { title: 'Again', location: 'https://example.com/paper' })).toMatch(/already holds/);
    // CLI
    const c = await track(S, 'research', 'add', '--title', 'From the CLI', '--location', 'vault:notes/ideas/one.md', '--about', 'alpha.one', '--summary', 'one line');
    expect(c.code).toBe(0);
    const rid = c.out.trim();
    expect(rid).toMatch(/^R-\d{3}$/);
    expect((await track(S, 'research', rid, '--also', item)).code).toBe(0);
    expect((await track(S, 'research', rid, '--superseded-by', id)).code).toBe(0);
    const lr = JSON.parse((await track(S, 'list', 'research', '--about', 'alpha.one', '--json')).out) as { id: string }[];
    expect(lr.map((r) => r.id)).toContain(rid);
    const sh = await track(S, 'show', rid);
    expect(sh.out).toContain('vault:notes/ideas/one.md');
    expect(sh.out).not.toContain('/somewhere/else'); // the vault path never shows the root's folder
    // research about a work item or a bug shows in `dragsilk show`
    const w = await track(S, 'show', item);
    expect(w.out).toContain('Research:');
    expect(w.out).toContain('Outside notes');
  }, 180_000);

  it('locations are hostile data: absolute paths, .., credentials in an address, a vault root that is not configured, a script address', async () => {
    R = build();
    S = await start(R.dir);
    await S.srv.jobs.syncNow();
    for (const location of ['/etc/passwd', 'acme-app:../x', 'docs/../../x', 'acme-app:/abs', 'https://user:pw@example.com/x', 'javascript:alert(1)', 'https://exa mple.com', 'vault:other/x.md', 'vault:notes//abs', 'vault:notes/../x', 'vault:notes', '', 'x\0y', 'nope-repo:docs/x.md', `https://example.com/${'a'.repeat(600)}`, '-rf']) {
      const r = await sendMutation(S.url, 'addResearch', { title: 'T', location }, agent);
      expect(r.kind, JSON.stringify(location).slice(0, 60)).not.toBe('ok');
    }
    expect(await n(`MATCH (r:Research {origin: 'person'}) RETURN count(r) AS n`)).toBe(0);
    // a title with a control character or too long
    expect((await sendMutation(S.url, 'addResearch', { title: 'a\u0001b', location: 'https://example.com/a' }, agent)).kind).not.toBe('ok');
    expect((await sendMutation(S.url, 'addResearch', { title: 'x'.repeat(201), location: 'https://example.com/a' }, agent)).kind).not.toBe('ok');
    // a repository path that is a file or folder of the registry repository is fine
    const good = await ok('addResearch', { title: 'In the repo', location: 'docs/research/alpha-topic/extra.md' });
    expect(await refused('addResearch', { title: 'Outside', location: 'docs/architecture/view-kit.md' })).toContain('docs/research/'); // outside the research folder
    const p = (await gql<{ researchPage: { readme: string | null; location: { text: string } } }>(`query($id: ID!) { researchPage(id: $id) { readme location { text } } }`, { id: good.id })).researchPage;
    expect(p.location.text).toBe('acme-app:docs/research/alpha-topic/extra.md');
    expect(p.readme).toBe('# kit\n');
  }, 120_000);

  it('research whose repository location is gone, whose vault root is not configured, or that is about nothing is a doctor line', async () => {
    R = build();
    S = await start(R.dir);
    await S.srv.jobs.syncNow();
    await ok('addResearch', { title: 'Folder that will go', location: 'docs/research/alpha-topic/extra.md', about: ['alpha.one'] });
    await ok('addResearch', { title: 'Nothing about', location: 'https://example.com/n' });
    R.commit('docs: remove a folder and a topic', { 'docs/research/alpha-topic/extra.md': null, 'docs/research/beta-topic/README.md': null });
    await S.srv.jobs.syncNow();
    const d = await track(S, 'doctor');
    expect(d.out).toMatch(/Research whose location is gone: 2/);
    expect(d.out).toContain('docs/research/alpha-topic/extra.md');
    expect(d.out).toContain('docs/research/beta-topic');
    expect(d.out).toMatch(/Research about nothing, or with suggested links nobody looked at \(for information\): 2/); // the one added by hand, and the topic whose folder is gone (its imported links went with the cache)
    expect(d.out).toContain('Nothing about');
    // the record stays, without the text of the README that is gone (round 3 of the read gate: a record the import did not visit is blanked)
    expect(await n(`MATCH (r:Research {path: 'docs/research/beta-topic', title: 'beta-topic', summary: '', gone: true}) RETURN count(r) AS n`)).toBe(1);
    expect(await n(`MATCH (r:Research {title: 'Beta notes'}) RETURN count(r) AS n`)).toBe(0);
    expect(await n(`MATCH (r:Research {title: 'Folder that will go'}) RETURN count(r) AS n`)).toBe(1); // a person's record keeps what the person typed
  }, 120_000);
});
