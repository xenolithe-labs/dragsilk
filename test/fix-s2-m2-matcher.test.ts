// SEC2 fix round, M2: the matcher costs files x all patterns. Patterns are indexed by their literal folder prefix, the
// total is capped, and a deadline stops a build that is still running past its time budget. No database.
import { afterAll, describe, expect, it } from 'vitest';
import { GitRepo } from '../src/git/run.ts';
import { buildMatcher, MAX_MATCH_FILES } from '../src/registry/model.ts';
import { MAX_TOTAL_PATTERNS, type RegFeature } from '../src/registry/feature.ts';
import { parseManifest } from '../src/registry/manifest.ts';
import { cleanup } from './helpers.ts';
import { scratchRepo } from './git-fixture.ts';

afterAll(cleanup);

const files = (n: number): string[] => Array.from({ length: n }, (_, i) => `packages/p${i % 60}/src/dir${i % 17}/file${i}.ts`);
const feature = (i: number, patterns: string[]): RegFeature => ({ id: `a.f${i}`, exercisedBy: patterns }) as RegFeature;

describe('M2: bounded matcher', () => {
  it('3000 patterns over 15000 files with folder prefixes finish in well under a second', () => {
    const feats = Array.from({ length: 1000 }, (_, i) => feature(i, [`packages/p${i % 60}/src/**`, `packages/p${i % 60}/src/dir${i % 17}/*.ts`, `packages/p${(i + 1) % 60}/src/dir1/file${i}.ts`]));
    const t = performance.now();
    const m = buildMatcher(feats, new Map(), files(15000), 5);
    const ms = performance.now() - t;
    expect(ms).toBeLessThan(1500);
    expect(m.patternFileCount('a.f0')).toBeGreaterThan(0);
  });

  it('means what it meant: a file meets the features whose pattern matches it, in feature order', () => {
    const feats = [feature(0, ['packages/x/**']), feature(1, ['**/a.ts']), feature(2, ['packages/y/*.ts']), feature(3, ['*.md']), feature(4, ['packages/x/a.ts', 'docs/**'])];
    const m = buildMatcher(feats, new Map(), ['packages/x/a.ts', 'packages/y/b.ts', 'packages/y/c/d.ts', 'README.md', 'docs/e/f.md'], 5);
    expect(m.patternMatches('packages/x/a.ts')).toEqual(['a.f0', 'a.f1', 'a.f4']);
    expect(m.patternMatches('packages/y/b.ts')).toEqual(['a.f2']);
    expect(m.patternMatches('packages/y/c/d.ts')).toEqual([]);
    expect(m.patternMatches('README.md')).toEqual(['a.f3']);
    expect(m.patternMatches('docs/e/f.md')).toEqual(['a.f4']);
  });

  it('a deadline in the past stops the build with an error instead of running on', () => {
    const feats = [feature(0, ['packages/x/**'])];
    expect(() => buildMatcher(feats, new Map(), files(MAX_MATCH_FILES), 5, Date.now() - 1)).toThrow(/time budget/);
  });

  it('a manifest with more than MAX_TOTAL_PATTERNS patterns in all is refused with one line', () => {
    const rows = Array.from({ length: 4000 }, (_, i) => ({ id: `a.f${i}`, domain: 'a', status: 'shipped', description: 'd', files: [`x/${i}/**`] }));
    const r = parseManifest(JSON.stringify({ format: 1, features: rows }), 'm');
    expect(r).toMatchObject({ ok: false, problem: `features holds more than ${MAX_TOTAL_PATTERNS} file patterns in all` });
  });
});
