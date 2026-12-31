// The git layer (src/git): every call goes through one module, every input is checked, every output is hostile.
// Built on scratch repositories made by the test; the real Acme App repository is never read.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { changedFiles, commitType, firstParentMerges, listTips, listWorktrees, newCommits, parseLog, readCommits, readTrailers, structureStart } from '../src/git/commits.ts';
import { gitEnv, syncGitEnv } from '../src/git/env.ts';
import { BUG_ID, BUG_NONE, WORK_SLUG, idKind } from '../src/git/patterns.ts';
import { contractOf } from '../src/profile/contract.ts';
import { profileFor } from './commit-kit.ts';
import { GitError, GitRepo, gitArgv, runGit } from '../src/git/run.ts';
import { clean, pathProblem, refProblem } from '../src/git/safe.ts';
import { cleanup, tmp } from './helpers.ts';
import { msg, scratchRepo } from './git-fixture.ts';

afterAll(() => cleanup());

const repoOf = (s: { dir: string }): GitRepo => new GitRepo('scratch', s.dir);

describe('how git is run', () => {
  it('builds argv with the fixed options, -C first, and --no-ext-diff --no-textconv after a diffing verb', () => {
    const a = gitArgv('/r', ['log', '-z', '--format=%H']);
    expect(a.slice(0, 2)).toEqual(['-C', '/r']);
    expect(a).toContain('core.fsmonitor=false');
    expect(a).toContain('core.hooksPath=/dev/null');
    expect(a).toContain('diff.external=');
    expect(a).toContain('--no-pager');
    expect(a.slice(a.indexOf('log'), a.indexOf('log') + 3)).toEqual(['log', '--no-ext-diff', '--no-textconv']);
    expect(gitArgv('/r', ['rev-parse', 'HEAD'])).not.toContain('--no-ext-diff');
    expect(gitArgv('/r', ['diff-tree', '-r', 'x'])).toContain('--no-textconv');
  });

  it('replace objects are off in every call; literal pathspecs only when a call asks (docs/bugs/*.md relies on the glob)', () => {
    expect(gitArgv('/r', ['log'])).toContain('--no-replace-objects');
    expect(gitArgv('/r', ['cat-file', '--batch'])).toContain('--no-replace-objects');
    expect(gitArgv('/r', ['log'])).not.toContain('--literal-pathspecs');
    expect(gitArgv('/r', ['ls-tree', 'x'], true)).toContain('--literal-pathspecs');
    expect(syncGitEnv({})['GIT_NO_REPLACE_OBJECTS']).toBe('1');
    expect(syncGitEnv({ GIT_NO_LAZY_FETCH: '0' })['GIT_NO_LAZY_FETCH']).toBe('1'); // a partial clone never fetches a missing object on a read (F3)
  });

  it('a refs/replace ref changes nothing that is read; a literal pathspec call matches a file named like a glob only as itself; treeEntry says mode and type', async () => {
    const s = scratchRepo();
    s.commit('chore: files', { 'docs/a.md': 'AAA\n', 'docs/b.md': 'BBB\n', 'docs/*.md': 'STAR\n' });
    const sha = s.head();
    const repo = repoOf(s);
    s.git('replace', s.git('rev-parse', 'HEAD:docs/a.md'), s.git('rev-parse', 'HEAD:docs/b.md'));
    expect(s.git('cat-file', 'blob', 'HEAD:docs/a.md')).toBe('BBB'); // plain git now reads the replacement
    expect((await repo.catBlobs([{ sha, path: 'docs/a.md' }])).get(`${sha}:docs/a.md`)).toBe('AAA\n'); // the wrapper does not
    const glob = (await repo.run(['ls-files', '-z', '--', 'docs/*.md'])).split('\0').filter(Boolean).sort();
    expect(glob).toEqual(['docs/*.md', 'docs/a.md', 'docs/b.md']); // the default: git globs
    const lit = (await runGit(s.dir, ['ls-files', '-z', '--', 'docs/*.md'], { literalPathspecs: true })).stdout.split('\0').filter(Boolean);
    expect(lit).toEqual(['docs/*.md']);
    expect(await repo.treeEntry(sha, 'docs/*.md')).toMatchObject({ mode: '100644', type: 'blob', name: 'docs/*.md' });
    expect(await repo.treeEntry(sha, 'docs')).toMatchObject({ type: 'tree' });
    expect(await repo.treeEntry(sha, 'docs/[ab].md')).toBeNull();
    expect(await repo.treeEntry(sha, 'docs/none.md')).toBeNull();
    await expect(repo.treeEntry(sha, '../x')).rejects.toBeInstanceOf(GitError);
    await expect(repo.treeEntry('HEAD', 'docs/a.md')).rejects.toBeInstanceOf(GitError);
  });

  it('--literal-pathspecs changes the answer: git matches a magic pathspec only without it, and treeEntry says no either way (the name check)', async () => {
    const s = scratchRepo();
    s.commit('chore: files', { 'docs/ok/ab.md': 'AB\n', 'docs/ok/a?.md': 'Q\n' });
    const sha = s.head();
    // plain git: `:(top)` is a magic pathspec (`ls-tree` does not glob `?` or `[ab]`: only this magic is live)
    const magic = (await runGit(s.dir, ['ls-tree', '-z', '--name-only', sha, '--', ':(top)docs/ok/ab.md'])).stdout.split('\0').filter(Boolean);
    expect(magic).toEqual(['docs/ok/ab.md']);
    // the same call with the flag: the text is only itself, and no file is named like it
    const lit = (await runGit(s.dir, ['ls-tree', '-z', '--name-only', sha, '--', ':(top)docs/ok/ab.md'], { literalPathspecs: true })).stdout.split('\0').filter(Boolean);
    expect(lit).toEqual([]);
    // a file that IS named like the magic is found by the flag, and only by its whole name
    s.commit('chore: a file named like magic', { ':(top)x.md': 'M\n' });
    const sha2 = s.head();
    expect((await runGit(s.dir, ['ls-tree', '-z', '--name-only', sha2, '--', ':(top)x.md'])).stdout.split('\0').filter(Boolean)).toEqual([]); // git reads it as magic and finds no x.md at the top
    expect((await runGit(s.dir, ['ls-tree', '-z', '--name-only', sha2, '--', ':(top)x.md'], { literalPathspecs: true })).stdout.split('\0').filter(Boolean)).toEqual([':(top)x.md']);
    // treeEntries asks with the flag: a glob name finds only the file of that exact name
    const repo = repoOf(s);
    expect([...(await repo.treeEntries(sha, ['docs/ok/a?.md', 'docs/ok/ab.md'])).keys()].sort()).toEqual(['docs/ok/a?.md', 'docs/ok/ab.md']);
    expect(await repo.treeEntry(sha, 'docs/ok/a[b].md')).toBeNull();
    expect(await repo.treeEntry(sha, ':(top)docs/ok/ab.md')).toBeNull(); // the magic is a name here, and no file has it
    expect((await repo.treeEntries(sha, ['docs/ok', 'docs/ok/ab.md'])).get('docs/ok')?.type).toBe('tree'); // a folder asked next to its own file
  });

  it('readBlobsByOid reads what the id says: a wrong size, a short id or a tree id gives nothing, and a replace ref changes nothing', async () => {
    const s = scratchRepo();
    s.commit('chore: files', { 'docs/a.md': 'AAA\n', 'docs/b.md': 'BBB\n' });
    const repo = repoOf(s);
    const a = s.git('rev-parse', 'HEAD:docs/a.md');
    const b = s.git('rev-parse', 'HEAD:docs/b.md');
    const tree = s.git('rev-parse', 'HEAD:docs');
    expect((await repo.readBlobsByOid([{ oid: a, size: 4 }, { oid: b, size: 4 }], 100)).get(a)).toBe('AAA\n');
    const bad = await repo.readBlobsByOid([{ oid: a, size: 5 }, { oid: a.slice(0, 12), size: 4 }, { oid: tree, size: 4 }, { oid: b, size: 4 }], 100);
    expect(bad.get(a)).toBeNull(); // the size the tree entry gave is not the size git answered
    expect(bad.get(a.slice(0, 12))).toBeNull();
    expect(bad.get(tree)).toBeNull();
    expect(bad.get(b)).toBe('BBB\n');
    expect((await repo.readBlobsByOid([{ oid: a, size: 4 }], 3)).get(a)).toBeNull(); // over the cap: not read
    s.git('replace', a, b);
    expect((await repo.readBlobsByOid([{ oid: a, size: 4 }], 100)).get(a)).toBe('AAA\n');
  });

  it('a grafts file does not change the history walk (GIT_GRAFT_FILE is /dev/null), a shallow repository only shortens it', async () => {
    const s = scratchRepo();
    const c1 = s.commit('chore: one', { 'a.txt': '1\n' });
    const c2 = s.commit('chore: two', { 'a.txt': '2\n' });
    const c3 = s.commit('chore: three', { 'a.txt': '3\n' });
    const walk = async (): Promise<string[]> => (await runGit(s.dir, ['rev-list', c3])).stdout.split('\n').filter(Boolean);
    const before = await walk();
    expect(before).toEqual([c3, c2, c1, ...before.slice(3)]);
    expect(before.length).toBe(4); // root, one, two, three
    // plain git, with --no-replace-objects and the replace environment, still follows a graft (verified: the hole this closes)
    writeFileSync(join(s.dir, '.git', 'info', 'grafts'), `${c3} ${c1}\n`);
    const plain = execFileSync('git', ['-C', s.dir, '--no-replace-objects', 'rev-list', c3], { encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '', GIT_NO_REPLACE_OBJECTS: '1', GIT_CONFIG_GLOBAL: '/dev/null' } }).split('\n').filter(Boolean);
    expect(plain).toEqual([c3, c1, before[3]]); // c2 is skipped
    expect(syncGitEnv({})['GIT_GRAFT_FILE']).toBe('/dev/null');
    // the wrapper's walk is unchanged by the graft: every verb that walks (rev-list, log, merge-base)
    expect(await walk()).toEqual(before);
    expect((await runGit(s.dir, ['log', '--format=%H', c3])).stdout.split('\n').filter(Boolean)).toEqual(before);
    expect(await repoOf(s).isAncestor(c2, c3)).toBe(true);
    // a shallow repository: its own history is cut (the walk is shorter, an ancestor is "no"), a tree at a full commit id reads as ever
    const clone = tmp('tracker-shallow-');
    execFileSync('git', ['clone', '-q', '--depth', '1', '--no-local', `file://${s.dir}`, clone], { env: { PATH: process.env['PATH'] ?? '', GIT_CONFIG_GLOBAL: '/dev/null' } });
    expect(existsSync(join(clone, '.git', 'shallow'))).toBe(true);
    const shallow = new GitRepo('shallow', clone);
    expect((await runGit(clone, ['rev-list', c3])).stdout.split('\n').filter(Boolean)).toEqual([c3]);
    await expect(shallow.isAncestor(c1, c3)).rejects.toBeInstanceOf(GitError); // the cut hides a real ancestor: git does not know the commit
    expect((await shallow.treeEntry(c3, 'a.txt'))?.type).toBe('blob'); // reading a file at a full commit id is not affected
    expect((await shallow.readBlobsByOid([{ oid: (await shallow.treeEntry(c3, 'a.txt'))!.oid, size: 2 }], 100)).size).toBe(1);
  });

  it('runs with a clean environment: no GIT_* of the server steers it, no global config, no prompt, no lock', () => {
    const e = syncGitEnv({ PATH: '/bin', HOME: '/h', GIT_DIR: '/elsewhere', GIT_WORK_TREE: '/x', GIT_INDEX_FILE: '/i', GIT_EXTERNAL_DIFF: '/bad' });
    expect(e['GIT_DIR']).toBeUndefined();
    expect(e['GIT_WORK_TREE']).toBeUndefined();
    expect(e['GIT_EXTERNAL_DIFF']).toBeUndefined();
    expect(e).toMatchObject({ GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_GLOBAL: '/dev/null', PATH: '/bin' });
    expect(Object.keys(gitEnv({ GIT_DIR: 'x', A: 'b' }))).toEqual(['A']);
  });

  it('a hook, an external diff driver and a pager configured IN the repository are not run', async () => {
    const s = scratchRepo();
    const flag = join(tmp(), 'ran');
    s.write('a.txt', 'one\n');
    s.commit('chore: a\n\nWork: w-one');
    s.write('a.txt', 'two\n');
    const sha = s.commit('chore: b\n\nWork: w-one');
    // only now is the repository made hostile (the test's own git calls above must not trip it)
    writeFileSync(join(s.dir, '.git/hooks/post-checkout'), `#!/bin/sh\ntouch ${flag}\n`, { mode: 0o755 });
    writeFileSync(join(s.dir, '.git/hooks/reference-transaction'), `#!/bin/sh\ntouch ${flag}\n`, { mode: 0o755 });
    s.git('config', 'diff.external', `touch ${flag}; false`);
    s.git('config', 'core.fsmonitor', `touch ${flag}; false`);
    s.git('config', 'core.pager', `touch ${flag}; cat`);
    s.git('config', 'diff.tx.textconv', `touch ${flag}; cat`);
    s.write('.gitattributes', '*.txt diff=tx\n');
    const files = await changedFiles(repoOf(s), sha, 100);
    expect(files.files).toEqual([{ status: 'M', path: 'a.txt' }]);
    await repoOf(s).run(['diff', '-p', `${sha}~1`, sha]);
    await repoOf(s).run(['log', '-p', '-1']);
    expect(existsSync(flag)).toBe(false);
    // and the hostile configuration really would have run (`git status` made without our options runs the configured fsmonitor command)
    try {
      execFileSync('git', ['-C', s.dir, 'status', '--porcelain'], { env: { PATH: process.env['PATH'] ?? '', GIT_CONFIG_GLOBAL: '/dev/null' }, stdio: 'ignore' });
    } catch {
      /* the configured fsmonitor command is not a real one: git may complain, after it ran */
    }
    expect(existsSync(flag)).toBe(true);
  });

  it('refuses a relative repository path and an argument with a NUL, before running anything', async () => {
    await expect(runGit('relative/path', ['status'])).rejects.toMatchObject({ kind: 'refused' });
    await expect(runGit('/tmp', ['status', 'a\0b'])).rejects.toMatchObject({ kind: 'refused' });
  });

  it('ten seconds and 64 MB are limits, not wishes: a call that runs too long and one that prints too much fail with their own words', async () => {
    const s = scratchRepo();
    // an alias that sleeps stands for any call that takes too long
    await expect(runGit(s.dir, ['-c', 'alias.slow=!sleep 3', 'slow'], { timeoutMs: 300 })).rejects.toMatchObject({ kind: 'timeout' });
    s.write('big.txt', 'x'.repeat(5000));
    s.commit('chore: big\n\nWork: w-one');
    await expect(runGit(s.dir, ['log', '-p'], { maxBytes: 100 })).rejects.toMatchObject({ kind: 'too-large' });
  });

  it('git exits non-zero: a GitError with git\'s words (control characters out), and tryRun answers null', async () => {
    const s = scratchRepo();
    const r = repoOf(s);
    await expect(r.run(['cat-file', '-p', 'deadbeef'.repeat(5)])).rejects.toBeInstanceOf(GitError);
    expect(await r.tryRun(['cat-file', '-p', 'deadbeef'.repeat(5)])).toBeNull();
  });
});

describe('inputs: shas, refs and paths are checked before git sees them', () => {
  const HOSTILE = ['-rf', '--output=/tmp/x', '--upload-pack=touch x', '-h', '$(touch x)', '`touch x`', 'a\nb', 'a\0b', 'a..b', 'a@{1}', '/etc/passwd', 'a b', 'x;y', 'a\\b', '', 'x'.repeat(300), 'HEAD^{tree}:secret', 'a.lock', 'a/', '.'];

  it('refs: every hostile name is refused without running git; the usual names pass', async () => {
    const s = scratchRepo();
    const r = repoOf(s);
    const marker = join(s.dir, 'x');
    for (const h of HOSTILE) {
      expect(refProblem(h), JSON.stringify(h)).not.toBeNull();
      await expect(r.resolveRef(h), JSON.stringify(h)).rejects.toMatchObject({ kind: 'refused' });
    }
    expect(existsSync(marker)).toBe(false);
    for (const ok of ['main', 'feat/x-1', 'integrate/0.8.0', 'v0.8.0', 'release/1.0', 'user@work']) expect(refProblem(ok), ok).toBeNull();
    expect(await r.resolveRef('main')).toBe(s.head());
    expect(await r.resolveRef('no-such-branch')).toBeNull();
  });

  it('a branch or tag that STARTS with a dash cannot be created by git, and a name that starts like one is refused here anyway', async () => {
    const s = scratchRepo();
    expect(() => s.git('branch', '--', '-evil')).toThrow();
    expect(() => s.git('tag', '--', '-evil')).toThrow();
    expect(refProblem('-evil')).toMatch(/dash/);
  });

  it('shas: 7 to 40 lower case hex, then resolved by git; anything else is refused; an unknown one is null', async () => {
    const s = scratchRepo();
    const r = repoOf(s);
    const head = s.head();
    expect(await r.verifyCommit(head)).toBe(head);
    expect(await r.verifyCommit(head.slice(0, 8))).toBe(head);
    expect(await r.verifyCommit('abcdef1234')).toBeNull();
    for (const bad of ['', 'abc', 'ABCDEF12', 'HEAD', head.toUpperCase(), `${head}0`, '-abcdef1', '$(x)', 'abcdef1\n', 'abcdef1\0']) {
      await expect(r.verifyCommit(bad), JSON.stringify(bad)).rejects.toMatchObject({ kind: 'refused' });
    }
  });

  it('a sha that is a blob or a tree is not a commit', async () => {
    const s = scratchRepo();
    const tree = s.git('rev-parse', 'HEAD^{tree}');
    expect(await repoOf(s).verifyCommit(tree)).toBeNull();
  });

  it('paths follow the file-key rules', () => {
    const bad = ['', '/abs', '../x', 'a/../b', 'a/./b', 'a//b', 'a\\b', 'a\0b', 'a\nb', 'a\tb', '.git/config', 'x/.git/hooks', 'x/.GIT/y', 'C:/x', 'a/', 'x'.repeat(1025)];
    for (const p of bad) expect(pathProblem(p), JSON.stringify(p)).not.toBeNull();
    for (const p of ['a', 'src/app/x.ts', 'docs/bugs/BUG-20261201-a.md', '.github/workflows/ci.yml', 'a b.txt', 'dollar$(x).ts', '-rf.txt', 'ü.ts']) expect(pathProblem(p), p).toBeNull();
    expect(pathProblem('src/app/', true)).toBeNull();
    expect(pathProblem('src/app', true)).toMatch(/must end with/);
    expect(pathProblem('/', true)).not.toBeNull();
  });

  it('hasFileAt refuses a hostile path and a short sha, and answers by git otherwise', async () => {
    const s = scratchRepo({ 'src/a.ts': 'a\n' });
    const r = repoOf(s);
    expect(await r.hasFileAt(s.head(), 'src/a.ts')).toBe(true);
    expect(await r.hasFileAt(s.head(), 'src/b.ts')).toBe(false);
    await expect(r.hasFileAt(s.head(), '../x')).rejects.toMatchObject({ kind: 'refused' });
    await expect(r.hasFileAt('abc1234', 'src/a.ts')).rejects.toMatchObject({ kind: 'refused' });
  });

  it('display text: control characters and direction overrides out, one line, cut with an ellipsis', () => {
    expect(clean('a\nb\r\nc\u0000d\u001b[31me\u202ef', 100)).toBe('a b cd[31mef');
    expect(clean('x'.repeat(300), 200)).toHaveLength(200);
    expect(clean('x'.repeat(300), 200).endsWith('\u2026')).toBe(true);
    expect(clean(undefined, 10)).toBe('');
  });
});

describe('trailers and subjects (contract P12: keys are case-sensitive, the patterns are Acme App\'s)', () => {
  it('the patterns are the checker\'s, verbatim', () => {
    expect(WORK_SLUG.source).toBe('^[a-z0-9][a-z0-9-]{0,99}$'); // the checker's, after the contract update of 26 Dec
    expect(BUG_ID.source).toBe('^BUG-\\d{8}-[a-z0-9]+(?:-[a-z0-9]+)*$');
    expect(BUG_NONE.source).toBe('^none \\((.*)\\)$');
    expect(idKind('slice-one')).toBe('work');
    expect(idKind('BUG-20261201-a-b')).toBe('bug');
    expect(idKind('BUG-20261201-A')).toBeNull();
  });

  it('reads Work and Bug; anything else that looks like them is malformed, other trailers are left alone', () => {
    const t = readTrailers(['Work: slice-one', 'Bug: BUG-20261201-a-b', 'Bug: BUG-20261202-c', 'Claude-Session: https://x', 'Signed-off-by: A <a@b>']);
    expect(t).toEqual({ work: ['slice-one'], bug: ['BUG-20261201-a-b', 'BUG-20261202-c'], bugNone: [], malformed: [] });
    expect(readTrailers(['Bug: none (docs only)']).bugNone).toEqual(['docs only']);
    const strict = contractOf({ profiles: [profileFor('acme-app', '/w/acme-app', { issue_id_pattern: '^BUG-\\d{8}-[a-z0-9]+(?:-[a-z0-9]+)*$' })] }, 'acme-app'); // a strict profile names the strict id form
    const bad = readTrailers(['work: x', 'WORK: x', 'bug: BUG-20261201-a', 'Work: Not A Slug', 'Work: UPPER', 'Bug: BUG-1-x', 'Bug: none', 'Work: a', 'Work: b'], strict);
    expect(bad.work).toEqual(['a', 'b']);
    expect(bad.bug).toEqual([]);
    expect(bad.malformed).toHaveLength(8);
    expect(bad.malformed.join('|')).toMatch(/more than one Work/);
  });

  it('subject types: the contract list, with a scope, a bang, Revert and Reapply; nothing else', () => {
    for (const t of ['feat', 'fix', 'test', 'docs', 'chore', 'refactor', 'perf', 'build', 'ci', 'revert']) expect(commitType(`${t}: a thing`)).toBe(t);
    expect(commitType('feat(editor): a thing')).toBe('feat');
    expect(commitType('fix(a b)!: break it')).toBe('fix');
    expect(commitType('Revert "feat: a thing"')).toBe('revert');
    expect(commitType('Reapply "feat: a thing"')).toBe('revert');
    for (const bad of ['feature: x', 'feat:x', 'Feat: x', 'feat(: x', 'update the thing', '', 'feat(a(b)): x', 'fixup! feat: x']) expect(commitType(bad), bad).toBeNull();
  });
});

describe('hostile history: strings from git are data', () => {
  it('a scratch history of hostile subjects, trailers, file names and tags is read exactly, no command runs, nothing is trusted', async () => {
    const s = scratchRepo();
    const r = repoOf(s);
    const flag = join(s.dir, 'FLAG');
    const base = s.head();
    const a = s.commit(msg('feat: $(touch FLAG) `touch FLAG` ; touch FLAG', 'Work: slice-one', 'Bug: none ($(touch FLAG))'), { '-rf.txt': '1\n', '$(touch FLAG).ts': '1\n', '--help.md': '1\n', 'a b.txt': '1\n' });
    const long = s.commit(`fix: ${'y'.repeat(5000)}\n\nWork: slice-one\nBug: BUG-20261201-a-b`, { 'long.txt': '1\n' });
    const lower = s.commit(msg('fix: lowercase keys', 'work: slice-one', 'bug: BUG-20261201-a-b', 'Work: has space'), { 'low.txt': '1\n' });
    // a file name with a newline, a backslash and a tab (git allows them)
    const odd = s.commit(msg('chore: odd names', 'Work: slice-one'), { 'new\nline.txt': '1\n', 'back\\slash.txt': '1\n', 'tab\tname.txt': '1\n', 'ok/dir/file.ts': '1\n' });
    // a commit object with a NUL in its message and an absurd author, made by hand
    const tree = s.git('rev-parse', 'HEAD^{tree}');
    const crafted = execFileSync('git', ['-C', s.dir, 'hash-object', '-t', 'commit', '-w', '--stdin', '--literally'], {
      input: `tree ${tree}\nparent ${odd}\nauthor A <a@b> 1700000000 +0000\ncommitter A <a@b> 1700000000 +0000\n\nchore: nul\0inside\n\nWork: nul-work\n`,
      encoding: 'utf8',
      env: { PATH: process.env['PATH'] ?? '', GIT_CONFIG_GLOBAL: '/dev/null' },
    }).trim();
    s.git('update-ref', 'refs/heads/crafted', crafted);
    s.git('tag', 'v0.0.1-rc;touch-FLAG', a);
    s.git('tag', 'dollar-$(x)', a);

    const { commits, skipped } = await newCommits(r, []);
    expect(skipped).toBe(0);
    const by = new Map(commits.map((c) => [c.sha, c]));
    expect(by.has(base)).toBe(true);
    expect(by.get(a)).toMatchObject({ subject: 'feat: $(touch FLAG) `touch FLAG` ; touch FLAG', parents: [base] });
    expect(readTrailers(by.get(a)!.trailers)).toMatchObject({ work: ['slice-one'], bugNone: ['$(touch FLAG)'] });
    expect(by.get(long)!.subject).toHaveLength(200);
    expect(by.get(long)!.subject.endsWith('\u2026')).toBe(true);
    const low = readTrailers(by.get(lower)!.trailers);
    expect(low.work).toEqual([]);
    expect(low.malformed).toHaveLength(3);
    // the NUL cut the message short at git's own boundary: the record is still one record
    expect(by.get(crafted)?.sha).toBe(crafted);

    const files = await changedFiles(r, a, 100);
    expect(files.files.map((f) => f.path).sort()).toEqual(['$(touch FLAG).ts', '--help.md', '-rf.txt', 'a b.txt'].sort());
    const oddFiles = await changedFiles(r, odd, 100);
    expect(oddFiles.files.map((f) => f.path)).toEqual(['ok/dir/file.ts']); // the three names with control characters or a backslash are refused, not stored
    expect(oddFiles).toMatchObject({ total: 4, refused: 3 });

    const { tips } = await listTips(r);
    expect(tips.map((t) => t.ref)).not.toContain('refs/tags/v0.0.1-rc;touch-FLAG'); // refused name: left out, counted
    expect(tips.map((t) => t.ref)).toEqual(expect.arrayContaining(['refs/heads/main', 'refs/heads/crafted']));
    expect(existsSync(flag)).toBe(false);
  });

  it('a file whose name starts with a dash or looks like an option is read by -z and never taken for an option', async () => {
    const s = scratchRepo();
    const sha = s.commit(msg('chore: dashes', 'Work: w'), { '--output=boom': 'x\n', '-n': 'x\n' });
    const f = await changedFiles(repoOf(s), sha, 100);
    expect(f.files.map((x) => x.path).sort()).toEqual(['--output=boom', '-n']);
    expect(existsSync(join(s.dir, 'boom'))).toBe(false);
  });

  it('renames come as R with the old name; bulk is cut at the cap but counted', async () => {
    const s = scratchRepo({ 'old/a.ts': 'a\n'.repeat(20) });
    const sha = s.commit(msg('refactor: move', 'Work: w'), { 'old/a.ts': null, 'new/a.ts': 'a\n'.repeat(20) });
    expect((await changedFiles(repoOf(s), sha, 100)).files).toEqual([{ status: 'R', path: 'new/a.ts', from: 'old/a.ts' }]);
    const files = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`bulk/f${i}.txt`, `${i}\n`]));
    const big = s.commit(msg('chore: bulk', 'Work: w'), files);
    const r = await changedFiles(repoOf(s), big, 10);
    expect(r.files).toHaveLength(10);
    expect(r.total).toBe(30);
  });

  it('a merge has no files of its own', async () => {
    const s = scratchRepo();
    s.git('checkout', '-q', '-b', 'side');
    s.commit(msg('feat: side', 'Work: w'), { 'side.txt': '1\n' });
    s.git('checkout', '-q', 'main');
    s.commit(msg('feat: main', 'Work: w'), { 'main.txt': '1\n' });
    const m = s.merge('side', 'Merge branch side');
    expect((await changedFiles(repoOf(s), m, 100)).files).toEqual([]);
  });
});

describe('reading history', () => {
  it('newCommits with old tips reads only what is new; a tip that git no longer has is dropped by the caller (existing())', async () => {
    const s = scratchRepo();
    const r = repoOf(s);
    const first = s.commit(msg('feat: one', 'Work: w'), { 'a.txt': '1\n' });
    expect((await newCommits(r, [])).commits.map((c) => c.sha)).toContain(first);
    const second = s.commit(msg('feat: two', 'Work: w'), { 'b.txt': '1\n' });
    const fresh = await newCommits(r, [first]);
    expect(fresh.commits.map((c) => c.sha)).toEqual([second]);
    const gone = 'a'.repeat(40);
    expect([...(await r.existing([first, gone, 'not a sha']))]).toEqual([first]);
  });

  it('readCommits answers for the named commits only, in one call; unknown ones are left out', async () => {
    const s = scratchRepo();
    const a = s.commit(msg('feat: one', 'Work: w', 'Bug: BUG-20261201-a'), { 'a.txt': '1\n' });
    s.commit(msg('feat: two', 'Work: w'), { 'b.txt': '1\n' });
    const got = await readCommits(repoOf(s), [a, 'b'.repeat(40)]);
    expect(got.map((c) => c.sha)).toEqual([a]);
    expect(readTrailers(got[0]!.trailers).bug).toEqual(['BUG-20261201-a']);
  });

  it('parseLog skips a record that does not look right and says so, never guesses', () => {
    const sha = 'a'.repeat(40);
    const p = parseLog([sha, '', '1700000000', 'subject', '', 'not-a-sha', '', 'x', 'bad', ''].join('\0') + '\0');
    expect(p.commits.map((c) => c.sha)).toEqual([sha]);
    expect(p.skipped).toBe(1);
  });

  it('first-parent merges of a branch, the structure start commit, worktrees and tags', async () => {
    const s = scratchRepo();
    const r = repoOf(s);
    expect(await structureStart(r, 'main', { marker_file: 'scripts/commit-structure/start.json' })).toBeNull();
    s.git('checkout', '-q', '-b', 'feat/x');
    s.commit(msg('feat: x', 'Work: w'), { 'x.txt': '1\n' });
    s.git('checkout', '-q', 'main');
    const start = s.commit(msg('chore: rule starts', 'Work: w'), { 'scripts/commit-structure/start.json': '{}\n' });
    const m = s.merge('feat/x', 'Merge feat/x');
    expect(await structureStart(r, 'main', { marker_file: 'scripts/commit-structure/start.json' })).toBe(start);
    expect(await structureStart(r, '--output=x', { marker_file: 'scripts/commit-structure/start.json' })).toBeNull();
    expect(await firstParentMerges(r, 'main', [])).toEqual([m]);
    expect(await firstParentMerges(r, 'main', [m])).toEqual([]);
    await expect(firstParentMerges(r, '--all', [])).rejects.toMatchObject({ kind: 'refused' });
    expect(await r.isAncestor(start, m)).toBe(true);
    expect(await r.isAncestor(m, start)).toBe(false);
    s.git('worktree', 'add', '-q', join(tmp(), 'wt'), '-b', 'wt-branch');
    const wts = await listWorktrees(r);
    expect(wts).toHaveLength(2);
    expect(wts.map((w) => w.branch)).toEqual(expect.arrayContaining(['refs/heads/main', 'refs/heads/wt-branch']));
    s.git('tag', '-a', 'v0.8.0', '-m', 'release', m);
    const { tips } = await listTips(r);
    expect(tips.find((t) => t.ref === 'refs/tags/v0.8.0')).toMatchObject({ sha: m, kind: 'tag' }); // an annotated tag is followed to its commit
  });

  it('reading a file written to the scratch repo changes nothing in it (no index refresh, no lock)', async () => {
    const s = scratchRepo();
    const before = readFileSync(join(s.dir, '.git/index'));
    await newCommits(repoOf(s), []);
    await listTips(repoOf(s));
    expect(readFileSync(join(s.dir, '.git/index')).equals(before)).toBe(true);
  });
});
