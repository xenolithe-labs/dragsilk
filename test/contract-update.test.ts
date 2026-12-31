// The contract update of 26 Dec (round4/CONTRACT-commit-structure.md, last section): the work slug pattern of the checker, the
// structure start from start.json, trailers read exactly as `git interpret-trailers --parse` reads them, and the hook's way of
// calling `dragsilk` (absolute node, absolute script, any cwd, no GIT_* variables). Scratch repositories only.
import { execFileSync, execFile } from 'node:child_process';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { readCommits, readTrailers, structureStart, structureStartInfo } from '../src/git/commits.ts';
import { WORK_SLUG, idKind } from '../src/git/patterns.ts';
import { GitRepo } from '../src/git/run.ts';
import { ROOT, TEST_PORTS, TRACK, cleanup, tmp } from './helpers.ts';
import { scratchRepo } from './git-fixture.ts';

afterAll(cleanup);
const START = 'scripts/commit-structure/start.json';

describe('(1) the checker\'s work slug: at most 100 characters', () => {
  it('is exactly ^[a-z0-9][a-z0-9-]{0,99}$ and a trailer over 100 characters is malformed', () => {
    expect(WORK_SLUG.source).toBe('^[a-z0-9][a-z0-9-]{0,99}$');
    expect(WORK_SLUG.test('a'.repeat(100))).toBe(true);
    expect(WORK_SLUG.test('a'.repeat(101))).toBe(false);
    expect(idKind('a'.repeat(150))).toBeNull();
    expect(readTrailers([`Work: ${'a'.repeat(100)}`]).work).toHaveLength(1);
    const t = readTrailers([`Work: ${'a'.repeat(101)}`]);
    expect(t.work).toEqual([]);
    expect(t.malformed[0]).toMatch(/not a work slug/);
  });
});

describe('(2) the structure start: start.json `commit`, else the history', () => {
  it('uses the commit start.json names, not the first commit that added the file', async () => {
    const s = scratchRepo();
    const r = new GitRepo('s', s.dir);
    const pin = s.commit('chore: the pinned start', { 'a.txt': '1\n' });
    s.commit('chore: file added', { [START]: JSON.stringify({ commit: pin }) });
    const info = await structureStartInfo(r, 'main', { marker_file: START });
    expect(info).toEqual({ start: pin, problem: null });
    expect(await structureStart(r, 'main', { marker_file: START })).toBe(pin);
  });

  it('hostile start.json: not JSON, no commit, not 40 hex, a commit this repository lacks, too large: a problem, and the history search is the fallback', async () => {
    for (const body of ['{not json', '{}', JSON.stringify({ commit: 'zz' }), JSON.stringify({ commit: 'f'.repeat(40) }), JSON.stringify({ commit: ['x'] }), JSON.stringify({ commit: 'x'.repeat(200_000) })]) {
      const s = scratchRepo();
      const r = new GitRepo('s', s.dir);
      const added = s.commit('chore: file added', { [START]: body });
      const info = await structureStartInfo(r, 'main', { marker_file: START });
      expect(info.start, body.slice(0, 30)).toBe(added); // the fallback
      expect(info.problem, body.slice(0, 30)).toMatch(/start\.json/);
    }
  });

  it('a start file that is missing at the tip while the history added it is a problem', async () => {
    const s = scratchRepo();
    const r = new GitRepo('s', s.dir);
    const added = s.commit('chore: file added', { [START]: JSON.stringify({ commit: s.head() }) });
    s.commit('chore: file removed', { [START]: null });
    const info = await structureStartInfo(r, 'main', { marker_file: START });
    expect(info.start).toBe(added);
    expect(info.problem).toMatch(/missing at the tip/);
  });

  it('a repository that never had the file has no start and no problem; a ref that starts with a dash is refused', async () => {
    const s = scratchRepo();
    const r = new GitRepo('s', s.dir);
    expect(await structureStartInfo(r, 'main', { marker_file: START })).toEqual({ start: null, problem: null });
    expect(await structureStartInfo(r, '--output=x', { marker_file: START })).toEqual({ start: null, problem: null });
  });
});

describe('(3) trailers are read as `git interpret-trailers --parse` reads them', () => {
  const parse = (s: ReturnType<typeof scratchRepo>, sha: string): string[] =>
    execFileSync('git', ['-C', s.dir, 'show', '-s', '--format=%B', sha], { encoding: 'utf8' }).length > 0
      ? execFileSync('git', ['interpret-trailers', '--parse'], { input: execFileSync('git', ['-C', s.dir, 'show', '-s', '--format=%B', sha], { encoding: 'utf8' }), encoding: 'utf8' }).split('\n').filter(Boolean)
      : [];

  it('a `---` line before a `Work:` line: no trailer', async () => {
    const s = scratchRepo();
    const sha = s.commit('feat: x\n\nBody text.\n---\nWork: some-work');
    expect(parse(s, sha)).toEqual([]);
    const c = (await readCommits(new GitRepo('s', s.dir), [sha]))[0]!;
    expect(c.trailers).toEqual([]);
    expect(readTrailers(c.trailers).work).toEqual([]);
  });

  it('a last paragraph that starts with an indented line: no trailers', async () => {
    const s = scratchRepo();
    const sha = s.commit('feat: x\n\nBody.\n\n  indented first line\nWork: some-work');
    expect(parse(s, sha)).toEqual([]);
    expect((await readCommits(new GitRepo('s', s.dir), [sha]))[0]!.trailers).toEqual([]);
  });

  it('ordinary trailers, a folded value and a trailer block after a body are read the same way', async () => {
    const s = scratchRepo();
    const sha = s.commit('feat: x\n\nBody.\n\nWork: some-work\nBug: BUG-20261201-one\nClaude-Session: https://example.invalid/a');
    const mine = (await readCommits(new GitRepo('s', s.dir), [sha]))[0]!.trailers.map((l) => l.trim()).sort();
    expect(mine).toEqual(parse(s, sha).map((l) => l.trim()).sort());
    expect(readTrailers(mine).work).toEqual(['some-work']);
  });
});

describe('(4) the hook calls `<abs node> <abs>/bin/dragsilk.ts sync --quiet --repo <root>` from any folder with no GIT_* variables', () => {
  it('the settings file is found in the data home, whatever the working directory', () => {
    const cwd = tmp('hook-cwd-');
    const home = tmp('hook-home-');
    const out = execFileSync(process.execPath, ['-e', `import(${JSON.stringify(join(ROOT, 'src/env.ts'))}).then((m) => console.log(m.parseEnv(process.env).configPath))`], { cwd, encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '', DRAGSILK_HOME: home } }).trim();
    expect(out).toBe(join(home, 'dragsilk.config.json'));
  });

  it('sync --quiet from a temp folder, the environment of a git hook (GIT_* gone), exits 0 even with no tracker listening', async () => {
    const s = scratchRepo();
    const cwd = tmp('hook-cwd-');
    const cfg = join(tmp('hook-cfg-'), 'dragsilk.config.json');
    execFileSync(process.execPath, ['-e', `require('node:fs').writeFileSync(${JSON.stringify(cfg)}, JSON.stringify({ next_w: 1, port: 4601 }))`]);
    const run = await new Promise<{ code: number; err: string }>((ok) =>
      execFile(process.execPath, [TRACK, 'sync', '--quiet', '--repo', s.dir], { cwd, timeout: 30_000, encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '', DRAGSILK_CONFIG: cfg, DRAGSILK_URL: `http://127.0.0.1:${TEST_PORTS.down}`, DRAGSILK_NO_GIT: '1', DRAGSILK_HOME: tmp('hook-home-') } }, (e, _o, err) => ok({ code: e === null ? 0 : Number((e as { code?: number }).code), err })),
    );
    expect(run.code).toBe(0);
    expect(run.err).toMatch(/sync skipped|requested/);
  });
});
