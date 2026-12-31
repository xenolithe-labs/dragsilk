// `dragsilk doctor`: the lists that need no changed-since (build spec 3.5, design note 3.3), the exit codes of contract P10,
// "for information" lists that never set the exit code (R6), and lists that say so before the commit rule starts.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { must, releases } from './graph/kit.ts';
import { bugText, cleanup, putBug, startTestServer, track, type TestServer } from './helpers.ts';
import { msg, Scratch, scratchRepo } from './git-fixture.ts';
import { markerProfiles } from './commit-kit.ts';

let g: Graph;
let S: TestServer | null = null;
let R: Scratch;
const BUG = 'BUG-20261201-one-thing';
const BUG2 = 'BUG-20261202-other-thing';

beforeAll(() => {
  g = openGraph();
});
afterAll(async () => {
  await g.close();
  cleanup();
});
afterEach(async () => {
  await S?.close();
  S = null;
});
beforeEach(async () => {
  await reset(g.driver, 140);
  await releases(g);
  R = scratchRepo({ 'README.md': 'root\n', 'src/a.ts': 'a\n'.repeat(20), 'src/b.ts': 'b\n' }, 'chore: root');
});

// With a profile the bug lists read `sources.bugs` (3c): the no-picture list runs only with require_pictures.
const BUG_SOURCE = { sources: { bugs: { repo: 'acme-app', path: 'docs/bugs', require_pictures: true, areas_without_picture: ['e2e-real'] } } };
async function start(checkouts: { name: string; path: string; release: string }[] = [{ name: 'main', path: '.', release: '' }]): Promise<TestServer> {
  S = await startTestServer({ extra: { profiles: markerProfiles('acme-app', R.dir, BUG_SOURCE) }, config: { repo: R.dir, worktrees_folder: '.claude/worktrees', reference_checkouts: checkouts, repos: [{ name: 'acme-app', path: R.dir }], code_reference: 'main' } });
  return S;
}
const doctor = async (): Promise<{ exitCode: number; total: number; ruleStart: string | null; beforeRuleCommits: number; beforeRuleSample: { id: string | null; text: string }[]; lists: { key: string; information: boolean; beforeRule: boolean; why: string; count: number; lines: { id: string | null; text: string; command: string | null; createWork: { id: string; title: string; release: string; summary: string } | null }[] }[] }> => {
  await S!.srv.jobs.syncNow();
  const r = await track(S!, 'doctor', '--json');
  return JSON.parse(r.out) as Awaited<ReturnType<typeof doctor>>;
};
const list = (d: Awaited<ReturnType<typeof doctor>>, key: string) => d.lists.find((l) => l.key === key)!;
const work = (id: string, stage?: string): Promise<unknown> => must(g, 'newWork', { id, title: `Work ${id}`, release: '0.8.0' }, 'orchestrator').then(async () => {
  await must(g, 'claimWork', { id, agent: 'builder-1' }, 'builder-1');
  if (stage) await g.cypher(`MATCH (w:Work {id: $id}) SET w.stage = $stage`, { id, stage });
});

describe('before the commit rule starts', () => {
  it('the lists that cannot fire yet say so; nothing is listed; exit 0', async () => {
    await work('slice-one', 'build');
    await start();
    const d = await doctor();
    expect(d.ruleStart).toBeNull();
    for (const k of ['work-no-commits', 'merged-no-work', 'fixed-no-fix-commit', 'commits-not-seen', 'malformed-trailers']) expect(list(d, k).beforeRule, k).toBe(true);
    // nothing can be listed yet, and the words say why instead of a green "none"
    for (const l of d.lists.filter((x) => x.beforeRule)) expect(l.count, l.key).toBe(0);
    expect(d.exitCode).toBe(0);
    expect((await track(S!, 'doctor')).out).toMatch(/Work with no commits: before the commit rule starts in this repository/);
  });
});

describe('after the commit rule starts', () => {
  it('lists each thing with the one command that clears it, and exits 5; 0 once cleared', async () => {
    await work('slice-one', 'build');
    await work('slice-two', 'build');
    R.commit(msg('chore: before the rule, malformed', 'work: lowercase'), { 'x.txt': '1\n' });
    const start1 = R.commit(msg('chore: the rule starts', 'Work: slice-one'), { 'scripts/commit-structure/start.json': '{}\n' });
    // a bug fixed and nobody says which commit; a bug fixed by a commit
    putBug(R.dir, '.', BUG, bugText(BUG).replace('status: open', 'status: fixed').replace('fixed_in:', 'fixed_in: unrecorded'));
    putBug(R.dir, '.', BUG2, bugText(BUG2).replace('status: open', 'status: fixed').replace('fixed_in:', 'fixed_in: unrecorded'));
    R.commit(msg('chore: bug files', 'Work: slice-one'), { [`docs/bugs/${BUG}.md`]: bugText(BUG).replace('status: open', 'status: fixed').replace('fixed_in:', 'fixed_in: unrecorded'), [`docs/bugs/${BUG2}.md`]: bugText(BUG2).replace('status: open', 'status: fixed').replace('fixed_in:', 'fixed_in: unrecorded') });
    R.commit(msg('fix: the other thing', 'Work: slice-one', `Bug: ${BUG2}`), { 'src/a.ts': 'changed\n' });
    R.commit(msg('feat: names work nobody made', 'Work: ghost-work', 'Bug: BUG-20261230-no-such-bug'), { 'ghost.txt': '1\n' });
    R.commit(msg('feat: bad trailers', 'Work: Has Space', 'bug: BUG-20261201-one-thing'), { 'bad.txt': '1\n' });
    R.git('checkout', '-q', '-b', 'orphan-branch');
    R.commit('chore: a branch nobody planned', { 'orphan.txt': '1\n' });
    R.git('checkout', '-q', 'main');
    R.merge('orphan-branch', "Merge branch 'orphan-branch'");
    await start();
    const d = await doctor();
    expect(d.ruleStart).toBe(start1);
    expect(d.exitCode).toBe(5);
    for (const k of ['work-no-commits', 'merged-no-work', 'fixed-no-fix-commit', 'commits-not-seen', 'malformed-trailers']) expect(list(d, k).beforeRule, k).toBe(false);
    // slice-two has no commit; slice-one has
    expect(list(d, 'work-no-commits').lines.map((l) => l.id)).toEqual(['slice-two']);
    expect(list(d, 'work-no-commits').lines[0]!.command).toContain('Work: slice-two');
    // I-144: the hook only checks the message; the hint must not say it writes the line
    expect(list(d, 'work-no-commits').lines[0]!.command).not.toMatch(/fills it in/);
    expect(list(d, 'work-no-commits').lines[0]!.command).toMatch(/only checks the message/);
    expect(list(d, 'merged-no-work').lines.map((l) => l.text).join('|')).toMatch(/merged orphan-branch into main/);
    expect(list(d, 'fixed-no-fix-commit').lines.map((l) => l.id)).toEqual([BUG]);
    expect(list(d, 'commits-not-seen').lines.map((l) => l.text).join('|')).toMatch(/work "ghost-work", bug BUG-20261230-no-such-bug/);
    const bad = list(d, 'malformed-trailers').lines;
    expect(bad).toHaveLength(1); // the one before the rule is not listed
    expect(bad[0]!.text).toMatch(/Work: "Has Space" is not a work slug/);
    expect(bad[0]!.text).toMatch(/"bug:" must be written exactly Work: or Bug:/);
    // clearing: the branch is planned, the work is committed, the fix is named, the ghost work is made
    await work('ghost-work');
    await g.cypher(`MATCH (w:Work {id: 'slice-two'}) MERGE (b:Branch {id: 'orphan-branch'}) CREATE (w)-[:ON_BRANCH]->(b)`);
    R.commit(msg('fix: the one thing', 'Work: slice-two', `Bug: ${BUG}`), { 'src/b.ts': 'fixed\n' });
    const d2 = await doctor();
    for (const k of ['work-no-commits', 'merged-no-work', 'fixed-no-fix-commit']) expect(list(d2, k).count, k).toBe(0);
    expect(list(d2, 'commits-not-seen').lines.map((l) => l.text).join('|')).not.toMatch(/ghost-work/);
    expect(list(d2, 'malformed-trailers').count).toBe(1); // a history is not rewritten
  });

  it('open blocker and major bugs about something on screen with no picture are listed; a picture, an off-screen area and a minor are not', async () => {
    R.commit(msg('chore: the rule starts', 'Work: w'), { 'scripts/commit-structure/start.json': `${JSON.stringify({ commit: R.head() })}\n` });
    const mk = (id: string, sev: string, area: string): string => bugText(id, { severity: sev }).replace('area: app', `area: ${area}`);
    putBug(R.dir, '.', 'BUG-20261203-seen-major', mk('BUG-20261203-seen-major', 'major', 'schema-studio'));
    putBug(R.dir, '.', 'BUG-20261203-seen-blocker', mk('BUG-20261203-seen-blocker', 'blocker', 'app'));
    putBug(R.dir, '.', 'BUG-20261203-test-major', mk('BUG-20261203-test-major', 'major', 'e2e-real'));
    putBug(R.dir, '.', 'BUG-20261203-seen-minor', mk('BUG-20261203-seen-minor', 'minor', 'app'));
    putBug(R.dir, '.', 'BUG-20261203-seen-pic', mk('BUG-20261203-seen-pic', 'major', 'app'));
    await start();
    await S!.srv.jobs.syncNow();
    await g.cypher(`CREATE (e:Evidence:Record {id: 'E-0001', uid: 'evidence:E-0001', file: 'a.png', kind: 'picture', title: 'a'}) WITH e MATCH (b:Bug {id: 'BUG-20261203-seen-pic'}) CREATE (e)-[:SHOWS]->(b)`);
    const d = await doctor();
    expect(list(d, 'no-picture').lines.map((l) => l.id).sort()).toEqual(['BUG-20261203-seen-blocker', 'BUG-20261203-seen-major']);
    expect(list(d, 'no-picture').lines[0]!.command).toMatch(/^dragsilk evidence 'BUG-20261203-seen-\w+' <file> --before$/);
  });

  it('R6: a fix commit that touched none of the files its bug names is for information and does not set the exit code', async () => {
    R.commit(msg('chore: the rule starts', 'Work: slice-one'), { 'scripts/commit-structure/start.json': `${JSON.stringify({ commit: R.head() })}\n` });
    await work('slice-one', 'merged'); // its commits are on main: a typed stage before `merged` would be a line of its own (work state from facts)
    const text = bugText(BUG).replace('Something.', 'It breaks in `src/a.ts`.').replace('status: open', 'status: fixed').replace('fixed_in:', 'fixed_in: unrecorded').replace('severity: major', 'severity: minor');
    R.commit(msg('chore: the bug', 'Work: slice-one'), { [`docs/bugs/${BUG}.md`]: text });
    const fix = R.commit(msg('fix: a different file', 'Work: slice-one', `Bug: ${BUG}`), { 'src/b.ts': 'fixed\n' });
    await start();
    const d = await doctor();
    const l = list(d, 'fix-other-files');
    expect(l.information).toBe(true);
    expect(l.lines.map((x) => x.id)).toEqual([BUG]);
    expect(l.lines[0]!.text).toContain(fix.slice(0, 8));
    expect(d.total).toBe(0);
    expect(d.exitCode).toBe(0);
    expect((await track(S!, 'doctor')).code).toBe(0);
    expect((await track(S!, 'doctor')).out).toMatch(/Fix commits that touched none of the files their bug names \(for information\): 1/);
    // when the fix changes the named file, the line goes
    R.commit(msg('fix: the named file too', 'Work: slice-one', `Bug: ${BUG}`), { 'src/a.ts': 'fixed\n' });
    const d2 = await doctor();
    expect(list(d2, 'fix-other-files').count).toBe(1); // the earlier fix commit still touched none: information stays per commit
    expect(d2.exitCode).toBe(0);
  });
});

describe('round 4 fix round: before the rule (B1), the create command (B2), why (D2)', () => {
  it('B1: commits of a branch forked before the start and merged in after it are counted and listed, never as violations', async () => {
    R.git('checkout', '-q', '-b', 'old-branch');
    const o1 = R.commit('chore: old one', { 'old1.txt': '1\n' });
    R.commit('chore: old two', { 'old2.txt': '1\n' });
    R.git('checkout', '-q', 'main');
    R.commit(msg('chore: the rule starts', 'Work: w'), { 'scripts/commit-structure/start.json': '{}\n' });
    R.commit(msg('chore: after the start', 'Work: w'), { 'after.txt': '1\n' });
    R.merge('old-branch', "Merge branch 'old-branch'");
    await start();
    const d = await doctor();
    expect(d.ruleStart).not.toBeNull();
    expect(d.beforeRuleCommits).toBe(2);
    expect(d.beforeRuleSample.map((x) => x.id)).toContain(o1.slice(0, 8));
    expect(d.beforeRuleSample.map((x) => x.text).join('|')).toMatch(/old two/);
    expect(d.total).toBe(0 + d.lists.filter((l) => !l.information).reduce((n, l) => n + l.count, 0));
    expect((await track(S!, 'doctor')).out).toMatch(/^before the rule: 2 commits/m);
  });

  it('B1: a history with no commit before the rule says 0', async () => {
    R.commit(msg('chore: the rule starts', 'Work: w'), { 'scripts/commit-structure/start.json': '{}\n' });
    R.commit(msg('chore: later', 'Work: w'), { 'later.txt': '1\n' });
    await start();
    const d = await doctor();
    expect(d.beforeRuleCommits).toBe(0);
    expect((await track(S!, 'doctor')).out).toMatch(/^before the rule: 0 commits$/m);
  });

  it('B2: a commit that names unknown work gets the exact command that creates it; the command and the structured inputs agree; nothing is created', async () => {
    R.commit(msg('chore: the rule starts', 'Work: w'), { 'scripts/commit-structure/start.json': '{}\n' });
    R.commit(msg('feat: names work nobody made', 'Work: ghost-work'), { 'ghost.txt': '1\n' });
    await start([{ name: 'main', path: '.', release: '0.7.1' }]);
    const d = await doctor();
    const line = list(d, 'commits-not-seen').lines.find((l) => l.text.includes('ghost-work'))!;
    expect(line.createWork).toMatchObject({ id: 'ghost-work', title: 'ghost work', release: '0.7.1' });
    expect(line.createWork!.summary).toMatch(/^Made from the commit that names it \([0-9a-f]{8}\): feat: names work nobody made$/);
    expect(line.command).toBe(`dragsilk new work 'ghost-work' --title 'ghost work' --summary '${line.createWork!.summary}' --release '0.7.1'`);
    expect(await g.cypher(`MATCH (w:Work {id: 'ghost-work'}) RETURN count(w) AS n`)).toEqual([{ n: 0 }]);
    // the command it prints is the one that clears the line
    const run = await track(S!, 'new', 'work', 'ghost-work', '--title', 'ghost work', '--summary', line.createWork!.summary, '--release', '0.7.1');
    expect(run.code).toBe(0);
    expect(list(await doctor(), 'commits-not-seen').lines.map((l) => l.text).join('|')).not.toContain('ghost-work'); // (the rule-start commit names work "w", which stays listed)
  });

  // FX-E: the release of the create line is the unreleased release whose branch holds the commit, never "the first open release".
  describe('FX-E: the release on the create line', () => {
    const wt = (): string => `${R.dir}/.claude/worktrees/integrate-0.8.0`;
    const stage = async (o: { released?: boolean } = {}): Promise<string> => {
      R.commit(msg('chore: the rule starts', 'Work: w'), { 'scripts/commit-structure/start.json': '{}\n' });
      R.git('branch', 'integrate/0.8.0');
      R.git('worktree', 'add', '-q', wt(), 'integrate/0.8.0');
      if (o.released !== false) await g.cypher(`MATCH (r:Release {id: '0.7.1'}) SET r.status = 'released'`);
      return wt();
    };
    const checkouts = (dir: string) => [
      { name: 'main', path: '.', release: '0.7.1' },
      { name: 'integrate-0.8.0', path: dir, release: '0.8.0' },
    ];
    const ghost = async () => list(await doctor(), 'commits-not-seen').lines.find((l) => l.text.includes('ghost-work'))!;

    it('a commit only on the 0.8.0 branch names 0.8.0 even while the tracker still has 0.7.1 first in line', async () => {
      const dir = await stage({ released: false });
      const g8 = new Scratch(dir);
      g8.commit(msg('feat: names work nobody made', 'Work: ghost-work'), { 'ghost.txt': '1\n' });
      await start(checkouts(dir));
      const line = await ghost();
      expect(line.createWork).toMatchObject({ id: 'ghost-work', title: 'ghost work', release: '0.8.0' });
      expect(line.command).toBe(`dragsilk new work 'ghost-work' --title 'ghost work' --summary '${line.createWork!.summary}' --release '0.8.0'`);
    });

    it('a commit only on the 0.8.0 branch (0.7.1 is released) names 0.8.0', async () => {
      const dir = await stage();
      const g8 = new Scratch(dir);
      g8.commit(msg('feat: names work nobody made', 'Work: ghost-work'), { 'ghost.txt': '1\n' });
      await start(checkouts(dir));
      const line = await ghost();
      expect(line.createWork).toMatchObject({ id: 'ghost-work', title: 'ghost work', release: '0.8.0' });
      expect(line.command).toBe(`dragsilk new work 'ghost-work' --title 'ghost work' --summary '${line.createWork!.summary}' --release '0.8.0'`);
    });

    it('a commit on the released branch only: no --release, and the line says the release is the owner\'s to choose', async () => {
      const dir = await stage();
      R.commit(msg('feat: names work nobody made', 'Work: ghost-work'), { 'ghost.txt': '1\n' });
      await start(checkouts(dir));
      const line = await ghost();
      expect(line.createWork).toBeNull();
      expect(line.command).not.toContain('--release');
      expect(line.command).toBe("dragsilk new work 'ghost-work' --title 'ghost-work' --summary \"<what it is, in a line>\" --item I-… (the release is the owner's to choose: no unreleased release's branch holds this commit)");
    });

    it('a commit on two unreleased branches: no --release, owner\'s choice', async () => {
      const dir = await stage();
      await g.cypher(`MATCH (r:Release {id: '0.7.1'}) SET r.status = 'in-progress'`);
      R.commit(msg('feat: names work nobody made', 'Work: ghost-work'), { 'ghost.txt': '1\n' });
      R.git('-C', dir, 'merge', '-q', '--ff-only', 'main');
      await start(checkouts(dir));
      const line = await ghost();
      expect(line.createWork).toBeNull();
      expect(line.command).toContain("the release is the owner's to choose");
      expect(line.command).not.toContain('--release');
    });
  });

  it('D2: every list carries a why, and every list key in the source has its own entry (no guessed key)', async () => {
    await start();
    const d = await doctor();
    for (const l of d.lists) expect(l.why.length, l.key).toBeGreaterThan(10);
    const { readdirSync, readFileSync } = await import('node:fs');
    const keys = new Set<string>();
    for (const f of readdirSync('src/graph')) if (f.endsWith('.ts')) for (const m of readFileSync(`src/graph/${f}`, 'utf8').matchAll(/(?:list\(|key: )'([a-z][a-z-]+)'/g)) keys.add(m[1]!);
    const { DOCTOR_WHY } = await import('../src/graph/doctor.ts');
    const known = [...keys].filter((k) => !['name', 'default'].includes(k));
    expect(known.length).toBeGreaterThan(15);
    for (const k of known) if (k in DOCTOR_WHY === false) throw new Error(`doctor list ${k} has no entry in DOCTOR_WHY`);
    expect('changed-since' in DOCTOR_WHY).toBe(false);
  });
});
