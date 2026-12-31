// I-118 first step (design/open-source/features/validity.md): validity on BUILDS, COVERS and a decision's ABOUT, the stop, and
// the as-of read, on a synthetic graph with an injected clock (only Date is faked: the database driver keeps its real timers).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exportText } from '../src/ops/export.ts';
import { restoreInto } from '../src/ops/restore.ts';
import { asOfMoment, linkTypeOf, linksAsOf, type ValidLink } from '../src/graph/validity.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { bugFile, changes, call, must, refused, releases, syncBugs } from './graph/kit.ts';
import { cleanup, startTestServer, tmp, track, type TestServer } from './helpers.ts';

/** A local time (the server's zone): a day in the tests means a day where the server runs. */
const at = (d: number, h = 10, mi = 0): Date => new Date(2026, 11, d, h, mi);
const clock = (t: Date): void => {
  vi.setSystemTime(t);
};

interface Out {
  asOf: string;
  of: string | null;
  links: ValidLink[];
}
async function links(g: Graph, args: { of?: string; asOf?: string; stopped?: boolean } = {}): Promise<Out> {
  const r = await g.gql(`query($of: ID, $asOf: String, $stopped: Boolean) { validLinks(of: $of, asOf: $asOf, stopped: $stopped) { asOf of links { type from fromKind to toKind state validFrom validFromSource learnedAt stoppedAt stopLearnedAt stoppedBy reason } } }`, args);
  expect(r.errors, JSON.stringify(r.errors)).toBeUndefined();
  return (r.data as { validLinks: Out }).validLinks;
}
const brief = (o: Out): string[] => o.links.map((l) => `${l.type} ${l.from}->${l.to} ${l.state}`);

describe('the pure rules', () => {
  it('a day means its last millisecond in the local zone; a time is itself; nothing is now', () => {
    expect(asOfMoment('2026-12-10').getTime()).toBe(new Date(2026, 11, 11).getTime() - 1);
    expect(asOfMoment('2026-12-10T12:00:00Z').toISOString()).toBe('2026-12-10T12:00:00.000Z');
    const now = at(20);
    expect(asOfMoment(null, now)).toBe(now);
    expect(() => asOfMoment('2026-02-30')).toThrow(/is not a day/);
    expect(() => asOfMoment('yesterday')).toThrow(/must be a day/);
  });
  it('the link types by the kinds of their two ends', () => {
    expect(linkTypeOf('work', 'item')).toBe('BUILDS');
    expect(linkTypeOf('item', 'bug')).toBe('COVERS');
    expect(linkTypeOf('decision', 'bug')).toBe('ABOUT');
    expect(linkTypeOf('item', 'item')).toBeNull();
  });
  it('a link is true from validFrom until it stopped; an unknown start is since always', () => {
    const base: ValidLink = { type: 'BUILDS', from: 'w', fromKind: 'work', to: 'I-001', toKind: 'item', state: 'true', validFrom: at(1).toISOString(), validFromSource: 'stored', learnedAt: null, stoppedAt: at(10).toISOString(), stopLearnedAt: null, stoppedBy: 'x', reason: 'r' };
    expect(linksAsOf([base], at(1, 9), true)).toEqual([]);
    expect(linksAsOf([base], at(5), false).map((l) => l.state)).toEqual(['true']);
    expect(linksAsOf([base], at(10), false)).toEqual([]);
    expect(linksAsOf([base], at(10), true).map((l) => l.state)).toEqual(['stopped']);
    expect(linksAsOf([{ ...base, validFrom: null, validFromSource: 'unknown', stoppedAt: null }], new Date(2000, 0, 1), false)).toHaveLength(1);
  });
});

describe('validity on links (database)', () => {
  let g: Graph;
  beforeAll(() => {
    g = openGraph();
  });
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    clock(at(1));
    await reset(g.driver);
    await releases(g);
    await must(g, 'addItem', { title: 'The item', release: '0.8.0' });
    await must(g, 'addItem', { title: 'Another item', release: '0.8.0' });
    await must(g, 'newWork', { id: 'slice-a', title: 'Slice A', release: '0.8.0', item: 'I-001' }, 'orchestrator');
    await syncBugs(g, [bugFile('BUG-20261201-a')]);
    await must(g, 'linkItem', { id: 'I-001', target: 'BUG-20261201-a' }, 'orchestrator');
    await must(g, 'ask', { title: 'Which way?', options: [{ key: 'a', text: 'A' }], recommendation: 'a', about: ['slice-a'] }, 'designer');
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  afterAll(async () => g.close());

  it('new links carry when they became true and when they were learned; an old link without times is true since its record was created', async () => {
    const d = (await g.cypher(`MATCH (d:Decision) RETURN d.id AS id`))[0]!['id'] as string;
    // a link written before this step: no times on it
    clock(at(2));
    await g.cypher(`MATCH (d:Decision {id: $d}), (i:Item {id: 'I-002'}) CREATE (d)-[:ABOUT]->(i)`, { d });
    const now = await links(g);
    expect(brief(now)).toEqual(['COVERS I-001->BUG-20261201-a true', `ABOUT ${d}->I-002 true`, `ABOUT ${d}->slice-a true`, 'BUILDS slice-a->I-001 true']);
    for (const l of now.links.filter((x) => x.to !== 'I-002')) expect(l).toMatchObject({ validFrom: at(1).toISOString(), validFromSource: 'stored', learnedAt: at(1).toISOString(), stoppedAt: null });
    expect(now.links.find((x) => x.to === 'I-002')).toMatchObject({ validFrom: at(1).toISOString(), validFromSource: 'created' });
    expect(brief(await links(g, { asOf: '2026-11-30' }))).toEqual([]);
  });

  it('a stop closes the link: existing reads no longer show it, the as-of read does, and a link stopped late on a day is not true as of that day', async () => {
    clock(at(10, 23, 30));
    const done = await must(g, 'stopLink', { from: 'slice-a', to: 'I-001', reason: 'rescoped to the second item' }, 'orchestrator');
    expect(done.change!.summary).toBe('orchestrator stopped slice-a → I-001 (BUILDS) as of 2026-12-10: rescoped to the second item');
    expect((await changes(g)).at(-1)).toMatchObject({ action: 'link.stop', by: 'orchestrator' });
    // the generated relationship field and the context bundle show live links only
    const w = await g.gql(`{ works(where: { id: { eq: "slice-a" } }) { builds { id } } }`);
    expect((w.data as { works: { builds: unknown[] }[] }).works[0]!.builds).toEqual([]);
    const cb = await g.gql(`{ contextBundle(id: "I-001") { neighbours { id via } } }`);
    expect((cb.data as { contextBundle: { neighbours: { via: string }[] } }).contextBundle.neighbours.map((n) => n.via)).not.toContain('BUILDS');
    // nothing was deleted: the closed link is kept with its times
    expect(await g.cypher(`MATCH (:Work {id: 'slice-a'})-[r:STOPPED_LINK]->(:Item {id: 'I-001'}) RETURN r.type AS type, r.reason AS reason, r.stoppedBy AS by`)).toEqual([{ type: 'BUILDS', reason: 'rescoped to the second item', by: 'orchestrator' }]);
    expect(brief(await links(g, { of: 'I-001' }))).toEqual(['COVERS I-001->BUG-20261201-a true']);
    const withStopped = await links(g, { of: 'I-001', stopped: true });
    expect(withStopped.links.find((l) => l.type === 'BUILDS')).toMatchObject({ state: 'stopped', validFrom: at(1).toISOString(), learnedAt: at(1).toISOString(), stoppedAt: at(10, 23, 30).toISOString(), stopLearnedAt: at(10, 23, 30).toISOString(), stoppedBy: 'orchestrator', reason: 'rescoped to the second item' });
    expect(brief(await links(g, { of: 'I-001', asOf: '2026-12-09' }))).toContain('BUILDS slice-a->I-001 true');
    expect(brief(await links(g, { of: 'I-001', asOf: '2026-12-10' }))).not.toContain('BUILDS slice-a->I-001 true');
    expect(brief(await links(g, { of: 'I-001', asOf: '2026-12-10', stopped: true }))).toContain('BUILDS slice-a->I-001 stopped');
  });

  it('a backdated stop keeps apart when it stopped and when the tracker learned it', async () => {
    clock(at(12));
    await must(g, 'stopLink', { from: 'I-001', to: 'BUG-20261201-a', reason: 'the bug is another item', at: '2026-12-05' }, 'orchestrator');
    const l = (await links(g, { of: 'BUG-20261201-a', stopped: true })).links[0]!;
    expect(l).toMatchObject({ type: 'COVERS', state: 'stopped', stoppedAt: new Date(2026, 11, 5).toISOString(), stopLearnedAt: at(12).toISOString() });
    expect(brief(await links(g, { of: 'BUG-20261201-a', asOf: '2026-12-04' }))).toEqual(['COVERS I-001->BUG-20261201-a true']);
    expect(brief(await links(g, { of: 'BUG-20261201-a', asOf: '2026-12-05' }))).toEqual([]);
  });

  it('refuses a stop in the future, before the link began, between records no such link joins, and of a link that does not exist; a second stop is a no-op', async () => {
    clock(at(12));
    await refused(g, 'stopLink', { from: 'slice-a', to: 'I-001', reason: 'x', at: '2026-12-13' }, /is in the future/, 'orchestrator');
    await refused(g, 'stopLink', { from: 'slice-a', to: 'I-001', reason: 'x', at: '2026-11-20' }, /before the link became true/, 'orchestrator');
    await refused(g, 'stopLink', { from: 'I-001', to: 'I-002', reason: 'x' }, /have no link that can be stopped/, 'orchestrator');
    await refused(g, 'stopLink', { from: 'slice-a', to: 'I-002', reason: 'x' }, 'slice-a is not linked to I-002 (BUILDS): there is nothing to stop', 'orchestrator');
    await refused(g, 'stopLink', { from: 'slice-a', to: 'I-001', reason: '  ' }, '"reason" is required', 'orchestrator');
    await must(g, 'stopLink', { from: 'slice-a', to: 'I-001', reason: 'done with it' }, 'orchestrator');
    const again = await call(g, 'stopLink', { from: 'slice-a', to: 'I-001', reason: 'again' }, 'orchestrator');
    expect(again.done).toMatchObject({ ok: true, change: null, message: 'slice-a → I-001 (BUILDS) is already stopped (since 2026-12-12)' });
  });

  it('a day given on the day the link began stops it when it began', async () => {
    clock(at(1, 18));
    await must(g, 'stopLink', { from: 'slice-a', to: 'I-001', reason: 'a mistake', at: '2026-12-01' }, 'orchestrator');
    const l = (await links(g, { of: 'slice-a', stopped: true })).links.find((x) => x.type === 'BUILDS')!;
    expect(l).toMatchObject({ state: 'stopped', validFrom: at(1).toISOString(), stoppedAt: at(1).toISOString() });
    expect(brief(await links(g, { of: 'slice-a', asOf: '2026-12-01' })).filter((x) => x.startsWith('BUILDS'))).toEqual([]);
  });

  it('two closed links between one pair survive an export and a restore', async () => {
    clock(at(5));
    await must(g, 'stopLink', { from: 'slice-a', to: 'I-001', reason: 'first' }, 'orchestrator');
    clock(at(6));
    await must(g, 'linkItem', { id: 'I-001', target: 'slice-a' }, 'orchestrator');
    clock(at(7));
    await must(g, 'stopLink', { from: 'slice-a', to: 'I-001', reason: 'second' }, 'orchestrator');
    const file = join(tmp(), 'graph.jsonl');
    writeFileSync(file, (await exportText(g.driver)).text);
    await g.cypher('MATCH (n) DETACH DELETE n');
    await restoreInto(g.driver, file, () => undefined);
    expect(await g.cypher(`MATCH (:Work {id: 'slice-a'})-[r:STOPPED_LINK]->(:Item {id: 'I-001'}) RETURN r.reason AS reason ORDER BY r.stoppedAt`)).toEqual([{ reason: 'first' }, { reason: 'second' }]);
    expect((await links(g, { of: 'slice-a', stopped: true })).links.filter((x) => x.type === 'BUILDS').map((x) => x.state)).toEqual(['stopped', 'stopped']);
  });

  it('linking again makes a fresh link; the closed one stays, and both are in the export', async () => {
    clock(at(10));
    await must(g, 'stopLink', { from: 'slice-a', to: 'I-001', reason: 'paused' }, 'orchestrator');
    clock(at(15));
    await must(g, 'linkItem', { id: 'I-001', target: 'slice-a' }, 'orchestrator');
    const all = await links(g, { of: 'slice-a', stopped: true });
    expect(all.links.filter((l) => l.type === 'BUILDS').map((l) => `${l.state} ${l.validFrom}`)).toEqual([`true ${at(15).toISOString()}`, `stopped ${at(1).toISOString()}`]);
    expect(brief(await links(g, { of: 'slice-a', asOf: '2026-12-12' })).filter((x) => x.startsWith('BUILDS'))).toEqual([]);
    const { text } = await exportText(g.driver);
    const line = text.split('\n').find((x) => x.includes('"type":"STOPPED_LINK"'));
    expect(line).toBeDefined();
    expect(JSON.parse(line!)).toMatchObject({ from: { label: 'Work', id: 'slice-a' }, to: { label: 'Item', id: 'I-001' }, props: { type: 'BUILDS', reason: 'paused', stoppedBy: 'orchestrator' } });
    expect(JSON.parse(line!).props.stoppedAt.$datetime).toMatch(/^2026-12-10T/);
  });
});

describe('dragsilk stop-link and dragsilk links', () => {
  let g: Graph;
  let S: TestServer | null = null;
  beforeAll(() => {
    g = openGraph();
  });
  afterAll(async () => {
    await S?.close();
    await g.close();
    cleanup();
  });
  it('stops a link with a reason and reads the graph as of a day, with --json', async () => {
    await reset(g.driver);
    await releases(g);
    await must(g, 'addItem', { title: 'The item', release: '0.8.0' });
    await must(g, 'newWork', { id: 'slice-a', title: 'Slice A', release: '0.8.0', item: 'I-001' }, 'orchestrator');
    await must(g, 'claimWork', { id: 'slice-a', agent: 'builder' }, 'orchestrator');
    S = await startTestServer();
    expect((await track(S, 'stop-link', 'slice-a', 'I-001')).code).toBe(64);
    const stop = await track(S, 'stop-link', 'slice-a', 'I-001', '--reason', 'rescoped');
    expect(stop.code, stop.err).toBe(0);
    const now = await track(S, 'links', 'I-001', '--json');
    expect(now.code, now.err).toBe(0);
    expect((JSON.parse(now.out) as Out).links).toEqual([]);
    const all = JSON.parse((await track(S, 'links', 'I-001', '--stopped', '--json')).out) as Out;
    expect(all.links).toMatchObject([{ type: 'BUILDS', from: 'slice-a', to: 'I-001', state: 'stopped', stoppedBy: 'builder', reason: 'rescoped' }]);
    const before = JSON.parse((await track(S, 'links', 'I-001', '--as-of', '2026-01-01', '--json')).out) as Out;
    expect(before.links).toEqual([]);
    expect(Date.parse(before.asOf)).toBe(new Date(2026, 0, 2).getTime() - 1);
    const text = await track(S, 'links', 'I-001', '--stopped');
    expect(text.out).toMatch(/BUILDS slice-a -> I-001 {2}STOPPED \d{4}-\d{2}-\d{2} by builder: rescoped/);
  });
});
