// scripts/publish-check.ts: the check before a push to the public repository refuses a private word, a machine path, a secret, a
// path a private fork keeps for itself (also a fork file under a new name), a session line and a personal address, in the tip AND in
// the history being pushed; it never prints the matched value. Scratch repositories only; no database.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FORK_PATHS, hookText, isForkPath } from '../scripts/publish-check.ts';

const ROOT = join(import.meta.dirname, '..');
const CHECK = join(ROOT, 'scripts', 'publish-check.ts');
const base = mkdtempSync(join(tmpdir(), 'dragsilk-publish-check-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const ENV = {
  PATH: process.env['PATH'] ?? '',
  HOME: base,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Someone',
  GIT_AUTHOR_EMAIL: '1+someone@users.noreply.github.com',
  GIT_COMMITTER_NAME: 'Someone',
  GIT_COMMITTER_EMAIL: '1+someone@users.noreply.github.com',
};
// composed here, never written whole into a file of the project (the project's own scan would flag this file)
const fakeToken = ['gh', 'p_', 'a1B2c3D4e5'.repeat(4)].join('');
const homePath = ['', 'Us' + 'ers', 'realperson', 'project'].join('/');
let n = 0;

function repo(): { dir: string; git: (...a: string[]) => string; put: (p: string, text: string) => void; commit: (msg: string, env?: Record<string, string>) => void } {
  const dir = join(base, `r${n++}`);
  mkdirSync(dir);
  const git = (...a: string[]): string => execFileSync('git', a, { cwd: dir, env: ENV, encoding: 'utf8' }).trim();
  const put = (p: string, text: string): void => {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  };
  const commit = (msg: string, env: Record<string, string> = {}): void => {
    git('add', '-A');
    execFileSync('git', ['commit', '-q', '-m', msg], { cwd: dir, env: { ...ENV, ...env } });
  };
  git('init', '-q', '-b', 'main');
  put('README.md', 'A small project.\n');
  commit('first');
  return { dir, git, put, commit };
}

const run = (dir: string, ...args: string[]): { rc: number | null; out: string } => {
  const r = spawnSync('node', [CHECK, '--repo', dir, ...args], { encoding: 'utf8', env: { PATH: ENV.PATH, HOME: base } });
  return { rc: r.status, out: r.stdout + r.stderr };
};

describe('publish-check', () => {
  it('passes a clean tree and history', () => {
    const r = repo();
    r.put('docs/a.md', 'Run `dragsilk doctor`.\n');
    r.commit('docs: a page');
    const res = run(r.dir);
    expect(res.out).toContain('publish-check: clean');
    expect(res.rc).toBe(0);
  });

  it('refuses a private word, a machine path and a secret, each on its own line, without the value', () => {
    const r = repo();
    const list = join(base, `words-${n}.txt`);
    writeFileSync(list, '# made-up\nzorblax\n');
    r.put('docs/b.md', 'Made for Zorblax.\n');
    r.put('docs/c.md', `Clone into ${homePath}.\n`);
    r.put('src/d.ts', `export const t = '${fakeToken}';\n`);
    r.commit('three leaks');
    const res = run(r.dir, '--words', list);
    expect(res.rc).toBe(1);
    expect(res.out).toMatch(/REFUSED \[words\] docs\/b\.md:1: private word list, entry 1/);
    expect(res.out).toMatch(/REFUSED \[machine\] docs\/c\.md:1: an absolute home path/);
    expect(res.out).toMatch(/REFUSED \[secrets\] src\/d\.ts:1: the secrets scanner: token-shape/);
    expect(res.out.toLowerCase()).not.toContain('zorblax');
    expect(res.out).not.toContain(fakeToken);
    expect(res.out).not.toContain('realperson');
  });

  it('refuses a secret that a later commit removed (it is in the pushed history)', () => {
    const r = repo();
    r.put('src/e.ts', `export const t = '${fakeToken}';\n`);
    r.commit('add');
    r.put('src/e.ts', 'export const t = process.env.T;\n');
    r.commit('remove');
    const res = run(r.dir);
    expect(res.rc).toBe(1);
    expect(res.out).toMatch(/REFUSED \[secrets\] src\/e\.ts \(as of commit [0-9a-f]{12}\):1/);
  });

  it('refuses a fork path, and with --fork a fork file copied under a new name', () => {
    const fork = repo();
    fork.put('private/notes.md', 'Our own plan, nothing that looks secret.\n');
    fork.commit('ours');
    const r = repo();
    r.put('private/x.ts', 'export {};\n');
    r.put('docs/notes.md', readFileSync(join(fork.dir, 'private', 'notes.md'), 'utf8'));
    r.commit('copied');
    const res = run(r.dir, '--fork', fork.dir);
    expect(res.rc).toBe(1);
    expect(res.out).toContain('REFUSED [private-path] private/x.ts: a path that only a private fork may hold');
    expect(res.out).toContain('REFUSED [private-path] docs/notes.md: the same bytes as a file of the private fork');
  });

  it('refuses a session line, a personal address and an address other than the configured one', () => {
    const r = repo();
    r.put('docs/f.md', 'ok\n');
    r.commit(`docs: f\n\n${'Claude'}-Session: https://example.com/s`, { GIT_AUTHOR_EMAIL: 'real@' + 'mail.com' });
    const res = run(r.dir, '--email', '1+someone@users.noreply.github.com');
    expect(res.rc).toBe(1);
    expect(res.out).toMatch(/REFUSED \[message\] commit [0-9a-f]{12}: the message carries a session line/);
    expect(res.out).toMatch(/REFUSED \[identity\] commit [0-9a-f]{12}: the author address is not the configured public address/);
    expect(res.out).toMatch(/REFUSED \[identity\] commit [0-9a-f]{12}: the author address is a personal address/);
  });

  it('a clone that requires the word list refuses to check without it; the hook runs this checker on the pushed refs', () => {
    const r = repo();
    r.git('config', 'dragsilk.publish.requireWords', 'true');
    const res = run(r.dir);
    expect(res.rc).toBe(2);
    expect(res.out).toContain('requires the private word list');
    expect(hookText('/n/node', "/a b/it's.ts")).toContain(`exec '/n/node' '/a b/it'\\''s.ts' --pre-push "$1"`);
  });

  it('a list in the environment adds to the installed list, it does not replace it', () => {
    const r = repo();
    const installed = join(base, `installed-${n}.txt`);
    const other = join(base, `other-${n}.txt`);
    writeFileSync(installed, 'zorblax\n');
    writeFileSync(other, 'quilmeth\n');
    r.git('config', 'dragsilk.publish.words', installed);
    r.put('docs/g.md', 'Made for Zorblax.\n');
    r.commit('one word of the installed list');
    const res = spawnSync('node', [CHECK, '--repo', r.dir], { encoding: 'utf8', env: { PATH: ENV.PATH, HOME: base, DRAGSILK_PRIVATE_WORDS: other } });
    expect(res.status).toBe(1);
    expect(res.stdout).toMatch(/REFUSED \[words\] docs\/g\.md:1: private word list, entry 1/);
  });

  it('keeps the fork paths and the always-refused folders', () => {
    expect(FORK_PATHS).toContain('private/');
    expect(isForkPath('private/a.ts')).toBe(true);
    expect(isForkPath('renamed.json')).toBe(true);
    expect(isForkPath('src/migrate/x.ts')).toBe(true);
    expect(isForkPath('data/x.json')).toBe(true);
    expect(isForkPath('src/graph/x.ts')).toBe(false);
    expect(isForkPath('docs/private-notes.md')).toBe(false);
  });
});

describe('publish-check as a pre-push hook: what counts as pushed', () => {
  const hook = (dir: string, line: string): { rc: number | null; out: string } => {
    const r = spawnSync('node', [CHECK, '--repo', dir, '--pre-push', 'origin'], { encoding: 'utf8', input: `${line}\n`, env: { PATH: ENV.PATH, HOME: base } });
    return { rc: r.status, out: r.stdout + r.stderr };
  };
  const HOST = { GIT_COMMITTER_NAME: 'Host', GIT_COMMITTER_EMAIL: ['merge', 'host.example.dev'].join('@') }; // a committer the check refuses (composed: the scan would flag the address written whole)

  it('a commit the remote already has on another branch is not checked again; the same commit not yet on the remote is refused', () => {
    const r = repo();
    const bare = join(base, `bare${n++}.git`);
    execFileSync('git', ['init', '-q', '--bare', bare], { env: ENV });
    r.git('remote', 'add', 'origin', bare);
    r.git('push', '-q', 'origin', 'main');
    r.git('switch', '-q', '-c', 'feat');
    r.put('a.txt', 'a\n');
    r.commit('feat: a');
    r.git('push', '-q', 'origin', 'feat');
    const remoteFeat = r.git('rev-parse', 'HEAD');
    // the host merges something into main with its own committer
    r.git('switch', '-q', 'main');
    r.put('b.txt', 'b\n');
    r.commit('merged on the host', HOST);
    const hostCommit = r.git('rev-parse', 'HEAD');
    r.git('switch', '-q', 'feat');
    r.git('merge', '-q', '--no-edit', 'main');
    const tip = r.git('rev-parse', 'HEAD');
    const line = `refs/heads/feat ${tip} refs/heads/feat ${remoteFeat}`;

    const before = hook(r.dir, line); // main is not on the remote yet: this push would publish the host's commit
    expect(before.rc, before.out).toBe(1);
    expect(before.out).toContain(`commit ${hostCommit.slice(0, 12)}`);

    r.git('push', '-q', 'origin', 'main'); // now the remote has it
    r.git('fetch', '-q', 'origin');
    const after = hook(r.dir, line);
    expect(after.rc, after.out).toBe(0);
    expect(after.out).toContain('clean');
  });
});
