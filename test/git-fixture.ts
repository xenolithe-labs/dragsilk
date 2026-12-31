// Scratch git repositories for the tests of the git layer and the code sync. A test never reads the real Acme App
// repository: it builds its own in a temporary folder, with fixed dates so that a run is the same every time.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmp } from './helpers.ts';

const BASE_ENV = {
  PATH: process.env['PATH'] ?? '',
  HOME: process.env['HOME'] ?? '',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Test Author',
  GIT_AUTHOR_EMAIL: 'author@example.com',
  GIT_COMMITTER_NAME: 'Test Author',
  GIT_COMMITTER_EMAIL: 'author@example.com',
};

export class Scratch {
  readonly dir: string;
  private tick = 0;
  constructor(dir: string) {
    this.dir = dir;
  }

  /** Run git in the repository; the output without the last newline. */
  git(...args: string[]): string {
    return this.gitEnv({}, ...args);
  }

  gitEnv(env: Record<string, string>, ...args: string[]): string {
    const date = `2026-12-${String(1 + Math.floor(this.tick / 20)).padStart(2, '0')}T10:${String(this.tick % 60).padStart(2, '0')}:00+00:00`;
    return execFileSync('git', ['-C', this.dir, '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], {
      env: { ...BASE_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date, ...env },
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    }).replace(/\n$/, '');
  }

  write(path: string, text: string): void {
    const f = join(this.dir, path);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, text);
  }

  remove(path: string): void {
    rmSync(join(this.dir, path), { force: true });
  }

  /** Write files (path -> text, null = delete) and commit them with `message`; the full sha. */
  commit(message: string, files: Record<string, string | null> = {}, o: { allowEmpty?: boolean } = {}): string {
    for (const [p, t] of Object.entries(files)) {
      if (t === null) this.remove(p);
      else this.write(p, t);
    }
    this.git('add', '-A');
    this.tick++;
    this.git('commit', '--no-verify', ...(o.allowEmpty === false ? [] : ['--allow-empty']), '-m', message);
    return this.git('rev-parse', 'HEAD');
  }

  head(): string {
    return this.git('rev-parse', 'HEAD');
  }

  tipOf(ref: string): string {
    return this.git('rev-parse', '--verify', `${ref}^{commit}`);
  }

  /** Make a merge commit on the current branch (no fast-forward). */
  merge(branch: string, message: string): string {
    this.tick++;
    this.git('merge', '--no-ff', '--no-verify', '-m', message, branch);
    return this.head();
  }
}

/** A new repository on branch `main` with one root commit. */
export function scratchRepo(rootFiles: Record<string, string> = { 'README.md': 'scratch\n' }, rootMessage = 'chore: root\n\nWork: scratch-root'): Scratch {
  const dir = tmp('tracker-git-');
  const s = new Scratch(dir);
  s.git('init', '-q', '-b', 'main');
  s.commit(rootMessage, rootFiles);
  return s;
}

/** The commit message of the contract: `type(scope): summary`, a blank line, and the trailers. */
export const msg = (subject: string, ...trailers: string[]): string => `${subject}\n\n${trailers.join('\n')}`;

/** A commit whose committer date is far outside the range of a JavaScript Date (git stores and prints it). */
export function farCommit(s: Scratch, parent: string, message: string): string {
  const tree = s.git('rev-parse', `${parent}^{tree}`);
  const raw = `tree ${tree}\nparent ${parent}\nauthor A <a@example.com> 1700000000 +0000\ncommitter A <a@example.com> 9000000000000 +0000\n\n${message}\n`;
  const sha = execFileSync('git', ['-C', s.dir, 'hash-object', '-t', 'commit', '--literally', '-w', '--stdin'], { input: raw, encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '', GIT_CONFIG_GLOBAL: '/dev/null' } }).trim();
  s.git('update-ref', 'refs/heads/far', sha);
  return sha;
}

