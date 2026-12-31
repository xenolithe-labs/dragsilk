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
  await checkouts(g);
});
afterAll(async () => g.close());

const bug = async (id: string) =>
  (await g.cypher(
    `MATCH (b:Bug {id: $id}) OPTIONAL MATCH (b)-[:HOLDS]->(r:Release)
     RETURN b.severity AS severity, b.status AS status, b.ownerSeverity AS owner, b.ownerReason AS reason, b.effectiveSeverity AS effective, b.severityPending AS pending, b.gone AS gone, collect(r.id) AS holds`,
    { id },
  ))[0]!;

describe('syncWorktrees', () => {
  it('records the checkouts, their branches and the releases they carry, and changes nothing the second time', async () => {
    const rows = await g.cypher(`MATCH (w:Worktree) OPTIONAL MATCH (w)-[:CHECKS_OUT]->(b) OPTIONAL MATCH (w)-[:CARRIES]->(r) RETURN w.id AS id, w.reference AS ref, w.refOrder AS o, b.id AS branch, r.id AS rel ORDER BY w.refOrder`);
    expect(rows).toEqual([
      { id: 'integrate-071', ref: true, o: 0, branch: 'integrate/0.7.1', rel: '0.7.1' },
      { id: 'integrate-080', ref: true, o: 1, branch: 'integrate/0.8.0', rel: '0.8.0' },
      { id: 'main', ref: true, o: 2, branch: 'main', rel: null },
    ]);
    const n = (await changes(g)).length;
    const again = await must(g, 'syncWorktrees', { worktrees: [{ id: 'integrate-071', path: '/acme/.claude/worktrees/integrate-071', reference: true, branch: 'integrate/0.7.1', release: '0.7.1' }] }, 'bug sync');
    expect(again.change).toBeNull();
    expect((await changes(g)).length).toBe(n);
  });
  it('refuses a worktree id that is a path', async () => {
    await refused(g, 'syncWorktrees', { worktrees: [{ id: '../x', reference: false }] }, /is not a plain folder name/, 'bug sync');
  });
});

describe('syncBugs', () => {
  it('creates bugs, derives effectiveSeverity and HOLDS, and a second identical sync changes nothing', async () => {
    const d = await syncBugs(g, [bugFile('BUG-20261203-a', { severity: 'blocker' }), bugFile('BUG-20261203-b', { severity: 'minor' }), bugFile('BUG-20261203-c', { severity: 'unknown' })]);
    expect(d.change!.summary).toBe('bug sync: 3 new, 0 changed, 0 gone');
    expect(d.message).toBe('3 checked, 3 new, 0 changed, 0 gone');
    expect(await bug('BUG-20261203-a')).toMatchObject({ effective: 'blocker', pending: false, holds: ['0.7.1'] });
    expect(await bug('BUG-20261203-b')).toMatchObject({ effective: 'minor', holds: [] });
    expect(await bug('BUG-20261203-c')).toMatchObject({ effective: 'unknown', holds: ['0.7.1'] });
    const n = (await changes(g)).length;
    const again = await syncBugs(g, [bugFile('BUG-20261203-a', { severity: 'blocker' }), bugFile('BUG-20261203-b', { severity: 'minor' }), bugFile('BUG-20261203-c', { severity: 'unknown' })]);
    expect(again.change).toBeNull();
    expect((await changes(g)).length).toBe(n);
    const kinds = await g.cypher(`MATCH (c:Change {action: 'bug.sync'}) RETURN c.kind AS kind`);
    expect(kinds).toEqual([{ kind: 'sync' }]);
  });

  it('follows a checkout: fixed in one checkout and open in the other holds only the other release', async () => {
    await syncBugs(g, [
      bugFile('BUG-20261203-a', {
        severity: 'blocker',
        seenIn: [
          { worktree: 'integrate-071', severity: 'blocker', status: 'fixed' },
          { worktree: 'integrate-080', severity: 'blocker', status: 'open' },
        ],
      }),
    ]);
    expect((await bug('BUG-20261203-a')).holds).toEqual(['0.8.0']);
    // the file changes: now fixed everywhere, so nothing is held
    await syncBugs(g, [bugFile('BUG-20261203-a', { severity: 'blocker', status: 'fixed', fixedIn: '0.8.0', seenIn: [{ worktree: 'integrate-080', severity: 'blocker', status: 'fixed' }] })], 'r2');
    expect(await bug('BUG-20261203-a')).toMatchObject({ status: 'fixed', holds: [] });
  });

  it('marks bugs seen in no batch of a complete run as gone, and brings them back', async () => {
    await syncBugs(g, [bugFile('BUG-20261203-a', { severity: 'blocker' }), bugFile('BUG-20261203-b')]);
    const d = await syncBugs(g, [bugFile('BUG-20261203-b')], 'r2', true);
    expect(d.change!.summary).toBe('bug sync: 0 new, 0 changed, 1 gone');
    expect(await bug('BUG-20261203-a')).toMatchObject({ gone: true, holds: [] });
    await syncBugs(g, [bugFile('BUG-20261203-a', { severity: 'blocker' }), bugFile('BUG-20261203-b')], 'r3', true);
    expect(await bug('BUG-20261203-a')).toMatchObject({ gone: false, holds: ['0.7.1'] });
  });

  it('two batches of one run: the last one (complete) decides what is gone', async () => {
    await syncBugs(g, [bugFile('BUG-20261203-a'), bugFile('BUG-20261203-b'), bugFile('BUG-20261203-c')], 'r1');
    await syncBugs(g, [bugFile('BUG-20261203-a')], 'r2', false);
    expect((await bug('BUG-20261203-b')).gone).toBe(false);
    await syncBugs(g, [bugFile('BUG-20261203-b')], 'r2', true);
    expect(await bug('BUG-20261203-c')).toMatchObject({ gone: true });
    expect(await bug('BUG-20261203-a')).toMatchObject({ gone: false });
  });

  it('keeps the owner judgement when the file changes, and records problems and the sync time for health', async () => {
    await syncBugs(g, [bugFile('BUG-20261203-a', { severity: 'major' })]);
    await must(g, 'setBugSeverity', { id: 'BUG-20261203-a', severity: 'minor', reason: 'rare' });
    const d = await must(g, 'syncBugs', { bugs: [bugFile('BUG-20261203-a', { severity: 'blocker', title: 'New title' })], run: 'r2', complete: true, problems: ['BUG-x.md: no area'] }, 'bug sync');
    expect(d.change!.summary).toBe('bug sync: 0 new, 1 changed, 0 gone');
    expect(await bug('BUG-20261203-a')).toMatchObject({ severity: 'blocker', owner: 'minor', effective: 'minor', pending: true });
    const h = await g.gql('{ health { database bugSyncAt bugSyncProblems } }');
    expect(h.errors).toBeUndefined();
    expect(h.data!['health']).toMatchObject({ database: true, bugSyncProblems: ['BUG-x.md: no area'] });
  });

  it('refuses a bad severity, a bad id and a bug listed twice, writing nothing', async () => {
    await refused(g, 'syncBugs', { bugs: [bugFile('BUG-20261203-a', { severity: 'huge' })], run: 'r' }, /severity "huge" is not valid/, 'bug sync');
    await refused(g, 'syncBugs', { bugs: [bugFile('../etc')], run: 'r' }, /is not a bug id/, 'bug sync');
    await refused(g, 'syncBugs', { bugs: [bugFile('BUG-20261203-a'), bugFile('BUG-20261203-a')], run: 'r' }, /listed twice/, 'bug sync');
    expect((await g.cypher(`MATCH (b:Bug) RETURN count(b) AS n`))[0]!['n']).toBe(0);
  });
});

describe('setBugSeverity', () => {
  beforeEach(async () => {
    await syncBugs(g, [bugFile('BUG-20261203-a', { severity: 'blocker' }), bugFile('BUG-20261203-b', { severity: 'minor' })]);
  });

  it('sets the owner severity, derives the fields, and the Change names who and what', async () => {
    const d = await must(g, 'setBugSeverity', { id: 'BUG-20261203-a', severity: 'minor', reason: 'Only on Linux' });
    expect(d.change!.summary).toBe('owner set the severity of BUG-20261203-a to minor (was blocker): Only on Linux');
    expect(await bug('BUG-20261203-a')).toMatchObject({ severity: 'blocker', owner: 'minor', reason: 'Only on Linux', effective: 'minor', pending: true, holds: [] });
    const c = await g.cypher(`MATCH (c:Change {id: $id})-[:CHANGED]->(t:Bug) MATCH (c)-[:MADE_BY]->(o:Owner) RETURN t.id AS bug, o.id AS owner, c.from AS from, c.to AS to`, { id: d.change!.id });
    expect(c).toEqual([{ bug: 'BUG-20261203-a', owner: 'owner', from: 'blocker', to: 'minor' }]);
  });

  it('raising the severity of a minor bug makes it hold the release; undo takes it away again', async () => {
    expect((await bug('BUG-20261203-b')).holds).toEqual([]);
    const d = await must(g, 'setBugSeverity', { id: 'BUG-20261203-b', severity: 'blocker' });
    expect(await bug('BUG-20261203-b')).toMatchObject({ effective: 'blocker', pending: true, holds: ['0.7.1'] });
    await must(g, 'undo', { ownerN: d.change!.ownerN });
    expect(await bug('BUG-20261203-b')).toMatchObject({ owner: null, effective: 'minor', pending: false, holds: [] });
  });

  it('undo restores an earlier owner severity, not just none', async () => {
    await must(g, 'setBugSeverity', { id: 'BUG-20261203-a', severity: 'major', reason: 'lowered' });
    const second = await must(g, 'setBugSeverity', { id: 'BUG-20261203-a', severity: 'minor', reason: 'lower still' });
    await must(g, 'undo', { ownerN: second.change!.ownerN });
    expect(await bug('BUG-20261203-a')).toMatchObject({ owner: 'major', reason: 'lowered', effective: 'major' });
  });

  it('asks for a reason when a known severity is lowered, not otherwise', async () => {
    expect(await refused(g, 'setBugSeverity', { id: 'BUG-20261203-a', severity: 'major' }, 'a reason is needed when the severity is lowered (it was blocker, you chose major)')).toBe('REFUSED');
    await must(g, 'setBugSeverity', { id: 'BUG-20261203-b', severity: 'blocker' });
    expect((await bug('BUG-20261203-a')).owner).toBe(null);
  });

  it('refuses an unknown bug, a bad severity and a non-bug id', async () => {
    expect(await refused(g, 'setBugSeverity', { id: 'BUG-20261203-zzz', severity: 'minor', reason: 'x' }, 'unknown bug "BUG-20261203-zzz"')).toBe('NOT_FOUND');
    await refused(g, 'setBugSeverity', { id: 'BUG-20261203-a', severity: 'huge' }, /Value "huge" does not exist in "Severity" enum/);
    await refused(g, 'setBugSeverity', { id: 'I-001', severity: 'minor' }, /unknown item "I-001"/);
  });
});
