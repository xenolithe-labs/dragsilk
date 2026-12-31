// recordCode.packages: the files of an initiative or item grouped by package, with "not in a package" for root files
// and `outsideExpected` from the expected areas. Pure grouping; no database.
import { describe, expect, it } from 'vitest';
import { groupByPackage } from '../src/graph/code-check.ts';

const pkgs = [
  { repo: 'w', name: '@acme/alpha', folder: 'packages/alpha' },
  { repo: 'w', name: '@acme/alpha-ui', folder: 'packages/alpha/ui' },
  { repo: 'w', name: 'src-tauri', folder: 'src-tauri' },
];
const files = new Set(['w:packages/alpha/src/a.ts', 'w:packages/alpha/ui/b.ts', 'w:packages/alpha/ui/c.ts', 'w:src-tauri/lib.rs', 'w:package.json', 'other:packages/alpha/x.ts']);
const commitFiles = new Map([
  ['w:111', ['w:packages/alpha/src/a.ts', 'w:packages/alpha/ui/b.ts']],
  ['w:222', ['w:packages/alpha/ui/c.ts', 'w:package.json']],
]);

describe('groupByPackage', () => {
  it('groups by the deepest package folder; root files and other repositories are "not in a package"', () => {
    const r = groupByPackage(files, commitFiles, pkgs, []);
    const by = Object.fromEntries(r.packages.map((p) => [String(p.name), p]));
    expect(by['@acme/alpha-ui']).toMatchObject({ files: 2, commits: 2, folder: 'packages/alpha/ui' });
    expect(by['@acme/alpha']).toMatchObject({ files: 1, commits: 1 });
    expect(by['src-tauri']).toMatchObject({ files: 1, commits: 0 });
    expect(by['null']).toMatchObject({ name: null, folder: null, files: 2, commits: 1 });
    expect(r.packages.reduce((n, p) => n + (p.files as number), 0)).toBe(files.size);
    expect(r.outsideExpected).toEqual([]); // no expected area set: nothing is outside
  });
  it('outsideExpected lists what the expected areas (a package name or a folder) do not cover', () => {
    const r = groupByPackage(files, commitFiles, pkgs, [{ name: '@acme/alpha', folder: false }, { name: 'packages/alpha', folder: true }]);
    expect(r.outsideExpected.sort()).toEqual(['not in a package', 'src-tauri']);
  });
  it('no files, no packages', () => {
    expect(groupByPackage(new Set(), new Map(), pkgs, [])).toEqual({ packages: [], outsideExpected: [] });
  });
  // D1 (re-walk F4): the page said "outside the expected area" in the warning and "in the expected area" on the very row it named.
  // One rule: every row (a package, "not in a package" and its top folders) carries `inside`, and `outsideExpected` is exactly the rows
  // whose `inside` is false.
  it('D1: one rule for the rows and the warning; files in no package are judged by their top folder', () => {
    const loose = new Set(['w:visual/a.png', 'w:visual/b.png', 'w:docs/x.md', 'w:package.json', 'w:packages/alpha/src/a.ts', 'w:src-tauri/lib.rs']);
    const noPkg = (r: ReturnType<typeof groupByPackage>) => r.packages.find((p) => p.name === null)!;
    const r = groupByPackage(loose, new Map(), pkgs, [{ name: '@acme/alpha', folder: false }]);
    expect(noPkg(r)).toMatchObject({ files: 4, inside: false });
    expect((noPkg(r).folders as { folder: string; files: number; inside: boolean }[]).map((f) => [f.folder, f.files, f.inside])).toEqual([['visual', 2, false], ['(top of the repository)', 1, false], ['docs', 1, false]]);
    expect(r.packages.find((p) => p.name === '@acme/alpha')).toMatchObject({ inside: true });
    expect(r.outsideExpected.sort()).toEqual(['not in a package', 'src-tauri']);
    for (const p of r.packages) expect(r.outsideExpected.includes(String(p.name ?? 'not in a package')), String(p.name)).toBe(p.inside === false);
    // a folder area holds the docs files: that folder row is inside, the group (not all of it) and the visual files are not
    const r2 = groupByPackage(loose, new Map(), pkgs, [{ name: 'docs/', folder: true }]);
    const f2 = Object.fromEntries((noPkg(r2).folders as { folder: string; inside: boolean }[]).map((f) => [f.folder, f.inside]));
    expect(f2).toMatchObject({ docs: true, visual: false });
    expect(noPkg(r2).inside).toBe(false);
    expect(r2.outsideExpected).toContain('not in a package');
    // every loose file inside folder areas: the group is inside and is not in the warning
    const r3 = groupByPackage(new Set(['w:docs/x.md', 'w:docs/y.md']), new Map(), pkgs, [{ name: 'docs/', folder: true }]);
    expect(noPkg(r3)).toMatchObject({ inside: true });
    expect(r3.outsideExpected).toEqual([]);
    // no area: nothing is judged
    expect(noPkg(groupByPackage(loose, new Map(), pkgs, []))).toMatchObject({ inside: null });
  });
});
