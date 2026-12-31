// The settings split (scripts/profile-split.ts) and the settings file that refuses project keys (src/config.ts).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { compileConfig } from '../src/profile/compile.ts';
import { loadInstallation, loadProfiles } from '../src/profile/load.ts';
import { splitFile, writeSplit, type RepoProbe } from '../scripts/profile-split.ts';
import { cleanup, ROOT, tmp } from './helpers.ts';

afterAll(cleanup);

/** An old-style settings file of a made-up installation: two projects, the bug repository with checkouts, one relative path. */
function oldInstallation(): { file: string; app: string; lib: string; tool: string } {
  const dir = tmp('split-settings-');
  const app = tmp('split-app-');
  const lib = tmp('split-lib-');
  const tool = 'tool-checkout';
  const file = join(dir, 'dragsilk.config.json');
  writeFileSync(
    file,
    JSON.stringify({
      repo: app,
      reference_checkouts: [{ name: 'main', path: '.', release: '1.0' }, { name: 'next', path: '../app-next', release: '1.1' }],
      repos: [{ name: 'acme-app', path: app, project: 'acme' }, { name: 'acme-lib', path: lib, project: 'acme', research_folder: 'notes' }, { name: 'tooling', path: tool, project: 'tools' }],
      registry_repo: 'acme-lib',
      code_reference: 'develop',
      not_on_screen_areas: ['scripts'],
      generated_documents: ['docs/generated.md'],
      next_w: 12,
      port: 4602,
      backup_dir: '/backup/x',
    }),
  );
  return { file, app, lib, tool };
}
const probe = (o: { lines?: string[]; worktrees?: string[] }): RepoProbe => ({ hasIntegrateBranches: (p) => (o.lines ?? []).includes(p), exists: (p, rel) => rel.endsWith('worktrees') && (o.worktrees ?? []).includes(p) });

describe('scripts/profile-split.ts', () => {
  it('splits an old settings file into the installation file and one profile per project, writing out the old code defaults', () => {
    const s = oldInstallation();
    const r = splitFile(s.file, probe({ lines: [s.app], worktrees: [s.app] }));
    expect(r.settings).toEqual({ next_w: 12, port: 4602, backup_dir: '/backup/x' });
    expect(r.profiles.map((p) => p.id)).toEqual(['acme', 'tools']);
    const acme = r.profiles[0]!.json as { repos: Record<string, unknown>[]; sources: Record<string, Record<string, unknown>> };
    expect(acme.repos[0]).toMatchObject({ name: 'acme-app', path: s.app, reference_branch: 'develop', release_branches: ['main', 'integrate/{version}'], worktrees_folder: '.claude/worktrees', checkouts: [{ name: 'main', path: '.', release: '1.0' }, { name: 'next', path: '../app-next', release: '1.1' }] });
    expect(acme.repos[1]).toMatchObject({ name: 'acme-lib', release_branches: ['main'] });
    expect(acme.repos[1]).not.toHaveProperty('worktrees_folder');
    expect(acme.sources['bugs']).toEqual({ repo: 'acme-app', path: 'docs/bugs', areas_without_picture: ['scripts'], require_pictures: true });
    expect(acme.sources['features']).toEqual({ repo: 'acme-lib', generated_documents: ['docs/generated.md'] });
    expect(acme.sources['research']).toEqual({ repo: 'acme-lib', path: 'notes' });
    expect(acme.sources['runs']).toEqual({ repo: 'acme-app' });
    // the relative path is resolved against the settings file's folder, and said
    const tools = r.profiles[1]!.json as { repos: { path: string }[] };
    expect(tools.repos[0]!.path).toBe(join(s.file, '..', s.tool));
    expect(r.notes).toEqual([`repository tooling: the relative path "${s.tool}" was resolved against ${join(s.file, '..')}: ${join(s.file, '..', s.tool)}`]);
  });

  it('every value the file leaves out, and the split takes from a default, is said in the notes', () => {
    const dir = tmp('split-defaults-');
    const app = tmp('split-app-');
    const file = join(dir, 'dragsilk.config.json');
    writeFileSync(file, JSON.stringify({ repo: app, reference_checkouts: [], repos: [{ name: 'acme-app', path: app }], next_w: 1, port: 4600 }));
    const notes = splitFile(file, probe({})).notes.join('\n');
    expect(notes).toMatch(/repos acme-app: no project in the file: it goes to project acme-app \(its own name\)/);
    expect(notes).toMatch(/code_reference: not in the file: every repository gets reference_branch "HEAD"/);
    expect(notes).toMatch(/not_on_screen_areas: not in the file/);
    writeFileSync(file, JSON.stringify({ repo: app, reference_checkouts: [], next_w: 1, port: 4600, code_reference: 'main', not_on_screen_areas: [] }));
    expect(splitFile(file, probe({})).notes).toEqual(['repos: not in the file: the one repository is the bug folder `repo` (an older code also read its own checkout; add it to a profile by hand if you want it)']);
  });

  it('the written result loads and compiles; a second --write refuses and writes nothing', () => {
    const s = oldInstallation();
    const home = tmp('split-home-');
    const r = splitFile(s.file, probe({}));
    const written = writeSplit(s.file, home, r);
    expect(written).toEqual([join(s.file, '..', 'dragsilk.config.split.json'), join(home, 'projects', 'acme', 'project.json'), join(home, 'projects', 'tools', 'project.json')]);
    const settings = loadConfig(written[0]!);
    const { profiles } = loadProfiles(join(home, 'projects'));
    const cfg = compileConfig(settings, profiles);
    expect(cfg.repo).toBe(s.app);
    expect(cfg.registry_repo).toBe('acme-lib');
    expect(cfg.reference_checkouts.map((c) => c.name)).toEqual(['main', 'next']);
    const before = readFileSync(written[1]!, 'utf8');
    expect(() => writeSplit(s.file, home, r)).toThrow(/^refused: .* already exist; nothing was written$/);
    expect(readFileSync(written[1]!, 'utf8')).toBe(before);
  });

  it('the command prints a dry run and writes nothing without --write', () => {
    const s = oldInstallation();
    const home = tmp('split-home-');
    const out = execFileSync(process.execPath, [join(ROOT, 'scripts', 'profile-split.ts'), s.file, '--home', home], { encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '' } });
    expect(out).toContain(`# ${join(home, 'projects', 'acme', 'project.json')}`);
    expect(out).toContain('dry run: nothing was written (add --write)');
    expect(existsSync(join(home, 'projects'))).toBe(false);
  });
});

describe('the settings file holds no project setting', () => {
  it('a settings file with repos is refused with the line that names the script', () => {
    const f = join(tmp(), 'dragsilk.config.json');
    writeFileSync(f, JSON.stringify({ next_w: 1, port: 4600, repos: [] }));
    expect(() => loadConfig(f)).toThrow(`the settings file ${f}: "repos" moved to projects/<id>/project.json: run node scripts/profile-split.ts (prints the profiles; --write writes them)`);
  });

  it('the server refuses to start from it, with the same line', () => {
    const home = tmp('split-refuse-');
    writeFileSync(join(home, 'dragsilk.config.json'), JSON.stringify({ next_w: 1, port: 4600, reference_checkouts: [] }));
    expect(() => loadInstallation({ homeDir: home, configPath: join(home, 'dragsilk.config.json') })).toThrow(/"reference_checkouts" moved to projects\/<id>\/project\.json/);
    const r = spawnSync(process.execPath, [join(ROOT, 'src', 'server', 'server.ts')], { encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '', DRAGSILK_HOME: home, DRAGSILK_NO_GIT: '1' }, timeout: 30_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/"reference_checkouts" moved to projects\/<id>\/project\.json: run node scripts\/profile-split\.ts/);
  });
});
