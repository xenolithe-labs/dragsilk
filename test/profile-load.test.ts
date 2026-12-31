// Loading the profiles (src/profile/load.ts): the rules across files of PROFILE.md 1.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadInstallation, loadProfiles, profileLine } from '../src/profile/load.ts';
import { cleanup, tmp } from './helpers.ts';

afterAll(cleanup);

function put(dir: string, folder: string, value: unknown): string {
  mkdirSync(join(dir, folder), { recursive: true });
  const f = join(dir, folder, 'project.json');
  writeFileSync(f, typeof value === 'string' ? value : JSON.stringify(value));
  return f;
}
const repoAt = (name: string): { name: string; path: string } => ({ name, path: tmp(`profile-repo-${name}-`) });
const err = (dir: string): string => {
  try {
    loadProfiles(dir);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('the profiles were accepted');
};

describe('loadProfiles', () => {
  it('no profiles folder is an empty installation: no profile, no warning', () => {
    expect(loadProfiles(join(tmp(), 'projects'))).toEqual({ profiles: [], warnings: [] });
  });

  it('reads each folder with its file and hash; a folder without project.json is a warning, not an error', () => {
    const dir = tmp();
    const f = put(dir, 'acme', { format: 1, id: 'acme', repos: [repoAt('acme-app')] });
    mkdirSync(join(dir, 'empty'));
    const r = loadProfiles(dir);
    expect(r.profiles.map((p) => [p.id, p.file, p.sha256.length])).toEqual([['acme', f, 64]]);
    expect(r.warnings).toEqual([`${join(dir, 'empty')} has no project.json: the folder is ignored`]);
    expect(profileLine(r.profiles[0]!)).toBe('profile acme: 1 repository, sources: none');
  });

  it('the id must equal the folder name', () => {
    const dir = tmp();
    const f = put(dir, 'acme', { format: 1, id: 'other' });
    expect(err(dir)).toBe(`${f}: id: "other" must equal the folder name "acme"`);
  });

  it('a file that is not JSON names the file', () => {
    const dir = tmp();
    const f = put(dir, 'acme', '{ nope');
    expect(err(dir)).toMatch(new RegExp(`^${f.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}: is not JSON`));
  });

  it('a repository name used by two profiles is refused', () => {
    const dir = tmp();
    put(dir, 'one', { format: 1, id: 'one', repos: [repoAt('shared')] });
    const f = put(dir, 'two', { format: 1, id: 'two', repos: [repoAt('shared')] });
    expect(err(dir)).toBe(`${f}: repos[0].name: "shared" is also a repository of projects/one: a repository name is unique across all profiles`);
  });

  it('a source names a repository of its own profile', () => {
    const dir = tmp();
    const f = put(dir, 'acme', { format: 1, id: 'acme', repos: [repoAt('acme-app')], sources: { bugs: { repo: 'elsewhere' } } });
    expect(err(dir)).toBe(`${f}: sources.bugs.repo: "elsewhere" is not a repos[].name of this profile (allowed: acme-app)`);
  });

  it('a second sources.bugs in the installation is refused', () => {
    const dir = tmp();
    put(dir, 'one', { format: 1, id: 'one', repos: [repoAt('a1')], sources: { bugs: { repo: 'a1' } } });
    const f = put(dir, 'two', { format: 1, id: 'two', repos: [repoAt('b1')], sources: { bugs: { repo: 'b1' } } });
    expect(err(dir)).toBe(`${f}: sources.bugs: only one \`sources.bugs\` per installation in this version (projects/one and projects/two both have one)`);
  });

  it('a profiles folder inside a configured repository is refused', () => {
    const repo = tmp('profile-host-');
    const dir = join(repo, 'home', 'projects');
    const f = put(dir, 'acme', { format: 1, id: 'acme', repos: [{ name: 'acme-app', path: repo }] });
    expect(err(dir)).toBe(`${f}: repos[0].path: the profiles folder ${dir} is inside this repository; the data home must be outside every repository the tracker reads`);
  });

  it('a relative repository path is refused', () => {
    const dir = tmp();
    const f = put(dir, 'acme', { format: 1, id: 'acme', repos: [{ name: 'acme-app', path: 'work/acme' }] });
    expect(err(dir)).toBe(`${f}: repos[0].path: "work/acme" must be an absolute folder`);
  });
});

describe('loadInstallation', () => {
  it('reads the settings, then the profiles of the data home, and compiles them', () => {
    const home = tmp();
    const r = repoAt('acme-app');
    put(join(home, 'projects'), 'acme', { format: 1, id: 'acme', repos: [r], sources: { bugs: { repo: 'acme-app' } } });
    writeFileSync(join(home, 'dragsilk.config.json'), JSON.stringify({ next_w: 3, port: 4601 }));
    const inst = loadInstallation({ homeDir: home, configPath: join(home, 'dragsilk.config.json') });
    expect(inst.profiles.map((p) => p.id)).toEqual(['acme']);
    expect(inst.config.repo).toBe(r.path);
    expect(inst.config.next_w).toBe(3);
    expect(inst.profilesDir).toBe(join(home, 'projects'));
  });
});
