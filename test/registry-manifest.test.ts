// Brief 3f: the features import reads one manifest in the `features` format 1 (FORMATS.md 3), from git at the reference branch
// (`.dragsilk/features.json`) or from the profile folder. Synthetic repositories and profiles only (project acme-app).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runQuery, sendMutation } from '../src/cli/client.ts';
import { importIfChanged } from '../src/registry/import.ts';
import { parseManifest } from '../src/registry/manifest.ts';
import { parseProfile } from '../src/profile/schema.ts';
import type { LoadedProfile } from '../src/profile/types.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { cleanup, startTestServer, tmp, track, type TestServer } from './helpers.ts';
import { scratchRepo, type Scratch } from './git-fixture.ts';

let g: Graph;
let S: TestServer | null = null;
beforeAll(() => {
  g = openGraph();
});
afterAll(async () => {
  await g.close();
  cleanup();
});
beforeEach(async () => {
  await reset(g.driver, 140);
});
afterEach(async () => {
  await S?.close();
  S = null;
});

const MANIFEST = {
  format: 1,
  generated_by: 'hand',
  packages: [{ name: '@acme/ui', folder: 'packages/ui' }],
  features: [
    { id: 'view.select', domain: 'view', status: 'shipped', description: 'Select nodes.', attributes: { edition: 'community' }, packages: ['@acme/ui'], files: ['src/select/**'], help: 'docs/help/select.md', 'x-owner': 'someone' },
    { id: 'view.zoom', domain: 'view', status: 'shipped', description: 'Zoom.', packages: ['tools'], help: 'docs/help/zoom.md', documents: [{ path: 'docs/architecture/zoom.md', type: 'architecture' }] },
  ],
  commands: [{ name: 'select.all', features: ['view.select'] }],
  tools: [{ name: 'select_nodes', state: 'built', title: 'Select nodes', command: 'select.all' }],
  initiatives: [{ id: 'selection', title: 'Selection', status: 'active' }],
  'x-anything': { ignored: true },
};
const FILES: Record<string, string> = {
  'src/select/a.ts': 'a\n',
  'packages/ui/b.ts': 'b\n',
  'tools/c.ts': 'c\n',
  'docs/help/select.md': '# Select\n',
  'docs/architecture/zoom.md': '# Zoom\n',
  'docs/notes.md': '# Notes\n\nAbout view.zoom.\n',
};

function repo(extra: Record<string, string | null> = {}): Scratch {
  const r = scratchRepo({ 'README.md': 'scratch\n' }, 'chore: root');
  r.git('checkout', '-q', '-b', 'trunk');
  r.commit('chore: code', { ...FILES, ...extra });
  return r;
}
const config = (dir: string): Record<string, unknown> => ({ repo: dir, reference_checkouts: [], repos: [{ name: 'acme-app', path: dir }], code_reference: 'trunk' });
function profile(dir: string, features: Record<string, unknown>): LoadedProfile {
  const pdir = tmp('tracker-profile-');
  const json = { format: 1, id: 'acme-app', repos: [{ name: 'acme-app', path: dir, reference_branch: 'trunk' }], sources: { features: { repo: 'acme-app', ...features } } };
  return { id: 'acme-app', dir: pdir, file: join(pdir, 'project.json'), sha256: '0'.repeat(64), profile: parseProfile(json, 'project.json') };
}

/** The records the page reads, for comparing two imports. */
async function records(): Promise<unknown> {
  return {
    f: await g.cypher(`MATCH (f:Feature) OPTIONAL MATCH (f)-[:OWNED_BY]->(p:Package) WITH f, p ORDER BY p.id RETURN f.id AS id, f.area AS area, f.edition AS edition, f.package AS pkg, f.docs AS docs, f.docsMissing AS missing, f.patternFiles AS pf, collect(p.id) AS packages ORDER BY id`),
    d: await g.cypher(`MATCH (f:Feature)-[e:DOCUMENTED_BY]->(d:Document) RETURN f.id AS f, d.path AS path, d.type AS type, e.source AS source, e.state AS state ORDER BY f, path`),
    c: await g.cypher(`MATCH (c:Command)-[i:IMPLEMENTS]->(f:Feature) RETURN c.id AS c, f.id AS f, i.shared AS shared`),
    t: await g.cypher(`MATCH (t:Tool) RETURN t.id AS id, t.state AS state, t.title AS title, t.command AS command`),
    p: await g.cypher(`MATCH (p:Package) RETURN p.id AS id, p.folder AS folder, p.discovered AS discovered ORDER BY id`),
  };
}

const featureFiles = async (id: string): Promise<{ pattern: number; package: number }> => (await runQuery<{ featurePage: { files: { pattern: number; package: number } } }>(S!.url, `query($id: ID!) { featurePage(id: $id) { files { pattern package } } }`, { id })).featurePage.files;

describe('the features manifest', () => {
  it('from the repository: imports, links files by `files` and by `packages` folders, and a missing help file is a doctor line', async () => {
    const r = repo({ '.dragsilk/features.json': JSON.stringify(MANIFEST) });
    S = await startTestServer({ config: config(r.dir) });
    const line = await S.srv.jobs.syncNow();
    expect(line).toMatch(/registry import from acme-app trunk \w+ \(repo\): 2 features, 1 domains/);
    expect(await g.cypher(`MATCH (f:Feature) RETURN f.id AS id, f.edition AS e, f.package AS p ORDER BY id`)).toEqual([{ id: 'view.select', e: 'community', p: '@acme/ui' }, { id: 'view.zoom', e: '', p: 'tools' }]);
    expect(await featureFiles('view.select')).toEqual({ pattern: 1, package: 1 }); // src/select/a.ts by its glob, packages/ui/b.ts by its package folder
    expect(await featureFiles('view.zoom')).toEqual({ pattern: 0, package: 1 }); // `tools` is a folder of the commit
    const rec = (await records()) as { d: unknown[]; t: unknown[]; p: unknown[] };
    expect(rec.d).toEqual([
      { f: 'view.select', path: 'docs/help/select.md', type: 'help', source: 'docs-field', state: 'linked' },
      { f: 'view.zoom', path: 'docs/architecture/zoom.md', type: 'architecture', source: 'registry-documents', state: 'linked' },
      { f: 'view.zoom', path: 'docs/notes.md', type: 'other', source: 'text', state: 'suggested' },
    ]);
    expect(rec.t).toEqual([{ id: 'select_nodes', state: 'built', title: 'Select nodes', command: 'select.all' }]);
    expect(rec.p).toEqual([{ id: 'acme-app:@acme/ui', folder: 'packages/ui', discovered: true }, { id: 'acme-app:tools', folder: 'tools', discovered: false }]);
    const d = JSON.parse((await track(S, 'doctor', '--json')).out) as { lists: { key: string; lines: { text: string }[] }[] };
    expect(d.lists.find((l) => l.key === 'feature-docs-unmapped')!.lines.map((l) => l.text)).toEqual(['view.zoom is shipped and its help file docs/help/zoom.md is not in the repository at trunk']);
    expect(d.lists.map((l) => l.key)).not.toContain('features-manifest-invalid');
    // the manifest says nothing of where it came from: no staleness line
    expect(d.lists.map((l) => l.key)).not.toContain('features-manifest-stale');
  }, 120_000);

  it('from the profile folder: the same manifest gives the same records', async () => {
    const r = repo({ '.dragsilk/features.json': JSON.stringify(MANIFEST) });
    S = await startTestServer({ config: config(r.dir) });
    await S.srv.jobs.syncNow();
    const fromRepo = await records();
    await S.close();
    S = null;
    await reset(g.driver, 140);
    const r2 = repo();
    const p = profile(r2.dir, { location: 'profile' });
    writeFileSync(join(p.dir, 'features.json'), JSON.stringify(MANIFEST));
    S = await startTestServer({ config: config(r2.dir), extra: { profiles: [p] } });
    expect(await S.srv.jobs.syncNow()).toMatch(/registry import from acme-app trunk \w+ \(profile\): 2 features/);
    expect(await records()).toEqual(fromRepo);
  }, 120_000);

  it('format 2, a duplicate id and a file over 8 MB are each refused with one line, and the last import is kept', async () => {
    const r = repo();
    const p = profile(r.dir, { location: 'profile', path: 'sub/manifest.json' });
    mkdirSync(join(p.dir, 'sub'));
    const file = join(p.dir, 'sub', 'manifest.json');
    writeFileSync(file, JSON.stringify(MANIFEST));
    S = await startTestServer({ config: config(r.dir), extra: { profiles: [p] } });
    await S.srv.jobs.syncNow();
    const kept = await records();
    const SECRET = 'zzinventedtextofthefile';
    const bad: [string, string, RegExp][] = [
      ['format 2', JSON.stringify({ ...MANIFEST, format: 2, features: [{ id: SECRET }] }), /^the manifest has format 2: this build reads features format 1$/],
      ['a duplicate id', JSON.stringify({ ...MANIFEST, features: [MANIFEST.features[0], { ...MANIFEST.features[0], description: SECRET }] }), /^features\[1\]\.id is a feature id that appears more than once$/],
      ['over 8 MB', JSON.stringify({ ...MANIFEST, 'x-pad': SECRET.repeat(400_000) }), /^the manifest is \d+ bytes: larger than 8 MB, not read$/],
    ];
    for (const [what, text, re] of bad) {
      writeFileSync(file, text);
      expect(await importIfChanged(S.srv.app), what).toMatch(/^registry import skipped/);
      expect(await records(), what).toEqual(kept);
      const d = JSON.parse((await track(S, 'doctor', '--json')).out) as { lists: { key: string; lines: { text: string }[] }[] };
      const lines = d.lists.find((l) => l.key === 'features-manifest-invalid')?.lines.map((l) => l.text) ?? [];
      expect(lines.length, what).toBe(1);
      expect(lines[0], what).toMatch(/^sub\/manifest\.json: /);
      expect(lines[0]!.slice('sub/manifest.json: '.length), what).toMatch(re);
      expect(JSON.stringify(d), what).not.toContain(SECRET);
    }
    // a good manifest again: the line goes
    writeFileSync(file, JSON.stringify(MANIFEST));
    expect(await importIfChanged(S.srv.app)).toMatch(/registry: unchanged|registry import from/);
  }, 180_000);

  it('a manifest generated from another commit than the reference tip is an information line', async () => {
    const r = repo();
    const old = r.head();
    r.commit('chore: more', { 'src/select/b.ts': 'b\n' });
    r.commit('chore: the manifest', { '.dragsilk/features.json': JSON.stringify({ ...MANIFEST, generated_from: { ref: 'trunk', commit: old }, generated_at: '2026-12-30T12:00:00Z' }) });
    S = await startTestServer({ config: config(r.dir) });
    await S.srv.jobs.syncNow();
    const d = JSON.parse((await track(S, 'doctor', '--json')).out) as { lists: { key: string; information: boolean; lines: { text: string }[] }[] };
    const l = d.lists.find((x) => x.key === 'features-manifest-stale')!;
    expect(l.information).toBe(true);
    expect(l.lines.map((x) => x.text)).toEqual([`.dragsilk/features.json was generated from ${old.slice(0, 8)} at 2026-12-30T12:00:00Z; trunk is at ${r.tipOf('trunk').slice(0, 8)}`]);
  }, 120_000);

  it('a page in the help folder that a person confirms is a help page: the feature leaves feature-no-help-page', async () => {
    const r = repo({ '.dragsilk/features.json': JSON.stringify(MANIFEST), 'docs/help/zoom-more.md': '# Zoom\n\nMore on view.zoom.\n' });
    S = await startTestServer({ config: config(r.dir) });
    await S.srv.jobs.syncNow();
    const noHelp = async (): Promise<string[]> => ((JSON.parse((await track(S!, 'doctor', '--json')).out) as { lists: { key: string; lines: { id: string }[] }[] }).lists.find((l) => l.key === 'feature-no-help-page')?.lines ?? []).map((l) => l.id);
    expect(await g.cypher(`MATCH (:Feature {id: 'view.zoom'})-[e:DOCUMENTED_BY]->(d:Document {path: 'docs/help/zoom-more.md'}) RETURN d.type AS t, e.state AS s`)).toEqual([{ t: 'help', s: 'suggested' }]);
    expect(await noHelp()).toContain('view.zoom');
    const done = await sendMutation(S.url, 'setFeatureDocument', { feature: 'view.zoom', path: 'docs/help/zoom-more.md', verdict: 'confirmed' }, { by: 'builder' });
    expect(done.kind).toBe('ok');
    expect(await noHelp()).not.toContain('view.zoom');
  }, 120_000);

  it('the parse: x- keys are ignored at any depth, an unknown key is refused without its text, a path with .. is refused', () => {
    expect(parseManifest(JSON.stringify(MANIFEST), 'id').ok).toBe(true);
    const unknown = parseManifest(JSON.stringify({ ...MANIFEST, 'Evil Key With Text': 1 }), 'id');
    expect(unknown).toMatchObject({ ok: false, problem: 'the manifest has a key this format does not have' });
    const named = parseManifest(JSON.stringify({ ...MANIFEST, features: [{ ...MANIFEST.features[0], colour: 'red' }] }), 'id');
    expect(named).toMatchObject({ ok: false, problem: 'features[0] has a key this format does not have (colour)' });
    expect(parseManifest(JSON.stringify({ ...MANIFEST, features: [{ ...MANIFEST.features[0], help: '../etc/passwd' }] }), 'id')).toMatchObject({ ok: false, problem: 'features[0].help is not a plain repository path' });
    expect(parseManifest('{ not json', 'id')).toMatchObject({ ok: false, problem: 'the manifest is not valid JSON' });
    expect(parseManifest(JSON.stringify({ features: [] }), 'id')).toMatchObject({ ok: false, problem: 'the manifest has no format: this build reads features format 1' });
  });
});
