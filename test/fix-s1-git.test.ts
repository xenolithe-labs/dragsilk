// Round 4 fix round S1: the git-only findings (H2, M1, L1, L2, L3, I1, I2, I3) on scratch repositories.
import { execFileSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';
import { ChangedSince } from '../src/git/changed-since.ts';
import { MAX_AT, newCommits, parseLog, readTrailers } from '../src/git/commits.ts';
import { GIT_CONCURRENCY, GitRepo, gitStats, runGit } from '../src/git/run.ts';
import { cleanup } from './helpers.ts';
import { farCommit, scratchRepo } from './git-fixture.ts';

afterAll(cleanup);

describe('H2: a commit date outside the Date range', () => {
  it('parseLog keeps the commit with no usable date instead of throwing later; a normal commit keeps its date', async () => {
    const s = scratchRepo();
    const ok = s.commit('feat: fine\n\nWork: w-one');
    const far = farCommit(s, ok, 'fix: far future\n\nBug: BUG-20260101-zzz');
    const { commits } = await newCommits(new GitRepo('x', s.dir), []);
    const f = commits.find((c) => c.sha === far);
    expect(f).toBeDefined();
    expect(f!.dateBad).toBe(true);
    expect(f!.at).toBeLessThanOrEqual(MAX_AT);
    expect(commits.find((c) => c.sha === ok)!.dateBad).toBe(false);
    expect(parseLog(`${'a'.repeat(40)}\0\0-5\0s\0\0`).commits[0]?.dateBad).toBe(true);
  });

  it('the changed-since check lists a far-dated commit as landed after, and does not throw', async () => {
    const s = scratchRepo({ 'src/f.ts': 'one\n' });
    const obs = s.head();
    s.write('src/f.ts', 'two\n');
    s.git('add', '-A');
    s.git('commit', '-q', '-m', 'chore: edit');
    const tip = s.head();
    // rewrite that commit's date: build the same tree as a far-dated commit
    const tree = s.git('rev-parse', `${tip}^{tree}`);
    const raw = `tree ${tree}\nparent ${obs}\nauthor A <a@example.com> 1700000000 +0000\ncommitter A <a@example.com> 9000000000000 +0000\n\nchore: far edit\n`;
    const far = execFileSync('git', ['-C', s.dir, 'hash-object', '-t', 'commit', '--literally', '-w', '--stdin'], { input: raw, encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '', GIT_CONFIG_GLOBAL: '/dev/null' } }).trim();
    const r = await new ChangedSince(new GitRepo('x', s.dir)).check({ path: 'src/f.ts', observedAt: obs }, { tip: far });
    expect(r.state).toBe('changed-elsewhere');
    expect(r.commits[0]).toMatchObject({ sha: far, row: 'landed-after' });
    expect(r.commits[0]!.at).toBeLessThanOrEqual(MAX_AT);
  });
});

describe('M1: a bound on git processes and on the check cache', () => {
  it('60 parallel git calls never run more than GIT_CONCURRENCY processes at once, and all of them answer', async () => {
    const s = scratchRepo();
    const before = gitStats().peak;
    const outs = await Promise.all(Array.from({ length: 60 }, () => runGit(s.dir, ['rev-parse', 'HEAD'])));
    expect(outs.every((o) => o.stdout.trim() === s.head())).toBe(true);
    expect(GIT_CONCURRENCY).toBeLessThanOrEqual(6);
    expect(gitStats().peak).toBeLessThanOrEqual(GIT_CONCURRENCY);
    expect(gitStats().peak).toBeGreaterThan(before - 1);
    expect(gitStats().running).toBe(0);
    expect(gitStats().queued).toBe(0);
  });

  it('a failing or timed out call gives its slot back', async () => {
    const s = scratchRepo();
    for (let i = 0; i < GIT_CONCURRENCY * 3; i++) await runGit(s.dir, ['rev-parse', '--verify', 'nope'], { okCodes: [128] });
    expect(gitStats().running).toBe(0);
    await runGit(s.dir, ['rev-parse', 'HEAD'], { timeoutMs: 1 }).catch(() => undefined);
    expect(gitStats().running).toBe(0);
    expect(await runGit(s.dir, ['rev-parse', 'HEAD'])).toMatchObject({ code: 0 });
  });

  it('the check cache keeps at most cacheMax entries (the oldest go first)', async () => {
    const s = scratchRepo({ 'src/f.ts': Array.from({ length: 40 }, (_, i) => `l${i}`).join('\n') + '\n' });
    const obs = s.head();
    const cs = new ChangedSince(new GitRepo('x', s.dir), { cacheMax: 5 });
    for (let i = 1; i <= 12; i++) await cs.check({ path: 'src/f.ts', lines: `${i}-${i + 1}`, observedAt: obs }, { tip: obs });
    expect(cs.cacheSize).toBeLessThanOrEqual(5);
    expect(cs.cacheSize).toBeGreaterThan(0);
  });
});

const LINES = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';

describe('L1: colour settings and unreadable diffs never read as current', () => {
  it('a repository with color.ui=always still gives lines-changed', async () => {
    const s = scratchRepo({ 'src/f.ts': LINES });
    const obs = s.head();
    s.git('config', 'color.ui', 'always');
    const tip = s.commit('chore: edit', { 'src/f.ts': LINES.replace('line 5\n', 'line five\n') });
    const r = await new ChangedSince(new GitRepo('x', s.dir)).check({ path: 'src/f.ts', lines: '3-8', observedAt: obs }, { tip });
    expect(r.state).toBe('lines-changed');
  });
  it('a diff the check cannot read (a binary file) is unchecked, not current', async () => {
    const s = scratchRepo({ 'img.bin': 'a\0b\n' });
    const obs = s.head();
    const tip = s.commit('chore: edit', { 'img.bin': 'a\0c\n' });
    const r = await new ChangedSince(new GitRepo('x', s.dir)).check({ path: 'img.bin', lines: '1-1', observedAt: obs }, { tip });
    expect(r.state).toBe('unchecked');
  });
  it('a mode-only change stays current', async () => {
    const s = scratchRepo({ 'run.sh': LINES });
    const obs = s.head();
    s.git('update-index', '--chmod=+x', 'run.sh');
    s.git('commit', '-q', '-m', 'chore: chmod');
    const r = await new ChangedSince(new GitRepo('x', s.dir)).check({ path: 'run.sh', lines: '1-5', observedAt: obs }, { tip: s.head() });
    expect(r.state).toBe('current');
  });
});

describe('L2: a file key is a literal name, not a pathspec', () => {
  it('a file named with a glob is not matched with its neighbours', async () => {
    const s = scratchRepo({ 'src/glob*.ts': LINES, 'src/globX.ts': LINES });
    const obs = s.head();
    const tip = s.commit('chore: edit the neighbour', { 'src/globX.ts': LINES + 'more\n' });
    const r = await new ChangedSince(new GitRepo('x', s.dir)).check({ path: 'src/glob*.ts', observedAt: obs }, { tip });
    expect(r.state).toBe('current');
  });
  it('a file named like pathspec magic cannot hide its own changes or exclude others', async () => {
    const s = scratchRepo({ ':(exclude)src': LINES, 'src/a.ts': LINES });
    const obs = s.head();
    const tip = s.commit('chore: edit', { ':(exclude)src': LINES + 'more\n' });
    const r = await new ChangedSince(new GitRepo('x', s.dir)).check({ path: ':(exclude)src', observedAt: obs }, { tip });
    expect(r.state).toBe('changed-elsewhere');
    expect(r.commits.map((c) => c.sha)).toEqual([tip]);
  });
});

describe('L3: a short commit id is one commit, never a ref of the same name', () => {
  it('a branch named like the first 8 hex digits of a commit does not redirect the id', async () => {
    const s = scratchRepo();
    const a = s.commit('feat: a\n\nWork: w-one');
    const b = s.commit('feat: b\n\nWork: w-one');
    s.git('branch', a.slice(0, 8), b);
    const repo = new GitRepo('x', s.dir);
    expect(s.git('rev-parse', a.slice(0, 8))).toBe(b); // git itself is fooled
    expect(await repo.verifyCommit(a.slice(0, 8))).toBe(a);
    expect(await repo.verifyCommit(a)).toBe(a);
    expect(await repo.verifyCommit('f'.repeat(12))).toBeNull();
  });
});

describe('I1: the "too large" message and a walk in batches', () => {
  it('names a small limit in bytes or KB, never "0 MB"', async () => {
    const s = scratchRepo();
    const e = await runGit(s.dir, ['log', '--format=%H'], { maxBytes: 10 }).catch((x: unknown) => x as Error);
    expect((e as Error).message).not.toMatch(/\b0 MB/);
    expect((e as Error).message).toMatch(/10 bytes/);
  });
  it('a first walk that is over the output limit is read in batches, all commits come back', async () => {
    const s = scratchRepo();
    const shas: string[] = [s.head()];
    for (let i = 0; i < 30; i++) shas.push(s.commit(`feat: n${i}\n\nWork: w-one`));
    const { commits } = await newCommits(new GitRepo('x', s.dir), [], { maxBytes: 1500, batch: 7 });
    expect(new Set(commits.map((c) => c.sha))).toEqual(new Set(shas));
  });
  it('a batch that is still too large is halved; one commit that alone is too large is skipped and counted, the rest is read', async () => {
    const s = scratchRepo();
    const shas: string[] = [s.head()];
    for (let i = 0; i < 9; i++) shas.push(s.commit(`feat: n${i}\n\nWork: w-one`));
    const big = s.commit(`feat: big\n\nWork: w-one\n\n${'x'.repeat(5000)}\nSigned-off-by: ${'y'.repeat(4000)}`);
    const { commits, skipped } = await newCommits(new GitRepo('x', s.dir), [], { maxBytes: 1000, batch: 100, batchMaxBytes: 1000 });
    expect(new Set(commits.map((c) => c.sha))).toEqual(new Set(shas));
    expect(commits.map((c) => c.sha)).not.toContain(big);
    expect(skipped).toBe(1);
  });
});

describe('I2: file names with a space', () => {
  it('existAt and the checks find a file whose name has a space', async () => {
    const s = scratchRepo({ 'src/we ird.ts': 'x\n', 'src/plain.ts': 'y\n' });
    const sha = s.head();
    const repo = new GitRepo('x', s.dir);
    const ok = await repo.existAt([{ sha, path: 'src/we ird.ts' }, { sha, path: 'src/missing one.ts' }, { sha, path: 'src/plain.ts' }]);
    expect([...ok].sort()).toEqual([`${sha}:src/plain.ts`, `${sha}:src/we ird.ts`]);
  });
});

describe('I3: trailers are capped at 50 per commit', () => {
  it('100000 Bug: lines store at most 50 ids', () => {
    const lines = Array.from({ length: 100_000 }, (_, i) => `Bug: BUG-20260101-w${String(i).padStart(6, 'a')}`);
    const t = readTrailers(lines);
    expect(t.bug.length).toBe(50);
    expect(readTrailers(Array.from({ length: 500 }, () => 'Bug: nonsense')).malformed.length).toBeLessThanOrEqual(50);
  });
});
