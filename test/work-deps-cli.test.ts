// I-117: `dragsilk depends` and `dragsilk ready` through a test server, on a graph made here (the happy path and a cycle).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { must, releases } from './graph/kit.ts';
import { cleanup, startTestServer, track, type TestServer } from './helpers.ts';

let g: Graph;
let S: TestServer;
beforeAll(async () => {
  g = openGraph();
  S = await startTestServer();
  // a first read warms the server: `dragsilk` waits 5 s for an answer and would put a slow first write in its outbox
  await fetch(`${S.url}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dragsilk': '1' }, body: JSON.stringify({ query: '{ readyWork { id } }' }) });
});
afterAll(async () => {
  await S.close();
  await g.close();
  cleanup();
});
beforeEach(async () => {
  await reset(g.driver);
  await releases(g);
  for (const id of ['a', 'b']) await must(g, 'newWork', { id: `slice-${id}`, title: `Slice ${id.toUpperCase()}`, release: '0.8.0' }, 'orchestrator');
});

describe('dragsilk depends and dragsilk ready', () => {
  it('a waits for b; ready lists b; when b is done ready lists a; a cycle is refused', async () => {
    const add = await track(S, 'depends', 'slice-a', 'slice-b');
    expect({ code: add.code, out: add.out.trim() }).toEqual({ code: 0, out: 'slice-a depends on slice-b' });
    const shown = await track(S, 'depends', 'slice-a', '--json');
    expect(shown.code).toBe(0);
    expect(JSON.parse(shown.out)).toMatchObject({ id: 'slice-a', depends_on: [{ id: 'slice-b', finished: false }], blocks: [] });
    const r1 = await track(S, 'ready', '--json');
    expect(r1.code).toBe(0);
    expect(JSON.parse(r1.out)).toEqual([{ id: 'slice-b', title: 'Slice B', stage: 'brief', state: 'running', release: '0.8.0', item: null, depends_on: [], unblocks: 1 }]);
    const loop = await track(S, 'depends', 'slice-b', 'slice-a');
    expect(loop.code).toBe(1);
    expect(loop.err).toContain('it would make a cycle (slice-a depends on slice-b)');
    await must(g, 'setStage', { id: 'slice-b', stage: 'build', state: 'done' }, 'orchestrator');
    const r2 = await track(S, 'ready');
    expect(r2.code).toBe(0);
    expect(r2.out.trim().split('\n').map((l) => l.split(/\s+/)[0])).toEqual(['slice-a']);
    const rm = await track(S, 'depends', 'slice-a', 'slice-b', '--remove');
    expect(rm.out.trim()).toBe('slice-a no longer depends on slice-b');
  });
});
