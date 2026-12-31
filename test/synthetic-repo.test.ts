// The cross-checks that used to run against a real application repository, now on a made-up one ("acme-app") that this file builds
// in a scratch folder: two workspace packages, a root app, an app crate, a registry of 24 features in 4 domains and 14 bug files.
// What it no longer covers: the SIZE of a real repository (hundreds of features, thousands of files) and real path names. The
// package mapping (J3) and "listed under Confirmed too" (J2) are also covered on small repositories by fix-round-b.test.ts and
// code-check.test.ts; here the J5 counts and the D1 "not in a package" rule are checked against a repository built to have several of each.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runQuery } from '../src/cli/client.ts';
import { groupByPackage, packageFor } from '../src/graph/code-check.ts';
import { compileGlob } from '../src/registry/glob.ts';
import { scratchRepo, type Scratch } from './git-fixture.ts';
import { MANIFEST_PATH, manifestOf } from './registry-fixture.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { ROOT, bugText, cleanup, startTestServer, type TestServer } from './helpers.ts';

const REF = 'integrate/0.8.0';
const DOMAINS = ['edit', 'view', 'export', 'connect'];
const q = (name: string): string => readFileSync(join(ROOT, `graphql/queries/${name}.graphql`), 'utf8');

/** 24 features: 6 per domain, each exercised by the files of its own folder (and every fifth by a second folder, so some files are shared). */
function featuresFile(): string {
  const rows: Record<string, unknown>[] = [];
  DOMAINS.forEach((d, di) => {
    for (let i = 0; i < 6; i++) {
      const globs = [`packages/ui/src/${d}/f${i}/**`, ...(i % 5 === 0 ? [`packages/schema/src/${d}/**`] : [])];
      rows.push({ id: `${d}.f${i}`, area: d, package: di % 2 ? '@acme/ui' : '@acme/schema', edition: 'community', status: 'shipped', description: `Feature ${i} of ${d}`, exercisedBy: globs });
    }
  });
  // the packages a converter would find: the root app (its code in src/), its Rust shell, two workspace packages
  const packages = [{ name: 'acme-app', folder: 'src' }, { name: 'acme-app-rust', folder: 'src-tauri' }, { name: '@acme/ui', folder: 'packages/ui' }, { name: '@acme/schema', folder: 'packages/schema' }];
  return manifestOf(rows, { packages });
}

const bugIds = Array.from({ length: 14 }, (_, i) => `BUG-202612${String(1 + i).padStart(2, '0')}-synthetic-bug-${i}`);
/** The path each bug names: spread over the domains, one on a script (in no package), one in the schema package. */
const bugPath = (i: number): string => (i === 12 ? 'scripts/build.ts' : i === 13 ? 'packages/schema/src/edit/model.ts' : `packages/ui/src/${DOMAINS[i % 4]}/f${i % 6}/main.ts`);

let g: Graph;
let R: Scratch;
let S: TestServer;
beforeAll(async () => {
  g = openGraph();
  await reset(g.driver, 150);
  R = scratchRepo({ 'README.md': 'acme\n' }, 'chore: root');
  R.git('checkout', '-q', '-b', REF);
  const files: Record<string, string> = {
    [MANIFEST_PATH]: featuresFile(),
    'package.json': JSON.stringify({ name: 'acme-app' }),
    'src/app/main.ts': 'm\n',
    'Cargo.toml': '[workspace]\nmembers = ["src-tauri"]\n',
    'src-tauri/Cargo.toml': '[package]\nname = "acme-app"\n',
    'src-tauri/src/clipboard.rs': 'c\n',
    'packages/ui/package.json': JSON.stringify({ name: '@acme/ui' }),
    'packages/schema/package.json': JSON.stringify({ name: '@acme/schema' }),
    'scripts/build.ts': 'b\n',
    'packages/schema/src/edit/model.ts': 'x\n',
  };
  for (let i = 0; i < 14; i++) files[bugPath(i)] = 'x\n';
  R.commit('chore: code', files);
  const bugFiles: Record<string, string> = {};
  bugIds.forEach((id, i) => (bugFiles[`docs/bugs/${id}.md`] = bugText(id).replace('Something.', `It breaks in \`${bugPath(i)}\`.`)));
  R.commit('chore: log the bugs', bugFiles);
  // the work "schema-removal": 40 files of pictures, docs and scripts (in no package) and 5 of the schema package, carrying its trailer
  const changed: Record<string, string> = {};
  for (let i = 0; i < 25; i++) changed[`visual/shot-${i}.png`] = `p${i}\n`;
  for (let i = 0; i < 10; i++) changed[`docs/page-${i}.md`] = `d${i}\n`;
  for (let i = 0; i < 5; i++) changed[`scripts/tool-${i}.ts`] = `t${i}\n`;
  for (let i = 0; i < 5; i++) changed[`packages/schema/src/gone-${i}.ts`] = `s${i}\n`;
  R.commit('feat: remove the old schema\n\nWork: schema-removal', changed);
  S = await startTestServer({ config: { repo: R.dir, reference_checkouts: [{ name: REF, path: '.', release: '0.8.0' }], repos: [{ name: 'acme-app', path: R.dir }], code_reference: REF } });
  await S.srv.jobs.syncNow();
}, 300_000);
afterAll(async () => {
  await S?.close();
  await g.close();
  cleanup();
});

describe('the made-up acme-app repository', () => {
  it('J3: paths map to their packages: packages/ui, the root app, the app crate; a script is in none; the bug query groups them', async () => {
    const rows = (await g.cypher(`MATCH (p:Package) WHERE p.discovered = true RETURN p.repo AS repo, p.name AS name, p.folder AS folder`)).map((r) => ({ repo: String(r['repo']), name: String(r['name']), folder: String(r['folder']) }));
    const list = rows.filter((p) => p.repo === 'acme-app').sort((a, b) => b.folder.length - a.folder.length);
    expect(packageFor(list, 'packages/ui/src/view/f1/main.ts')).toMatchObject({ name: '@acme/ui', folder: 'packages/ui' });
    expect(packageFor(list, 'src/app/main.ts')!.name).toBe('acme-app');
    expect(packageFor(list, 'src-tauri/src/clipboard.rs')).toMatchObject({ folder: 'src-tauri' });
    expect(packageFor(list, 'scripts/build.ts')).toBeNull();
    const c = (await runQuery<{ bugCode: { links: { path: string; package: string | null }[] } }>(S.url, q('bug-code'), { id: bugIds[1]! })).bugCode;
    expect(c.links.length).toBeGreaterThan(0);
    for (const l of c.links.filter((x) => x.path.startsWith('packages/'))) expect(l.package, l.path).not.toBeNull();
  }, 120_000);

  it("J5: the distinct open bugs over all domains never exceed the open total, and every feature's number is computed from its own globs", async () => {
    const view = (await runQuery<{ featureList: { openBugs: number; total: number; domains: { name: string; openBugs: number; rows: { id: string; openBugs: number; bugReach: { direct: number } }[] }[] } }>(S.url, q('features'), {})).featureList;
    const open = Number((await g.cypher(`MATCH (b:Bug {status: 'open'}) WHERE coalesce(b.gone, false) = false RETURN count(b) AS n`))[0]!['n']);
    expect(open).toBe(14);
    expect(view.total).toBe(24);
    expect(view.openBugs).toBeLessThanOrEqual(open);
    for (const d of view.domains) {
      expect(d.openBugs, d.name).toBeLessThanOrEqual(open);
      expect(d.openBugs, d.name).toBeLessThanOrEqual(d.rows.reduce((n, r) => n + r.openBugs, 0)); // distinct is never above the sum of the rows
    }
    const feats = (await g.cypher(`MATCH (f:Feature) RETURN f.id AS id, f.patterns AS patterns`)).map((r) => ({ id: String(r['id']), tests: (r['patterns'] as string[]).map((p) => compileGlob(p)) }));
    const bugFiles = await g.cypher(`MATCH (b:Bug {status: 'open'})-[:ABOUT_FILE]->(f:File) WHERE coalesce(b.gone, false) = false RETURN b.id AS bug, collect(DISTINCT f.path) AS paths`);
    const direct = new Map<string, Set<string>>();
    const SHARED_N = 8;
    for (const r of bugFiles) {
      for (const p of r['paths'] as string[]) {
        const m = feats.filter((f) => f.tests.some((t) => t(p))).map((f) => f.id);
        if (m.length === 0 || m.length > SHARED_N) continue;
        for (const id of m) (direct.get(id) ?? direct.set(id, new Set()).get(id)!).add(String(r['bug']));
      }
    }
    let checked = 0;
    for (const d of view.domains) {
      for (const r of d.rows) {
        expect(r.openBugs, r.id).toBe(direct.get(r.id)?.size ?? 0);
        expect(r.openBugs, r.id).toBe(r.bugReach.direct);
        checked++;
      }
    }
    expect(checked).toBe(view.total);
    expect(view.openBugs, 'some bug reaches a feature').toBeGreaterThan(0);
  }, 120_000);

  it('D1: the "not in a package" files of the schema-removal work are pictures, docs and scripts, not a mapping gap; one rule judges every row and the warning', async () => {
    await g.cypher(`MERGE (w:Work {id: 'schema-removal'}) WITH w MATCH (c:Commit) WHERE c.workSlug = 'schema-removal' MERGE (c)-[:FOR_WORK {source: 'trailer'}]->(w)`);
    const files = (await g.cypher(`MATCH (c:Commit)-[:FOR_WORK]->(:Work {id: 'schema-removal'}) MATCH (c)-[:CHANGES]->(f:File) RETURN DISTINCT f.id AS id`)).map((r) => String(r['id']));
    expect(files.length, 'the commit of schema-removal changed files').toBe(45);
    const rows = (await g.cypher(`MATCH (p:Package) WHERE p.discovered = true RETURN p.repo AS repo, p.name AS name, p.folder AS folder`)).map((r) => ({ repo: String(r['repo']), name: String(r['name']), folder: String(r['folder']), features: 0 }));
    const got = groupByPackage(new Set(files), new Map(), rows, [{ name: '@acme/schema', folder: false }]);
    const none = got.packages.find((p) => p.name === null)!;
    expect(none, 'some files are in no package').toBeTruthy();
    expect(none.files).toBe(40);
    const list = rows.filter((p) => p.repo === 'acme-app').sort((a, b) => b.folder.length - a.folder.length);
    const folders = none.folders as { folder: string; files: number; inside: boolean }[];
    expect(folders.reduce((n, f) => n + f.files, 0)).toBe(none.files);
    for (const f of folders) expect(packageFor(list, `${f.folder === '(top of the repository)' ? '' : `${f.folder}/`}x`), f.folder).toBeNull();
    expect(folders.map((f) => f.folder)).toContain('visual'); // the pictures are by far the most files
    expect(none.inside).toBe(false);
    for (const f of folders) expect(f.inside, f.folder).toBe(false);
    expect(got.packages.find((p) => p.name === '@acme/schema')).toMatchObject({ inside: true });
    for (const p of got.packages) expect(got.outsideExpected.includes(String(p.name ?? 'not in a package')), String(p.name)).toBe(p.inside === false);
  }, 120_000);
});
