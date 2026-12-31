// Round 4 fix round, FX-B (backend): the small pure pieces (E1 EPIPE, E3 the bug scan cache, A2 the Cargo reader, the package of a
// path, G12 the local date) and the server pieces on scratch repositories (C3b the package of a bug's files and of an initiative's,
// G2 findRecords, D3 vault roots). The real Acme App repository is read by test/real-acme-app.test.ts only.
import { execFileSync } from 'node:child_process';
import { chmodSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runQuery } from '../src/cli/client.ts';
import { groupByPackage, packageFor } from '../src/graph/code-check.ts';
import { localDate } from '../src/graph/research.ts';
import { scanBugFiles } from '../src/lib/bugs.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { must, releases } from './graph/kit.ts';
import { ROOT, bugText, cleanup, putBug, startTestServer, tmp, type TestServer } from './helpers.ts';
import { msg, scratchRepo, type Scratch } from './git-fixture.ts';
import { MANIFEST_PATH, manifestOf } from './registry-fixture.ts';

describe('E1: `track … | head` leaves quietly', () => {
  it('a reader that closes the pipe early gets no stack trace and no error line', () => {
    // `true` exits at once: by the time node writes, nobody reads. The old build printed "Error: write EPIPE" with a stack.
    const errFile = join(tmp('epipe-'), 'stderr.txt');
    execFileSync('sh', ['-c', `"$NODE" "$TRACK" help 2>"$ERR" | true`], { env: { PATH: process.env['PATH'] ?? '', NODE: process.execPath, TRACK: join(ROOT, 'bin/dragsilk.ts'), ERR: errFile, DRAGSILK_NO_GIT: '1', DRAGSILK_HOME: tmp(), DRAGSILK_URL: 'http://127.0.0.1:4619' } });
    const err = readFileSync(errFile, 'utf8');
    expect(err).not.toMatch(/EPIPE|at .*\.ts|unexpected error/);
    expect(err).toBe('');
  });
});

describe('E3: a bug file that could not be opened is not remembered', () => {
  it('the next scan reads it again (a read error is not cached under the file\'s stat)', async () => {
    const repo = tmp('bugscan-');
    const id = 'BUG-20261203-cache-me';
    const file = putBug(repo, '.', id, bugText(id));
    const cache = new Map();
    const cfg = { repo, bugs_path: 'docs/bugs', reference_checkouts: [{ name: 'main', path: '.', release: '' }] };
    chmodSync(file, 0o000);
    try {
      const a = await scanBugFiles(cfg, cache);
      expect(a.problems.join('|')).toMatch(/cannot read/);
      expect(cache.has(file)).toBe(false); // the old code kept [stat, 'cannot read: …'] and reported it again until the file's stat changed
    } finally {
      chmodSync(file, 0o644);
    }
    const b = await scanBugFiles(cfg, cache);
    expect(b.problems.filter((p) => /cannot read/.test(p))).toEqual([]);
    expect(b.bugs.map((x) => x.id)).toEqual([id]);
    // a file that is really malformed IS remembered (nothing to read again until it changes)
    const bad = putBug(repo, '.', 'BUG-20261203-broken', 'no front matter\n');
    await scanBugFiles(cfg, cache);
    expect(cache.has(bad)).toBe(true);
  });
});

describe('C3b: the package a path lies in', () => {
  const pkgs = [
    { repo: 'w', name: '@acme/ui', folder: 'packages/ui', features: 3 },
    { repo: 'w', name: 'acme-app', folder: 'src', features: 0 },
    { repo: 'w', name: 'acme-app (Rust)', folder: 'src-tauri', features: 2 },
  ].sort((a, b) => b.folder.length - a.folder.length);
  it('maps real-shaped paths, and a root package with no src folder only holds root files', () => {
    expect(packageFor(pkgs, 'packages/ui/src/components/SplitPane/SplitPane.tsx')?.name).toBe('@acme/ui');
    expect(packageFor(pkgs, 'src/app/App.tsx')?.name).toBe('acme-app');
    expect(packageFor(pkgs, 'src-tauri/src/clipboard.rs')?.name).toBe('acme-app (Rust)');
    expect(packageFor(pkgs, 'src-tauri-notes.md')).toBeNull(); // a folder name is not a prefix of another name
    expect(packageFor(pkgs, 'docs/x.md')).toBeNull();
    const rootOnly = [{ folder: '', name: 'root' }];
    expect(packageFor(rootOnly, 'package.json')?.name).toBe('root');
    expect(packageFor(rootOnly, 'docs/x.md')).toBeNull();
  });
  it('an initiative groups its files by the same list and says how many features each package owns', () => {
    const g = groupByPackage(new Set(['w:src/app/a.ts', 'w:src-tauri/src/b.rs', 'w:docs/c.md']), new Map(), pkgs, []);
    expect(g.packages.map((p) => [p.name, p.files, p.features])).toEqual(expect.arrayContaining([['acme-app', 1, 0], ['acme-app (Rust)', 1, 2], [null, 1, 0]]));
  });
});

describe('G12: the day of a research note is the owner\'s day', () => {
  it('an instant late on 26 Dec in New York is 26 Dec, though it is already 27 Dec in UTC', () => {
    const was = process.env['TZ'];
    process.env['TZ'] = 'America/New_York';
    try {
      expect(localDate('2026-12-27T02:30:00.000Z')).toBe('2026-12-26'); // the old `slice(0, 10)` said 2026-12-27
      expect(localDate('2026-12-26T15:00:00.000Z')).toBe('2026-12-26');
    } finally {
      if (was === undefined) delete process.env['TZ'];
      else process.env['TZ'] = was;
    }
  });
});

// ───────────────────────── on a server ─────────────────────────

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
  await reset(g.driver, 146);
  await releases(g);
});

const F = (o: Record<string, unknown>): Record<string, unknown> => ({ edition: 'community', status: 'shipped', description: 'd', ...o });
const BUG = 'BUG-20261203-many-packages';

describe('C3b: the package of each file of a bug, with the features of its package', () => {
  it('the workspace package, the root app, a Cargo workspace member and the app crate are packages; a script is in none', async () => {
    R = scratchRepo({ 'README.md': 'root\n' }, 'chore: root');
    const features = manifestOf([F({ id: 'ui.one', area: 'ui', package: '@acme/ui' }), F({ id: 'ui.two', area: 'ui', package: '@acme/ui' }), F({ id: 'tauri.one', area: 'app', package: 'src-tauri' })], { packages: [{ name: '@acme/ui', folder: 'packages/ui' }, { name: 'root-app', folder: 'src' }, { name: 'root-app-rust', folder: 'src-tauri' }, { name: 'acme-core', folder: 'crates/core' }] });
    R.commit('code', {
      [MANIFEST_PATH]: features,
      'package.json': JSON.stringify({ name: 'root-app' }),
      'src/app/main.ts': 'm\n',
      'packages/ui/package.json': JSON.stringify({ name: '@acme/ui' }),
      'packages/ui/src/components/SplitPane/SplitPane.tsx': 's\n',
      'Cargo.toml': '[workspace]\nmembers = ["src-tauri", "crates/*"]\n',
      'src-tauri/Cargo.toml': '[package]\nname = "root-app"\n',
      'src-tauri/src/clipboard.rs': 'c\n',
      'crates/core/Cargo.toml': '[package]\nname = "acme-core"\n',
      'crates/core/src/lib.rs': 'l\n',
      'scripts/x.ts': 'x\n',
    });
    R.commit('chore: log the bug', { [`docs/bugs/${BUG}.md`]: bugText(BUG).replace('Something.', 'Breaks in `packages/ui/src/components/SplitPane/SplitPane.tsx`, `src/app/main.ts`, `src-tauri/src/clipboard.rs`, `crates/core/src/lib.rs` and `scripts/x.ts`.') });
    S = await startTestServer({ config: { repo: R.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: R.dir }], code_reference: 'main' } });
    await S.srv.jobs.syncNow();
    const q = readFileSync(join(ROOT, 'graphql/queries/bug-code.graphql'), 'utf8');
    const c = (await runQuery<{ bugCode: { links: { path: string; package: string | null; packageFolder: string | null; packageFeatures: number | null }[] } }>(S.url, q, { id: BUG })).bugCode;
    const by = Object.fromEntries(c.links.map((l) => [l.path, l]));
    expect(by['packages/ui/src/components/SplitPane/SplitPane.tsx']).toMatchObject({ package: '@acme/ui', packageFolder: 'packages/ui', packageFeatures: 2 });
    expect(by['src/app/main.ts']).toMatchObject({ package: 'root-app', packageFolder: 'src', packageFeatures: 0 });
    expect(by['src-tauri/src/clipboard.rs']).toMatchObject({ package: 'root-app-rust', packageFolder: 'src-tauri', packageFeatures: 1 });
    expect(by['crates/core/src/lib.rs']).toMatchObject({ package: 'acme-core', packageFolder: 'crates/core' });
    expect(by['scripts/x.ts']).toMatchObject({ package: null, packageFolder: null, packageFeatures: null });
    // the initiative's Code groups the same files by the same packages
    const wq = readFileSync(join(ROOT, 'graphql/queries/record-code.graphql'), 'utf8');
    await must(g, 'addItem', { title: 'The item', release: '0.8.0' });
    const item = (await g.cypher(`MATCH (i:Item) RETURN i.id AS id`))[0]!['id'] as string;
    await must(g, 'newWork', { id: 'slice-one', title: 'Slice one', item });
    R.commit(msg('feat: files', 'Work: slice-one'), { 'packages/ui/src/a.ts': 'a\n', 'src-tauri/src/b.rs': 'b\n', 'docs/c.md': 'c\n' });
    await S.srv.jobs.syncNow();
    const rc = (await runQuery<{ recordCode: { packages: { name: string | null; folder: string | null; files: number; features: number }[] } }>(S.url, wq, { id: 'slice-one' })).recordCode;
    expect(rc.packages.map((p) => [p.name, p.files, p.features]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([['@acme/ui', 1, 2], [null, 1, 0], ['root-app-rust', 1, 1]]);
  }, 120_000);
});

describe('G2: findRecords finds archived records and features', () => {
  it('a fixed bug, a done item and a feature id are found, marked archived or not; live ones come first; the words must all match', async () => {
    const item = (await must(g, 'addItem', { title: 'Completion parses the statement', release: '0.8.0' })).id!;
    await g.cypher(`CREATE (:Bug:Record {id: 'BUG-20261207-completion-parses-the-whole-statement-up', uid: 'bug:x', title: 'Completion parses the whole statement', status: 'fixed', severity: 'major', effectiveSeverity: 'major', kind: 'product', area: 'app', gone: false})`);
    await g.cypher(`CREATE (:Bug:Record {id: 'BUG-20261208-completion-open', uid: 'bug:y', title: 'Completion popup flickers', status: 'open', severity: 'minor', effectiveSeverity: 'minor', kind: 'product', area: 'app', gone: false})`);
    await g.cypher(`CREATE (:Feature {id: 'editor.completion', description: 'Completion in the query editor', status: 'shipped'})`);
    R = scratchRepo({ 'README.md': 'x\n' }, 'chore: root');
    S = await startTestServer({ config: { repo: R.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: R.dir }], code_reference: 'main' } });
    const q = readFileSync(join(ROOT, 'graphql/queries/find.graphql'), 'utf8');
    const find = async (w: string): Promise<{ id: string; kind: string; archived: boolean }[]> => (await runQuery<{ findRecords: { id: string; kind: string; archived: boolean }[] }>(S!.url, q, { q: w })).findRecords;
    const a = await find('completion');
    expect(a.map((x) => [x.id, x.kind, x.archived])).toEqual([
      [item, 'item', false],
      ['BUG-20261208-completion-open', 'bug', false],
      ['editor.completion', 'feature', false],
      ['BUG-20261207-completion-parses-the-whole-statement-up', 'bug', true],
    ]);
    expect((await find('completion parses whole')).map((x) => x.id)).toEqual(['BUG-20261207-completion-parses-the-whole-statement-up']);
    expect((await find('completion parses statement')).map((x) => x.id)).toEqual([item, 'BUG-20261207-completion-parses-the-whole-statement-up']);
    expect((await find('editor.completion')).map((x) => x.id)).toEqual(['editor.completion']);
    expect(await find('nothing-like-this')).toEqual([]);
    expect(await find('   ')).toEqual([]);
    // a typed id, whole, comes first
    expect((await find('BUG-20261207-completion-parses-the-whole-statement-up'))[0]).toMatchObject({ kind: 'bug', archived: true });
  }, 120_000);
});

describe('D3: the vault root names are in Health', () => {
  it('the names only, sorted, never the folders', async () => {
    R = scratchRepo({ 'README.md': 'x\n' }, 'chore: root');
    S = await startTestServer({ config: { repo: R.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [], vault_roots: { notes: '/Users/someone/Vault/notes', ai: '/Users/someone/Vault/ai' } } });
    const h = (await runQuery<{ health: { vaultRoots: string[] } }>(S.url, `query { health { vaultRoots } }`)).health;
    expect(h.vaultRoots).toEqual(['ai', 'notes']);
    expect(JSON.stringify(h)).not.toContain('/Users/');
  }, 120_000);
});
