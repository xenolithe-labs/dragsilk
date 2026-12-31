import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openGraph, reset, type Graph } from './helper.ts';
import { bugFile, checkouts, must, refused, releases, syncBugs } from './kit.ts';

let g: Graph;
let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'tracker-evidence-'));
  mkdirSync(dir, { recursive: true });
  for (const f of ['shot.png', 'rec.mp4', 'report.md', 'second.png']) writeFileSync(join(dir, f), 'x');
  g = openGraph(dir);
});
beforeEach(async () => {
  await reset(g.driver);
  await releases(g);
  await must(g, 'newWork', { id: 'slice8', title: 'Slice 8', release: '0.8.0' }, 'orchestrator');
  await must(g, 'addItem', { title: 'An item', release: '0.8.0' });
  await must(g, 'ask', { title: 'Which?', options: [{ key: 'a', text: 'A' }, { key: 'b', text: 'B' }] }, 'designer');
});
afterAll(async () => {
  await g.close();
  rmSync(dir, { recursive: true, force: true });
});

const shows = async (id: string): Promise<string[]> => (await g.cypher(`MATCH (:Evidence {id: $id})-[:SHOWS]->(t:Record) RETURN t.uid AS uid ORDER BY t.uid`, { id })).map((r) => String(r['uid']));

describe('addEvidence', () => {
  it('records a file for work, item and decision; numbers E-0001...; the owner one is a change with an owner number', async () => {
    const a = await must(g, 'addEvidence', { file: 'shot.png', kind: 'picture', title: 'The board', bytes: 123, links: ['slice8', 'I-001'] });
    expect(a.id).toBe('E-0001');
    expect(a.change).toMatchObject({ ownerN: 2, summary: 'owner added evidence E-0001 "The board" to slice8, I-001' });
    expect(await shows('E-0001')).toEqual(['item:I-001', 'work:slice8']);
    const row = (await g.cypher(`MATCH (e:Evidence {id: 'E-0001'}) RETURN e.uid AS uid, e.file AS file, e.kind AS kind, e.bytes AS bytes, e.addedBy AS by, e.at IS NOT NULL AS at`))[0]!;
    expect(row).toEqual({ uid: 'evidence:E-0001', file: 'shot.png', kind: 'picture', bytes: 123, by: 'owner', at: true });
    const b = await must(g, 'addEvidence', { file: 'rec.mp4', kind: 'video', links: [] }, 'builder-9');
    expect(b.id).toBe('E-0002');
    expect(b.change!.ownerN).toBeNull();
    expect((await g.cypher(`MATCH (e:Evidence {id: 'E-0002'}) RETURN e.title AS t`))[0]!['t']).toBe('rec.mp4');
    const touched = await g.cypher(`MATCH (:Change {id: $id})-[:CHANGED]->(t) RETURN t.uid AS uid ORDER BY uid`, { id: a.change!.id });
    expect(touched.map((t) => t['uid'])).toEqual(['evidence:E-0001', 'item:I-001', 'work:slice8']);
  });

  it('puts a picture under one option of a decision and also on the decision', async () => {
    const d = await must(g, 'addEvidence', { file: 'shot.png', kind: 'picture', links: ['W140'], option: 'a' });
    expect(await shows(d.id!)).toEqual(['decision:W140', 'option:W140/a']);
    const viaId = await must(g, 'addEvidence', { file: 'second.png', kind: 'picture', links: ['W140/b'] });
    expect(await shows(viaId.id!)).toEqual(['decision:W140', 'option:W140/b']);
    const read = await g.gql(`{ options(where: {id: {eq: "W140/a"}}) { key evidence { id file } } }`);
    expect(read.errors).toBeUndefined();
    expect(read.data!['options']).toEqual([{ key: 'a', evidence: [{ id: 'E-0001', file: 'shot.png' }] }]);
  });

  it('refuses what cannot be recorded, and writes nothing (not even a number)', async () => {
    await refused(g, 'addEvidence', { file: 'shot.png', kind: 'picture', links: ['W140'], option: 'z' }, 'W140 has no option "z" (options: a, b)');
    await refused(g, 'addEvidence', { file: 'shot.png', kind: 'picture', links: [], option: 'a' }, 'an option picture needs exactly one decision among "links" (the one the option belongs to)');
    await refused(g, 'addEvidence', { file: 'shot.png', kind: 'picture', links: ['nowhere'] }, 'unknown record "nowhere"');
    await refused(g, 'addEvidence', { file: 'shot.png', kind: 'photo', links: [] }, /kind "photo" is not one of: picture, video, report, other/);
    await refused(g, 'addEvidence', { file: '../etc/passwd', kind: 'report', links: [] }, /is not a plain file name/);
    await refused(g, 'addEvidence', { file: 'a/b.png', kind: 'picture', links: [] }, /is not a plain file name/);
    await refused(g, 'addEvidence', { file: 'missing.png', kind: 'picture', links: [] }, 'the file "missing.png" is not in the evidence folder');
    await refused(g, 'addEvidence', { file: 'shot.png', kind: 'picture', links: ['E-0009'] }, /unknown evidence "E-0009"/);
    expect((await g.cypher(`MATCH (e:Evidence) RETURN count(e) AS n`))[0]!['n']).toBe(0);
    expect((await g.cypher(`MATCH (c:Counter {id: 'evidence'}) RETURN c.value AS v`))[0]!['v']).toBe(0);
  });

  it('a move or a rename by the owner can be undone until it is picked up; an agent edit has nothing to undo', async () => {
    const d = await must(g, 'addEvidence', { file: 'shot.png', kind: 'picture', title: 'Old name', links: ['slice8'] });
    const mv = await must(g, 'editEvidence', { id: d.id, links: ['I-001'], title: 'New name' });
    expect(await shows(d.id!)).toEqual(['item:I-001']);
    await must(g, 'undo', { ownerN: mv.change!.ownerN });
    expect(await shows(d.id!)).toEqual(['work:slice8']);
    expect((await g.cypher(`MATCH (e:Evidence {id: $id}) RETURN e.title AS t`, { id: d.id }))[0]!['t']).toBe('Old name');
    const agent = await must(g, 'editEvidence', { id: d.id, title: 'By an agent' }, 'builder-9');
    expect(agent.change!.ownerN).toBeNull();
  });

  it('cannot be undone from the page, with the old explanation', async () => {
    const d = await must(g, 'addEvidence', { file: 'shot.png', kind: 'picture', links: ['slice8'] });
    await refused(g, 'undo', { ownerN: d.change!.ownerN }, 'Added evidence cannot be undone from the page.');
  });
});

describe('editing and linking', () => {
  beforeEach(async () => {
    await must(g, 'addEvidence', { file: 'shot.png', kind: 'picture', title: 'Old', links: ['slice8'] });
  });

  it('edits the title and replaces the links; says what changed; refuses nothing-to-change', async () => {
    const d = await must(g, 'editEvidence', { id: 'E-0001', title: 'New', links: ['I-001'] });
    expect(d.change!.summary).toBe('owner changed title and links of evidence E-0001');
    expect(await shows('E-0001')).toEqual(['item:I-001']);
    expect((await g.cypher(`MATCH (e:Evidence {id: 'E-0001'}) RETURN e.title AS t`))[0]!['t']).toBe('New');
    await refused(g, 'editEvidence', { id: 'E-0001', title: 'New' }, 'nothing to change');
    const touched = await g.cypher(`MATCH (:Change {id: $id})-[:CHANGED]->(t) RETURN t.uid AS uid ORDER BY uid`, { id: d.change!.id });
    expect(touched.map((t) => t['uid'])).toEqual(['evidence:E-0001', 'item:I-001', 'work:slice8']);
  });

  it('links one file to more records, and unlinking a decision also takes its option pictures off', async () => {
    await must(g, 'linkEvidence', { id: 'E-0001', targets: ['W140/a'] }, 'builder-9');
    expect(await shows('E-0001')).toEqual(['decision:W140', 'option:W140/a', 'work:slice8']);
    const u = await must(g, 'unlinkEvidence', { id: 'E-0001', targets: ['W140'] }, 'builder-9');
    expect(u.change!.summary).toContain('unlinked evidence E-0001 from');
    expect(await shows('E-0001')).toEqual(['work:slice8']);
    const again = await must(g, 'unlinkEvidence', { id: 'E-0001', targets: ['W140'] }, 'builder-9');
    expect(again.change).toBeNull();
    await refused(g, 'linkEvidence', { id: 'E-0001', targets: ['E-0001'] }, /is evidence: evidence links to records, not to other evidence/, 'builder-9');
  });
});

describe('comments', () => {
  it('comments on work, an item, a decision, a bug and a release; not on evidence; not undoable', async () => {
    await checkouts(g);
    await syncBugs(g, [bugFile('BUG-20261203-a')]);
    for (const id of ['slice8', 'I-001', 'W140', 'BUG-20261203-a']) {
      const d = await must(g, 'comment', { id, text: `  about ${id}  ` });
      expect(d.change!.summary).toBe(`owner commented on ${id}: about ${id}`);
    }
    const rows = await g.cypher(`MATCH (c:Comment)-[:COMMENT_ON]->(t:Record) RETURN t.uid AS uid, c.text AS text, c.by AS by, c.at IS NOT NULL AS at ORDER BY t.uid`);
    expect(rows.map((r) => r['uid'])).toEqual(['bug:BUG-20261203-a', 'decision:W140', 'item:I-001', 'work:slice8']);
    expect(rows[0]).toMatchObject({ text: 'about BUG-20261203-a', by: 'owner', at: true });
    expect((await must(g, 'comment', { id: '0.8.0', text: 'on the release' })).change!.summary).toBe('owner commented on 0.8.0: on the release');
    await must(g, 'addEvidence', { file: 'shot.png', kind: 'picture', title: 'A picture', bytes: 5, links: ['slice8'] });
    expect((await g.cypher(`MATCH (e:Evidence {id: 'E-0001'}) RETURN count(e) AS n`))[0]!['n']).toBe(1); // it exists: the refusal is about comments, not about an unknown id
    await refused(g, 'comment', { id: 'E-0001', text: 'x' }, 'cannot comment on E-0001: comments go on work, items, initiatives, decisions, releases and bugs');
    await refused(g, 'comment', { id: 'slice8', text: ' ' }, '"text" must not be empty');
    const last = await must(g, 'comment', { id: 'slice8', text: 'one more' });
    await refused(g, 'undo', { ownerN: last.change!.ownerN }, 'A comment cannot be undone from the page. Add another comment to say it was a mistake.');
  });
});
