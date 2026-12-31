// The git side of two installations on one machine (review F-5, F-8): `project:init` puts the commit hook only into the project's own
// repository, never into a shared global core.hooksPath; the move's commit runs without the user's hooks, signing and identity.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { hooksPlan } from '../scripts/project-init.ts';
import { installKit } from '../src/install/project.ts';

const made: string[] = [];
const scratch = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'dragsilk-homes-git-'));
  made.push(d);
  return d;
};
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A fake HOME whose global git settings set core.hooksPath to a shared folder holding the user's own pre-commit, and a repository. */
function machine(): { home: string; shared: string; repo: string; env: NodeJS.ProcessEnv } {
  const home = scratch();
  const shared = join(home, 'hooks');
  mkdirSync(shared);
  writeFileSync(join(shared, 'pre-commit'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(shared, 'pre-commit'), 0o755);
  writeFileSync(join(home, '.gitconfig'), `[core]\n\thooksPath = ${shared}\n[user]\n\tname = Someone\n\temail = someone@example.invalid\n`);
  const env: NodeJS.ProcessEnv = { PATH: process.env['PATH'] ?? '', HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
  const repo = join(home, 'project');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', repo], { env });
  return { home, shared, repo, env };
}

describe('F-5: the commit hook stays in the project repository', () => {
  it('with a global core.hooksPath: installs into .git/hooks, sets one local core.hooksPath, and never writes the shared folder', () => {
    const m = machine();
    const plan = hooksPlan(m.repo, m.env);
    expect(plan.dir).toBe(join(m.repo, '.git', 'hooks'));
    expect(plan.setLocal).toBe(true);
    expect(plan.note).toContain(`core.hooksPath=${m.shared} is left alone`);
    installKit(plan.dir);
    execFileSync('git', ['-C', m.repo, 'config', '--local', 'core.hooksPath', plan.dir], { env: m.env });
    expect(existsSync(join(m.shared, 'commit-msg'))).toBe(false);
    expect(existsSync(join(m.repo, '.git', 'hooks', 'commit-msg'))).toBe(true);
    // another repository of the same user still commits without a Work: line (the review's repro made every repository refuse)
    const other = join(m.home, 'other');
    execFileSync('git', ['init', '-q', other], { env: m.env });
    writeFileSync(join(other, 'a.txt'), 'a');
    execFileSync('git', ['-C', other, 'add', 'a.txt'], { env: m.env });
    const r = spawnSync('git', ['-C', other, 'commit', '-q', '-m', 'plain message'], { env: m.env, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    // and the project itself now refuses a commit without one: the hook runs there
    writeFileSync(join(m.repo, 'a.txt'), 'a');
    execFileSync('git', ['-C', m.repo, 'add', 'a.txt'], { env: m.env });
    const p = spawnSync('git', ['-C', m.repo, 'commit', '-q', '-m', 'plain message'], { env: m.env, encoding: 'utf8' });
    expect(p.status).not.toBe(0);
    expect(readFileSync(join(m.home, '.gitconfig'), 'utf8')).toContain(`hooksPath = ${m.shared}`);
  });
  it('no core.hooksPath anywhere: the own hooks folder, nothing else set', () => {
    const m = machine();
    writeFileSync(join(m.home, '.gitconfig'), '');
    expect(hooksPlan(m.repo, m.env)).toEqual({ dir: join(m.repo, '.git', 'hooks'), setLocal: false, note: null });
  });
  it('a local core.hooksPath inside the repository is used; one outside it is refused', () => {
    const m = machine();
    execFileSync('git', ['-C', m.repo, 'config', '--local', 'core.hooksPath', '.husky'], { env: m.env });
    expect(hooksPlan(m.repo, m.env)).toMatchObject({ dir: join(m.repo, '.husky'), setLocal: false });
    execFileSync('git', ['-C', m.repo, 'config', '--local', 'core.hooksPath', m.shared], { env: m.env });
    expect(() => hooksPlan(m.repo, m.env)).toThrow(/a folder outside the repository/);
  });
});

describe('F-8: the move commits the export without the global hooks, signing or identity of the user', () => {
  it('a global pre-commit that refuses and gpg signing on: the move still commits, as Dragsilk, and writes its marker', () => {
    const m = machine();
    writeFileSync(join(m.shared, 'pre-commit'), '#!/bin/sh\necho "global pre-commit says no" >&2\nexit 1\n');
    writeFileSync(join(m.home, '.gitconfig'), `[core]\n\thooksPath = ${m.shared}\n[commit]\n\tgpgsign = true\n[user]\n\tname = Someone\n\temail = someone@example.invalid\n`);
    const from = join(m.home, 'old');
    mkdirSync(join(from, 'export'), { recursive: true });
    writeFileSync(join(from, 'dragsilk.config.json'), '{"port": 4699}\n');
    writeFileSync(join(from, 'export', 'graph.jsonl'), '{"n":1}\n');
    const to = join(m.home, 'newhome');
    const r = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'move-to-data-home.ts'), '--from', from, '--to', to, '--apply'], { env: m.env, encoding: 'utf8' });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    expect(r.stdout).toContain("the data home's git repository holds the export (1 commit)");
    const log = execFileSync('git', ['-C', to, 'log', '--format=%an <%ae>|%G?|%s'], { env: m.env, encoding: 'utf8' }).trim();
    expect(log).toBe('Dragsilk <dragsilk@localhost>|N|records: graph export carried over from the old folder (its history stays in that repository)');
    expect(existsSync(join(to, '.moved-from.json'))).toBe(true);
  });
});

describe('N-7: pnpm hooks:install follows the same rule as project:init', () => {
  it('with a global core.hooksPath: installs into the repository\'s own .git/hooks with one local core.hooksPath, never into the shared folder', () => {
    const m = machine();
    const r = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'hooks-install.ts')], { cwd: m.repo, env: m.env, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(m.shared, 'commit-msg'))).toBe(false);
    expect(existsSync(join(m.repo, '.git', 'hooks', 'commit-msg'))).toBe(true);
    const own = join(realpathSync(m.repo), '.git', 'hooks');
    expect(r.stdout).toContain(`commit-msg hook installed: ${join(own, 'commit-msg')}`);
    expect(r.stdout).toContain(`core.hooksPath=${m.shared} is left alone`);
    expect(execFileSync('git', ['-C', m.repo, 'config', '--local', '--get', 'core.hooksPath'], { env: m.env, encoding: 'utf8' }).trim()).toBe(own);
  });
});
