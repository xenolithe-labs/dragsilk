// Comments "also about" and bug pictures (design note 2.4, 2.5, 10.3; build spec 3.4): ids with a prefix in the text link
// at once and can be removed, links by hand, undo, release comments, a comment on a decision leaves it open and reaches
// the feed, picture roles and the warning for a bug about something on screen with no picture.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runQuery } from '../src/cli/client.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { call, must, refused, releases } from './graph/kit.ts';
import { bugText, cleanup, putBug, startTestServer, tmp, track, type TestServer } from './helpers.ts';
import { scratchRepo } from './git-fixture.ts';

const BUG = 'BUG-20261201-one-thing';
const BUG2 = 'BUG-20261202-other-thing';
let g: Graph;
let S: TestServer | null = null;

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
});

const rows = (cypher: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>[]> => g.cypher(cypher, params);
const also = async (cm: string): Promise<string[]> => (await rows(`MATCH (:Comment {id: $id})-[r:ALSO_ABOUT]->(t:Record) WHERE coalesce(r.removed, false) = false RETURN t.id AS id, r.source AS s ORDER BY t.id`, { id: cm })).map((r) => `${r['id']}|${r['s']}`);

async function world(): Promise<{ item: string; initiative: string }> {
  await must(g, 'addItem', { title: 'The item', release: '0.8.0' });
  const item = (await rows(`MATCH (i:Item) RETURN i.id AS id`))[0]!['id'] as string;
  const initiative = (await must(g, 'newInitiative', { title: 'The initiative', items: [item] })).id!;
  await g.cypher(`CREATE (:Bug:Record {id: $b, uid: 'bug:' + $b, title: 'A bug', status: 'open', severity: 'major', effectiveSeverity: 'major', kind: 'product', area: 'app'})`, { b: BUG });
  await g.cypher(`CREATE (:Bug:Record {id: $b, uid: 'bug:' + $b, title: 'Another bug', status: 'open', severity: 'major', effectiveSeverity: 'major', kind: 'product', area: 'app'})`, { b: BUG2 });
  return { item, initiative };
}

describe('also about', () => {
  it('ids with a prefix in the text link at once (source text); a release name, a slug and an unknown id do not; the comment is written on one record and shows on the others', async () => {
    const { item, initiative } = await world();
    await must(g, 'newWork', { id: 'slice-one', title: 'Slice one', item });
    const cm = (await must(g, 'comment', { id: BUG, text: `See ${item}, ${initiative}, ${BUG2}, 0.8.0, slice-one and BUG-20269999-nope.` }, 'builder')).id!;
    expect(await also(cm)).toEqual([`${BUG2}|text`, `${initiative}|text`, `${item}|text`].sort());
    expect(await rows(`MATCH (c:Comment {id: $id}) RETURN c:Record AS rec, c.uid AS uid`, { id: cm })).toEqual([{ rec: true, uid: `comment:${cm}` }]);
    // its own origin is never an "also"
    const self = (await must(g, 'comment', { id: BUG, text: `About ${BUG} itself` }, 'builder')).id!;
    expect(await also(self)).toEqual([]);
  });

  it('by hand: `also` on the comment and commentAlso afterwards, removable; a text link that is removed stays removed; a person link can be removed', async () => {
    const { item } = await world();
    const cm = (await must(g, 'comment', { id: BUG, text: `Mentions ${item}`, also: [BUG2] }, 'builder')).id!;
    expect(await also(cm)).toEqual([`${BUG2}|person`, `${item}|text`]);
    await must(g, 'commentAlsoRemove', { id: cm, target: item }, 'builder');
    await must(g, 'commentAlsoRemove', { id: cm, target: BUG2 }, 'builder');
    expect(await also(cm)).toEqual([]);
    await must(g, 'commentAlso', { id: cm, target: item }, 'builder');
    expect(await also(cm)).toEqual([`${item}|person`]);
    await refused(g, 'commentAlso', { id: cm, target: BUG }, /already written on/, 'builder');
    await refused(g, 'commentAlso', { id: 'CM-99999', target: item }, /unknown comment/, 'builder');
    await refused(g, 'comment', { id: BUG, text: 'x', also: ['I-999'] }, /unknown/, 'builder');
  });

  it('adding or removing is a change that the owner can undo until it is picked up; the comment itself cannot be undone', async () => {
    const { item } = await world();
    const cm = (await must(g, 'comment', { id: BUG, text: `Mentions ${item}` }, 'builder')).id!;
    const added = await must(g, 'commentAlso', { id: cm, target: BUG2 });
    expect(added.change!.ownerN).not.toBeNull();
    expect(await also(cm)).toContain(`${BUG2}|person`);
    await must(g, 'undo', { ownerN: added.change!.ownerN });
    expect(await also(cm)).toEqual([`${item}|text`]);
    const removed = await must(g, 'commentAlsoRemove', { id: cm, target: item });
    expect(await also(cm)).toEqual([]);
    await must(g, 'undo', { ownerN: removed.change!.ownerN });
    expect(await also(cm)).toEqual([`${item}|text`]);
    const c = await must(g, 'comment', { id: BUG, text: 'a comment by the owner' });
    await refused(g, 'undo', { ownerN: c.change!.ownerN }, /cannot be undone/);
  });

  it('the list of all comments: newest first, with its origin and what else it is about; `about` finds the origin and the also-about', async () => {
    const { item } = await world();
    const a = (await must(g, 'comment', { id: BUG, text: 'first' }, 'builder')).id!;
    const b = (await must(g, 'comment', { id: item, text: `second about ${BUG2}` }, 'builder')).id!;
    S = await startTestServer();
    const q = (v: Record<string, unknown>) => runQuery<{ commentList: { id: string; origin: string; originKind: string; also: { id: string; kind: string; source: string }[] }[] }>(S!.url, `query($about: ID, $limit: Int) { commentList(about: $about, limit: $limit) { id origin originKind also { id kind source } } }`, v);
    const all = (await q({})).commentList;
    expect(all.map((c) => c.id)).toEqual([b, a]);
    expect(all[0]).toMatchObject({ origin: item, originKind: 'item', also: [{ id: BUG2, kind: 'bug', source: 'text' }] });
    expect((await q({ about: BUG2 })).commentList.map((c) => c.id)).toEqual([b]);
    expect((await q({ about: BUG })).commentList.map((c) => c.id)).toEqual([a]);
    expect((await q({ limit: 1 })).commentList).toHaveLength(1);
  });
});

describe('where the owner acts', () => {
  it('a release takes comments (and shows them); a comment on a decision does not answer it and reaches the feed, and the agent can reply', async () => {
    await world();
    const rel = (await must(g, 'comment', { id: '0.8.0', text: 'A note on the release' })).id!;
    expect(await rows(`MATCH (:Comment {id: $id})-[:COMMENT_ON]->(r:Release) RETURN r.id AS id`, { id: rel })).toEqual([{ id: '0.8.0' }]);
    const w = (await must(g, 'ask', { title: 'Which way?', options: [{ key: 'a', text: 'One' }, { key: 'b', text: 'Two' }], recommendation: 'a' }, 'builder')).id!;
    const c = await must(g, 'comment', { id: w, text: 'Why not both?' });
    expect(await rows(`MATCH (d:Decision {id: $id}) RETURN d.status AS s, d.answer AS a`, { id: w })).toEqual([{ s: 'open', a: null }]);
    expect(c.change!.ownerN).not.toBeNull(); // an owner change: the unread chip and the feed see it
    S = await startTestServer();
    const feed = await track(S, 'feed');
    expect(feed.out).toContain('Why not both?');
    const reply = await track(S, 'comment', w, 'Both would double the work.');
    expect(reply.code).toBe(0);
    expect(await rows(`MATCH (c:Comment)-[:COMMENT_ON]->(:Decision {id: $id}) RETURN count(c) AS n`, { id: w })).toEqual([{ n: 2 }]);
    expect((await call(g, 'comment', { id: 'I-777', text: 'x' })).errors[0]!.message).toMatch(/unknown/);
  });
});

describe('pictures', () => {
  const png = (): string => {
    const f = join(tmp(), 'shot.png');
    writeFileSync(f, 'not really a png');
    return f;
  };
  const pics = async (bug: string): Promise<{ role: string | null }[]> => (await runQuery<{ bugs: { pictures: { role: string | null }[] }[] }>(S!.url, `query { bugs(where: { id: { eq: "${bug}" } }) { pictures { id role } } }`)).bugs[0]!.pictures;

  async function start(): Promise<void> {
    const R = scratchRepo();
    putBug(R.dir, '.', BUG, bugText(BUG));
    putBug(R.dir, '.', BUG2, bugText(BUG2).replace('area: app', 'area: e2e-real'));
    S = await startTestServer({ config: { repo: R.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [] } });
    await S.srv.jobs.syncNow();
    await must(g, 'newWork', { id: 'slice-one', title: 'Slice one', release: '0.8.0' });
  }

  it('dragsilk evidence BUG file --before / --after: the role is on the picture; the card shows the first before picture; a role on a record that is not a bug is refused', async () => {
    await start();
    expect((await track(S!, 'evidence', BUG, png(), '--before')).code).toBe(0);
    expect((await track(S!, 'evidence', BUG, png(), '--after')).code).toBe(0);
    expect((await track(S!, 'evidence', BUG, png())).code).toBe(0);
    expect((await pics(BUG)).map((p) => p.role)).toEqual(['before', 'after', null]);
    const thumb = (await runQuery<{ bugs: { thumbnail: { role: string } | null }[] }>(S!.url, `query { bugs(where: { id: { eq: "${BUG}" } }) { thumbnail { role file } } }`)).bugs[0]!.thumbnail;
    expect(thumb?.role).toBe('before');
    expect((await runQuery<{ bugs: { thumbnail: unknown }[] }>(S!.url, `query { bugs(where: { id: { eq: "${BUG2}" } }) { thumbnail { role } } }`)).bugs[0]!.thumbnail).toBeNull();
    const both = await track(S!, 'evidence', BUG, png(), '--before', '--after');
    expect(both.code).toBe(64);
    const onWork = await track(S!, 'evidence', 'slice-one', png(), '--before');
    expect(onWork.code).toBe(64);
    await refused(g, 'addEvidence', { file: 'x.png', kind: 'picture', bytes: 1, links: ['slice-one'], role: 'before' }, /picture of a bug/, 'builder');
    await refused(g, 'addEvidence', { file: 'x.png', kind: 'picture', bytes: 1, links: [BUG], role: 'sideways' }, /role/, 'builder');
  });

  it('dragsilk bug <slug> <BUG> warns on stderr and exits 0 for a bug about something on screen with no picture; not for an area that is not on screen, and not with --picture (which stores a before picture)', async () => {
    await start();
    const warned = await track(S!, 'bug', 'slice-one', BUG);
    expect(warned.code).toBe(0);
    expect(warned.err).toContain(`${BUG} is about something on screen and has no picture: dragsilk evidence ${BUG} <file> --before`);
    const quiet = await track(S!, 'bug', 'slice-one', BUG2);
    expect(quiet.code).toBe(0);
    expect(quiet.err).not.toMatch(/no picture/);
    const withPic = await track(S!, 'bug', 'slice-one', BUG, '--picture', png());
    expect(withPic.code).toBe(0);
    expect(withPic.err).not.toMatch(/no picture/);
    expect((await pics(BUG)).map((p) => p.role)).toEqual(['before']);
  });

  it('the areas that are not on screen are a setting (not_on_screen_areas): an area in the list gives no warning, one not in it warns, and changing the setting flips both', async () => {
    const R2 = scratchRepo();
    putBug(R2.dir, '.', BUG, bugText(BUG).replace('area: app', 'area: weirdarea'));
    putBug(R2.dir, '.', BUG2, bugText(BUG2).replace('area: app', 'area: otherarea'));
    const steps: { setting: string[]; warnsWeird: boolean; warnsOther: boolean }[] = [
      { setting: ['weirdarea'], warnsWeird: false, warnsOther: true },
      { setting: ['weirdarea', 'otherarea'], warnsWeird: false, warnsOther: false },
      { setting: ['otherarea'], warnsWeird: true, warnsOther: false },
      { setting: [], warnsWeird: true, warnsOther: true },
    ];
    for (const [i, st] of steps.entries()) {
      S = await startTestServer({ config: { repo: R2.dir, reference_checkouts: [{ name: 'main', path: '.', release: '' }], repos: [], not_on_screen_areas: st.setting } });
      await S.srv.jobs.syncNow();
      await must(g, 'newWork', { id: `slice-${i}`, title: `Slice ${i}`, release: '0.8.0' });
      const weird = await track(S, 'bug', `slice-${i}`, BUG);
      const other = await track(S, 'bug', `slice-${i}`, BUG2);
      expect(weird.code, `step ${i}`).toBe(0);
      expect(other.code, `step ${i}`).toBe(0);
      expect(/has no picture/.test(weird.err), `weirdarea with ${JSON.stringify(st.setting)}: ${weird.err}`).toBe(st.warnsWeird);
      expect(/has no picture/.test(other.err), `otherarea with ${JSON.stringify(st.setting)}: ${other.err}`).toBe(st.warnsOther);
      await S.close();
      S = null;
    }
  });
});
