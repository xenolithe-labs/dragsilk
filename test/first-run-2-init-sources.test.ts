// I-145 number 1: `project:init` names all four kinds of source at their standard places, except the kinds another project already names.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { INIT_SOURCE_KINDS, addRepoProfile, freeSources, takenSourcesNote } from '../src/install/project.ts';
import { DEFAULT_BUGS_PATH, DEFAULT_REPO_MANIFEST, DEFAULT_RESEARCH_FOLDER } from '../src/profile/defaults.ts';
import { loadProfiles } from '../src/profile/load.ts';
import { ProjectSchema } from '../src/profile/schema.ts';

const made: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'dragsilk-init-src-'));
  made.push(d);
  return d;
};
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
const read = (dir: string, id: string): { sources: Record<string, Record<string, unknown>> } => JSON.parse(readFileSync(join(dir, id, 'project.json'), 'utf8')) as never;

describe('project:init writes the four kinds of source', () => {
  it('the first project gets bugs, features, runs and research at the places the schema defaults name, and the profile loads', () => {
    const dir = join(tmp(), 'projects');
    const repo = tmp();
    expect(addRepoProfile(dir, { name: 'shop', path: repo, project: 'shop' }, { sources: INIT_SOURCE_KINDS })).toBe('added');
    const j = read(dir, 'shop');
    expect(Object.keys(j.sources).sort()).toEqual(['bugs', 'features', 'research', 'runs']);
    expect(j.sources['bugs']).toEqual({ repo: 'shop', path: DEFAULT_BUGS_PATH });
    expect(j.sources['features']).toMatchObject({ repo: 'shop', path: DEFAULT_REPO_MANIFEST });
    expect(j.sources['research']).toEqual({ repo: 'shop', path: DEFAULT_RESEARCH_FOLDER });
    expect(j.sources['runs']).toEqual({ repo: 'shop' });
    expect(loadProfiles(dir).profiles).toHaveLength(1);
  });

  it('one source of truth: the schema defaults are the written places', () => {
    const p = ProjectSchema.parse({ format: 1, id: 'x', repos: [{ name: 'x', path: '/x' }], sources: { bugs: { repo: 'x' }, features: { repo: 'x' }, research: { repo: 'x' } } });
    expect(p.sources.bugs?.path).toBe(DEFAULT_BUGS_PATH);
    expect(p.sources.research?.path).toBe(DEFAULT_RESEARCH_FOLDER);
    expect(p.sources.features?.path).toBeUndefined();
    expect(DEFAULT_REPO_MANIFEST).toBe('.dragsilk/features.json');
  });

  it('a second project gets only the kinds still free, the profiles still load together, and the note says which and why in one line', () => {
    const dir = join(tmp(), 'projects');
    const a = tmp();
    const b = tmp();
    mkdirSync(a, { recursive: true });
    addRepoProfile(dir, { name: 'one', path: a, project: 'one' }, { sources: ['bugs', 'features'] });
    const { free, taken } = freeSources(loadProfiles(dir).profiles.map((p) => ({ id: p.id, sources: p.profile.sources })), 'two');
    expect(free).toEqual(['runs', 'research']);
    expect(taken).toEqual([{ kind: 'bugs', by: 'one' }, { kind: 'features', by: 'one' }]);
    addRepoProfile(dir, { name: 'two', path: b, project: 'two' }, { sources: free });
    expect(Object.keys(read(dir, 'two').sources).sort()).toEqual(['research', 'runs']);
    expect(loadProfiles(dir).profiles.map((p) => p.id)).toEqual(['one', 'two']);
    const line = takenSourcesNote(b, taken);
    expect(line).not.toContain('\n');
    expect(line).toBe(`note: not given to this project: bugs (read from project one), features (read from project one). Only one project can name each kind of source in this version, so those files in ${b} are not read.`);
  });

  it('running init again for the same project keeps what it has and adds nothing twice', () => {
    const dir = join(tmp(), 'projects');
    const a = tmp();
    addRepoProfile(dir, { name: 'one', path: a, project: 'one' }, { sources: INIT_SOURCE_KINDS });
    const before = JSON.stringify(read(dir, 'one'));
    const holders = loadProfiles(dir).profiles.map((p) => ({ id: p.id, sources: p.profile.sources }));
    expect(freeSources(holders, 'one').taken).toEqual([]);
    expect(addRepoProfile(dir, { name: 'one', path: a, project: 'one' }, { sources: INIT_SOURCE_KINDS })).toBe('unchanged');
    expect(JSON.stringify(read(dir, 'one'))).toBe(before);
  });
});

// I-145 number 2: the sample has a profile through the same code; a real project is never refused its kinds because of the sample.
describe('the sample project and its profile', () => {
  it('sample:load names the kinds nobody has, and says in one line what it did not get when a real project holds them', async () => {
    const { sampleProfile, removeSampleProfile } = await import('../scripts/sample.ts');
    const home = tmp();
    const dir = join(home, 'sample-project');
    const first = sampleProfile({ homeDir: home }, dir);
    expect(first.free).toEqual(['bugs', 'features', 'runs', 'research']);
    expect(first.line).toMatch(/^profile: the sample reads bugs, features, runs, research/);
    expect(loadProfiles(join(home, 'projects')).profiles.map((p) => p.id)).toEqual(['sample']);
    expect(removeSampleProfile({ homeDir: home }, dir)).toBe(true);
    expect(loadProfiles(join(home, 'projects')).profiles).toEqual([]);
    // a real project holds bugs and features: the sample says so, once, and does not promise a bug
    addRepoProfile(join(home, 'projects'), { name: 'shop', path: tmp(), project: 'shop' }, { sources: ['bugs', 'features'] });
    const second = sampleProfile({ homeDir: home }, dir);
    expect(second.free).toEqual(['runs', 'research']);
    expect(second.line).not.toContain('\n');
    expect(second.line).toMatch(/^note: not given to the sample: bugs \(read from project shop\), features \(read from project shop\)\./);
    expect(second.line).toContain('Its bug file is not shown');
  });

  it('a real project takes the kinds from the sample, and the sample profile keeps only what is left', async () => {
    const { sampleProfile } = await import('../scripts/sample.ts');
    const { releaseSampleSources } = await import('../src/install/project.ts');
    const home = tmp();
    sampleProfile({ homeDir: home }, join(home, 'sample-project'));
    const folder = join(home, 'projects');
    const { free, taken } = freeSources(loadProfiles(folder).profiles.map((p) => ({ id: p.id, sources: p.profile.sources })), 'acme');
    expect(taken).toEqual([]);
    expect(free).toEqual(['bugs', 'features', 'runs', 'research']);
    addRepoProfile(folder, { name: 'acme', path: tmp(), project: 'acme' }, { sources: free });
    expect(releaseSampleSources(folder, free)).toEqual(['bugs', 'features', 'runs', 'research']);
    expect(Object.keys(read(folder, 'sample').sources)).toEqual([]);
    expect(loadProfiles(folder).profiles.map((p) => p.id)).toEqual(['acme', 'sample']);
  });

  it('a bug source stands in for the sample while no profile has one, and the profile entry is the only repository of the sample once it is loaded', async () => {
    const { sourceConfigured } = await import('../src/sources/configured.ts');
    const { reposOf, sampleRepos } = await import('../src/config.ts');
    const { buildSampleRepo } = await import('../src/install/sample.ts');
    const home = tmp();
    const old = process.env['DRAGSILK_HOME'];
    process.env['DRAGSILK_HOME'] = home;
    try {
      const app = { config: { reference_checkouts: [] }, profiles: [] } as never;
      expect(sourceConfigured(app, 'bugs')).toBe(false);
      buildSampleRepo(join(home, 'sample-project'));
      expect(sourceConfigured(app, 'bugs')).toBe(true);
      const cfg = { reference_checkouts: [], repos: [{ name: 'sample', path: join(home, 'sample-project'), project: 'sample' }] } as never;
      expect(sampleRepos()).toHaveLength(1);
      expect(reposOf(cfg).map((r) => r.name)).toEqual(['sample']);
    } finally {
      if (old === undefined) delete process.env['DRAGSILK_HOME'];
      else process.env['DRAGSILK_HOME'] = old;
    }
  });
});
