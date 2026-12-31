// 10.1 for slice 2 (design note 10.1, build spec step 5): what a person decided about documents, research and initiatives is a
// judgement, keyed by stable text, and survives a wipe and a rebuild of the registry cache. Scratch repository, throwaway database.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runQuery, sendMutation } from '../src/cli/client.ts';
import { CACHE_EDGES, CACHE_LABELS } from '../src/lib/cache-types.ts';
import { exportText } from '../src/ops/export.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { must, releases } from './graph/kit.ts';
import { cleanup, startTestServer, track, type TestServer } from './helpers.ts';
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
const ok = async (name: string, vars: Record<string, unknown>): Promise<{ id: string | null }> => {
  const r = await sendMutation(S!.url, name, vars, agent);
  expect(r, `${name} ${JSON.stringify(vars)} -> ${JSON.stringify(r).slice(0, 300)}`).toMatchObject({ kind: 'ok' });
  return (r as { done: { id: string | null } }).done;
};

interface Rec { k: string; labels?: string[]; id?: string; type?: string; from?: { label: string }; to?: { label: string }; props?: Record<string, unknown> }
const exported = async (): Promise<Rec[]> => (await exportText(g.driver)).text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Rec);
const judgementsOf = (recs: Rec[]): string[] => recs.filter((r) => r.k === 'node' && r.labels?.includes('Judgement')).map((r) => JSON.stringify(r)).sort();

/** What the page would read about every slice-2 judgement. */
async function snapshot(research: string, item: string): Promise<unknown> {
  const docs = ((await gql<{ featurePage: { documents: { path: string; state: string }[] } }>(`query { featurePage(id: "alpha.one") { documents { path state } } }`)).featurePage.documents).map((d) => `${d.path}|${d.state}`).sort();
  const about = async (id: string): Promise<string[]> => (await gql<{ researchAbout: { id: string; link: string; source: string }[] }>(`query($i: ID!) { researchAbout(id: $i) { id link source } }`, { i: id })).researchAbout.map((r) => `${r.id}|${r.link}|${r.source}`).sort();
  const map = (await gql<{ initiativeMap: { slug: string; record: string | null; state: string }[] }>(`{ initiativeMap { slug record state } }`)).initiativeMap.map((m) => `${m.slug}|${m.record}|${m.state}`).sort();
  const page = (await gql<{ researchPage: { title: string; summary: string; location: { text: string }; state: string; supersededBy: string | null; about: { id: string; state: string }[] } }>(`query($i: ID!) { researchPage(id: $i) { title } }`, { i: research })).researchPage;
  return { docs, onFeature: await about('alpha.one'), onItem: await about(item), onDomain: await about('domain:schema'), onSchemaModel: await about('schema.model'), map, page: page.title };
}

describe('10.1 for slice 2: a rebuild of the registry cache loses no judgement', () => {
  it('a confirmed and a dismissed document, research a person added with its links, a dismissed imported link, the initiative mapping: wipe every cache type, rebuild, all attached; the export holds them and no cache type', async () => {
    R = build();
    S = await startTestServer({ config: { repo: R.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: R.dir }], code_reference: 'integrate/0.8.0', shared_file_features: 2 } });
    await S.srv.jobs.syncNow();
    await must(g, 'addItem', { title: 'An item', release: '0.8.0' });
    const item = (await rows(`MATCH (i:Item) RETURN i.id AS id`))[0]!['id'] as string;
    await ok('newInitiative', { title: 'Initiative one', summary: 'A test initiative that says what it is in a line.' });
    const pid = (await rows(`MATCH (i:Initiative) RETURN i.id AS id`))[0]!['id'] as string;

    const CONFIRMED = 'docs/architecture/alpha-notes.md';
    await ok('setFeatureDocument', { feature: 'alpha.one', path: CONFIRMED, verdict: 'confirmed' });
    await ok('setFeatureDocument', { feature: 'alpha.one', path: 'docs/architecture/view-kit.md', verdict: 'dismissed' }); // not suggested: a decision all the same, kept as written
    const made = (await ok('addResearch', { title: 'Outside notes', summary: 'Learned.', location: 'https://example.com/paper', about: [item, 'alpha.one', 'domain:schema'] })).id!;
    await ok('researchAlso', { id: made, target: 'schema.model' });
    const imported = (await gql<{ researchList: { id: string; title: string }[] }>(`query { researchList { id title } }`)).researchList.find((r) => r.title === 'Alpha research')!.id;
    await ok('researchRemove', { id: imported, target: 'alpha.two' }); // an imported suggestion dismissed
    await ok('researchAlso', { id: imported, target: item }); // a link to a record by hand
    await ok('setInitiativeRepoSlug', { id: pid, slug: 'init-one' });
    const before = await snapshot(made, item);
    expect(before).toMatchObject({ onItem: expect.arrayContaining([`${made}|linked|person`, `${imported}|linked|person`]) });

    // the export holds the judgements and the research records, and no cache type
    const a = await exported();
    const j = judgementsOf(a);
    const has = (...parts: string[]): boolean => j.some((x) => parts.every((p) => x.includes(p)));
    expect(has('doc-confirmed', CONFIRMED, 'confirmed')).toBe(true);
    expect(has('doc-confirmed', 'view-kit.md', 'dismissed')).toBe(true);
    expect(has('research-about', made, 'feature:alpha.one')).toBe(true);
    expect(has('research-about', made, 'domain:schema')).toBe(true);
    expect(has('research-about', imported, 'feature:alpha.two', 'dismissed')).toBe(true);
    expect(has('initiative-slug', pid, 'init-one')).toBe(true);
    expect(a.some((r) => r.k === 'node' && r.labels?.includes('Research') && r.id === made)).toBe(true);
    expect(a.some((r) => r.k === 'node' && r.labels?.includes('Research') && r.id === imported)).toBe(true); // stable id, by repo and path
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
    for (const label of ['Feature', 'Domain', 'Document', 'FilePattern', 'Package', 'Tool', 'Command']) expect(await n(`MATCH (x) WHERE $l IN labels(x) RETURN count(x) AS n`, { l: label }), label).toBe(0);
    expect(judgementsOf(await exported())).toEqual(j);
    expect(await n(`MATCH (r:Research) RETURN count(r) AS n`)).toBe(3); // the records stay

    // rebuild: the next sync reads the registry again (the repository record is gone, so nothing says "unchanged")
    await S.srv.jobs.syncNow();
    expect(await n(`MATCH (f:Feature) RETURN count(f) AS n`)).toBe(6);
    expect(await snapshot(made, item)).toEqual(before);
    expect(judgementsOf(await exported())).toEqual(j); // the rebuild wrote none and changed none
    expect(await n(`MATCH (r:Research) RETURN count(r) AS n`)).toBe(3); // and made no second record for the imported ones
    expect(((await gql<{ researchList: { id: string }[] }>(`query { researchList { id } }`)).researchList.map((r) => r.id)).includes(imported)).toBe(true);

    // the doctor lists only what no rebuild could find: nothing here
    const d = await track(S, 'doctor');
    expect(d.out).not.toMatch(/Judgements whose target the rebuild could not find/);

    // a feature that left the registry: its judgements are doctor lines with the command that removes them
    R.commit('chore: drop alpha.one', { [MANIFEST_PATH]: manifestOf(FEATURE_ROWS.filter((f) => f['id'] !== 'alpha.one'), REST) });
    await S.srv.jobs.syncNow();
    const d2 = await track(S, 'doctor');
    expect(d2.out).toMatch(/Judgements whose target the rebuild could not find: \d+/);
    expect(d2.out).toContain('alpha.one');
    expect(d2.out).toMatch(/dragsilk research|dragsilk feature-doc/);
  }, 240_000);
});
