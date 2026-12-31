// The commit message rule of this repository (item I-132, feature 4): `type(scope): summary` and `Work: <slug>` in the LAST paragraph.
// The parser is pure (src/git/commit-message.ts); the hook is run for real in a scratch repository that has its own copy of the checker.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkCommitMessage, cleanMessage, refusalText } from '../src/git/commit-message.ts';
import { installCommitMsgHook } from '../scripts/hooks-install.ts';
import { ROOT, cleanup } from './helpers.ts';

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
  cleanup();
});

const codes = (m: string): string[] => checkCommitMessage(m).problems.map((p) => p.code);
const GOOD = 'feat(doctor): stale work is listed\n\nWork: work-in-flight-mechanical\nClaude-Session: https://claude.ai/code/session_x\n';

describe('the subject', () => {
  it('type(scope): summary and type: summary are accepted', () => {
    expect(checkCommitMessage(GOOD).ok).toBe(true);
    expect(checkCommitMessage('fix: a thing\n\nWork: a-slice').ok).toBe(true);
    expect(checkCommitMessage('feat(web)!: a breaking thing\n\nWork: a-slice').ok).toBe(true);
    expect(checkCommitMessage('merge: go-live 3\n\nWork: research-read-gate\nClaude-Session: u').ok).toBe(true);
  });
  it('anything else is refused, and git\'s own merge line too', () => {
    expect(codes('update the doctor\n\nWork: a-slice')).toEqual(['subject']);
    expect(codes('Feat: x\n\nWork: a-slice')).toEqual(['subject']);
    expect(codes('feat(): x\n\nWork: a-slice')).toEqual(['subject']);
    expect(codes('feat:x\n\nWork: a-slice')).toEqual(['subject']);
    expect(codes("Merge branch 'x' into main\n\nWork: a-slice")).toEqual(['subject']);
  });
});

describe('review fixes: trailers as git reads them, and the subjects git writes itself', () => {
  it('M1: prose lines above Work: in the same paragraph are refused (git reads no trailer there), with the plain explanation', () => {
    const r = checkCommitMessage('feat: y\n\nthis line is prose\nso is this one\nand this\nWork: a-slice\n');
    expect(r.problems.map((p) => p.code)).toEqual(['work-not-trailer']);
    expect(r.problems[0]!.why).toMatch(/not a trailer block.*prose/s);
    expect(checkCommitMessage('feat: y\n\nWork: a-slice\nClaude-Session: u\nCo-authored-by: A <a@b.c>').ok).toBe(true);
    expect(checkCommitMessage('feat: y\n\nWork: a-slice\nBug: none (a long reason\n  that continues)').ok).toBe(true);
  });
  it('fixup!, squash! and amend! subjects need nothing (they are folded away); Revert "..." needs Work:', () => {
    expect(checkCommitMessage('fixup! feat(x): a thing').ok).toBe(true);
    expect(checkCommitMessage('squash! feat(x): a thing').ok).toBe(true);
    expect(checkCommitMessage('Revert "feat(x): a thing"\n\nThis reverts commit abc.\n\nWork: a-slice').ok).toBe(true);
    expect(codes('Revert "feat(x): a thing"\n\nThis reverts commit abc.')).toEqual(['work-missing']);
  });
  it('a comma scope is accepted', () => {
    expect(checkCommitMessage('fix(info,env): x\n\nWork: a-slice').ok).toBe(true);
  });
  it('the default Merge line stays refused, and the refusal says what to write', () => {
    const r = checkCommitMessage("Merge branch 'x' into main\n\nWork: a-slice");
    expect(r.problems[0]!.why).toMatch(/git's own "Merge/);
    expect(r.problems[0]!.why).toMatch(/git merge -m/);
  });
});

describe('Work: in the last paragraph', () => {
  it('missing altogether', () => {
    expect(codes('feat: x\n\nsome words\n')).toEqual(['work-missing']);
    expect(codes('feat: x')).toEqual(['work-missing']);
  });
  it('in the last paragraph with other trailers right after it: fine', () => {
    expect(checkCommitMessage('feat: x\n\nbody words\n\nWork: a-slice\nClaude-Session: u\nBug: none (why)').ok).toBe(true);
  });
  it('a blank line between Work: and a following trailer line makes Work: not last: refused, and the words say so', () => {
    const r = checkCommitMessage('feat: x\n\nWork: a-slice\n\nClaude-Session: https://claude.ai/code/session_x\n');
    expect(r.ok).toBe(false);
    expect(r.problems.map((p) => p.code)).toEqual(['work-not-last']);
    expect(r.problems[0]!.why).toMatch(/blank line between "Work:" and a trailer line/);
    expect(refusalText(r)).toMatch(/not in the last paragraph/);
  });
  it('Work: in an earlier paragraph followed by a prose paragraph is not last either', () => {
    expect(codes('feat: x\n\nWork: a-slice\n\nMore words after it.')).toEqual(['work-not-last']);
  });
  it('Work: in the same paragraph as the subject line is not a trailer', () => {
    expect(codes('feat: x\nWork: a-slice')).toEqual(['work-missing']);
  });
  it('a bad slug, a lower case key and two Work lines', () => {
    expect(codes('feat: x\n\nWork: Not A Slug')).toEqual(['work-malformed']);
    expect(codes('feat: x\n\nwork: a-slice')).toEqual(['work-missing']);
    expect(codes('feat: x\n\nWork: a-slice\nWork: b-slice')).toEqual(['work-twice']);
  });
  it('both problems are reported together', () => {
    expect(codes('did stuff\n\nno trailer')).toEqual(['subject', 'work-missing']);
  });
});

describe('what git leaves out, and the exempt commits', () => {
  it('comment lines and everything after a scissors line are not part of the message', () => {
    const raw = 'feat: x\n\nWork: a-slice\n# Please enter the commit message\n# ------------------------ >8 ------------------------\nWork: b-slice\n\nmore\n';
    expect(cleanMessage(raw)).toBe('feat: x\n\nWork: a-slice');
    expect(checkCommitMessage(raw).ok).toBe(true);
  });
  it('an empty message is refused', () => {
    expect(codes('# only a comment\n')).toEqual(['empty']);
  });
  it('the tracker\'s own exports ("records:") need no Work: line', () => {
    const r = checkCommitMessage('records: graph export 2026-12-30T02:51:34Z (7963 nodes, 19826 edges)');
    expect(r).toMatchObject({ ok: true, exempt: true });
    expect(checkCommitMessage('records-x: nope').ok).toBe(false);
  });
});

describe('the refusal', () => {
  it('is plain and shows the right form', () => {
    const t = refusalText(checkCommitMessage('oops'));
    expect(t).toMatch(/^commit refused/);
    expect(t).toMatch(/feat\(scope\): what the commit does/);
    expect(t).toMatch(/Work: <work-slug>\n/);
    expect(t).toMatch(/LAST paragraph/);
  });
});

describe('the hook, in a scratch repository', () => {
  const tools = dirname(process.execPath);
  const env = { PATH: `${tools}:${process.env['PATH'] ?? ''}`, HOME: process.env['HOME'] ?? '', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
  const dir = mkdtempSync(join(tmpdir(), 'dragsilk-hook-'));
  made.push(dir);
  const hooks = join(dir, 'hooks');
  const repo = join(dir, 'repo');
  const git = (...a: string[]) => spawnSync('git', ['-C', repo, '-c', `core.hooksPath=${hooks}`, '-c', 'commit.gpgsign=false', ...a], { env, encoding: 'utf8' });
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main'], { env });
  installCommitMsgHook(hooks);
  // the repository being committed in has its own checker that only writes a marker: the hook must never run it
  const marker = join(dir, 'stranger-ran');
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  writeFileSync(join(repo, 'scripts', 'commit-msg-check.ts'), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\n`);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  git('add', 'a.txt');

  it('refuses a message with Work: not last, prints the form, and makes no commit', () => {
    const r = git('commit', '-q', '-m', 'feat(x): a thing\n\nWork: a-slice\n\nClaude-Session: u');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/commit refused/);
    expect(r.stderr).toMatch(/not in the last paragraph/);
    expect(git('rev-list', '--all', '--count').stdout.trim()).toBe('0');
  });
  it('accepts the right form', () => {
    const r = git('commit', '-q', '-m', 'feat(x): a thing\n\nWork: a-slice\nClaude-Session: u');
    expect(r.status).toBe(0);
    expect(git('log', '-1', '--format=%(trailers:key=Work,valueonly)').stdout.trim()).toBe('a-slice');
  });
  it('refuses a merge commit with no Work: line and accepts one with it', () => {
    git('checkout', '-q', '-b', 'side');
    writeFileSync(join(repo, 'b.txt'), '2\n');
    git('add', 'b.txt');
    expect(git('commit', '-q', '-m', 'feat(x): side\n\nWork: a-slice').status).toBe(0);
    git('checkout', '-q', 'main');
    writeFileSync(join(repo, 'c.txt'), '3\n');
    git('add', 'c.txt');
    expect(git('commit', '-q', '-m', 'feat(x): main\n\nWork: a-slice').status).toBe(0);
    const bad = git('merge', '--no-ff', '-m', 'merge: side', 'side');
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toMatch(/commit refused/);
    git('merge', '--abort');
    expect(git('merge', '--no-ff', '-m', 'merge: side\n\nWork: a-slice', 'side').status).toBe(0);
  });
  it('lets a records: commit through', () => {
    writeFileSync(join(repo, 'd.txt'), '4\n');
    git('add', 'd.txt');
    expect(git('commit', '-q', '-m', 'records: graph export 2026-12-30T00:00:00Z (1 nodes, 1 edges)').status).toBe(0);
  });
  it('M2: a node too old to run the checker lets the commit through with a one-line note, never a stack trace', () => {
    const bin = join(dir, 'oldnode');
    mkdirSync(bin);
    // a node that cannot strip types: it answers the version probe (-e) with failure and anything else with a crash
    writeFileSync(join(bin, 'node'), '#!/bin/sh\ncase "$1" in -e) exit 1;; esac\necho "ERR_UNKNOWN_FILE_EXTENSION" >&2\nexit 99\n', { mode: 0o755 });
    writeFileSync(join(repo, 'old.txt'), '5\n');
    git('add', 'old.txt');
    const r = spawnSync('git', ['-C', repo, '-c', `core.hooksPath=${hooks}`, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'feat(x): old node\n\nWork: a-slice'], { env: { ...env, PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/commit-msg: node is too old to run the checker.*not checked/);
    expect(r.stderr).not.toMatch(/ERR_UNKNOWN_FILE_EXTENSION/);
  });
  it('S9: the checker of the repository being committed in is never run (it is a stranger\'s code)', () => {
    expect(existsSync(marker)).toBe(false);
    expect(readFileSync(join(hooks, 'commit-msg'), 'utf8')).toContain(`checker='${join(ROOT, 'scripts', 'commit-msg-check.ts')}'`);
  });
  it('S9: an install path with a quote and a dollar sign is written as one literal word', () => {
    const odd = join(dir, "it's $(touch pwned)", 'commit-msg-check.ts');
    const d2 = join(dir, 'h2');
    installCommitMsgHook(d2, false, undefined, odd);
    const r = spawnSync('sh', [join(d2, 'commit-msg'), 'x'], { env, encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain(`the checker ${odd} is not there`);
    expect(existsSync(join(dir, 'pwned'))).toBe(false);
  });
  it('an install whose checker is gone lets the commit through with a note', () => {
    const bare = join(dir, 'old');
    mkdirSync(bare);
    execFileSync('git', ['-C', bare, 'init', '-q', '-b', 'main'], { env });
    writeFileSync(join(bare, 'a'), '1');
    const gone = join(dir, 'gone-hooks');
    installCommitMsgHook(gone, false, undefined, join(dir, 'no-such-install', 'commit-msg-check.ts'));
    const run = (...a: string[]) => spawnSync('git', ['-C', bare, '-c', `core.hooksPath=${gone}`, ...a], { env, encoding: 'utf8' });
    run('add', 'a');
    const r = run('commit', '-q', '-m', 'whatever');
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/commit-msg: the checker .* is not there/);
  });
});

const OLD_HOOK = `#!/bin/sh
# Dragsilk's commit-msg hook (installed by \`pnpm hooks:install\`). It runs the checker of the checkout you are committing in, so every
# worktree uses its own copy of the rule. A checkout without the checker (an older branch) is let through with a note.
root=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
checker="$root/scripts/commit-msg-check.ts"
if [ ! -f "$checker" ]; then
  echo "commit-msg: no scripts/commit-msg-check.ts in this checkout; the message was not checked" >&2
  exit 0
fi
command -v node >/dev/null 2>&1 || { echo "commit-msg: node is not on the PATH; the message was not checked" >&2; exit 0; }
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>=24||(a===23&&b>=6)||(a===22&&b>=18)?0:1)' >/dev/null 2>&1 || { echo "commit-msg: node is too old to run the checker (it needs 22.18 or newer); the message was not checked" >&2; exit 0; }
exec node "$checker" "$1"
`;

describe('hooks:install', () => {
  it('installs into a folder, is a no-op the second time, and refuses to replace a hook that is not ours without --force', () => {
    const root = mkdtempSync(join(tmpdir(), 'dragsilk-hooks-'));
    made.push(root);
    const d = join(root, 'h');
    expect(installCommitMsgHook(d).status).toBe('installed');
    expect(installCommitMsgHook(d).status).toBe('unchanged');
    expect(readFileSync(join(d, 'commit-msg'), 'utf8')).toMatch(/commit-msg-check/);
    writeFileSync(join(d, 'commit-msg'), '#!/bin/sh\nexit 0\n');
    expect(() => installCommitMsgHook(d)).toThrow(/--force/);
    expect(installCommitMsgHook(d, true).status).toBe('installed');
  });
  it('replaces the OLD hook (the one that ran the repository\'s own checker) without --force, and says so', () => {
    const root = mkdtempSync(join(tmpdir(), 'dragsilk-hooks-'));
    made.push(root);
    const d = join(root, 'h');
    mkdirSync(d, { recursive: true });
    // the text of commit c2540fc, scripts/git-hooks/commit-msg
    writeFileSync(join(d, 'commit-msg'), OLD_HOOK);
    const r = installCommitMsgHook(d);
    expect(r.status).toBe('replaced-old');
    expect(readFileSync(join(d, 'commit-msg'), 'utf8')).not.toContain('$root/scripts/commit-msg-check.ts');
    expect(readFileSync(join(d, 'commit-msg'), 'utf8')).toContain(`checker='${join(ROOT, 'scripts', 'commit-msg-check.ts')}'`);
    const cli = spawnSync('node', [join(ROOT, 'scripts', 'hooks-install.ts'), '--dir', join(root, 'h2')], { encoding: 'utf8' });
    expect(cli.stdout).toMatch(/hook installed/);
    mkdirSync(join(root, 'h3'));
    writeFileSync(join(root, 'h3', 'commit-msg'), OLD_HOOK);
    const cli2 = spawnSync('node', [join(ROOT, 'scripts', 'hooks-install.ts'), '--dir', join(root, 'h3')], { encoding: 'utf8' });
    expect(cli2.status).toBe(0);
    expect(cli2.stdout).toContain("replaced the old hook that ran the repository's own checker");
    // a hook that is not ours, old or new, is still not replaced without --force
    writeFileSync(join(d, 'commit-msg'), '#!/bin/sh\nexit 0\n');
    expect(() => installCommitMsgHook(d)).toThrow(/--force/);
  });
  it('is a package script', () => {
    expect((JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts['hooks:install']).toBe('node scripts/hooks-install.ts');
  });
});
