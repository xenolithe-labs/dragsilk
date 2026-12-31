// Work state from facts (item I-087): what git and the tracker's own log prove about a work item is derived and shown, a typed field is
// changed only by the sync when a release tag holds every commit of the work (A), and every other disagreement between typed state and
// facts is a health-check line that names the command clearing it (B to F). Scratch repositories, a throwaway database, fixtures built here.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { parseProfile } from '../src/profile/schema.ts';
import { read } from '../src/graph/core.ts';
import { loadFacts, setFactsClock } from '../src/graph/work-facts.ts';
import { refreshContainment } from '../src/sync/containment.ts';
import { syncGit } from '../src/sync/git.ts';
import { GitRepo } from '../src/git/run.ts';
import { reposOf } from '../src/config.ts';
import { exportText } from '../src/ops/export.ts';
import { tagMatcher, tagPatternProblem } from '../src/git/release-tags.ts';
import { dayWords, durationWords, staleText } from '../src/lib/work-facts.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { changes, must, releases } from './graph/kit.ts';
import { cleanup, dbEnv, startRestoreDb, startTestServer, tmp, track, trackEnv, type RestoreDb, type TestServer } from './helpers.ts';
import { msg, scratchRepo, type Scratch } from './git-fixture.ts';

let g: Graph;
let S: TestServer | null = null;
let R: Scratch;

beforeAll(() => {
  g = openGraph();
});
afterAll(async () => {
  await g.close();
  cleanup();
});
afterEach(async () => {
  setFactsClock();
  await S?.close();
  S = null;
});
beforeEach(async () => {
  await reset(g.driver, 140);
  await releases(g);
  R = scratchRepo({ 'README.md': 'root\n', 'src/a.ts': 'a\n' }, 'chore: root');
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function start(over: Record<string, unknown> = {}, repos?: { name: string; path: string; tag_pattern?: string }[]): Promise<TestServer> {
  S = await startTestServer({ config: { repo: R.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: repos ?? [{ name: 'acme-app', path: R.dir }], code_reference: 'main', ...over } });
  return S;
}
const sync = (): Promise<unknown> => S!.srv.jobs.syncNow();
type Doctor = { exitCode: number; total: number; lists: { key: string; information: boolean; why: string; count: number; lines: { id: string | null; text: string; command: string | null }[] }[] };
const doctor = async (): Promise<Doctor> => {
  await sync();
  return JSON.parse((await track(S!, 'doctor', '--json')).out) as Doctor;
};
const list = (d: Doctor, key: string) => d.lists.find((l) => l.key === key)!;
const facts = () => read(S!.srv.app, (tx) => loadFacts(S!.srv.app, tx));
const mk = async (id: string, stage?: string, over: { state?: string; release?: string } = {}): Promise<void> => {
  await must(g, 'newWork', { id, title: `Work ${id}`, release: over.release ?? '0.8.0' }, 'orchestrator');
  await must(g, 'claimWork', { id, agent: 'builder-1' }, 'builder-1');
  if (stage) await g.cypher(`MATCH (w:Work {id: $id}) SET w.stage = $stage`, { id, stage });
  if (over.state) await g.cypher(`MATCH (w:Work {id: $id}) SET w.state = $state`, { id, state: over.state });
};
const stageOf = async (id: string): Promise<{ stage: string; state: string }> => {
  const r = (await g.cypher(`MATCH (w:Work {id: $id}) RETURN w.stage AS stage, w.state AS state`, { id }))[0]!;
  return { stage: String(r['stage']), state: String(r['state']) };
};
const nChanges = async (action: string): Promise<number> => (await changes(g)).filter((c) => c['action'] === action).length;

/** A branch with work commits, merged into main by a merge commit that carries no Work: line (the sync finds the work from the branch's commits). */
function mergedBranch(branch: string, work: string, n = 2): string {
  R.git('checkout', '-q', '-b', branch);
  for (let i = 0; i < n; i++) R.commit(msg(`feat(x): ${branch} part ${i + 1}`, `Work: ${work}`), { [`src/${branch}-${i}.ts`]: `${i}\n` });
  R.git('checkout', '-q', 'main');
  return R.merge(branch, `merge: ${branch}`);
}

describe('the tag pattern and the settings', () => {
  it('a pattern holds {version} once, and matches only its own tags', () => {
    expect(tagPatternProblem('v{version}')).toBeNull();
    expect(tagPatternProblem('v')).toMatch(/exactly once/);
    expect(tagPatternProblem('{version}{version}')).toMatch(/exactly once/);
    expect(tagPatternProblem('v{version};rm')).toMatch(/only letters/);
    const m = tagMatcher('v{version}');
    expect(m('refs/tags/v0.7.1')).toEqual({ tag: 'v0.7.1', version: '0.7.1' });
    expect(m('refs/tags/e2e-real-measure-1')).toBeNull();
    expect(m('refs/tags/pre-rebase2')).toBeNull();
    expect(m('refs/heads/v0.7.1')).toBeNull();
    expect(tagMatcher('rel-{version}')('refs/tags/rel-1.2.0')).toEqual({ tag: 'rel-1.2.0', version: '1.2.0' });
    expect(tagMatcher('rel-{version}')('refs/tags/v1.2.0')).toBeNull();
  });

  it('the settings file takes work_idle_hours and a tag pattern per repository, and refuses a bad one', () => {
    const dir = tmp('tracker-cfg-');
    const write = (extra: Record<string, unknown>): string => {
      const p = join(dir, `c${Math.random().toString(36).slice(2)}.json`);
      writeFileSync(p, JSON.stringify({ next_w: 1, port: 4601, ...extra }));
      return p;
    };
    expect(loadConfig(write({ work_idle_hours: 6 })).work_idle_hours).toBe(6);
    expect(() => loadConfig(write({ work_idle_hours: 0 }))).toThrow(/work_idle_hours/);
    // tag patterns moved to the project profile (repos[].tag_pattern): the settings file refuses them, the profile checks them
    expect(() => loadConfig(write({ release_tag_pattern: 'rel-{version}' }))).toThrow(/"release_tag_pattern" moved to projects/);
    const profile = (tag: string): unknown => parseProfile({ format: 1, id: 'a', repos: [{ name: 'a', path: '/a', tag_pattern: tag }] }, 'project.json');
    expect(() => profile('v{version}')).not.toThrow();
    expect(() => profile('v{version}{version}')).toThrow(/tag_pattern/);
  });

  it('the words: a day, a duration, a stale note', () => {
    expect(dayWords('2026-12-24T18:00:00.000Z')).toBe('24 Dec');
    expect(dayWords(null)).toBe('date unknown');
    expect(durationWords(0.5)).toBe('30 min');
    expect(durationWords(5)).toBe('5 h');
    expect(durationWords(51)).toBe('2 d 3 h');
    expect(staleText([{ id: 'W140', what: 'answered', at: '2026-12-24T18:00:00.000Z' }])).toBe('names W140, answered 24 Dec');
  });
});

describe('A: a release tag that holds every commit of the work releases it, by the sync', () => {
  it('sets stage released and state done with "by the sync, from tag"; never before merged; a second sync changes nothing; an undo is not done again until a new tag', async () => {
    await mk('part-one', 'merged');
    await mk('still-building', 'build');
    await mk('no-commits', 'merged');
    await start();
    mergedBranch('feat-one', 'part-one');
    // the same commits, named by a work that has not been merged: it must not be touched
    R.git('checkout', '-q', '-b', 'feat-two');
    R.commit(msg('feat(x): building', 'Work: still-building'), { 'src/b.ts': 'b\n' });
    R.git('checkout', '-q', 'main');
    R.merge('feat-two', 'merge: feat-two');
    await sync();
    expect(await stageOf('part-one')).toEqual({ stage: 'merged', state: 'running' }); // no tag yet
    R.git('tag', 'v0.8.0');
    await sync();
    expect(await stageOf('part-one')).toEqual({ stage: 'released', state: 'done' });
    expect(await stageOf('still-building')).toEqual({ stage: 'build', state: 'running' }); // before merged: judgement, never touched
    expect(await stageOf('no-commits')).toEqual({ stage: 'merged', state: 'running' }); // no commit names it
    const all = await changes(g);
    const auto = all.filter((c) => c['action'] === 'work.autoRelease');
    expect(auto).toHaveLength(1);
    expect(auto[0]).toMatchObject({ kind: 'sync', by: 'sync' });
    expect(String(auto[0]!['summary'])).toMatch(/part-one set to released, done, by the sync, from tag v0\.8\.0/);
    const edges = await g.cypher(`MATCH (w:Work {id: 'part-one'})-[:AT_STAGE]->(s:Stage) RETURN s.id AS s`);
    expect(edges).toEqual([{ s: 'released' }]);

    expect((await facts()).facts.get('part-one')!.autoReleased).toMatchObject({ n: Number(auto[0]!['n']), tag: 'v0.8.0' }); // the page offers the undo by this number
    // a second sync changes nothing: no change row, no write
    const before = (await changes(g)).length;
    await sync();
    expect((await changes(g)).length).toBe(before);

    // the owner undoes it: stage and state come back, and the sync does not do it again for the same tag
    const n = Number(auto[0]!['n']);
    await must(g, 'undoAgentChange', { n }, 'owner');
    expect(await stageOf('part-one')).toEqual({ stage: 'merged', state: 'running' });
    expect((await changes(g)).find((c) => c['n'] === n)!['undone']).toBe(true);
    await sync();
    await sync();
    expect(await stageOf('part-one')).toEqual({ stage: 'merged', state: 'running' });
    expect(await nChanges('work.autoRelease')).toBe(1);

    // a tag of another version than the work's release never releases it (M2), however many commits it holds
    R.commit(msg('chore: later', 'Work: other-thing'), { 'later.txt': '1\n' });
    R.git('tag', 'v0.8.1');
    await sync();
    expect(await stageOf('part-one')).toEqual({ stage: 'merged', state: 'running' });
    expect(await nChanges('work.autoRelease')).toBe(1);
  });

  it('a commit of the work that no tag holds keeps it unreleased, until the tag is moved over it', async () => {
    await mk('split', 'merged');
    await start();
    mergedBranch('feat-split', 'split', 1);
    R.git('tag', 'v0.8.0');
    // a commit after the tag, on main: not in the tag
    R.commit(msg('fix(x): after the tag', 'Work: split'), { 'src/after.ts': '1\n' });
    await sync();
    expect(await stageOf('split')).toEqual({ stage: 'merged', state: 'running' });
    R.git('tag', '-f', 'v0.8.0');
    await sync();
    expect(await stageOf('split')).toEqual({ stage: 'released', state: 'done' });
    expect(String((await changes(g)).find((c) => c['action'] === 'work.autoRelease')!['summary'])).toMatch(/from tag v0\.8\.0/);
  });

  it('the pattern is the repository\'s setting: rel-0.8.0 releases, v0.8.0 does not', async () => {
    await mk('pat', 'merged');
    await start({}, [{ name: 'acme-app', path: R.dir, tag_pattern: 'rel-{version}' }]);
    mergedBranch('feat-pat', 'pat');
    R.git('tag', 'v0.8.0');
    await sync();
    expect(await stageOf('pat')).toEqual({ stage: 'merged', state: 'running' });
    R.git('tag', 'rel-0.8.0');
    await sync();
    expect(await stageOf('pat')).toEqual({ stage: 'released', state: 'done' });
  });
});

describe('B: merged is derived and shown; a typed stage that disagrees is a health-check line', () => {
  it('facts: merged into which branch and when, and how many commits are not merged; the line, its two clearings, and the lapse', async () => {
    await mk('reform', 'build');
    await start();
    mergedBranch('feat-reform-1', 'reform');
    R.git('checkout', '-q', '-b', 'feat-reform-2');
    R.commit(msg('feat(x): part two', 'Work: reform'), { 'src/two.ts': '2\n' });
    R.git('checkout', '-q', 'main');
    let d = await doctor();
    let f = (await facts()).facts.get('reform')!;
    expect(f.mergedInto.map((m) => m.branch)).toEqual(['main']);
    expect(f.unmerged).toBe(1);
    expect(f.commits).toBeGreaterThanOrEqual(3);
    expect(list(d, 'work-merged-stage-behind').count).toBe(0); // one commit is not merged yet

    R.merge('feat-reform-2', 'merge: feat-reform-2');
    d = await doctor();
    f = (await facts()).facts.get('reform')!;
    expect(f.unmerged).toBe(0);
    const line = list(d, 'work-merged-stage-behind');
    expect(line.count).toBe(1);
    expect(line.information).toBe(true); // I-145: a process rule, for information unless the settings name it in doctor_strict
    expect(line.lines[0]!.command).toContain('dragsilk stage reform merged');
    expect(line.lines[0]!.command).toContain('dragsilk more-owed reform --reason');
    expect(line.why).toMatch(/lapses when a new commit names the work/);
    // the only line that still fails the exit code here is the merge with no Work: line, which this fixture makes on purpose
    expect(d.lists.filter((l) => !l.information && l.count > 0).map((l) => l.key)).toEqual(['merged-no-work']);
    // the typed field is not changed by the sync
    expect(await stageOf('reform')).toEqual({ stage: 'build', state: 'running' });

    // "more is owed": a reason is needed; then the line goes, and it is in the export as a Judgement
    expect((await track(S!, 'more-owed', 'reform')).code).toBe(64);
    const ack = await track(S!, 'more-owed', 'reform', '--reason', 'part three is the migration');
    expect(ack.code, ack.err).toBe(0);
    expect(list(await doctor(), 'work-merged-stage-behind').count).toBe(0);
    expect((await facts()).facts.get('reform')!.owed).toMatchObject({ reason: 'part three is the migration' });
    const exp = (await exportText(g.driver)).text;
    expect(exp).toMatch(/"kind":"work-more-owed"/);
    expect(exp).toContain('part three is the migration');

    // a new commit names the work: the acknowledgement lapses (the commit is merged too, so the line is back)
    mergedBranch('feat-reform-3', 'reform', 1);
    d = await doctor();
    expect((await facts()).facts.get('reform')!.owed).toBeNull();
    expect(list(d, 'work-merged-stage-behind').count).toBe(1);

    // the other clearing: the stage
    await must(g, 'setStage', { id: 'reform', stage: 'merged' }, 'orchestrator');
    expect(list(await doctor(), 'work-merged-stage-behind').count).toBe(0);
  });

  it('a work item with no commit, a dropped one and one already merged are never listed', async () => {
    await mk('quiet', 'build');
    await mk('dropped-one', 'build', { state: 'dropped' });
    await mk('past', 'merged');
    await start();
    mergedBranch('feat-dropped', 'dropped-one');
    mergedBranch('feat-past', 'past');
    const d = await doctor();
    expect(list(d, 'work-merged-stage-behind').count).toBe(0);
  });
});

describe('C: activity is derived; idle is a threshold from the settings', () => {
  it('shows "idle <duration>, nobody on it" for running or waiting-on-agent work past work_idle_hours, in the doctor (to act on, exit 5) and in `dragsilk list work`', async () => {
    await mk('busy', 'build');
    await mk('waiter', 'build');
    await must(g, 'setStage', { id: 'waiter', stage: 'build', state: 'waiting', on: 'agent', note: 'for the agent' }, 'builder-1');
    await mk('owner-wait', 'build');
    await must(g, 'setStage', { id: 'owner-wait', stage: 'build', state: 'waiting', on: 'owner', note: 'for you' }, 'builder-1');
    await start({ work_idle_hours: 5 });
    await sync();
    const f0 = (await facts()).facts.get('busy')!;
    expect(f0.lastAgentWriteAt).not.toBeNull();
    expect(f0.idle).toBeNull();
    const t0 = Date.now();
    setFactsClock(() => t0 + 4 * 3_600_000);
    expect((await facts()).facts.get('busy')!.idle).toBeNull(); // 4 h: under the setting
    setFactsClock(() => t0 + 6 * 3_600_000);
    const l = await facts();
    expect(l.idleHours).toBe(5);
    expect(l.facts.get('busy')!.idle).toMatchObject({ hours: expect.any(Number) });
    expect(l.facts.get('waiter')!.idle).not.toBeNull();
    expect(l.facts.get('owner-wait')!.idle).toBeNull(); // waiting on the owner is not "nobody on it"
    const d = await doctor();
    const idle = list(d, 'work-idle');
    expect(idle.information).toBe(false);
    expect(idle.lines.map((x) => x.id).sort()).toEqual(['busy', 'waiter']);
    expect(idle.lines[0]!.text).toMatch(/idle 6 h, nobody on it/);
    // each line names the commands that clear it: running again, waiting on a machine or the owner, paused, done
    expect(idle.lines[0]!.command).toMatch(/--state running/);
    expect(idle.lines[0]!.command).toMatch(/--state waiting --on machine\|owner/);
    expect(idle.lines[0]!.command).toMatch(/--state paused/);
    expect(idle.lines[0]!.command).toMatch(/--state done/);
    expect(d.total).toBeGreaterThanOrEqual(2); // counted in "to act on"
    expect(d.exitCode).toBe(5);
    const ls = await track(S!, 'list', 'work');
    expect(ls.out).toMatch(/busy .*\[idle 6 h, nobody on it\]/);
    expect(ls.out).not.toMatch(/owner-wait .*idle/);
    const json = JSON.parse((await track(S!, 'list', 'work', '--json')).out) as { id: string; idle: unknown }[];
    expect(json.find((w) => w.id === 'busy')!.idle).toMatchObject({ hours: expect.any(Number) });
    // an agent writes: the work is not idle any more
    setFactsClock();
    await must(g, 'recordCheck', { id: 'busy', name: 'typecheck', result: 'pass' }, 'builder-1');
    setFactsClock(() => Date.now() + 4 * 3_600_000);
    expect((await facts()).facts.get('busy')!.idle).toBeNull();
  });

  it('work waiting on a machine (or the owner) is never idle, however long it waits', async () => {
    await mk('on-machine', 'build');
    await must(g, 'setStage', { id: 'on-machine', stage: 'build', state: 'waiting', on: 'machine', note: 'a long test run' }, 'builder-1');
    await mk('on-queue', 'build');
    await must(g, 'setStage', { id: 'on-queue', stage: 'build', state: 'queued' }, 'builder-1');
    await start();
    await sync();
    setFactsClock(() => Date.now() + 30 * 24 * 3_600_000);
    const l = await facts();
    expect(l.facts.get('on-machine')!.idle).toBeNull();
    expect(l.facts.get('on-queue')!.idle).toBeNull();
    const idle = list(await doctor(), 'work-idle');
    expect(idle.lines.map((x) => x.id)).not.toContain('on-machine');
  });

  it('the default is 3 hours, and 2 h 59 min is not stale', async () => {
    await mk('quiet', 'build');
    await start();
    await sync();
    const t0 = Date.now();
    setFactsClock(() => t0 + 2.9 * 3_600_000);
    expect((await facts()).facts.get('quiet')!.idle).toBeNull();
    setFactsClock(() => t0 + 3.2 * 3_600_000);
    const l = await facts();
    expect(l.idleHours).toBe(3);
    expect(l.facts.get('quiet')!.idle).not.toBeNull();
  });

  it('a commit that names the work counts as activity', async () => {
    await mk('committer', 'build');
    await start({ work_idle_hours: 1 });
    R.git('checkout', '-q', '-b', 'feat-c');
    const sha = R.commit(msg('feat(x): c', 'Work: committer'), { 'c.txt': '1\n' });
    await sync();
    const f = (await facts()).facts.get('committer')!;
    expect(f.lastCommitAt).toBe(new Date(Date.parse(R.git('show', '-s', '--format=%cI', sha))).toISOString());
  });
});

describe('D: stale words', () => {
  it('a next note and a waiting note that name an answered decision, a done item or a done work item are listed and marked; a new note clears them', async () => {
    await mk('reader', 'build');
    await mk('up-stream', 'build');
    await start();
    const item = (await must(g, 'addItem', { title: 'An item', release: '0.8.0' })).id!;
    await must(g, 'ask', { title: 'Which design?', options: [{ key: 'a', text: 'A' }], recommendation: 'a', about: ['reader'] }, 'designer');
    await must(g, 'addNote', { id: 'reader', section: 'next', text: `once W140 is answered and ${item} and up-stream are done, build it` }, 'builder-1');
    await must(g, 'setStage', { id: 'reader', stage: 'build', state: 'waiting', on: 'owner', note: 'waiting for W140' }, 'builder-1');
    await sleep(20);
    expect((await facts()).facts.get('reader')!.stale).toEqual([]); // nothing settled yet
    await must(g, 'answerDecision', { id: 'W140', answer: 'a' });
    await must(g, 'setItemStatus', { id: item, status: 'done' });
    await must(g, 'setStage', { id: 'up-stream', stage: 'merged' }, 'orchestrator');
    const f = (await facts()).facts.get('reader')!;
    expect(f.stale.map((x) => x.kind).sort()).toEqual(['next', 'waiting']);
    const next = f.stale.find((x) => x.kind === 'next')!;
    expect(next.refs.map((r) => `${r.id}:${r.what}`).sort()).toEqual([`${item}:done`, 'W140:answered', 'up-stream:done'].sort());
    expect(f.stale.find((x) => x.kind === 'waiting')!.text).toMatch(/^names W140, answered \d+ \w{3}$/);
    const d = await doctor();
    const line = list(d, 'work-stale-words');
    expect(line.count).toBe(2);
    expect(line.lines.map((l) => l.command).join('\n')).toMatch(/dragsilk note reader next/);
    expect(line.lines.map((l) => l.command).join('\n')).toMatch(/dragsilk stage reader build --state waiting --on agent\|owner\|machine --note/); // never the form that flips the state to running first
    expect(d.exitCode).toBe(5);
    // the page reads the same: the GraphQL field
    const gql = JSON.parse((await track(S!, 'show', 'reader', '--json')).out) as { facts: { stale: { text: string }[] } };
    expect(gql.facts.stale).toHaveLength(2);
    expect((await track(S!, 'show', 'reader')).out).toMatch(/Facts \(from git/);
    // a new note clears the next-step mark; a new stage call clears the waiting one
    await must(g, 'addNote', { id: 'reader', section: 'next', text: 'build the answered design' }, 'builder-1');
    expect((await facts()).facts.get('reader')!.stale.map((x) => x.kind)).toEqual(['waiting']);
    await must(g, 'setStage', { id: 'reader', stage: 'build', state: 'running', note: 'unblocked' }, 'builder-1');
    expect((await facts()).facts.get('reader')!.stale).toEqual([]);
    expect(list(await doctor(), 'work-stale-words').count).toBe(0);
  });

  it('a note written after the decision was answered is not stale, and a decision still open is not either', async () => {
    await mk('later-note', 'build');
    await start();
    await must(g, 'ask', { title: 'Q1', options: [{ key: 'a', text: 'A' }], recommendation: 'a', about: ['later-note'] }, 'designer');
    await must(g, 'ask', { title: 'Q2', options: [{ key: 'a', text: 'A' }], recommendation: 'a', about: ['later-note'] }, 'designer');
    await must(g, 'answerDecision', { id: 'W140', answer: 'a' });
    await sleep(20);
    await must(g, 'addNote', { id: 'later-note', section: 'next', text: 'W140 was answered a; W141 is still open' }, 'builder-1');
    expect((await facts()).facts.get('later-note')!.stale).toEqual([]);
  });
});

describe('E: a tag that exists while its release is not closed', () => {
  it('is a health-check line and a field the page reads; no command closes it for an agent', async () => {
    await start();
    await mk('in-071', 'merged', { release: '0.7.1' });
    R.commit(msg('chore: ship', 'Work: other'), { 'ship.txt': '1\n' });
    R.git('tag', 'v0.7.1');
    const d = await doctor();
    const line = list(d, 'release-tag-not-closed');
    expect(line.count).toBe(1);
    expect(line.lines[0]!.text).toMatch(/^tag v0\.7\.1 exists in acme-app since \d+ \w{3}; the release 0\.7\.1 is not closed \(1 of its work items are not at stage released\)$/);
    expect(line.lines[0]!.command).toMatch(/the owner closes the release in the page/);
    expect(line.why).toMatch(/Only the owner closes a release/);
    expect(d.exitCode).toBe(5);
    const page = await facts();
    expect(page.releaseTags).toMatchObject([{ release: '0.7.1', tag: 'v0.7.1', repo: 'acme-app', openWork: 1 }]);
    // no `dragsilk` verb closes a release
    expect((await track(S!, 'close-release', '0.7.1')).code).not.toBe(0);
    // the owner closes it: the line goes
    await g.cypher(`MATCH (r:Release {id: '0.7.1'}) SET r.status = 'released'`);
    expect(list(await doctor(), 'release-tag-not-closed').count).toBe(0);
  });

  it('a tag that maps to no release record, and a tag that is not a release tag, are not listed', async () => {
    await start();
    R.git('tag', 'v9.9.9');
    R.git('tag', 'pre-rebase2');
    expect(list(await doctor(), 'release-tag-not-closed').count).toBe(0);
  });
});

describe('F: an item whose work is all done', () => {
  it('is a line with the command that sets it; not set by itself; an item with unfinished work, or no work, is not listed', async () => {
    await start();
    const a = (await must(g, 'addItem', { title: 'Item a', release: '0.8.0' })).id!;
    const b = (await must(g, 'addItem', { title: 'Item b', release: '0.8.0' })).id!;
    const c = (await must(g, 'addItem', { title: 'Item c', release: '0.8.0' })).id!;
    for (const [id, item, stage] of [['wa1', a, 'merged'], ['wa2', a, 'released'], ['wb1', b, 'merged'], ['wb2', b, 'build']] as const) {
      await must(g, 'newWork', { id, title: id, item }, 'orchestrator');
      await g.cypher(`MATCH (w:Work {id: $id}) SET w.stage = $stage`, { id, stage });
    }
    const d = await doctor();
    const line = list(d, 'item-all-work-done');
    expect(line.lines.map((l) => l.id)).toEqual([a]);
    expect(line.lines[0]!.command).toBe(`dragsilk item '${a}' --status done`);
    expect(line.information).toBe(true); // I-145: a process rule, for information unless the settings name it in doctor_strict
    expect(d.exitCode).toBe(0);
    expect((await g.cypher(`MATCH (i:Item {id: $id}) RETURN i.status AS s`, { id: a }))[0]!['s']).toBe('planned'); // never set by itself
    void c;
    await must(g, 'setItemStatus', { id: a, status: 'done' });
    expect(list(await doctor(), 'item-all-work-done').count).toBe(0);
  });
});

describe('the containment cache', () => {
  it('a second sync reads no ref again and changes no commit; a moved branch and a new tag are read once', async () => {
    await mk('cached', 'merged');
    await start();
    mergedBranch('feat-cached', 'cached');
    await sync();
    const rows = (): Promise<Record<string, unknown>[]> => g.cypher(`MATCH (c:Commit {workSlug: 'cached'}) RETURN c.sha AS sha, c.inRefs AS refs ORDER BY c.sha`);
    const first = await rows();
    expect(first.length).toBeGreaterThan(0);
    for (const r of first) expect(r['refs']).toEqual(['refs/heads/main']);
    const meta = (await g.cypher(`MATCH (r:Repository {id: 'acme-app'}) RETURN r.factsRev AS rev, r.releaseTags AS tags`))[0]!;
    expect(meta['rev']).toBe(1);
    R.git('tag', 'v0.3.0');
    await sync();
    for (const r of await rows()) expect(r['refs']).toEqual(['refs/heads/main', 'refs/tags/v0.3.0']);
    const again = await rows();
    await sync();
    expect(await rows()).toEqual(again);
    // a tag that goes away is taken off the commits
    R.git('tag', '-d', 'v0.3.0');
    await sync();
    for (const r of await rows()) expect(r['refs']).toEqual(['refs/heads/main']);
  });

  it('a graph made before the marker is read in full once (the cursor hides what was stored earlier)', async () => {
    await mk('old', 'merged');
    await start();
    mergedBranch('feat-old', 'old');
    R.git('tag', 'v0.1.0');
    await sync();
    await g.cypher(`MATCH (c:Commit) REMOVE c.inRefs WITH 1 AS x MATCH (r:Repository) REMOVE r.factsRev, r.releaseTags`);
    await sync();
    for (const r of await g.cypher(`MATCH (c:Commit {workSlug: 'old'}) RETURN c.inRefs AS refs`)) expect(r['refs']).toEqual(['refs/heads/main', 'refs/tags/v0.1.0']);
  });
});

describe('the page reads the facts', () => {
  it('the GraphQL query answers every work item and the release tags, from the same function as the doctor', async () => {
    await mk('shown', 'build');
    await start();
    mergedBranch('feat-shown', 'shown');
    R.git('tag', 'v0.7.1');
    await sync();
    const doc = readFileSync(join(process.cwd(), 'graphql/queries/work-facts.graphql'), 'utf8');
    const r = await fetch(`${S!.url}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dragsilk': '1' }, body: JSON.stringify({ query: doc }) });
    const body = (await r.json()) as { data: { workFacts: { works: { id: string; unmerged: number; mergedInto: { branch: string }[]; tags: string[] }[]; releaseTags: { tag: string }[] } }; errors?: unknown };
    expect(body.errors).toBeUndefined();
    const w = body.data.workFacts.works.find((x) => x.id === 'shown')!;
    expect(w).toMatchObject({ unmerged: 0, mergedInto: [{ branch: 'main' }], tags: ['acme-app:v0.7.1'] });
    expect(body.data.workFacts.releaseTags.map((t) => t.tag)).toEqual(['v0.7.1']);
  });
});

describe('export and restore keep the acknowledgement', () => {
  let db: RestoreDb;
  beforeAll(async () => {
    db = await startRestoreDb();
  });
  afterAll(async () => {
    await db?.remove();
  });

  it('a "more is owed" judgement is in the export, survives a wipe of the cache, and comes back byte for byte from a restore', async () => {
    await mk('keeper', 'build');
    await start();
    mergedBranch('feat-keeper', 'keeper');
    await sync();
    expect((await track(S!, 'more-owed', 'keeper', '--reason', 'the second half')).code).toBe(0);
    const original = (await exportText(g.driver)).text;
    expect(original).toContain('work-more-owed');
    // the cache is rebuilt, not exported: the judgement still reads
    await g.cypher(`MATCH (c:Commit) DETACH DELETE c`);
    await g.cypher(`MATCH (r:Repository) SET r.tips = '{}'`); // what `dragsilk migrate-round4 sync` does: the cursor starts again
    await sync();
    expect((await facts()).facts.get('keeper')!.owed).toMatchObject({ reason: 'the second half' });
    const home = tmp('tracker-home-');
    const file = join(home, 'export', 'graph.jsonl');
    const S2 = await startTestServer({ home });
    try {
      expect((await trackEnv(S2, dbEnv(), 'export')).code).toBe(0);
      const text = readFileSync(file, 'utf8');
      const r = await track(S2, 'restore-graph', file, '--into', db.uri, '--yes-this-database', '--password-file', db.passwordFile);
      expect(r.code, r.err).toBe(0);
      const { makeDriver } = await import('../src/db/driver.ts');
      const restored = makeDriver(db.uri, { user: db.user, password: db.password });
      try {
        expect((await exportText(restored)).text).toBe(text);
        expect(text).toContain('the second half');
      } finally {
        await restored.close();
      }
    } finally {
      await S2.close();
    }
  }, 240000);
});

describe('export and restore keep the undo memory of A', () => {
  let db: RestoreDb;
  beforeAll(async () => {
    db = await startRestoreDb();
  });
  afterAll(async () => {
    await db?.remove();
  });

  it('an undone release keeps the tags it remembers through export and a restore, so the restored tracker does not release it again', async () => {
    await mk('undone', 'merged');
    await start();
    mergedBranch('feat-undone', 'undone', 1);
    R.git('tag', 'v0.8.0');
    await sync();
    const n = Number((await changes(g)).find((c) => c['action'] === 'work.autoRelease')!['n']);
    await must(g, 'undoAgentChange', { n }, 'owner');
    const home = tmp('tracker-home-');
    const file = join(home, 'export', 'graph.jsonl');
    const S2 = await startTestServer({ home });
    try {
      expect((await trackEnv(S2, dbEnv(), 'export')).code).toBe(0);
      const text = readFileSync(file, 'utf8');
      const line = text.split('\n').find((l) => l.includes('"work.autoRelease"') && l.includes('"undone":true'));
      expect(line, 'the undone change is in the export').toBeDefined();
      expect(line).toContain('acme-app:v0.8.0');
      const r = await track(S2, 'restore-graph', file, '--into', db.uri, '--yes-this-database', '--password-file', db.passwordFile);
      expect(r.code, r.err).toBe(0);
      const { makeDriver } = await import('../src/db/driver.ts');
      const restored = makeDriver(db.uri, { user: db.user, password: db.password });
      try {
        const back = (await exportText(restored)).text;
        expect(back).toBe(text);
        const session = restored.session();
        try {
          const rows = await session.run(`MATCH (c:Change {action: 'work.autoRelease'}) RETURN c.undone AS undone, c.undo AS undo`);
          expect(rows.records).toHaveLength(1);
          expect(rows.records[0]!.get('undone')).toBe(true);
          expect((JSON.parse(String(rows.records[0]!.get('undo'))) as { tags: string[] }).tags).toContain('acme-app:v0.8.0');
        } finally {
          await session.close();
        }
      } finally {
        await restored.close();
      }
    } finally {
      await S2.close();
    }
  }, 240000);
});

describe('the command line', () => {
  it('more-owed is refused for a work item with no commit and without a reason; --clear takes it away; help names the new commands', async () => {
    await mk('nothing', 'build');
    await start();
    const none = await track(S!, 'more-owed', 'nothing', '--reason', 'x');
    expect(none.code).toBe(1);
    expect(none.err).toMatch(/no commit names nothing/);
    expect((await track(S!, 'more-owed', 'nothing', '--clear')).out).toMatch(/has no "more is owed" note/);
    expect((await track(S!, 'more-owed', 'nothing', '--reason', 'a', '--clear')).code).toBe(64);
    expect((await track(S!, 'help')).out + (await track(S!, 'help')).err).toMatch(/more-owed <slug> --reason/);
  });
});

/** A second (or third) scratch repository, named in the settings next to the first. */
function otherRepo(): Scratch {
  return scratchRepo({ 'README.md': 'other\n' }, 'chore: root');
}
const two = (R2: Scratch, R3?: Scratch) => [{ name: 'acme-app', path: R.dir }, { name: 'other', path: R2.dir }, ...(R3 ? [{ name: 'third', path: R3.dir }] : [])];

describe('review B2: a commit that no ref holds is never proof for A, and "brought in" is a fact of its own', () => {
  /** feat-2 has a Work commit made BEFORE feat-1 is merged (it waited for the gate); feat-2 is never merged. */
  function olderUnmergedThenMerge(work: string, into: Scratch = R): void {
    into.git('checkout', '-q', '-b', 'feat-2');
    into.commit(msg('feat(x): the part that waited', `Work: ${work}`), { 'src/two.ts': '2\n' });
    into.git('checkout', '-q', 'main');
    mergedBranch('feat-1', work, 1);
  }

  it('one repository: the older unmerged commit is counted as brought in (shown), the work is not released, and the line says how many', async () => {
    await mk('reform', 'build');
    await start();
    olderUnmergedThenMerge('reform');
    R.git('tag', 'v0.8.0');
    const d = await doctor();
    const f = (await facts()).facts.get('reform')!;
    expect(f.broughtIn).toBe(1);
    expect(f.unmerged).toBe(0);
    expect(f.tags).toEqual([]); // the commit of feat-2 is in no tag
    expect(f.releasable).toEqual([]);
    expect(await stageOf('reform')).toEqual({ stage: 'build', state: 'running' }); // and a typed stage is never touched by A
    // flip it to merged: A must still not release it
    await must(g, 'setStage', { id: 'reform', stage: 'merged' }, 'orchestrator');
    await sync();
    expect(await stageOf('reform')).toEqual({ stage: 'merged', state: 'running' });
    expect(await nChanges('work.autoRelease')).toBe(0);
    const line = list(d, 'work-merged-stage-behind').lines.find((l) => l.id === 'reform')!;
    expect(line.text).toMatch(/1 commit not in any release branch, older than the merge/);
    expect((await track(S!, 'show', 'reform')).out).toMatch(/1 commit not in any release branch, older than the merge/);
  });

  it('two repositories: a merge in one repository does not cover an older unmerged commit in the other', async () => {
    const R2 = otherRepo();
    await mk('both', 'build');
    await start({}, two(R2));
    // the commit in the other repository is made first (older), on a branch that is never merged
    R2.git('checkout', '-q', '-b', 'feat-o');
    R2.commit(msg('feat(x): other repository', 'Work: both'), { 'o.ts': '1\n' });
    R2.git('checkout', '-q', 'main');
    mergedBranch('feat-1', 'both', 1);
    R.git('tag', 'v0.8.0');
    const d = await doctor();
    const f = (await facts()).facts.get('both')!;
    expect(f.unmerged).toBe(1); // before the fix a merge in acme-app covered it
    expect(f.broughtIn).toBe(0);
    expect(list(d, 'work-merged-stage-behind').count).toBe(0);
    await must(g, 'setStage', { id: 'both', stage: 'merged' }, 'orchestrator');
    await sync();
    expect(await stageOf('both')).toEqual({ stage: 'merged', state: 'running' }); // the other repository has no tag: not released
  });
});

describe('review M1 and M2: the undo remembers the tags of the undo, and only a plain tag of the work\'s own release releases', () => {
  it('an undo is not reverted by a tag that already existed; a tag in a repository the work reaches later releases it again', async () => {
    const R2 = otherRepo();
    const R3 = otherRepo();
    await mk('multi', 'merged');
    await start({}, two(R2, R3));
    mergedBranch('feat-m', 'multi', 1);
    R.git('tag', 'v0.8.0');
    await sync();
    expect(await stageOf('multi')).toEqual({ stage: 'released', state: 'done' }); // only acme-app holds commits of it so far
    const n = Number((await changes(g)).find((c) => c['action'] === 'work.autoRelease')!['n']);
    // a second repository gets a commit of the work and its tag, AFTER the release and BEFORE the undo
    R2.commit(msg('feat(x): in the other repository', 'Work: multi'), { 'm.ts': '1\n' });
    R2.git('tag', 'v0.8.0');
    await sync();
    await must(g, 'undoAgentChange', { n }, 'owner');
    const plan = JSON.parse(String((await g.cypher(`MATCH (c:Change {n: $n}) RETURN c.undo AS u`, { n }))[0]!['u'])) as { tags: string[] };
    expect(plan.tags.sort()).toEqual(['acme-app:v0.8.0', 'other:v0.8.0']);
    await sync();
    await sync();
    expect(await stageOf('multi')).toEqual({ stage: 'merged', state: 'running' });
    expect(await nChanges('work.autoRelease')).toBe(1);
    // a tag that appears after the undo, in a repository that did not hold the work: the sync acts again, and names the new tag
    R3.commit(msg('feat(x): in the third', 'Work: multi'), { 't.ts': '1\n' });
    R3.git('tag', 'v0.8.0');
    await sync();
    expect(await stageOf('multi')).toEqual({ stage: 'released', state: 'done' });
    expect(await nChanges('work.autoRelease')).toBe(2);
  });

  it('a prerelease tag never releases work, and neither does the tag of another release than the work\'s own', async () => {
    await mk('rc-only', 'merged'); // release 0.8.0
    await mk('elsewhere', 'merged', { release: '0.7.1' });
    await start();
    mergedBranch('feat-rc', 'rc-only', 1);
    mergedBranch('feat-else', 'elsewhere', 1);
    R.git('tag', 'v0.8.0-rc1');
    await sync();
    expect(await stageOf('rc-only')).toEqual({ stage: 'merged', state: 'running' });
    R.git('tag', 'v0.8.0');
    await sync();
    expect(await stageOf('rc-only')).toEqual({ stage: 'released', state: 'done' });
    // v0.8.0 holds every commit of `elsewhere`, but it builds 0.7.1: the tag is a fact, not a release
    expect(await stageOf('elsewhere')).toEqual({ stage: 'merged', state: 'running' });
    const f = (await facts()).facts.get('elsewhere')!;
    expect([...f.tags].sort()).toEqual(['acme-app:v0.8.0', 'acme-app:v0.8.0-rc1']);
    expect(f.releasable).toEqual([]);
    expect((await track(S!, 'show', 'elsewhere')).out).toMatch(/every commit is in the tag v0\.8\.0.* \(the sync releases only from a tag of the work's own release/);
  });
});

describe('review M5: A at the edges', () => {
  it('dropped and archived work is not released; work at a stage past merged is; no commit, no release', async () => {
    await mk('gone', 'merged', { state: 'dropped' });
    await mk('shelved', 'merged');
    await g.cypher(`MATCH (w:Work {id: 'shelved'}) SET w.archived = true`);
    await mk('late', 'proof');
    await start();
    for (const w of ['gone', 'shelved', 'late']) mergedBranch(`feat-${w}`, w, 1);
    R.git('tag', 'v0.8.0');
    await sync();
    expect(await stageOf('gone')).toEqual({ stage: 'merged', state: 'dropped' });
    expect(await stageOf('shelved')).toEqual({ stage: 'merged', state: 'running' });
    expect(await stageOf('late')).toEqual({ stage: 'released', state: 'done' });
  });

  it('a work item with commits in two repositories is released only when both have the tag', async () => {
    const R2 = otherRepo();
    await mk('pair', 'merged');
    await start({}, two(R2));
    mergedBranch('feat-pair', 'pair', 1);
    R2.commit(msg('feat(x): other half', 'Work: pair'), { 'p.ts': '1\n' });
    R.git('tag', 'v0.8.0');
    await sync();
    expect(await stageOf('pair')).toEqual({ stage: 'merged', state: 'running' });
    R2.git('tag', 'v0.8.0');
    await sync();
    expect(await stageOf('pair')).toEqual({ stage: 'released', state: 'done' });
  });
});

describe('review M4: the doctor says what the sync will release, and a setting switches it off', () => {
  it('lists the work as information, never sets the exit code, and with auto_release false the sync leaves it alone', async () => {
    await mk('ready', 'merged');
    await start({ auto_release: false });
    mergedBranch('feat-ready', 'ready', 1);
    R.git('tag', 'v0.8.0');
    const d = await doctor();
    const l = list(d, 'work-will-release');
    expect(l.information).toBe(true);
    expect(l.lines.map((x) => x.id)).toEqual(['ready']);
    expect(l.lines[0]!.text).toMatch(/would be set to released, done, from tag v0\.8\.0/);
    // the information list adds nothing to the count that sets exit 5
    expect(d.total).toBe(d.lists.filter((x) => !x.information).reduce((n, x) => n + x.count, 0));
    expect(await stageOf('ready')).toEqual({ stage: 'merged', state: 'running' });
    expect(await nChanges('work.autoRelease')).toBe(0);
  });

  it('the settings file takes auto_release', () => {
    const dir = tmp('tracker-cfg-');
    const p = join(dir, 'c.json');
    writeFileSync(p, JSON.stringify({ next_w: 1, port: 4601, auto_release: false }));
    expect(loadConfig(p).auto_release).toBe(false);
  });
});

describe('review M3: stale words compare with the time the thing was settled', () => {
  it('an edit of an item does not make a note stale; a decision without a date, and A\'s own change, do not either; a dropped work item is worded dropped', async () => {
    await mk('reader', 'build');
    await mk('up-stream', 'build');
    await mk('drop-me', 'build');
    await start();
    const item = (await must(g, 'addItem', { title: 'An item', release: '0.8.0' })).id!;
    await must(g, 'ask', { title: 'Which design?', options: [{ key: 'a', text: 'A' }], recommendation: 'a', about: ['reader'] }, 'designer');
    await must(g, 'setItemStatus', { id: item, status: 'done' });
    await must(g, 'setStage', { id: 'up-stream', stage: 'merged' }, 'orchestrator');
    await must(g, 'answerDecision', { id: 'W140', answer: 'a' });
    await sleep(30);
    await must(g, 'addNote', { id: 'reader', section: 'next', text: `after ${item}, up-stream and W140; drop-me is out` }, 'builder-1');
    await sleep(30);
    // 1: everything was settled before the note: not stale, even when the item is edited later (that bumps `updated`)
    await g.cypher(`MATCH (i:Item {id: $id}) SET i.updated = datetime()`, { id: item });
    expect((await facts()).facts.get('reader')!.stale).toEqual([]);
    // 2: the sync releases up-stream (it bumps `updated` of the work): the note is still not stale
    mergedBranch('feat-up', 'up-stream', 1);
    R.git('tag', 'v0.8.0');
    await sync();
    expect(await stageOf('up-stream')).toEqual({ stage: 'released', state: 'done' });
    expect((await facts()).facts.get('reader')!.stale).toEqual([]);
    // 3: a decision with no date can never be said to be newer than a note
    await g.cypher(`MATCH (d:Decision {id: 'W140'}) REMOVE d.answeredAt`);
    expect((await facts()).facts.get('reader')!.stale).toEqual([]);
    // 4: a work item dropped after the note is worded "dropped"
    await sleep(30);
    await must(g, 'setStage', { id: 'drop-me', stage: 'build', state: 'dropped' }, 'orchestrator');
    const f = (await facts()).facts.get('reader')!;
    expect(f.stale).toHaveLength(1);
    expect(f.stale[0]!.refs.map((r) => `${r.id}:${r.what}`)).toEqual(['drop-me:dropped']);
    expect(f.stale[0]!.text).toMatch(/^names drop-me, dropped \d+ \w{3}$/);
  });
});

describe('review: the sync asks git for nothing it knows, and a git failure wipes nothing', () => {
  it('a second sync with nothing new starts no git process for the facts and reads no ref', async () => {
    await mk('quiet', 'merged');
    await start();
    mergedBranch('feat-quiet', 'quiet');
    R.git('tag', 'v0.8.0');
    await sync();
    const again = await syncGit(S!.srv.app);
    for (const r of again.reports) {
      expect(r.containment, r.repo).toBeDefined();
      expect(r.containment!.gitCalls, `git calls of the containment step of ${r.repo}`).toBe(0);
      expect(r.containment!.refs).toBe(0);
    }
  });

  it('a failed rev-list keeps what the commits held, names the ref in the result, and leaves the ref out of the cursor', async () => {
    await mk('keepme', 'merged');
    await start();
    mergedBranch('feat-keep', 'keepme');
    R.git('tag', 'v0.8.0');
    await sync();
    const rows = (): Promise<Record<string, unknown>[]> => g.cypher(`MATCH (c:Commit {workSlug: 'keepme'}) RETURN c.inRefs AS refs`);
    const before = await rows();
    expect(before.length).toBeGreaterThan(0);
    const failing = new (class extends GitRepo {
      override async tryRun(args: readonly string[], o = {}): Promise<string | null> {
        return args[0] === 'rev-list' ? null : super.tryRun(args, o);
      }
    })('acme-app', R.dir);
    const setting = reposOf(S!.srv.app.config)[0]!;
    const { listTips } = await import('../src/git/commits.ts');
    const { tips } = await listTips(failing);
    const report = await refreshContainment(S!.srv.app, failing, setting, tips, {}); // an empty cursor: every ref is "moved"
    expect(report.failed.sort()).toEqual(['refs/heads/main', 'refs/tags/v0.8.0']);
    expect(await rows()).toEqual(before); // nothing was taken off any commit
  });
});
