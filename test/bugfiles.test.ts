// Reading the bug files (src/lib/bugs.ts): the parser, the checkouts, the choice of the deciding copy, the limits and the
// cache. Read only. (The sync into the graph is tested in sync.test.ts.)
import { existsSync, mkdirSync, readdirSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { repoRoot } from '../src/env.ts';
import { WITHHELD_SENTENCE } from '../src/lib/read-gate.ts';
import { parseBugFile, scanBugFiles, type BugScan, type ScanCache } from '../src/lib/bugs.ts';
import { bugText, cleanup, putBug, tmp } from './helpers.ts';

afterAll(cleanup);

const IN_BOTH = 'BUG-20261201-in-both';
const ONLY_B = 'BUG-20261202-only-b';
const BRANCH_ONLY = 'BUG-20261203-branch-only';
const TWO_COPIES = 'BUG-20261205-two-branch-copies';
const BAD = 'BUG-20261204-malformed';

let repo = '';
let cfg: { repo: string; worktrees_folder: string; bugs_path: string; reference_checkouts: { name: string; path: string; release: string }[] };
let cache: ScanCache;
let scan: BugScan;

beforeAll(async () => {
  repo = join(tmp(), 'repo');
  putBug(repo, '.claude/worktrees/ref-a', IN_BOTH, bugText(IN_BOTH, { severity: 'major', status: 'open', title: 'From A' }));
  putBug(repo, '.claude/worktrees/ref-b', IN_BOTH, bugText(IN_BOTH, { severity: 'minor', status: 'fixed', extra: ' abc123', title: 'From B' }));
  putBug(repo, '.claude/worktrees/ref-b', ONLY_B, bugText(ONLY_B, { severity: 'unknown' }));
  putBug(repo, '.', 'BUG-20261206-main-only', bugText('BUG-20261206-main-only'));
  putBug(repo, '.claude/worktrees/feat-x', BRANCH_ONLY, bugText(BRANCH_ONLY, { severity: 'blocker' }));
  putBug(repo, '.claude/worktrees/feat-x', BAD, bugText(BAD, { severity: 'huge' }));
  putBug(repo, '.claude/worktrees/feat-y', BAD, bugText(BAD, { severity: 'huge' }));
  putBug(repo, '.claude/worktrees/feat-x', TWO_COPIES, bugText(TWO_COPIES, { title: 'older' }), 1_700_000_000);
  putBug(repo, '.claude/worktrees/feat-y', TWO_COPIES, bugText(TWO_COPIES, { title: 'newer' }), 1_800_000_000);
  // a file that is not a bug file is ignored
  writeFileSync(join(repo, '.claude/worktrees/feat-x/docs/bugs/README.md'), '# not a bug');
  cfg = {
    repo,
    worktrees_folder: '.claude/worktrees',
    bugs_path: 'docs/bugs',
    reference_checkouts: [
      { name: 'ref/a', path: '.claude/worktrees/ref-a', release: '1' },
      { name: 'ref/b', path: '.claude/worktrees/ref-b', release: '2' },
      { name: 'main', path: '.', release: '' },
    ],
  };
  cache = new Map();
  scan = await scanBugFiles(cfg, cache);
});

describe('parseBugFile', () => {
  it('accepts a good file and names every problem of a bad one', () => {
    expect(parseBugFile('BUG-20261201-a.md', bugText('BUG-20261201-a')).problems).toEqual([]);
    const p = parseBugFile('BUG-20261201-a.md', bugText('BUG-20261201-b', { severity: 'huge' }));
    expect(p.fields).toBeNull();
    expect(p.problems.join('|')).toMatch(/severity is not valid/);
    expect(p.problems.join('|')).toMatch(/is not the file name/);
    expect(parseBugFile('BUG-20261201-a.md', 'no block').problems[0]).toMatch(/no front-matter/);
    expect(parseBugFile('BUG-20261201-a.md', bugText('BUG-20261201-a', { extra: '\nfoo: bar' })).problems.join()).toMatch(/key "foo"/);
  });
});

describe('the files of a fixture tree', () => {
  const bug = (id: string) => scan.bugs.find((b) => b.id === id)!;

  it('gives one bug per id, sorted, and counts the files (a README is not one)', () => {
    expect(scan.bugs.map((b) => b.id)).toEqual([BRANCH_ONLY, IN_BOTH, 'BUG-20261206-main-only', ONLY_B, TWO_COPIES].sort());
    expect(scan.files).toBe(9);
    expect(scan.foldersFound).toBe(5);
    expect(scan.readErrors).toBe(0);
  });

  it('takes the fields from the first reference checkout that has the bug, and lists the reference checkouts that hold it', () => {
    const b = bug(IN_BOTH);
    expect(b).toMatchObject({ title: 'From A', severity: 'major', status: 'open' });
    expect(b.path).toContain('ref-a');
    expect(b.seenIn).toEqual([
      { worktree: 'ref-a', severity: 'major', status: 'open' },
      { worktree: 'ref-b', severity: 'minor', status: 'fixed' },
    ]);
    expect(bug(ONLY_B).seenIn).toEqual([{ worktree: 'ref-b', severity: 'unknown', status: 'open' }]);
    expect(bug('BUG-20261206-main-only').seenIn.map((s) => s.worktree)).toEqual(['main']);
    expect(bug(IN_BOTH).text).toContain('## What happens');
  });

  it('a bug only in branch worktrees is held by those; the most recent copy decides', () => {
    expect(bug(BRANCH_ONLY).seenIn.map((s) => s.worktree)).toEqual(['feat-x']);
    const t = bug(TWO_COPIES);
    expect(t.seenIn.map((s) => s.worktree)).toEqual(['feat-x', 'feat-y']);
    expect(t.title).toBe('newer');
    expect(t.path).toContain('feat-y');
  });

  it('a malformed file is one problem line with where it is, once, and is not a bug', () => {
    expect(scan.problems).toHaveLength(1);
    expect(scan.problems[0]).toMatch(/^BUG-20261204-malformed\.md \(in feat-x, feat-y\): .*severity is not valid/);
    expect(scan.bugs.find((b) => b.id === BAD)).toBeUndefined();
  });

  it('the worktrees: reference checkouts first in the order of the settings, with their names as branches and their releases', () => {
    expect(scan.worktrees.map((w) => [w.id, w.reference, w.branch, w.release])).toEqual([
      ['ref-a', true, 'ref/a', '1'],
      ['ref-b', true, 'ref/b', '2'],
      ['main', true, 'main', null],
      ['feat-x', false, null, null], // no git metadata in the fixture
      ['feat-y', false, null, null],
    ]);
  });

  it('a second read with the cache opens no file; a changed file is read again alone', async () => {
    const warm = await scanBugFiles(cfg, cache);
    expect(warm.reparsed).toBe(0);
    expect(warm.bugs).toEqual(scan.bugs);
    putBug(repo, '.claude/worktrees/ref-a', IN_BOTH, bugText(IN_BOTH, { severity: 'minor', title: 'From A' }) + '\nmore\n');
    const after = await scanBugFiles(cfg, cache);
    expect(after.reparsed).toBe(1);
    expect(after.bugs.find((b) => b.id === IN_BOTH)?.severity).toBe('minor');
  });

  it('never writes into the repository: every file and folder is as it was after a read', async () => {
    const snap = (d: string): string[] => readdirSync(d, { recursive: true, withFileTypes: true }).map((e) => { const p = join(e.parentPath, e.name); const st = statSync(p); return `${p}|${st.size}|${st.mtimeMs}`; }).sort();
    const before = snap(repo);
    await scanBugFiles(cfg, new Map());
    expect(snap(repo)).toEqual(before);
  });
});

describe('limits and the cache key', () => {
  it('skips a file over 1 MB as a listed problem and cuts long problem text to 200 characters', async () => {
    const r = join(tmp(), 'repo');
    const fat = 'BUG-20261203-fat';
    putBug(r, '.', fat, bugText(fat, { extra: '' }) + 'z'.repeat(1024 * 1024));
    const long = 'BUG-20261203-long';
    putBug(r, '.', long, bugText(long, { severity: 'q'.repeat(5000) }));
    const s = await scanBugFiles({ repo: r, bugs_path: 'docs/bugs', reference_checkouts: [{ name: 'main', path: '.', release: '' }] }, new Map());
    expect(s.bugs).toEqual([]);
    expect(s.problems.find((p) => p.startsWith(`${fat}.md`))).toMatch(/larger than 1 MB/);
    const l = s.problems.find((p) => p.startsWith(`${long}.md`))!;
    expect(l).toBeTruthy();
    expect(l.length).toBeLessThanOrEqual(200 + 40);
  });

  it('sees a same-size, same-mtime replacement', async () => {
    const r = join(tmp(), 'repo');
    const id = 'BUG-20261203-swap';
    const f = putBug(r, '.', id, bugText(id, { severity: 'major' }));
    const c: ScanCache = new Map();
    const conf = { repo: r, bugs_path: 'docs/bugs', reference_checkouts: [{ name: 'main', path: '.', release: '' }] };
    // a whole-second time: a fractional one does not survive the seconds-as-float round trip of utimes on a nanosecond file system
    utimesSync(f, 1_700_000_000, 1_700_000_000);
    expect((await scanBugFiles(conf, c)).bugs[0]?.severity).toBe('major');
    const st = statSync(f);
    await new Promise((x) => setTimeout(x, 15));
    writeFileSync(f, bugText(id, { severity: 'minor' }));
    utimesSync(f, st.atimeMs / 1000, st.mtimeMs / 1000);
    expect(statSync(f).mtimeMs).toBe(st.mtimeMs);
    expect(statSync(f).size).toBe(st.size);
    const second = await scanBugFiles(conf, c);
    expect(second.reparsed).toBe(1);
    expect(second.bugs[0]?.severity).toBe('minor');
  });
});

// A read-only scan of the real bug files of a project on this machine: set DRAGSILK_TEST_REAL_BUGS_REPO=<checkout> (skipped otherwise).
const real = { ...loadConfig(join(repoRoot, 'dragsilk.config.example.json')), bugs_path: 'docs/bugs', repo: process.env['DRAGSILK_TEST_REAL_BUGS_REPO'] ?? '' };
const present = real.repo !== '' && existsSync(join(real.repo, 'docs', 'bugs'));
describe.skipIf(!present)(`the real bug files (${present ? real.repo : `skipped: ${real.repo}/docs/bugs is not on this machine`})`, () => {
  it('parses more than 300 bugs, cold then warm (malformed files are printed, not asserted)', async () => {
    const c: ScanCache = new Map();
    const cold = await scanBugFiles(real, c);
    const warm = await scanBugFiles(real, c);
    console.log(`REAL SCAN bugs=${cold.bugs.length} files=${cold.files} checkouts=${cold.foldersFound} problems=${cold.problems.length} cold ${cold.ms} ms (reparsed ${cold.reparsed}) warm ${warm.ms} ms (reparsed ${warm.reparsed})`);
    for (const p of cold.problems) console.log(`  PROBLEM ${p}`);
    expect(cold.bugs.length).toBeGreaterThan(300);
    expect(warm.reparsed).toBe(0);
    expect(warm.bugs.length).toBe(cold.bugs.length);
  }, 120000);
});

describe('hostile bug files (security review S5, S7)', () => {
  const one = (r: string) => ({ repo: r, bugs_path: 'docs/bugs', reference_checkouts: [{ name: 'main', path: '.', release: '' }] });

  it('S5: a secret in a bug body never reaches the scan result: the placeholder is stored', async () => {
    const r = join(tmp(), 'repo');
    const id = 'BUG-20261203-leaky';
    const token = `ghp_${'a1B2c3D4e5'.repeat(4).slice(0, 36)}`;
    putBug(r, '.', id, bugText(id) + `\nI pasted my token: ${token}\n`);
    const s = await scanBugFiles(one(r), new Map());
    expect(s.bugs).toHaveLength(1);
    expect(s.bugs[0]!.text).toBe(WITHHELD_SENTENCE);
    expect(JSON.stringify(s)).not.toContain(token);
  });

  it('S4: invisible characters in a bug title (front matter) are stripped', async () => {
    const r = join(tmp(), 'repo');
    const id = 'BUG-20261203-hidden';
    putBug(r, '.', id, bugText(id, { title: `a${String.fromCodePoint(0xe0049)}b\u200bc` }));
    const s = await scanBugFiles(one(r), new Map());
    expect(s.bugs).toHaveLength(1);
    expect(s.bugs[0]!.title).toBe('abc');
  });

  // R2 (security review 2): the secret net also runs over the front matter fields that are stored. The token is composed here from pieces.
  it.each(['title', 'area', 'fixed_in'] as const)('R2: a secret in the front matter field %s is not stored; the bug is still listed with a problem line', async (field) => {
    const r = join(tmp(), 'repo');
    const id = 'BUG-20261203-fm-leak';
    const token = ['gh', 'p_', 'a1B2c3D4e5'.repeat(4).slice(0, 36)].join('');
    const text = bugText(id, { status: 'fixed', extra: ' abc123' }).replace(new RegExp(`^${field}:.*$`, 'm'), `${field}: leak ${token}`);
    putBug(r, '.', id, text);
    const s = await scanBugFiles(one(r), new Map());
    expect(s.bugs.map((b) => b.id)).toEqual([id]);
    expect(JSON.stringify(s)).not.toContain(token);
    expect(JSON.stringify(s)).not.toContain(token.slice(4, 20));
    if (field === 'title') expect(s.bugs[0]!.title).toBe(WITHHELD_SENTENCE);
    expect(s.problems.join('\n')).toContain('a field looks like a secret, not stored');
    // a warm scan (cache hit) reports the same line
    const cache = new Map();
    await scanBugFiles(one(r), cache);
    expect((await scanBugFiles(one(r), cache)).problems.join('\n')).toContain('a field looks like a secret');
  });

  it('S5: a clean body is stored as it is (invisible characters aside)', async () => {
    const r = join(tmp(), 'repo');
    const id = 'BUG-20261203-clean';
    putBug(r, '.', id, bugText(id));
    const s = await scanBugFiles(one(r), new Map());
    expect(s.bugs[0]!.text).toContain('## What happens');
  });

  it('S7: a docs folder that is a symlink to a folder outside the checkout is not read', async () => {
    const base = tmp();
    const r = join(base, 'repo');
    const elsewhere = join(base, 'elsewhere');
    const id = 'BUG-20261203-outside';
    putBug(elsewhere, '.', id, bugText(id)); // elsewhere/docs/bugs/BUG-*.md
    mkdirSync(r, { recursive: true });
    symlinkSync(join(elsewhere, 'docs'), join(r, 'docs'));
    const s = await scanBugFiles(one(r), new Map());
    expect(s.bugs).toEqual([]);
    expect(s.problems.join('\n')).toMatch(/outside the checkout/);
  });

  it('R3: a docs symlink to a sibling folder whose name starts with the root name (repo, repo-evil) is refused', async () => {
    const base = tmp();
    const r = join(base, 'repo');
    const evil = join(base, 'repo-evil');
    const id = 'BUG-20261203-sibling';
    putBug(evil, '.', id, bugText(id));
    mkdirSync(r, { recursive: true });
    symlinkSync(join(evil, 'docs'), join(r, 'docs'));
    const s = await scanBugFiles(one(r), new Map());
    expect(s.bugs).toEqual([]);
    expect(s.problems.join('\n')).toMatch(/outside the checkout/);
  });

  it('S7: a docs symlink that stays inside the checkout is still read', async () => {
    const r = join(tmp(), 'repo');
    const id = 'BUG-20261203-inside';
    putBug(r, 'real', id, bugText(id)); // repo/real/docs/bugs
    symlinkSync(join(r, 'real', 'docs'), join(r, 'docs'));
    const s = await scanBugFiles(one(r), new Map());
    expect(s.bugs.map((b) => b.id)).toEqual([id]);
  });
});
