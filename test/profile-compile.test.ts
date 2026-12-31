// Compile-down (src/profile/compile.ts): the staging profiles of private/projects load and compile, and the profile with the bug source
// compiles to the same project fields that today's code derives from a settings file holding the same values (golden).
import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseLegacySettings, reposOf, type TrackerConfig } from '../src/config.ts';
import type { App } from '../src/graph/core.ts';
import { compileConfig, sourceRepoOf } from '../src/profile/compile.ts';
import { loadProfiles } from '../src/profile/load.ts';
import { cleanup, ROOT, tmp } from './helpers.ts';

afterAll(cleanup);

const STAGING = join(ROOT, 'private', 'projects');
/** The staging profiles are the owner's own projects (private/): only the development checkout has them, so the tests that read them run there only. */
const HAS_STAGING = existsSync(STAGING);
const SETTINGS = { next_w: 7, port: 4601 };

/** A copy of the staging profiles with every `/REPLACE/<name>` placeholder replaced by a temporary folder. */
function stagedCopy(): string {
  const dir = join(tmp('profile-staging-'), 'projects');
  for (const id of readdirSync(STAGING).filter((d) => existsSync(join(STAGING, d, 'project.json')))) {
    cpSync(join(STAGING, id, 'project.json'), join(dir, id, 'project.json'));
    const f = join(dir, id, 'project.json');
    writeFileSync(f, readFileSync(f, 'utf8').replace(/"\/REPLACE\/([a-z0-9-]+)"/g, (_m, name: string) => JSON.stringify(tmp(`staged-${name}-`))));
  }
  return dir;
}

describe('the staging profiles', () => {
  it.skipIf(!HAS_STAGING)('load and compile together, with every source block of the bug project present', () => {
    const { profiles, warnings } = loadProfiles(stagedCopy());
    expect(profiles.length).toBeGreaterThanOrEqual(2);
    expect(warnings).toEqual([]);
    const withBugs = profiles.filter((p) => p.profile.sources.bugs !== undefined);
    expect(withBugs).toHaveLength(1);
    expect(Object.keys(withBugs[0]!.profile.sources).sort()).toEqual(['bugs', 'features', 'research', 'runs']);
    const cfg = compileConfig(SETTINGS as TrackerConfig, profiles);
    expect(reposOf(cfg).map((r) => r.project).sort()).toEqual(profiles.flatMap((p) => p.profile.repos.map(() => p.id)).sort());
  });

  it.skipIf(!HAS_STAGING)('golden: the bug project compiles to what today\'s code derives from a settings file with the same values', () => {
    const { profiles } = loadProfiles(stagedCopy());
    const p = profiles.find((x) => x.profile.sources.bugs !== undefined)!;
    const bugs = p.profile.sources.bugs!;
    const repo = p.profile.repos.find((r) => r.name === bugs.repo)!;
    // the settings file of before, written inside the test with the profile's values
    const old = parseLegacySettings(
      {
        ...SETTINGS,
        repo: repo.path,
        repos: p.profile.repos.map((r) => ({ name: r.name, path: r.path, project: p.id, tag_pattern: r.tag_pattern })),
        reference_checkouts: repo.checkouts,
        code_reference: repo.reference_branch,
        not_on_screen_areas: bugs.areas_without_picture,
      },
      'old.json',
    );
    const cfg = compileConfig(SETTINGS as TrackerConfig, [p]);
    const core = (c: TrackerConfig): unknown => reposOf(c).map((r) => ({ name: r.name, path: r.path, project: r.project, tagPattern: r.tagPattern }));
    expect(core(cfg)).toEqual(core(old));
    expect(cfg.repo).toBe(old.repo);
    expect(cfg.reference_checkouts).toEqual(old.reference_checkouts);
    expect(cfg.code_reference).toBe(old.code_reference);
    expect(cfg.not_on_screen_areas).toEqual(old.not_on_screen_areas);
    // what the profile adds per repository: its branch lines
    const set = reposOf(cfg).find((r) => r.name === repo.name)!;
    expect([set.referenceBranch, set.releaseBranches, set.worktreesFolder]).toEqual([repo.reference_branch, repo.release_branches, repo.worktrees_folder]);
    expect(cfg.worktrees_folder).toBe(repo.worktrees_folder);
  });
});

describe('compileConfig and sourceRepoOf', () => {
  it('no profile: no repository, no bug checkout, the installation settings kept', () => {
    const cfg = compileConfig({ ...SETTINGS, doctor_off: ['no-picture'] } as TrackerConfig, []);
    expect(reposOf(cfg)).toEqual([]);
    expect(cfg.repo).toBeUndefined();
    expect(cfg.reference_checkouts).toEqual([]);
    expect(cfg.doctor_off).toEqual(['no-picture']);
  });

  it.skipIf(!HAS_STAGING)('each source names its repository; a source no profile configures has none', () => {
    const { profiles } = loadProfiles(stagedCopy());
    const app = { config: compileConfig(SETTINGS as TrackerConfig, profiles), profiles } as Pick<App, 'config' | 'profiles'>;
    const bugsRepo = profiles.find((x) => x.profile.sources.bugs)!.profile.sources.bugs!.repo;
    for (const k of ['bugs', 'features', 'runs', 'research'] as const) expect(sourceRepoOf(app, k)?.name).toBe(bugsRepo);
    const none = { config: compileConfig(SETTINGS as TrackerConfig, profiles.filter((x) => !x.profile.sources.bugs)), profiles: profiles.filter((x) => !x.profile.sources.bugs) };
    expect(sourceRepoOf(none, 'bugs')).toBeNull();
  });

  it('a config built in memory with no profiles keeps the old answer: the flat setting, else the first repository', () => {
    const config = { ...SETTINGS, reference_checkouts: [], repos: [{ name: 'one', path: '/w/one' }, { name: 'two', path: '/w/two' }], runs_repo: 'two' } as TrackerConfig;
    expect(sourceRepoOf({ config }, 'bugs')?.name).toBe('one');
    expect(sourceRepoOf({ config }, 'runs')?.name).toBe('two');
  });
});
