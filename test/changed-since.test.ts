// "Code changed since this was logged" on scratch git repositories (design note 2.2a R1 to R3 and R5, and section 10's
// "Changed since" cases). Pure git: no graph, no commit nodes. Every repository is made by the test in a temp folder.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ChangedSince, fixOnBranch, type LinkCheck } from '../src/git/changed-since.ts';
import { GitRepo } from '../src/git/run.ts';
import { cleanup, tmp } from './helpers.ts';
import { scratchRepo, type Scratch } from './git-fixture.ts';

afterAll(cleanup);

let R: Scratch;
let cs: ChangedSince;
let repo: GitRepo;

/** `n` numbered lines; `over` replaces lines by their 1-based number. */
const text = (over: Record<number, string> = {}, n = 160): string => Array.from({ length: n }, (_, i) => over[i + 1] ?? `line ${i + 1}`).join('\n') + '\n';
const F = 'src/f.ts';
const shas = (r: LinkCheck): string[] => r.commits.map((c) => c.sha);
const rows = (r: LinkCheck): Record<string, string> => Object.fromEntries(r.commits.map((c) => [c.sha, c.row]));

beforeEach(() => {
  R = scratchRepo({ [F]: text(), 'src/other.txt': '0\n' }, 'chore: root');
  repo = new GitRepo('scratch', R.dir);
  cs = new ChangedSince(repo);
});

/** `n` commits that touch only other paths, written with `git fast-import` (500 commits one by one would take half a minute). */
function otherCommits(n: number): void {
  const parent = R.head();
  const t0 = Date.UTC(2026, 11, 25) / 1000;
  let stream = '';
  for (let i = 0; i < n; i++) {
    const msg = `chore: other ${i}`;
    stream += `commit refs/heads/main\ncommitter T <t@example.com> ${t0 + i} +0000\ndata ${msg.length}\n${msg}\n${i === 0 ? `from ${parent}\n` : ''}M 100644 inline other/f${i}.txt\ndata 2\nx\n\n`;
  }
  execFileSync('git', ['-C', R.dir, 'fast-import', '--quiet'], { input: stream, env: { PATH: process.env['PATH'] ?? '', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  R.git('reset', '-q', '--hard', 'main');
}

describe('R1: staleness is per file, never by commit count', () => {
  it('500 commits that touch other paths leave the link current; one commit that touches the path marks it and lists exactly that commit', async () => {
    const obs = R.head();
    otherCommits(500);
    expect(Number(R.git('rev-list', '--count', `${obs}..main`))).toBe(500);
    const link = { path: F, observedAt: obs };
    const before = await cs.check(link, { tip: R.head() });
    expect(before).toMatchObject({ state: 'current', commits: [], prompt: false, nowAt: null });
    const edit = R.commit('fix: touch the file', { [F]: text({ 10: 'changed' }) });
    const after = await cs.check(link, { tip: R.head() });
    expect(after.state).toBe('changed-elsewhere'); // no line range on the link: the file changed (design 10.5)
    expect(after.prompt).toBe(true);
    expect(after.commits).toEqual([{ sha: edit, at: expect.any(Number), subject: 'fix: touch the file', row: 'landed-after' }]);
  }, 120_000);

  it('a rename alone is "moved" (no prompt); a rename and then an edit is found at the new path and lists the edit', async () => {
    const obs = R.commit('chore: a file to move', { 'src/old.ts': text({}, 40) });
    const link = { path: 'src/old.ts', observedAt: obs };
    const move = R.commit('refactor: move it', { 'src/old.ts': null, 'src/new.ts': text({}, 40) });
    const moved = await cs.check(link, { tip: move });
    expect(moved).toMatchObject({ state: 'moved', nowAt: 'src/new.ts', prompt: false });
    const edit = R.commit('fix: edit after the move', { 'src/new.ts': text({ 20: 'edited' }, 40) });
    const after = await cs.check(link, { tip: edit });
    expect(after).toMatchObject({ state: 'changed-elsewhere', nowAt: 'src/new.ts', prompt: true });
    expect(shas(after)).toContain(edit);
  });

  it('the observed commit is gone (pruned) or never was: "unchecked", nothing listed, no prompt', async () => {
    const r = await cs.check({ path: F, observedAt: 'f'.repeat(40) }, { tip: R.head() });
    expect(r).toMatchObject({ state: 'unchecked', commits: [], prompt: false });
  });

  it('"I re-checked this file": the comparison starts at that commit', async () => {
    const obs = R.head();
    const e1 = R.commit('fix: first edit', { [F]: text({ 10: 'one' }) });
    const link = { path: F, observedAt: obs, recheckedAt: e1 };
    expect(await cs.check(link, { tip: e1 })).toMatchObject({ state: 'current', commits: [] });
    const e2 = R.commit('fix: second edit', { [F]: text({ 10: 'one', 20: 'two' }) });
    const r = await cs.check(link, { tip: e2 });
    expect(shas(r)).toEqual([e2]);
    expect(shas(await cs.check({ path: F, observedAt: obs }, { tip: e2 }))).toEqual([e2, e1]); // without the re-check both are listed, newest first
  });
});

describe('R2: a line range, mapped by one two-point diff', () => {
  const RANGE = '120-140';
  const link = (obs: string) => ({ path: F, lines: RANGE, observedAt: obs });

  it('an edit inside 120-140 is "these lines changed" and lists that commit', async () => {
    const obs = R.head();
    const e = R.commit('fix: inside', { [F]: text({ 130: 'edited' }) });
    const r = await cs.check(link(obs), { tip: e });
    expect(r).toMatchObject({ state: 'lines-changed', lines: RANGE, mapped: RANGE, prompt: true });
    expect(shas(r)).toEqual([e]);
  });

  it('an edit at line 10 is "the file changed elsewhere" and the range commit list stays empty', async () => {
    const obs = R.head();
    const e = R.commit('fix: elsewhere', { [F]: text({ 10: 'edited' }) });
    const r = await cs.check(link(obs), { tip: e });
    expect(r).toMatchObject({ state: 'changed-elsewhere', mapped: RANGE, commits: [], prompt: true });
    expect(r.fileCommits.map((c) => c.sha)).toEqual([e]);
  });

  it('an insert above shifts the range (120-140 becomes 123-143) and a later edit inside the shifted range is still found, the insert is not listed', async () => {
    const obs = R.head();
    const base = text().split('\n');
    const inserted = [...base.slice(0, 4), 'new 1', 'new 2', 'new 3', ...base.slice(4)];
    const ins = R.commit('feat: three lines at the top', { [F]: inserted.join('\n') });
    const shifted = await cs.check(link(obs), { tip: ins });
    expect(shifted).toMatchObject({ state: 'changed-elsewhere', mapped: '123-143', commits: [] });
    const edited = inserted.map((l, i) => (i === 132 ? 'edited inside' : l)); // old line 130 is line 133 now
    const e = R.commit('fix: inside the shifted range', { [F]: edited.join('\n') });
    const r = await cs.check(link(obs), { tip: e });
    expect(r).toMatchObject({ state: 'lines-changed', mapped: '123-143' });
    expect(shas(r)).toEqual([e]);
  });

  it('a merge that brings a side-branch edit above the range: the range is still followed (120-140 is 121-141), the side commit is not listed; an edit inside on the side branch is', async () => {
    const obs = R.head();
    R.git('checkout', '-q', '-b', 'side');
    const base = text().split('\n');
    const sideAbove = R.commit('feat: one line at line 5', { [F]: [...base.slice(0, 4), 'inserted above', ...base.slice(4)].join('\n') });
    R.git('checkout', '-q', 'main');
    R.commit('chore: main moves on', { 'o.txt': '1\n' });
    const merged = R.merge('side', "Merge branch 'side'");
    const r = await cs.check(link(obs), { tip: merged });
    expect(r).toMatchObject({ state: 'changed-elsewhere', mapped: '121-141', commits: [] });
    expect(r.fileCommits.map((c) => c.sha)).toEqual([sideAbove]);

    R.git('checkout', '-q', '-b', 'side2', obs);
    const inside = R.commit('fix: inside on the side', { [F]: text({ 125: 'side edit' }) });
    R.git('checkout', '-q', 'main');
    const merged2 = R.merge('side2', "Merge branch 'side2'");
    const r2 = await cs.check(link(obs), { tip: merged2 });
    expect(r2.state).toBe('lines-changed');
    expect(shas(r2)).toContain(inside);
  });

  it('lines that were deleted are "these lines were removed"', async () => {
    const obs = R.head();
    const gone = text().split('\n').filter((_, i) => i < 112 || i > 150).join('\n');
    const e = R.commit('refactor: drop the block', { [F]: gone });
    const r = await cs.check(link(obs), { tip: e });
    expect(r).toMatchObject({ state: 'lines-removed', mapped: null, prompt: true });
    expect(shas(r)).toContain(e);
  });

  it('an edit that is later reverted is current: same content, whatever the history (with and without a range)', async () => {
    const obs = R.head();
    const e = R.commit('fix: edit inside', { [F]: text({ 130: 'edited' }) });
    R.git('revert', '--no-edit', e);
    expect(R.head()).not.toBe(obs);
    for (const l of [link(obs), { path: F, observedAt: obs }]) expect(await cs.check(l, { tip: R.head() })).toMatchObject({ state: 'current', commits: [], prompt: false });
  });

  it('a symbol is resolved to a line at the observed commit (git grep -w) and followed; an unknown symbol is checked at file level', async () => {
    const withFn = (extra: string[] = []): string => [...Array.from({ length: 19 }, (_, i) => `// filler ${i + 1}`), ...extra, 'function renderThing() {', '  return 1;', '}', ''].join('\n');
    const obs = R.commit('chore: a file with a function', { 'src/s.ts': withFn() });
    const sym = { path: 'src/s.ts', symbol: 'renderThing', observedAt: obs };
    const resolved = await cs.check(sym, { tip: obs });
    expect(resolved).toMatchObject({ state: 'current', symbolResolved: true });
    expect(resolved.lines).toMatch(/^20(-\d+)?$/);
    const above = R.commit('feat: two lines above', { 'src/s.ts': withFn(['// a', '// b']) });
    const shifted = await cs.check(sym, { tip: above });
    expect(shifted.state).toBe('changed-elsewhere');
    expect(shifted.mapped).toMatch(/^22(-\d+)?$/);
    const defLine = withFn(['// a', '// b']).replace('function renderThing() {', 'function renderThing(x: number) {');
    const edited = R.commit('fix: the signature', { 'src/s.ts': defLine });
    expect((await cs.check(sym, { tip: edited })).state).toBe('lines-changed');
    const unknown = await cs.check({ path: 'src/s.ts', symbol: 'noSuchFunction', observedAt: obs }, { tip: edited });
    expect(unknown).toMatchObject({ symbolResolved: false, lines: null, state: 'changed-elsewhere' });
  });
});

describe('section 10: the cases the review asked for', () => {
  it('rebase with a tagged pre-rebase copy: the rebased copy of the observed commit is not a change; the commits main made are', async () => {
    R.commit('chore: g', { 'src/g.ts': text({}, 40) });
    R.git('checkout', '-q', '-b', 'feat');
    const x = R.commit('feat: x', { [F]: text({ 10: 'x edit' }), 'src/g.ts': text({ 3: 'x edit' }, 40) });
    R.git('tag', 'pre-rebase', x);
    R.git('checkout', '-q', 'main');
    const m2 = R.commit('fix: main edits line 30', { [F]: text({ 30: 'main edit' }) });
    R.commit('chore: main edits another file', { 'src/other.txt': '1\n' });
    R.git('checkout', '-q', 'feat');
    R.git('rebase', 'main');
    R.git('checkout', '-q', 'main');
    R.git('merge', '--ff-only', 'feat');
    const tip = R.head();
    expect(tip).not.toBe(x);
    expect(() => R.git('merge-base', '--is-ancestor', x, tip)).toThrow(); // the observed commit is only the tag's now
    // a file only x touched: current
    expect(await cs.check({ path: 'src/g.ts', observedAt: x }, { tip })).toMatchObject({ state: 'current', commits: [] });
    // a file main also edited: exactly main's commit, not the rebased copy of x
    const file = await cs.check({ path: F, observedAt: x }, { tip });
    expect(file.state).toBe('changed-elsewhere');
    expect(shas(file)).toEqual([m2]);
    // a range x edited: main's edit at line 30 is elsewhere
    expect(await cs.check({ path: F, lines: '8-12', observedAt: x }, { tip })).toMatchObject({ state: 'changed-elsewhere', mapped: '8-12', commits: [] });
    // and an edit inside the range after the rebase is the only commit listed
    const m3 = R.commit('fix: inside the range', { [F]: text({ 10: 'x edit', 11: 'main edit 2', 30: 'main edit' }) });
    const inside = await cs.check({ path: F, lines: '8-12', observedAt: x }, { tip: m3 });
    expect(inside.state).toBe('lines-changed');
    expect(shas(inside)).toEqual([m3]);
  });

  it('squash merge: the squash commit is a copy of the observed work (current); only what lands after it is listed', async () => {
    R.git('checkout', '-q', '-b', 'one');
    const x = R.commit('feat: the only commit', { [F]: text({ 10: 'x edit' }) });
    R.git('checkout', '-q', 'main');
    R.commit('chore: main moves', { 'src/other.txt': '1\n' });
    R.git('merge', '--squash', 'one');
    const squash = R.commit('feat: squash of one');
    const link = { path: F, observedAt: x };
    expect(await cs.check(link, { tip: squash })).toMatchObject({ state: 'current', commits: [] });
    const later = R.commit('fix: later', { [F]: text({ 10: 'x edit', 50: 'later' }) });
    expect(shas(await cs.check(link, { tip: later }))).toEqual([later]);

    // two commits squashed into one: the content is the same, so it is current whatever the patches look like
    R.git('checkout', '-q', '-b', 'two', later);
    R.commit('feat: a', { [F]: text({ 10: 'x edit', 50: 'later', 60: 'a' }) });
    const x2 = R.commit('feat: b', { [F]: text({ 10: 'x edit', 50: 'later', 60: 'a', 61: 'b' }) });
    R.git('checkout', '-q', 'main');
    R.git('merge', '--squash', 'two');
    const squash2 = R.commit('feat: squash of two');
    expect(await cs.check({ path: F, observedAt: x2 }, { tip: squash2 })).toMatchObject({ state: 'current', commits: [] });
    const later2 = R.commit('fix: later again', { [F]: text({ 10: 'x edit', 50: 'later', 60: 'a', 61: 'b', 70: 'z' }) });
    expect(shas(await cs.check({ path: F, observedAt: x2 }, { tip: later2 }))).toContain(later2);
  });

  it('a file deleted since: "deleted in <commit>", no lines check', async () => {
    const obs = R.head();
    const gone = R.commit('refactor: remove the file', { [F]: null });
    const r = await cs.check({ path: F, lines: '120-140', observedAt: obs }, { tip: gone });
    expect(r).toMatchObject({ state: 'deleted', deletedIn: gone, mapped: null, nowAt: null, prompt: true });
  });

  it('the comparison branch reset to an older commit: the answer follows the tip, and the old tip is still answered the same', async () => {
    const obs = R.head();
    const link = { path: F, observedAt: obs };
    const e = R.commit('fix: edit', { [F]: text({ 10: 'e' }) });
    expect((await cs.check(link, { tip: (await repo.resolveRef('main'))! })).state).toBe('changed-elsewhere');
    R.git('reset', '-q', '--hard', obs);
    const reset = (await repo.resolveRef('main'))!;
    expect(reset).toBe(obs);
    expect(await cs.check(link, { tip: reset })).toMatchObject({ state: 'current', commits: [] });
    expect(shas(await cs.check(link, { tip: e }))).toEqual([e]); // the old tip, asked again with the same checker
  });

  it('rows are split by date: a commit already on the branch before the bug was logged is not "landed after"', async () => {
    const root = R.head();
    const before = R.commit('fix: main edits the file before the bug is seen', { [F]: text({ 10: 'before' }) });
    R.git('checkout', '-q', '-b', 'old-side', root);
    const x = R.commit('chore: the tree where the bug was seen (it lacks the edit above)', { 'x.txt': '1\n' });
    R.git('checkout', '-q', 'main');
    const after = R.commit('fix: main edits the file after', { [F]: text({ 10: 'before', 20: 'after' }) });
    const r = await cs.check({ path: F, observedAt: x }, { tip: after });
    expect(shas(r)).toEqual([after, before]);
    expect(rows(r)).toEqual({ [before]: 'already-on-branch', [after]: 'landed-after' });
  });

  it('a fixed bug: the fix commit is labelled "the fix" and nothing prompts; the same change on an open bug prompts', async () => {
    const obs = R.head();
    const fix = R.commit('fix: the thing', { [F]: text({ 10: 'fixed' }) });
    const link = { path: F, observedAt: obs };
    const fixed = await cs.check(link, { tip: fix, fixed: true, fixShas: [fix] });
    expect(fixed.prompt).toBe(false);
    expect(fixed.commits).toEqual([expect.objectContaining({ sha: fix, row: 'the-fix' })]);
    const open = await cs.check(link, { tip: fix });
    expect(open.prompt).toBe(true);
    expect(rows(open)).toEqual({ [fix]: 'landed-after' });
  });

  it('the cache of one checker is keyed by immutable values: two links, two tips, asked in any order, give the same answers', async () => {
    const obs = R.head();
    const e = R.commit('fix: edit', { [F]: text({ 10: 'e' }) });
    const a = { path: F, observedAt: obs };
    const first = [await cs.check(a, { tip: obs }), await cs.check(a, { tip: e })];
    const again = [await cs.check(a, { tip: e }), await cs.check(a, { tip: obs })];
    expect(again).toEqual([first[1], first[0]]);
    expect(first[0]!.state).toBe('current');
    expect(first[1]!.state).toBe('changed-elsewhere');
  });
});

describe('fix on the branch', () => {
  it('by ancestry when the fix commit is in the branch; by `git cherry` when the same patch is there under another id; not when it is nowhere', async () => {
    R.git('checkout', '-q', '-b', 'fix/merged');
    const merged = R.commit('fix: merged by a merge commit', { 'a.txt': '1\n' });
    R.git('checkout', '-q', 'main');
    R.merge('fix/merged', "Merge branch 'fix/merged'");
    expect(await fixOnBranch(repo, merged, R.head())).toMatchObject({ onBranch: true, via: 'ancestor', sha: merged });

    R.git('checkout', '-q', '-b', 'fix/copied', 'main');
    const copied = R.commit('fix: copied by cherry-pick', { 'b.txt': '2\n' });
    R.git('checkout', '-q', 'main');
    R.commit('chore: main moves, so the copy gets another parent and another id', { 'z.txt': '1\n' });
    R.git('cherry-pick', copied);
    expect(R.head()).not.toBe(copied);
    expect(await fixOnBranch(repo, copied, R.head())).toMatchObject({ onBranch: true, via: 'cherry' });

    R.git('checkout', '-q', '-b', 'fix/nowhere', 'main');
    const nowhere = R.commit('fix: not on main', { 'c.txt': '3\n' });
    R.git('checkout', '-q', 'main');
    expect(await fixOnBranch(repo, nowhere, R.head())).toEqual({ onBranch: false, via: null, sha: null });
  });
});

// I-097: the symbol of a code link is looked up with `git grep` in the file the link names. For a file the read gate never serves by name
// (the deny list of src/lib/read-gate.ts) that lookup would answer "is this word in the file, and on which line": it is not run.
describe('a code link to a file on the deny list: the symbol is not looked up', () => {
  it('a word that IS in docker/README.md or .env resolves to nothing: unchecked, no lines; an ordinary link still resolves', async () => {
    const obs = R.commit('chore: files with a word in them', {
      'docker/README.md': '# Dev database\n\nline two\nThe value is inventedword42 here\n',
      '.env': 'A=1\nNAME=inventedword42\n',
      'config/secrets/app.ts': 'export function inventedword42() {\n  return 1;\n}\n',
      'src/plain.ts': '// a\n// b\nfunction inventedword42() {\n  return 1;\n}\n',
    });
    for (const path of ['docker/README.md', '.env', 'config/secrets/app.ts']) {
      const r = await cs.check({ path, symbol: 'inventedword42', observedAt: obs }, { tip: obs });
      expect(r, path).toMatchObject({ state: 'unchecked', lines: null, mapped: null, symbolResolved: null, commits: [] });
      // the same answer for a word that is not there: no difference to tell them apart
      expect(await cs.check({ path, symbol: 'noSuchWordAtAll', observedAt: obs }, { tip: obs }), path).toEqual(r);
    }
    const ok = await cs.check({ path: 'src/plain.ts', symbol: 'inventedword42', observedAt: obs }, { tip: obs });
    expect(ok).toMatchObject({ state: 'current', symbolResolved: true });
    expect(ok.lines).toMatch(/^3(-\d+)?$/);
    // a link to a denied file WITHOUT a symbol is still checked at file level (no text of the file is read for it)
    const edited = R.commit('fix: the dev database notes', { 'docker/README.md': '# Dev database\n\nchanged\n' });
    expect((await cs.check({ path: 'docker/README.md', observedAt: obs }, { tip: edited })).state).toBe('changed-elsewhere');
  });
});

// M-1 of the third review (m1): `git grep` recurses, so a link to the PARENT FOLDER of a denied file answered the same question for it
// ("is this word in there, and on which line"). A symbol is looked up only in a regular file at the observed commit, and never through a
// folder, a link or a submodule: the answer is the same whether the word is there or not.
describe('a code link to a folder, a link or a submodule: the symbol is not looked up', () => {
  it('a word inside ops/docker/README.md, ops/secrets/db.txt or apps/web/.env is not confirmed by naming ops or apps; a file link still resolves', async () => {
    const obs = R.commit('chore: folders with denied files', {
      'ops/docker/README.md': '# Dev database\n\nline two\nThe value is Hunter22Zq here\n',
      'ops/secrets/db.txt': 'a\nb\nTopSecretWord9\n',
      'ops/notes.ts': 'export const fine = 1;\n',
      'apps/web/.env': 'A=1\nB=2\nC=3\nZk3x9Qm2rTb=1\n',
      'apps/web/app.ts': '// a\nfunction visibleword() {\n  return 1;\n}\n',
    });
    for (const [path, word] of [['ops', 'Hunter22Zq'], ['ops', 'TopSecretWord9'], ['apps', 'Zk3x9Qm2rTb'], ['ops/docker', 'Hunter22Zq'], ['apps/web', 'Zk3x9Qm2rTb'], ['ops/secrets', 'TopSecretWord9']] as const) {
      const hit = await cs.check({ path, symbol: word, observedAt: obs }, { tip: obs });
      expect(hit, `${path} ${word}`).toMatchObject({ state: 'unchecked', lines: null, mapped: null, symbolResolved: null, commits: [] });
      expect(await cs.check({ path, symbol: 'NoSuchWordAtAll', observedAt: obs }, { tip: obs }), `${path}: a word that is not there answers the same`).toEqual(hit);
    }
    // even a word that is in an ordinary file below the folder: a folder is not a file, no lookup
    expect(await cs.check({ path: 'apps', symbol: 'visibleword', observedAt: obs }, { tip: obs })).toMatchObject({ state: 'unchecked', symbolResolved: null, lines: null });
    expect(await cs.check({ path: 'apps/web/app.ts', symbol: 'visibleword', observedAt: obs }, { tip: obs })).toMatchObject({ state: 'current', symbolResolved: true });
    // a link to the folder without a symbol is checked at folder level, as before: no text is read for it
    const edited = R.commit('fix: the ops notes', { 'ops/notes.ts': 'export const fine = 2;\n' });
    expect((await cs.check({ path: 'ops', observedAt: obs }, { tip: edited })).state).toBe('changed-elsewhere');
  });

  it('a symlink and a submodule entry: the symbol is not looked up either', async () => {
    const obs = R.commit('chore: a file with a word', { 'src/word.ts': 'function linkedword() {}\n' });
    R.git('update-index', '--add', '--cacheinfo', `160000,${obs},vendor/sub`);
    execFileSync('ln', ['-s', 'word.ts', join(R.dir, 'src/link.ts')]);
    R.git('add', 'src/link.ts');
    R.git('commit', '--no-verify', '-m', 'chore: a link and a gitlink');
    const tip = R.head();
    for (const path of ['src/link.ts', 'vendor/sub']) {
      const r = await cs.check({ path, symbol: 'linkedword', observedAt: tip }, { tip });
      expect(r, path).toMatchObject({ state: 'unchecked', symbolResolved: null, lines: null });
    }
  });
});

describe('hostile values are refused before git runs', () => {
  it('paths, symbols, line ranges and commit ids that git could take for something else', async () => {
    const obs = R.head();
    const tip = R.head();
    const flag = join(tmp(), 'ran');
    const bad = (l: Record<string, unknown>) => expect(cs.check({ path: F, observedAt: obs, ...l } as never, { tip })).rejects.toMatchObject({ name: 'GitError', kind: 'refused' });
    for (const path of ['../../etc/passwd', '/etc/passwd', '--output=/tmp/x', '-p', 'a\\b', 'src/a.ts\0x', '.git/config', 'src/../x', 'a\nb', '']) await bad({ path });
    for (const symbol of [`$(touch ${flag})`, '-e', 'a b', 'x'.repeat(300), '`touch x`']) await bad({ symbol });
    for (const lines of ['1-2;x', '9-1', '0-5', 'a-b', '-1-5']) await bad({ lines });
    for (const observedAt of ['--all', '-1', 'HEAD', 'main', 'abc', `${obs}\nrm`]) await bad({ observedAt });
    await expect(cs.check({ path: F, observedAt: obs }, { tip: '--all' })).rejects.toMatchObject({ kind: 'refused' });
    expect(existsSync(flag)).toBe(false);
  });
});
