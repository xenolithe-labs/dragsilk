// Brief 3d: the commit contract of a project's profile (PROFILE.md 4.3) reaches the trailer reader, the message check, the rule start, the sync
// and the doctor. Scratch repositories only; synthetic project `acme-app`.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readTrailers, structureStartInfo } from '../src/git/commits.ts';
import { checkCommitMessage, refusalText } from '../src/git/commit-message.ts';
import { hookContract } from '../src/git/hook-contract.ts';
import { GitRepo } from '../src/git/run.ts';
import { contractOf } from '../src/profile/contract.ts';
import { installCommitMsgHook } from '../scripts/hooks-install.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { ROOT, cleanup, startTestServer, tmp, track, type TestServer } from './helpers.ts';
import { MARKER_FILE, profileFor } from './commit-kit.ts';
import { msg, Scratch, scratchRepo } from './git-fixture.ts';

afterAll(cleanup);

const TASK = { work_trailer: 'Task', issue_trailer: 'Issue' };

describe('trailer names and the issue id pattern', () => {
  it('with the trailers renamed, Task: x links work x and Work: x is malformed, naming the configured trailers', () => {
    const c = contractOf({ profiles: [profileFor('acme-app', '/w/acme-app', TASK)] }, 'acme-app');
    const t = readTrailers(['Task: x', 'Issue: BUG-20261201-a', 'Issue: none (docs only)'], c);
    expect(t).toMatchObject({ work: ['x'], bug: ['BUG-20261201-a'], bugNone: ['docs only'], malformed: [] });
    const bad = readTrailers(['Work: x', 'bug: BUG-20261201-a'], c);
    expect(bad.work).toEqual([]);
    expect(bad.malformed).toEqual(['"Work:" must be written exactly Task: or Issue:', '"bug:" must be written exactly Task: or Issue:']);
    expect(readTrailers(['Task: Not A Slug'], c).malformed).toEqual(['Task: "Not A Slug" is not a work slug']);
    expect(readTrailers(['Task: a', 'Task: b'], c).malformed).toEqual(['more than one Task: trailer']);
  });

  it('a stricter issue id pattern refuses BUG-x; the default takes it', () => {
    const strict = contractOf({ profiles: [profileFor('acme-app', '/w/acme-app', { issue_id_pattern: '^BUG-\\d{8}-[a-z0-9]+(?:-[a-z0-9]+)*$' })] }, 'acme-app');
    expect(readTrailers(['Bug: BUG-x'], strict)).toMatchObject({ bug: [], malformed: ['Bug: "BUG-x" is not an issue id or none (reason)'] });
    expect(readTrailers(['Bug: BUG-20261201-a'], strict).bug).toEqual(['BUG-20261201-a']);
    expect(readTrailers(['Bug: BUG-x']).bug).toEqual(['BUG-x']);
  });

  it('the message check uses the configured work trailer and a narrower slug pattern', () => {
    const c = contractOf({ profiles: [profileFor('acme-app', '/w/acme-app', { ...TASK, work_slug_pattern: '^[a-z]{1,20}$' })] }, 'acme-app');
    expect(checkCommitMessage('feat: a\n\nTask: abc', c).ok).toBe(true);
    const r = checkCommitMessage('feat: a\n\nWork: abc', c);
    expect(r.problems.map((p) => p.code)).toEqual(['work-missing']);
    expect(r.problems[0]!.why).toContain('"Task: <slug>"');
    expect(refusalText(r, c)).toContain('Task: <work-slug>');
    expect(checkCommitMessage('feat: a\n\nTask: abc1', c).problems.map((p) => p.code)).toEqual(['work-malformed']);
    expect(checkCommitMessage('feat: a\n\nWork: abc').ok).toBe(true);
  });
});

describe('the rule start', () => {
  it('"all": the repository\'s first commit, and no commit is before the rule', async () => {
    const s = scratchRepo({ 'README.md': 'root\n' }, 'chore: root');
    const root = s.head();
    s.commit('feat: later', { 'a.txt': '1\n' });
    expect(await structureStartInfo(new GitRepo('s', s.dir), 'main', 'all')).toEqual({ start: root, problem: null });
  });

  it('marker_file: the commit the file names, else the commit that added it (as before), the path from the profile', async () => {
    const s = scratchRepo();
    const r = new GitRepo('s', s.dir);
    s.commit('chore: before', { 'a.txt': '1\n' });
    const added = s.commit('chore: marker', { 'rules/start.json': '{}\n' });
    expect(await structureStartInfo(r, 'main', { marker_file: 'rules/start.json' })).toEqual({ start: added, problem: 'rules/start.json has no "commit" of 40 lower case hex digits' }); // as before: a file with no commit falls back to the history
    expect(await structureStartInfo(r, 'main', { marker_file: MARKER_FILE })).toEqual({ start: null, problem: null });
    const pin = s.commit('chore: pinned', { 'a.txt': '2\n' });
    s.commit('chore: marker names it', { 'rules/start.json': JSON.stringify({ commit: pin }) });
    expect(await structureStartInfo(r, 'main', { marker_file: 'rules/start.json' })).toEqual({ start: pin, problem: null });
  });

  it('commit: that commit; a commit the repository lacks is a problem', async () => {
    const s = scratchRepo();
    const r = new GitRepo('s', s.dir);
    const c = s.commit('chore: the start', { 'a.txt': '1\n' });
    expect(await structureStartInfo(r, 'main', { commit: c })).toEqual({ start: c, problem: null });
    const lost = await structureStartInfo(r, 'main', { commit: 'f'.repeat(40) });
    expect(lost.start).toBeNull();
    expect(lost.problem).toMatch(/names the rule start commit ffffffffffff, which s does not have/);
  });
});

describe('the hook gets the contract from the installation\'s profiles, never blocks', () => {
  const home = (): string => tmp('tracker-home-');
  const write = (h: string, repoPath: string, commit: Record<string, unknown>): void => {
    mkdirSync(join(h, 'projects', 'acme-app'), { recursive: true });
    writeFileSync(join(h, 'projects', 'acme-app', 'project.json'), JSON.stringify({ format: 1, id: 'acme-app', repos: [{ name: 'acme-app', path: repoPath }], commit }));
  };
  it('the profile of the repository the commit is made in (also from a linked worktree); the defaults otherwise', () => {
    const s = scratchRepo();
    const h = home();
    write(h, s.dir, TASK);
    expect(hookContract(s.dir, { DRAGSILK_HOME: h }).workTrailer).toBe('Task');
    s.git('worktree', 'add', '-q', '-b', 'wt', join(tmp('tracker-wt-'), 'w'));
    const wt = execFileSync('git', ['-C', s.dir, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' }).split('\n').filter((l) => l.startsWith('worktree '))[1]!.slice(9);
    expect(hookContract(wt, { DRAGSILK_HOME: h }).workTrailer).toBe('Task');
    expect(hookContract(scratchRepo().dir, { DRAGSILK_HOME: h }).workTrailer).toBe('Work'); // another repository
    expect(hookContract(s.dir, { DRAGSILK_HOME: home() }).workTrailer).toBe('Work'); // no profiles folder
  });
  it('the checker script, run in the repository, refuses by the configured trailer and says so', () => {
    const s = scratchRepo();
    const h = home();
    write(h, s.dir, TASK);
    const file = join(tmp('tracker-msg-'), 'MSG');
    const run = (text: string): { code: number; err: string } => {
      writeFileSync(file, text);
      try {
        execFileSync(process.execPath, [join(ROOT, 'scripts', 'commit-msg-check.ts'), file], { cwd: s.dir, env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', DRAGSILK_HOME: h }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        return { code: 0, err: '' };
      } catch (e) {
        const x = e as { status: number; stderr: string };
        return { code: x.status, err: x.stderr };
      }
    };
    expect(run('feat: a\n\nTask: abc')).toEqual({ code: 0, err: '' });
    const bad = run('feat: a\n\nWork: abc');
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('"Task: <slug>"');
    expect(bad.err).toContain('Task: <work-slug>');
  });
  it('a real git commit runs the installed hook with git\'s own GIT_DIR set: Task: passes and Work: is refused, in the repository and in a linked worktree', () => {
    const s = scratchRepo();
    const h = home();
    write(h, s.dir, TASK);
    const hooks = join(tmp('tracker-hooks-'), 'hooks');
    installCommitMsgHook(hooks);
    const env = { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', DRAGSILK_HOME: h, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
    const commit = (dir: string, message: string): { status: number | null; stderr: string } => {
      writeFileSync(join(dir, `f-${Math.random().toString(36).slice(2)}.txt`), 'x\n');
      spawnSync('git', ['-C', dir, 'add', '-A'], { env });
      return spawnSync('git', ['-C', dir, '-c', `core.hooksPath=${hooks}`, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message], { env, encoding: 'utf8' });
    };
    const wt = join(tmp('tracker-wt-'), 'w');
    s.git('worktree', 'add', '-q', '-b', 'wt', wt);
    for (const dir of [s.dir, wt]) {
      expect(commit(dir, 'feat: a\n\nTask: some-work').status, dir).toBe(0);
      const bad = commit(dir, 'feat: b\n\nWork: some-work');
      expect(bad.status, dir).toBe(1);
      expect(bad.stderr).toContain('Task: <work-slug>');
    }
  });
  it('a hook installed from data home X, run in a shell with no DRAGSILK_HOME, applies X\'s profile; a set DRAGSILK_HOME still wins', () => {
    const s = scratchRepo();
    const x = join(tmp('tracker-home-'), "it's $(touch pwned) home");
    write(x, s.dir, TASK);
    const hooks = join(tmp('tracker-hooks-'), 'hooks');
    installCommitMsgHook(hooks, false, undefined, undefined, x);
    const env = { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
    const commit = (message: string, extra: Record<string, string> = {}): { status: number | null; stderr: string } => {
      writeFileSync(join(s.dir, `f-${Math.random().toString(36).slice(2)}.txt`), 'x\n');
      spawnSync('git', ['-C', s.dir, 'add', '-A'], { env });
      return spawnSync('git', ['-C', s.dir, '-c', `core.hooksPath=${hooks}`, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message], { env: { ...env, ...extra }, encoding: 'utf8' });
    };
    expect(commit('feat: a\n\nTask: some-work').status).toBe(0);
    const bad = commit('feat: b\n\nWork: some-work');
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('Task: <work-slug>');
    expect(existsSync(join(s.dir, 'pwned'))).toBe(false); // the home path is one literal word in the hook (S9)
    // a shell that names another data home (no profile for this repository) gets that home's answer: the defaults
    expect(commit('feat: c\n\nWork: some-work', { DRAGSILK_HOME: tmp('tracker-home-') }).status).toBe(0);
  });
  it('a profile that does not load gives the defaults, not an error', () => {
    const s = scratchRepo();
    const h = home();
    write(h, s.dir, { issue_id_pattern: '(' });
    expect(hookContract(s.dir, { DRAGSILK_HOME: h }).workTrailer).toBe('Work');
  });
});

describe('the sync and the doctor', () => {
  let g: Graph;
  let S: TestServer | null = null;
  let R: Scratch;
  beforeAll(() => {
    g = openGraph();
  });
  afterAll(async () => {
    await g.close();
  });
  afterEach(async () => {
    await S?.close();
    S = null;
  });
  beforeEach(async () => {
    await reset(g.driver, 140);
    R = scratchRepo({ 'README.md': 'root\n' }, msg('chore: root', 'Work: first-one'));
  });
  async function start(commit: Record<string, unknown>): Promise<void> {
    await g.cypher(`CREATE (p:Project {id: 'acme-app', title: 'Acme App', status: 'active', position: 1})`);
    await g.cypher(`MATCH (p:Project) UNWIND ['backlog', 'later'] AS v CREATE (:Release:Record {id: p.id + '@' + v, uid: 'release:' + p.id + '@' + v, version: v, title: v, status: 'planned', kind: 'shelf', position: 9.0})-[:OF_PROJECT]->(p)`);
    S = await startTestServer({ extra: { profiles: [profileFor('acme-app', R.dir, commit)] }, config: { repo: R.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [{ name: 'acme-app', path: R.dir, project: 'acme-app' }], code_reference: 'main' } });
    await S.srv.jobs.syncNow();
  }
  const under = async (): Promise<string[]> => (await g.cypher(`MATCH (c:Commit) WHERE c.underRule = true RETURN c.subject AS s ORDER BY c.at, c.subject`)).map((r) => String(r['s']));

  it('rule_start "all": the first commit is under the rule, and a commit naming unknown work makes a stub', async () => {
    R.commit(msg('feat: names work nobody made', 'Work: ghost-work'), { 'ghost.txt': '1\n' });
    await start({});
    expect(await under()).toEqual(['chore: root', 'feat: names work nobody made']);
    expect((await g.cypher(`MATCH (w:Work {id: 'ghost-work'}) RETURN w.fromCommit AS fc`))[0]).toEqual({ fc: true });
    const d = JSON.parse((await track(S!, 'doctor', '--json')).out) as { beforeRuleCommits: number; ruleStart: string | null; lists: { key: string; beforeRule: boolean }[] };
    expect(d.beforeRuleCommits).toBe(0);
    expect(d.ruleStart).toBe(R.git('rev-list', '--max-parents=0', 'HEAD'));
    expect(d.lists.filter((l) => l.beforeRule)).toEqual([]);
  });

  it('rule_start { commit }: only that commit and the commits after it', async () => {
    R.commit(msg('feat: before', 'Work: before-work'), { 'a.txt': '1\n' });
    const c = R.commit(msg('feat: the start', 'Work: start-work'), { 'b.txt': '1\n' });
    R.commit(msg('feat: after', 'Work: after-work'), { 'c.txt': '1\n' });
    await start({ rule_start: { commit: c } });
    expect(await under()).toEqual(['feat: the start', 'feat: after']);
    expect(await g.cypher(`MATCH (w:Work) WHERE w.fromCommit = true RETURN w.id AS id ORDER BY id`)).toEqual([{ id: 'after-work' }, { id: 'start-work' }]);
    const d = JSON.parse((await track(S!, 'doctor', '--json')).out) as { beforeRuleCommits: number };
    expect(d.beforeRuleCommits).toBe(0); // only a branch forked before the start and merged in after it counts as "before the rule"
  });

  it('rule_start { marker_file }: the rule starts at the commit that adds the file; the doctor text names no version', async () => {
    R.commit(msg('feat: before', 'Work: before-work'), { 'a.txt': '1\n' });
    await start({ rule_start: { marker_file: 'rules/start.json' } });
    expect(await under()).toEqual([]);
    const plain = (await track(S!, 'doctor')).out;
    expect(plain).toMatch(/Work with no commits: before the commit rule starts in this repository/);
    expect(plain).not.toMatch(/\d+\.\d+\.\d+/);
    R.commit(msg('chore: the rule starts', 'Work: rule-work'), { 'rules/start.json': '{}\n' });
    await S!.srv.jobs.syncNow();
    expect(await under()).toEqual(['chore: the rule starts']);
  });

  it('renamed trailers: the doctor names the configured trailers; a Work: line is malformed with the configured names', async () => {
    R.commit(msg('feat: old trailer', 'Work: some-work'), { 'a.txt': '1\n' });
    await start(TASK);
    const d = JSON.parse((await track(S!, 'doctor', '--json')).out) as { lists: { key: string; lines: { text: string; command: string | null }[] }[] };
    const bad = d.lists.find((l) => l.key === 'malformed-trailers')!.lines;
    expect(bad.map((l) => l.text).join('|')).toMatch(/"Work:" must be written exactly Task: or Issue:/);
    expect(bad[0]!.command).toContain('Task: <slug>, Issue: BUG-20261201-short-words or Issue: none (reason)');
  });
});
