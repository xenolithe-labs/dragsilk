// SEC2 fix round, M1: one big blob in the tree must not stop the import. A scratch repository with a 70 MB document
// (over the 64 MB output buffer of one git process) next to a small document that names a feature.
import { afterAll, describe, expect, it } from 'vitest';
import { GitRepo } from '../src/git/run.ts';
import { buildSnapshot } from '../src/registry/snapshot.ts';
import { parseManifest } from '../src/registry/manifest.ts';
import { MANIFEST_PATH, manifestOf } from './registry-fixture.ts';
import { cleanup } from './helpers.ts';
import { scratchRepo } from './git-fixture.ts';

afterAll(cleanup);

const FEATURES = manifestOf([{ id: 'alpha.one', area: 'alpha', package: '@acme/alpha', edition: 'community', status: 'shipped', description: 'd' }]);

describe('M1: sizes first, a blob over the cap is skipped and reported', () => {
  it('catBlobs skips and names a blob over the cap and still returns the others', async () => {
    const r = scratchRepo({ 'README.md': 'x\n', 'docs/big.md': 'a'.repeat(70 * 1024 * 1024), 'docs/small.md': 'small\n' });
    const repo = new GitRepo('scratch', r.dir);
    const sha = r.head();
    const report = { tooLarge: [] as string[], failed: [] as string[] };
    const got = await repo.catBlobs([{ sha, path: 'docs/big.md' }, { sha, path: 'docs/small.md' }, { sha, path: 'docs/none.md' }], 100 * 1024 * 1024, report);
    expect(got.get(`${sha}:docs/small.md`)).toBe('small\n');
    expect(got.get(`${sha}:docs/big.md`)).toHaveLength(70 * 1024 * 1024);
    const capped = await repo.catBlobs([{ sha, path: 'docs/big.md' }, { sha, path: 'docs/small.md' }], 4 * 1024 * 1024, report);
    expect(capped.get(`${sha}:docs/big.md`)).toBeNull();
    expect(capped.get(`${sha}:docs/small.md`)).toBe('small\n');
    expect(report.tooLarge).toEqual(['docs/big.md']);
  }, 120_000);

  it('the snapshot of a tree with a 70 MB document under the cap is still built, with a note, and the other documents link', async () => {
    const r = scratchRepo({ 'README.md': 'x\n' });
    r.commit('registry and docs', {
      [MANIFEST_PATH]: FEATURES,
      'docs/big.md': 'a'.repeat(70 * 1024 * 1024),
      'docs/guide.md': '# Guide\n\nAbout alpha.one here.\n',
    });
    const repo = new GitRepo('scratch', r.dir);
    const m = parseManifest(FEATURES, 'm');
    if (!m.ok) throw new Error(m.problem);
    const snap = await buildSnapshot(repo, 'main', r.head(), m.manifest, { location: 'repo', path: MANIFEST_PATH, id: m.id }, { sharedN: 3, generated: [] });
    expect(snap.features.map((f) => f.reg.id)).toEqual(['alpha.one']);
    expect(snap.features[0]!.documents.map((d) => d.path)).toEqual(['docs/guide.md']);
    expect(snap.notes.some((n) => n.file === 'docs/big.md' && n.kind === 'too-large')).toBe(true);
  }, 120_000);
});
