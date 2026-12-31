// The install path: the requirement messages, network access off by default, the project settings and the commit hook kit `init` writes, and
// the sample project (a real git repository made on the fly, loaded into and removed from a throwaway database).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { containerOwnerProblem, dbNamesFor, parseDbEnv } from '../scripts/dbenv.ts';
import { loadConfig, sampleRepos } from '../src/config.ts';
import { networkWanted } from '../src/server/startup.ts';
import { requirementProblems, requirementsText, type Probe } from '../src/install/requirements.ts';
import { PROJECT_ID, addRepoProfile, ensureProject, installKit, kitHookText } from '../src/install/project.ts';
import { SAMPLE_BUG, SAMPLE_WORK, buildSampleRepo, removeSampleRepo } from '../src/install/sample.ts';
import { removeSampleProject } from '../src/install/sample-records.ts';
import { loadProfiles } from '../src/profile/load.ts';
import { parseBugFile } from '../src/lib/bugs.ts';
import { checkCommitMessage } from '../src/git/commit-message.ts';
import { repoRoot } from '../src/env.ts';
import { testDriver } from './graph/helper.ts';

const made: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'dragsilk-install-'));
  made.push(d);
  return d;
};
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

const probeOf = (answers: Record<string, 'ok' | 'missing' | 'failed'>): Probe => async (cmd, args) => {
  const a = answers[[cmd, ...args].join(' ')] ?? 'ok';
  if (a !== 'ok') throw Object.assign(new Error(a), { kind: a });
  return 'x';
};

describe('requirements', () => {
  it('all met: no problem', async () => {
    expect(await requirementProblems({ nodeVersion: '26.4.0', probe: probeOf({}) })).toEqual([]);
  });
  it('an old node, no git, no docker: each says what to install', async () => {
    const p = await requirementProblems({ nodeVersion: '22.1.0', probe: probeOf({ 'git --version': 'missing', 'docker --version': 'missing' }) });
    expect(p).toHaveLength(3);
    expect(p[0]).toMatch(/Node 26 or newer is needed, this is Node 22.1.0/);
    expect(p[1]).toMatch(/git is not installed.*git-scm.com/);
    expect(p[2]).toMatch(/Docker is not installed.*docs.docker.com/);
    expect(requirementsText(p)).toMatch(/Nothing was started or changed/);
  });
  it('docker installed but not running, and compose missing, are two different messages', async () => {
    expect(await requirementProblems({ nodeVersion: '26.0.0', probe: probeOf({ 'docker info': 'failed' }) })).toEqual([expect.stringMatching(/does not answer.*Start Docker Desktop/)]);
    expect(await requirementProblems({ nodeVersion: '26.0.0', probe: probeOf({ 'docker compose version': 'failed' }) })).toEqual([expect.stringMatching(/Docker Compose/)]);
  });
  it('needDocker false skips the docker lines (init and the sample need only git)', async () => {
    expect(await requirementProblems({ nodeVersion: '26.0.0', needDocker: false, probe: probeOf({ 'docker --version': 'missing' }) })).toEqual([]);
  });
  it('the real probe finds this machine\'s git and node', async () => {
    expect(await requirementProblems({ needDocker: false })).toEqual([]);
  });
});

describe('a container of another data home is never touched', () => {
  const env = { container: 'dragsilk-neo4j', homeDir: '/srv/a/.dragsilk', adoptedId: null };
  const c = (label?: string): { id: string; labels: Record<string, string> } => ({ id: 'a'.repeat(64), labels: label === undefined ? {} : { 'dragsilk.data-home': label } });
  it('no container, or one made for this home: allowed', () => {
    expect(containerOwnerProblem(null, env)).toBeNull();
    expect(containerOwnerProblem(c('/srv/a/.dragsilk'), env)).toBeNull();
  });
  it('another home or no label: refused with a message that names the way out', () => {
    expect(containerOwnerProblem(c('/srv/b/.dragsilk'), env)).toMatch(/belongs to another data home \(\/srv\/b\/.dragsilk\).*unset DRAGSILK_DB_CONTAINER/);
    expect(containerOwnerProblem(c(), env)).toMatch(/has no dragsilk.data-home label.*pnpm db:adopt --container dragsilk-neo4j/);
  });
  it('an unlabelled container is taken over only when this home adopted that very container; another home never', () => {
    expect(containerOwnerProblem(c(), { ...env, adoptedId: 'a'.repeat(64) })).toBeNull();
    expect(containerOwnerProblem(c('/srv/b/.dragsilk'), { ...env, adoptedId: 'a'.repeat(64) })).not.toBeNull();
  });
});

describe('database names follow the data home (two checkouts never replace each other)', () => {
  it('the default home derives its names from its path like every other home (R3-4: no historical names)', () => {
    const e = parseDbEnv({});
    expect(e.container).toMatch(/^dragsilk-db-[0-9a-f]{6}$/);
    expect(e.project).toBe(e.container);
  });
  it('another home gets its own container and project, the same every time', () => {
    const a = dbNamesFor('/h/one');
    expect(a.container).toMatch(/^dragsilk-db-[0-9a-f]{6}$/);
    expect(a.project).toBe(a.container);
    expect(dbNamesFor('/h/one')).toEqual(a);
    expect(dbNamesFor('/h/two').container).not.toBe(a.container);
  });
  it('a container named alone never shares the default compose project', () => {
    expect(dbNamesFor('/h/one', 'dragsilk-mine')).toEqual({ container: 'dragsilk-mine', project: 'dragsilk-mine' });
    expect(parseDbEnv({ DRAGSILK_DB_CONTAINER: 'dragsilk-mine' }).project).toBe('dragsilk-mine');
    expect(parseDbEnv({ DRAGSILK_DB_CONTAINER: 'dragsilk-mine', DRAGSILK_DB_PROJECT: 'dragsilk-x' }).project).toBe('dragsilk-x');
  });
});

describe('network access is off by default', () => {
  it('only DRAGSILK_NETWORK=1 or network_access true turn it on', () => {
    expect(networkWanted(null, {})).toBe(false);
    expect(networkWanted(null, { network_access: true })).toBe(true);
    expect(networkWanted(null, { network_access: false })).toBe(false);
    expect(networkWanted(true, { network_access: false })).toBe(true);
    expect(networkWanted(false, { network_access: true })).toBe(false);
  });
  it('the example settings file that ships names no repository and has the network off', () => {
    const c = loadConfig(join(repoRoot, 'dragsilk.config.example.json'));
    // repositories are in the project profiles, never in the settings file
    expect(c.repos).toBeUndefined();
    expect(c.repo).toBeUndefined();
    expect(c.network_access).toBe(false);
  });
});

describe('init: settings and the hook kit', () => {
  it('addRepoProfile adds, is idempotent, replaces by name, reads the bug files of the first project, and the profile loads', () => {
    const dir = join(tmp(), 'projects');
    const a = tmp();
    const b = tmp();
    expect(addRepoProfile(dir, { name: 'shop', path: a, project: 'shop' }, { sources: ['bugs'] })).toBe('added');
    expect(addRepoProfile(dir, { name: 'shop', path: a, project: 'shop' }, { sources: ['bugs'] })).toBe('unchanged');
    expect(addRepoProfile(dir, { name: 'shop', path: b, project: 'shop' })).toBe('replaced');
    const f = join(dir, 'shop', 'project.json');
    const j = JSON.parse(readFileSync(f, 'utf8'));
    expect(j.repos).toEqual([{ name: 'shop', path: b, checkouts: [{ name: 'main', path: '.', release: '' }] }]);
    expect(j.sources).toEqual({ bugs: { repo: 'shop', path: '.dragsilk/bugs' } });
    expect(loadProfiles(dir).profiles.map((p) => p.id)).toEqual(['shop']);
    expect(statSync(f).mode & 0o077).toBe(0);
  });
  it('project ids', () => {
    expect(PROJECT_ID.test('my-shop')).toBe(true);
    expect(PROJECT_ID.test('My Shop')).toBe(false);
    expect(PROJECT_ID.test('')).toBe(false);
  });
  it('the kit hook refuses a commit with no Work line in a repository that has no checker of its own, and lets a good one through', () => {
    const repo = tmp();
    execFileSync('git', ['init', '-q', repo]);
    const hooks = join(repo, '.git', 'hooks');
    expect(installKit(hooks)).toBe('installed');
    expect(installKit(hooks)).toBe('unchanged');
    expect(readFileSync(join(hooks, 'commit-msg'), 'utf8')).toContain(join(repoRoot, 'scripts', 'commit-msg-check.ts'));
    const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_GLOBAL: '/dev/null' };
    writeFileSync(join(repo, 'a'), '1');
    execFileSync('git', ['-C', repo, 'add', 'a']);
    const bad = spawnSync('git', ['-C', repo, 'commit', '-q', '-m', 'feat: no work line'], { env, encoding: 'utf8' });
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toMatch(/Work/);
    const good = spawnSync('git', ['-C', repo, 'commit', '-q', '-m', 'feat: a thing\n\nWork: first-task'], { env, encoding: 'utf8' });
    expect(good.status).toBe(0);
  });
  it('a different commit-msg hook of the user is not replaced without --force', () => {
    const hooks = join(tmp(), 'hooks');
    mkdirSync(hooks);
    writeFileSync(join(hooks, 'commit-msg'), '#!/bin/sh\necho mine\n');
    expect(() => installKit(hooks)).toThrow(/not Dragsilk's.*--force/);
    expect(installKit(hooks, { force: true })).toBe('installed');
    expect(kitHookText()).toContain(`checker='${join(repoRoot, 'scripts', 'commit-msg-check.ts')}'`);
  });
});

describe('the sample project', () => {
  it('is a git repository with three commits that carry Work trailers and a bug file the tracker reads', () => {
    const dir = join(tmp(), 'sample-project');
    const made = buildSampleRepo(dir);
    expect(Object.keys(made).sort()).toEqual(SAMPLE_WORK.map((w) => w.slug).sort());
    const log = execFileSync('git', ['-C', dir, 'log', '--format=%B%x00'], { encoding: 'utf8' }).split('\0').filter((m) => m.trim());
    expect(log).toHaveLength(3);
    for (const m of log) expect(checkCommitMessage(m).ok).toBe(true);
    const parsed = parseBugFile(`${SAMPLE_BUG.id}.md`, readFileSync(join(dir, SAMPLE_BUG.file), 'utf8'));
    expect(parsed.problems).toEqual([]);
    expect(() => buildSampleRepo(dir)).toThrow(/already exists/);
  });
  it('is read as a repository only while its folder exists in the data home, and removing it deletes only that folder', () => {
    const home = tmp();
    const env = { DRAGSILK_HOME: home };
    expect(sampleRepos(env)).toEqual([]);
    const dir = join(home, 'sample-project');
    buildSampleRepo(dir);
    expect(sampleRepos(env).map((r) => [r.name, r.project])).toEqual([['sample', 'sample']]);
    expect(removeSampleRepo(dir)).toBe(true);
    expect(existsSync(dir)).toBe(false);
    expect(removeSampleRepo(dir)).toBe(false);
    const other = join(home, 'not-sample');
    mkdirSync(other);
    execFileSync('git', ['-C', other, 'init', '-q']);
    expect(() => removeSampleRepo(other)).toThrow(/does not look like the sample/);
    expect(existsSync(other)).toBe(true);
  });
  it('the project and its shelves are made once, and removing the project takes them away', async () => {
    const d = testDriver();
    try {
      await ensureProject(d, 'sample', 'Sample project');
      await ensureProject(d, 'sample', 'Sample project');
      const s = d.session();
      const n = await s.run(`MATCH (r:Release)-[:OF_PROJECT]->(:Project {id:'sample'}) RETURN count(r) AS c`);
      expect(Number(n.records[0]!.get('c'))).toBe(2);
      await s.close();
      expect(await removeSampleProject(d)).toBeGreaterThanOrEqual(3);
      const s2 = d.session();
      const m = await s2.run(`MATCH (p:Project {id:'sample'}) RETURN count(p) AS c`);
      expect(Number(m.records[0]!.get('c'))).toBe(0);
      await s2.close();
    } finally {
      await d.close();
    }
  });
});
