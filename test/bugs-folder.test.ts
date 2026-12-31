// The bug folder is a setting (`sources.bugs.path`), and the worktrees are the ones git lists when no `worktrees_folder` is set.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { bugReadConfigOf, bugsFolderOf, bugsSkippedMessage, scanBugFiles } from '../src/lib/bugs.ts';
import { bugFileHistory } from '../src/sync/git-bugs.ts';
import { GitRepo } from '../src/git/run.ts';
import { cleanup, tmp } from './helpers.ts';
import { Scratch } from './git-fixture.ts';

afterAll(cleanup);

const MAIN = [{ name: 'main', path: '.', release: '' }];
const bug = (id: string): string => `---\nid: ${id}\ntitle: Title of ${id}\nstatus: open\nfound: 2026-12-30\n---\n\nText.\n`;

/** A repository with `<folder>/BUG-main-bug.md` committed and two worktrees (`wt-one`, `wt-two`), each with a bug of its own. */
function repoWithWorktrees(folder: string): { R: Scratch; wt: string } {
  const R = new Scratch(join(tmp('tracker-bugs-folder-'), 'repo'));
  mkdirSync(R.dir, { recursive: true });
  R.git('init', '-b', 'main');
  R.commit('chore: root', { [`${folder}/BUG-main-bug.md`]: bug('BUG-main-bug') });
  const wt = join(R.dir, '..', 'wts');
  mkdirSync(wt, { recursive: true });
  for (const n of ['wt-one', 'wt-two']) {
    R.git('worktree', 'add', '-b', `b-${n}`, join(wt, n));
    mkdirSync(join(wt, n, folder), { recursive: true });
    writeFileSync(join(wt, n, folder, `BUG-${n}.md`), bug(`BUG-${n}`));
  }
  return { R, wt };
}

describe('worktrees', () => {
  it('with no worktrees_folder the worktrees git lists are read, the reference checkouts first', async () => {
    const { R } = repoWithWorktrees('.dragsilk/bugs');
    const s = await scanBugFiles({ repo: R.dir, reference_checkouts: MAIN }, new Map());
    expect(s.bugs.map((b) => b.id)).toEqual(['BUG-main-bug', 'BUG-wt-one', 'BUG-wt-two']);
    expect(s.worktrees.map((w) => w.id)).toEqual(['main', 'wt-one', 'wt-two']);
    expect(s.worktrees.map((w) => w.reference)).toEqual([true, false, false]);
    expect(s.foldersFound).toBe(3);
  });

  it('a worktree git lists whose folder is gone is skipped and counted', async () => {
    const { R, wt } = repoWithWorktrees('.dragsilk/bugs');
    rmSync(join(wt, 'wt-two'), { recursive: true });
    const s = await scanBugFiles({ repo: R.dir, reference_checkouts: MAIN }, new Map());
    expect(s.bugs.map((b) => b.id)).toEqual(['BUG-main-bug', 'BUG-wt-one']);
    expect(s.problems).toEqual(['1 worktree listed by git is not a folder, not read']);
  });

  it('with worktrees_folder set, that folder is used and git is not asked', async () => {
    const { R } = repoWithWorktrees('.dragsilk/bugs');
    mkdirSync(join(R.dir, 'trees', 'only-here', '.dragsilk', 'bugs'), { recursive: true });
    writeFileSync(join(R.dir, 'trees', 'only-here', '.dragsilk', 'bugs', 'BUG-only-here.md'), bug('BUG-only-here'));
    const s = await scanBugFiles({ repo: R.dir, reference_checkouts: MAIN, worktrees_folder: 'trees' }, new Map());
    expect(s.bugs.map((b) => b.id)).toEqual(['BUG-main-bug', 'BUG-only-here']);
  });

  it('a folder that is not a git repository gives the reference checkouts only', async () => {
    const dir = join(tmp('tracker-bugs-plain-'), 'plain');
    mkdirSync(join(dir, '.dragsilk', 'bugs'), { recursive: true });
    writeFileSync(join(dir, '.dragsilk', 'bugs', 'BUG-plain.md'), bug('BUG-plain'));
    const s = await scanBugFiles({ repo: dir, reference_checkouts: MAIN }, new Map());
    expect(s.bugs.map((b) => b.id)).toEqual(['BUG-plain']);
  });
});

describe('the folder', () => {
  it('a custom path is read, and the default folder is not', async () => {
    const { R } = repoWithWorktrees('docs/issues');
    const s = await scanBugFiles({ repo: R.dir, reference_checkouts: MAIN, bugs_path: 'docs/issues' }, new Map());
    expect(s.bugs.map((b) => b.id)).toEqual(['BUG-main-bug', 'BUG-wt-one', 'BUG-wt-two']);
    expect((await scanBugFiles({ repo: R.dir, reference_checkouts: MAIN }, new Map())).foldersFound).toBe(0);
  });

  it('a path that is not a plain folder is refused once, with the folder named in the skipped message', async () => {
    for (const bad of ['../outside', '/etc', 'a/../b', '.git/x']) {
      const s = await scanBugFiles({ repo: tmp(), reference_checkouts: MAIN, bugs_path: bad }, new Map());
      expect(s.foldersFound).toBe(0);
      expect(s.problems).toHaveLength(1);
      expect(bugsSkippedMessage({ repo: '/r', bugs_path: bad })).toMatch(/^bug sync skipped: the bug folder /);
    }
    expect(bugsFolderOf({ bugs_path: 'x/y/' })).toEqual({ path: 'x/y', problem: null });
    expect(bugsSkippedMessage({ repo: '/r', bugs_path: 'x/y' })).toBe('bug sync skipped: no x/y folder was found under /r, so nothing was marked gone');
  });

  it('the history pass finds the commit that added a file under the custom path (and not a deeper one)', async () => {
    const R = new Scratch(join(tmp('tracker-bugs-hist-'), 'repo'));
    mkdirSync(R.dir, { recursive: true });
    R.git('init', '-b', 'main');
    const added = R.commit('chore: log the bug', { 'docs/issues/BUG-one.md': bug('BUG-one'), 'docs/issues/deeper/BUG-deep.md': bug('BUG-deep'), 'docs/bugs/BUG-elsewhere.md': bug('BUG-elsewhere') });
    const changed = R.commit('chore: change it', { 'docs/issues/BUG-one.md': `${bug('BUG-one')}more\n` });
    const h = await bugFileHistory(new GitRepo('t', R.dir), 'docs/issues', /^BUG-[A-Za-z0-9-]{1,200}$/);
    expect([...h.versions.keys()]).toEqual(['BUG-one']);
    expect(h.versions.get('BUG-one')).toEqual([
      { sha: added, status: 'A' },
      { sha: changed, status: 'M' },
    ]);
    // the project's pattern decides which file names are bugs
    const none = await bugFileHistory(new GitRepo('t', R.dir), 'docs/issues', /^BUG-\d{8}-.+$/);
    expect(none.versions.size).toBe(0);
  });
});

describe('the profile gives the reader its settings', () => {
  it('path, worktrees folder and id pattern come from the profile that owns sources.bugs', () => {
    const profile = {
      id: 'acme-app',
      profile: {
        repos: [{ name: 'acme-app', path: '/r', worktrees_folder: 'wts', commit: undefined }],
        commit: { work_trailer: 'Work', issue_trailer: 'Bug', work_slug_pattern: '^[a-z]+$', issue_id_pattern: '^BUG-\\d+$', rule_start: 'all' },
        sources: { bugs: { repo: 'acme-app', path: 'issues', areas_without_picture: [], require_pictures: false } },
      },
    };
    const app = { config: { repo: '/r', reference_checkouts: MAIN, repos: [{ name: 'acme-app', path: '/r', project: 'acme-app', worktrees_folder: 'wts' }], next_w: 1, port: 1 }, profiles: [profile] } as unknown as Parameters<typeof bugReadConfigOf>[0];
    const cfg = bugReadConfigOf(app);
    expect(cfg).toMatchObject({ repo: '/r', bugs_path: 'issues', worktrees_folder: 'wts' });
    expect(cfg.id_pattern?.source).toBe('^BUG-\\d+$');
  });
});

