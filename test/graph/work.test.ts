import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openGraph, reset, type Graph } from './helper.ts';
import { bugFile, changes, checkouts, must, refused, releases, syncBugs } from './kit.ts';

let g: Graph;
beforeAll(() => {
  g = openGraph();
});
beforeEach(async () => {
  await reset(g.driver);
  await releases(g);
});
afterAll(async () => g.close());

const work = async (id: string) =>
  (await g.cypher(
    `MATCH (w:Work {id: $id}) OPTIONAL MATCH (w)-[:AT_STAGE]->(s:Stage) OPTIONAL MATCH (w)-[:FOR_RELEASE]->(r) OPTIONAL MATCH (w)-[:BUILDS]->(i)
     RETURN w.uid AS uid, w.stage AS stage, w.state AS state, w.waitingOn AS on, w.waitingNote AS waitNote, w.model AS model, w.brief AS brief, w.plan AS plan, w.next AS next,
            collect(DISTINCT s.id) AS stages, r.id AS release, i.id AS item, w.claimedAt IS NOT NULL AS claimed`,
    { id },
  ))[0]!;
const notes = async (id: string) => g.cypher(`MATCH (n:Note)-[:NOTE_ON]->(:Work {id: $id}) RETURN n.kind AS kind, n.text AS text, n.by AS by ORDER BY n.id`, { id });

describe('newWork and claimWork', () => {
  it('creates work at the brief stage with both the property and the edge, for a release and an item', async () => {
    await must(g, 'addItem', { title: 'The item', release: '0.8.0' });
    const d = await must(g, 'newWork', { id: 'slice-a', title: 'Slice A', release: '0.8.0', item: 'I-001' }, 'orchestrator');
    expect(d.id).toBe('slice-a');
    expect(d.change!.summary).toBe('new work slice-a (builds I-001)');
    expect(await work('slice-a')).toMatchObject({ uid: 'work:slice-a', stage: 'brief', stages: ['brief'], state: 'running', release: '0.8.0', item: 'I-001' });
  });

  it('refuses a bad slug, a repeat, an unknown release or item and a bad --from', async () => {
    await must(g, 'newWork', { id: 'slice-a', title: 'A', release: '0.8.0' }, 'orchestrator');
    await refused(g, 'newWork', { id: 'Slice A', title: 'A', release: '0.8.0' }, /is not a slug/, 'orchestrator');
    await refused(g, 'newWork', { id: 'slice-a', title: 'A', release: '0.8.0' }, 'work item "slice-a" already exists', 'orchestrator');
    await refused(g, 'newWork', { id: 'slice-b', title: 'A', release: '9.9' }, 'unknown release "9.9"', 'orchestrator');
    await refused(g, 'newWork', { id: 'slice-b', title: 'A', release: '0.8.0', item: 'I-404' }, '--item "I-404": unknown item', 'orchestrator');
    await refused(g, 'newWork', { id: 'slice-b', title: 'A', release: '0.8.0', from: 'zzz' }, '--from "zzz" is not a BUG- or I- id', 'orchestrator');
    expect((await g.cypher(`MATCH (w:Work) RETURN count(w) AS n`))[0]!['n']).toBe(1);
  });

  it('claims: agent, model, branch, worktree, state running, and a log note', async () => {
    await must(g, 'newWork', { id: 'slice-a', title: 'A', release: '0.8.0' }, 'orchestrator');
    await must(g, 'setStage', { id: 'slice-a', stage: 'design', state: 'waiting', on: 'owner', note: 'W140' }, 'orchestrator');
    const d = await must(g, 'claimWork', { id: 'slice-a', agent: 'builder-9', model: 'opus', branch: 'feat/a', worktree: 'wt-a' }, 'builder-9');
    expect(d.change!.summary).toBe('builder-9 claimed slice-a');
    expect(await work('slice-a')).toMatchObject({ state: 'running', on: null, waitNote: null, model: 'opus', claimed: true });
    const r = await g.cypher(
      `MATCH (w:Work {id: 'slice-a'}) OPTIONAL MATCH (w)-[:WORKED_BY]->(a) OPTIONAL MATCH (w)-[:ON_BRANCH]->(b) OPTIONAL MATCH (w)-[:IN_WORKTREE]->(t) RETURN a.id AS agent, a.model AS model, b.id AS branch, t.id AS wt, t.reference AS ref`,
    );
    expect(r[0]).toEqual({ agent: 'builder-9', model: 'opus', branch: 'feat/a', wt: 'wt-a', ref: false });
    expect((await notes('slice-a')).at(-1)).toEqual({ kind: 'log', text: 'claimed', by: 'builder-9' });
  });
});

describe('setStage', () => {
  beforeEach(async () => {
    await must(g, 'newWork', { id: 'slice-a', title: 'A', release: '0.8.0' }, 'orchestrator');
  });

  it('moves the stage property and the AT_STAGE edge together, always exactly one edge', async () => {
    for (const stage of ['design', 'design-review', 'build', 'build', 'review']) {
      await must(g, 'setStage', { id: 'slice-a', stage }, 'builder-9');
      expect(await work('slice-a')).toMatchObject({ stage, stages: [stage] });
    }
    expect((await g.cypher(`MATCH (:Work {id: 'slice-a'})-[r:AT_STAGE]->() RETURN count(r) AS n`))[0]!['n']).toBe(1);
  });

  it('waiting needs --on; --on goes only with waiting; leaving waiting clears it; the log says what happened', async () => {
    await refused(g, 'setStage', { id: 'slice-a', stage: 'design', state: 'waiting' }, 'state waiting needs --on owner|agent|machine', 'builder-9');
    await refused(g, 'setStage', { id: 'slice-a', stage: 'design', state: 'running', on: 'owner' }, '--on only goes with --state waiting', 'builder-9');
    await refused(g, 'setStage', { id: 'slice-a', stage: 'nowhere' }, /stage "nowhere" is not one of: brief, design/, 'builder-9');
    const d = await must(g, 'setStage', { id: 'slice-a', stage: 'design', on: 'owner', note: 'W140 (Peek)' }, 'builder-9');
    expect(d.change!.summary).toBe('slice-a moved to design: W140 (Peek)');
    expect(await work('slice-a')).toMatchObject({ state: 'waiting', on: 'owner', waitNote: 'W140 (Peek)' });
    await must(g, 'setStage', { id: 'slice-a', stage: 'build' }, 'builder-9');
    expect(await work('slice-a')).toMatchObject({ state: 'running', on: null, waitNote: null });
    expect((await notes('slice-a')).map((n) => n['text'])).toContain('stage design, waiting on owner: W140 (Peek)');
  });
});

describe('checks, reviews, notes, bugs, hand back', () => {
  beforeEach(async () => {
    await must(g, 'newWork', { id: 'slice-a', title: 'A', release: '0.8.0' }, 'orchestrator');
  });

  it('one Check node per name: a later result replaces it, not-run stays visible', async () => {
    await must(g, 'recordCheck', { id: 'slice-a', name: 'gates', result: 'fail', note: 'rc=1' }, 'b');
    const d = await must(g, 'recordCheck', { id: 'slice-a', name: 'gates', result: 'pass', note: 'rc=0' }, 'b');
    expect(d.change!.summary).toBe('slice-a: gates pass (rc=0)');
    await must(g, 'recordCheck', { id: 'slice-a', name: 'e2e', result: 'not-run' }, 'b');
    const rows = await g.cypher(`MATCH (c:Check)-[:RAN_FOR]->(:Work {id: 'slice-a'}) RETURN c.name AS name, c.result AS result, c.note AS note ORDER BY c.name`);
    expect(rows).toEqual([{ name: 'e2e', result: 'not-run', note: '' }, { name: 'gates', result: 'pass', note: 'rc=0' }]);
    await refused(g, 'recordCheck', { id: 'slice-a', name: 'x', result: 'maybe' }, /result "maybe" is not one of: pass, fail, not-run/, 'b');
  });

  it('records reviews and notes: brief, plan and next replace; deviation, report and log add dated notes', async () => {
    const r = await must(g, 'recordReview', { id: 'slice-a', kind: 'design', verdict: 'approved with two changes', file: 'docs/review.md' }, 'b');
    expect(r.change!.summary).toBe('slice-a: design review: approved with two changes');
    expect((await g.cypher(`MATCH (r:Review)-[:REVIEWED]->(:Work {id: 'slice-a'}) RETURN r.kind AS k, r.verdict AS v, r.file AS f`))[0]).toEqual({ k: 'design', v: 'approved with two changes', f: 'docs/review.md' });
    await must(g, 'addNote', { id: 'slice-a', section: 'brief', text: 'First brief' }, 'b');
    await must(g, 'addNote', { id: 'slice-a', section: 'brief', text: 'Second brief' }, 'b');
    await must(g, 'addNote', { id: 'slice-a', section: 'plan', text: 'The plan' }, 'b');
    await must(g, 'addNote', { id: 'slice-a', section: 'next', text: 'Next: review' }, 'b');
    await must(g, 'addNote', { id: 'slice-a', section: 'deviation', text: 'Owner, please look' }, 'b');
    const rep = await must(g, 'addNote', { id: 'slice-a', section: 'report', text: 'Done: 12 files' }, 'b');
    expect(rep.change!.summary).toBe('slice-a: report note (14 characters)');
    await must(g, 'addNote', { id: 'slice-a', section: 'log', text: 'a line' }, 'b');
    expect(await work('slice-a')).toMatchObject({ brief: 'Second brief', plan: 'The plan', next: 'Next: review' });
    expect((await notes('slice-a')).map((n) => `${n['kind']}: ${n['text']}`).sort()).toEqual(['deviation: Owner, please look', 'log: a line', 'report: Done: 12 files']);
    await refused(g, 'addNote', { id: 'slice-a', section: 'story', text: 'x' }, /note kind "story" is not one of/, 'b');
    await refused(g, 'addNote', { id: 'slice-a', section: 'log', text: '   ' }, '"text" must not be empty', 'b');
  });

  it('links a bug the work found once; a repeat changes nothing; an unknown bug says the sync has not read it', async () => {
    await checkouts(g);
    await syncBugs(g, [bugFile('BUG-20261203-a')]);
    const d = await must(g, 'linkBug', { id: 'slice-a', bug: 'BUG-20261203-a' }, 'b');
    expect(d.change!.summary).toBe('slice-a: logged BUG-20261203-a');
    expect((await g.cypher(`MATCH (b:Bug)-[:FOUND_BY]->(:Work {id: 'slice-a'}) RETURN b.id AS id`))[0]!['id']).toBe('BUG-20261203-a');
    const again = await must(g, 'linkBug', { id: 'slice-a', bug: 'BUG-20261203-a' }, 'b');
    expect(again.change).toBeNull();
    // a bug the sync has not read yet (the agent just wrote its file): a placeholder that the sync completes, the link stays
    const early = await must(g, 'linkBug', { id: 'slice-a', bug: 'BUG-20261203-early' }, 'b');
    expect(early.message).toContain('placeholder');
    expect((await g.cypher(`MATCH (b:Bug {id: 'BUG-20261203-early'})-[:FOUND_BY]->(:Work {id: 'slice-a'}) RETURN b.stub AS stub, b.title AS t, b.effectiveSeverity AS e`))[0]).toEqual({ stub: true, t: 'BUG-20261203-early', e: 'unknown' });
    await syncBugs(g, [bugFile('BUG-20261203-a'), bugFile('BUG-20261203-early', { severity: 'minor' })], 'r2');
    expect((await g.cypher(`MATCH (b:Bug {id: 'BUG-20261203-early'})-[:FOUND_BY]->(:Work {id: 'slice-a'}) RETURN b.stub AS stub, b.title AS t, b.effectiveSeverity AS e`))[0]).toEqual({ stub: null, t: 'Title of BUG-20261203-early', e: 'minor' });
    await refused(g, 'linkBug', { id: 'slice-a', bug: 'not-a-bug' }, /is not a bug id/, 'b');
  });

  it('hands back: waiting on the agent, a report and a log note', async () => {
    const d = await must(g, 'handBack', { id: 'slice-a', summary: 'built and checked', report: '/tmp/report.md' }, 'builder-9');
    expect(d.change!.summary).toBe('slice-a handed back: built and checked');
    expect(await work('slice-a')).toMatchObject({ state: 'waiting', on: 'agent', waitNote: 'handed back: built and checked' });
    const ns = await notes('slice-a');
    expect(ns.find((n) => n['kind'] === 'report')!['text']).toBe('built and checked\n\nReport file: /tmp/report.md');
    expect(ns.find((n) => n['kind'] === 'log')!['text']).toBe('handed back: built and checked');
  });

  it('every agent change is a Change by that agent (kind agent), chained in order, with no owner number', async () => {
    await must(g, 'setStage', { id: 'slice-a', stage: 'design' }, 'builder-9');
    await must(g, 'recordCheck', { id: 'slice-a', name: 'x', result: 'pass' }, 'builder-9');
    const cs = await changes(g);
    expect(cs.map((c) => [c['n'], c['kind'], c['ownerN'], c['by']])).toEqual([[1, 'agent', null, 'orchestrator'], [2, 'agent', null, 'builder-9'], [3, 'agent', null, 'builder-9']]);
    const chain = await g.cypher(`MATCH p = (:Change {n: 1})-[:NEXT*2]->(:Change {n: 3}) RETURN length(p) AS len`);
    expect(chain).toEqual([{ len: 2 }]);
    const agents = await g.cypher(`MATCH (:Change)-[m:MADE_BY]->(a:Agent) RETURN DISTINCT a.id AS id, m.at IS NOT NULL AS dated ORDER BY a.id`);
    expect(agents).toEqual([{ id: 'builder-9', dated: true }, { id: 'orchestrator', dated: true }]);
  });
});
