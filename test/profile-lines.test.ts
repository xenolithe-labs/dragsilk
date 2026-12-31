// Branch lines from the profile (src/profile/lines.ts).
import { describe, expect, it } from 'vitest';
import type { TrackerConfig } from '../src/config.ts';
import { DEFAULT_RELEASE_BRANCHES, NO_PROFILE_REFERENCE, branchPatternSource, referenceBranchOf, releaseBranchesFor, releaseRefOf, worktreesFolderOf } from '../src/profile/lines.ts';

describe('releaseRefOf', () => {
  it('["main","line/{version}"] matches main and a version branch, and nothing near them', () => {
    const re = releaseRefOf({ releaseBranches: ['main', 'line/{version}'] });
    expect(re.test('refs/heads/main')).toBe(true);
    expect(re.test('refs/heads/line/0.8.0')).toBe(true);
    expect(re.test('refs/heads/line/x')).toBe(false);
    expect(re.test('refs/heads/main2')).toBe(false);
    expect(re.test('refs/heads/line/0.8.0/x')).toBe(false);
    expect(re.test('refs/tags/main')).toBe(false);
  });

  it('escapes everything but {version}: a dot is a dot', () => {
    expect(branchPatternSource('rel.x/{version}')).toBe('rel\\.x\\/[0-9][A-Za-z0-9._-]{0,60}');
    const re = releaseRefOf({ releaseBranches: ['rel.x'] });
    expect(re.test('refs/heads/rel.x')).toBe(true);
    expect(re.test('refs/heads/relax')).toBe(false);
  });

  it('with no profile (or no release branches) it is main only', () => {
    expect(DEFAULT_RELEASE_BRANCHES).toEqual(['main']);
    for (const r of [null, undefined, {}, { releaseBranches: [] }]) {
      expect(releaseRefOf(r).test('refs/heads/main')).toBe(true);
      expect(releaseRefOf(r).test('refs/heads/line/1.0')).toBe(false);
    }
  });

  it('releaseBranchesFor puts a version into the patterns that hold {version}, and refuses a version of another shape', () => {
    expect(releaseBranchesFor({ releaseBranches: ['main', 'line/{version}'] }, '0.8.1')).toEqual(['line/0.8.1']);
    expect(releaseBranchesFor({ releaseBranches: ['main', 'line/{version}'] }, '../x')).toEqual([]);
    expect(releaseBranchesFor(null, '1.0')).toEqual([]);
  });
});

describe('referenceBranchOf and worktreesFolderOf', () => {
  const cfg = { next_w: 1, port: 4600, reference_checkouts: [], repos: [{ name: 'a', path: '/w/a', reference_branch: 'trunk' }, { name: 'b', path: '/w/b' }] } as TrackerConfig;
  it('the repository\'s own reference branch, else the old flat setting, else the branch checked out', () => {
    expect(referenceBranchOf(cfg, 'a')).toBe('trunk');
    expect(referenceBranchOf(cfg, 'b')).toBe(NO_PROFILE_REFERENCE);
    expect(referenceBranchOf({ ...cfg, code_reference: 'dev' }, 'b')).toBe('dev');
    expect(referenceBranchOf(cfg, { referenceBranch: 'x' })).toBe('x');
  });
  it('the worktrees folder or null', () => {
    expect(worktreesFolderOf({ worktreesFolder: 'wt' })).toBe('wt');
    expect(worktreesFolderOf({})).toBeNull();
    expect(worktreesFolderOf(null)).toBeNull();
  });
});
