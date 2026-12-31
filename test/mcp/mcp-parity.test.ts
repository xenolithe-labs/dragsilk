// The MCP channel does what the command line does (work item mcp-parity): lists (I-151), the writes of the lead agent
// (I-152), the agent name of one call (I-153), a write while the server is down (I-154), the owner's feed (I-155) and
// decisions (I-157). Every block drives a real MCP client over an in-memory transport against a real test server, and
// once over stdio as `dragsilk mcp`. Parity, not new power: what the server refuses an agent today is refused here too.
// docs/mcp.md
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { AGENT_READS } from '../../src/client/agent-ops.ts';
import { DEFAULT_LIST_DEFAULT, DEFAULT_LIST_MAX, pageOffset, pageSize, SHAPES, toPage } from '../../src/client/shapes.ts';
import { agentNameProblem } from '../../src/client/runtime.ts';
import { tracker } from '../../src/client/tracker.gen.ts';
import { programRunner } from '../../src/mcp/execute.ts';
import { sessionFor, withSession } from '../../src/mcp/session.ts';
import { createMcpServer, QUEUED, type McpOptions } from '../../src/mcp/server.ts';
import { homeIdOf } from '../../src/env.ts';
import { Outbox, replay } from '../../src/cli/outbox.ts';
import { mutationDocument } from '../../src/cli/ops.ts';
import { runMcp } from '../../src/mcp/command.ts';
import { Tracker as Cli } from '../../src/cli/tracker.ts';
import { parseEnv } from '../../src/env.ts';
import { loadConfig } from '../../src/config.ts';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { connect as netConnect, createServer as netCreateServer, type AddressInfo, type Socket } from 'node:net';
import { cleanup, lines, startTestServer, TEST_PORTS, track, TRACK, type TestServer } from '../helpers.ts';
import { openGraph, reset, type Graph } from '../graph/helper.ts';
import { importEverything } from '../graph/fixture.ts';
import { must } from '../graph/kit.ts';

/**
 * Holds a port that nothing answers on (it accepts and drops every connection). The restart test stops its server and starts it again on
 * the same port, because the MCP process was told one address: this takes the port the moment the server lets go and gives it back the
 * moment the server is started again, so that no other worker's server can take it in between; the two steps are retried a few times.
 */
async function holdPort(port: number): Promise<{ release: () => Promise<void> }> {
  const sockets = new Set<Socket>();
  const srv = netCreateServer((c) => {
    sockets.add(c);
    c.on('close', () => sockets.delete(c));
    c.on('error', () => undefined);
    c.destroy();
  });
  for (let i = 0; ; i++) {
    try {
      await new Promise<void>((ok, fail) => {
        srv.once('error', fail);
        srv.listen(port, '127.0.0.1', () => {
          srv.off('error', fail);
          ok();
        });
      });
      break;
    } catch (e) {
      if (i >= 20) throw e;
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  return {
    release: async () => {
      for (const c of sockets) c.destroy();
      await new Promise<void>((r) => srv.close(() => r()));
    },
  };
}

type Text = { content: { type: string; text?: string }[]; isError?: boolean };
const text = (r: unknown): string => ((r as Text).content ?? []).map((c) => c.text ?? '').join('');

async function connect(o: McpOptions): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMcpServer(o).connect(serverSide);
  const c = new Client({ name: 'test-agent-host', version: '1.0.0' });
  await c.connect(clientSide);
  return c;
}

const json = (r: unknown): any => JSON.parse(text(r)); // eslint-disable-line @typescript-eslint/no-explicit-any -- a test reads whatever shape the answer has

const readRefused = (home: string): unknown[] => lines(join(home, 'outbox', 'refused.jsonl'));

describe('I-151: the list shapes without a server', () => {
  it('a page is cut to the limit, says how many there were, and says whether more are left', () => {
    expect(toPage([1, 2, 3], 2)).toEqual({ rows: [1, 2], total: 3, more: true, nextOffset: 2 });
    expect(toPage([1, 2], 2)).toEqual({ rows: [1, 2], total: 2, more: false, nextOffset: null });
    expect(toPage([], 5)).toEqual({ rows: [], total: 0, more: false, nextOffset: null });
  });

  it('the size is the default, or the limit cut to the ceiling; a limit that is not a whole number from 1 is refused', () => {
    const l = { listDefault: 30, listMax: 100 };
    expect(DEFAULT_LIST_DEFAULT).toBe(30);
    expect(DEFAULT_LIST_MAX).toBe(100);
    expect(pageSize(undefined, l)).toBe(30);
    expect(pageSize(5, l)).toBe(5);
    expect(pageSize(5000, l)).toBe(100);
    expect(pageSize(undefined, { listDefault: 50, listMax: 20 })).toBe(20);
    for (const bad of [0, -1, 1.5, '5', NaN]) expect(() => pageSize(bad, l)).toThrow(/limit must be a whole number from 1/);
  });

  it('pages from offset 0, each at the nextOffset of the one before, reach 150 rows without loss or repeat; a bad offset is refused', () => {
    const all = Array.from({ length: 150 }, (_, i) => i);
    const seen: number[] = [];
    let offset: number | null = 0;
    let pages = 0;
    while (offset !== null) {
      const p: ReturnType<typeof toPage<number>> = toPage(all, 40, offset);
      expect(p.total).toBe(150);
      seen.push(...p.rows);
      offset = p.nextOffset;
      pages += 1;
    }
    expect(pages).toBe(4);
    expect(seen).toEqual(all);
    expect(toPage(all, 40, 160)).toEqual({ rows: [], total: 150, more: false, nextOffset: null });
    for (const bad of [-1, 1.5, '1', NaN]) expect(() => pageOffset(bad)).toThrow(/offset must be a whole number from 0/);
    expect(pageOffset(undefined)).toBe(0);
  });

  it('feed about matches an answer to a decision asked about the record, as wait --about does (one shared matcher)', () => {
    const rows = [
      { ownerN: 1, at: 'a', action: 'decision.answer', summary: 's', pickedUpAt: null, undone: false, changed: [{ __typename: 'Decision', id: 'W12' }, { __typename: 'Option', id: 'W12/a' }] },
      { ownerN: 2, at: 'b', action: 'item.edit', summary: 's', pickedUpAt: null, undone: false, changed: [{ __typename: 'Item', id: 'I-001' }] },
    ];
    const data = { ownerChanges: rows, decisions: [{ id: 'W12', about: [{ __typename: 'Work', id: 'login-page' }] }] };
    expect(SHAPES['feed']!(data, { about: 'login-page' }).map((r) => (r as { n: number }).n)).toEqual([1]);
    expect(SHAPES['feed']!(data, { about: 'W12' }).map((r) => (r as { n: number }).n)).toEqual([1]);
    expect(SHAPES['feed']!(data, { about: 'W12/a' }).map((r) => (r as { n: number }).n)).toEqual([1]);
    expect(SHAPES['feed']!(data, { about: 'I-001', for: 'decision' })).toEqual([]);
    expect(SHAPES['feed']!(data, { about: 'other' })).toEqual([]);
  });

  it('every list read of the table names a shape that exists', () => {
    const lists = Object.entries(AGENT_READS).filter(([, e]) => 'list' in e);
    expect(lists.length).toBeGreaterThanOrEqual(9);
    for (const [name, e] of lists) expect(SHAPES, name).toHaveProperty((e as { list: { shape: string } }).list.shape);
  });

  it('bugs are worst first, filtered by severity and by open; decisions by number and by turn', () => {
    const bugs = [
      { id: 'BUG-3', title: 'c', severity: 'minor', status: 'open', found: '2026-12-01', ownerSeverity: null },
      { id: 'BUG-1', title: 'a', severity: 'blocker', status: 'fixed', found: '2026-12-02', ownerSeverity: null },
      { id: 'BUG-2', title: 'b', severity: 'major', status: 'open', found: '2026-12-03', ownerSeverity: 'blocker' },
    ];
    expect(SHAPES['bugs']!(bugs, {}).map((b) => (b as { id: string }).id)).toEqual(['BUG-1', 'BUG-2', 'BUG-3']);
    expect(SHAPES['bugs']!(bugs, { open: true }).map((b) => (b as { id: string }).id)).toEqual(['BUG-2', 'BUG-3']);
    expect(SHAPES['bugs']!(bugs, { severity: 'major' })).toHaveLength(1);
    expect(() => SHAPES['bugs']!(bugs, { severity: 'huge' })).toThrow(/severity "huge" is not one of/);
    const ds = [
      { id: 'W9', title: 'x', status: 'open', d: null, recommends: [{ key: 'a' }], turn: { who: 'owner', since: 's' } },
      { id: 'W10', title: 'y', status: 'open', d: null, recommends: [], turn: { who: 'agent', since: null } },
    ];
    expect(SHAPES['decisions']!(ds, {}).map((d) => (d as { id: string }).id)).toEqual(['W9', 'W10']);
    expect(SHAPES['decisions']!(ds, { turn: 'agent' })).toEqual([{ id: 'W10', title: 'y', status: 'open', d: null, recommendation: null, turn: 'agent', since: null }]);
    expect(() => SHAPES['decisions']!(ds, { turn: 'both' })).toThrow(/turn "both" is not one of/);
  });

  it('items filter by release (the full id, or a version of the project) and by initiative (none = in no initiative)', () => {
    const board = [{ release: { id: 'p@1.0' }, entries: [{ items: [{ id: 'I-001', title: 't', status: 'planned', release: 'p@1.0', initiative: 'P-001' }, { id: 'I-002', title: 'u', status: 'planned', release: 'p@1.0', initiative: null }] }] }];
    expect(SHAPES['items']!(board, { release: '1.0', project: 'p' })).toHaveLength(2);
    expect(SHAPES['items']!(board, { release: '1.0' })).toEqual([]); // a bare version means nothing without a project, as on the command line
    expect(SHAPES['items']!(board, { release: '1.0', project: 'q' })).toEqual([]);
    expect(SHAPES['items']!(board, { release: 'p@1.0', initiative: 'none' })).toEqual([{ id: 'I-002', title: 'u', status: 'planned', release: 'p@1.0', initiative: null }]);
    expect(SHAPES['items']!(board, { release: '2.0' })).toEqual([]);
  });
});

describe('I-155 and I-157: the feed and decision shapes without a server', () => {
  const rows = [
    { ownerN: 5, at: 'a', action: 'item.edit', summary: 's5', device: null, pickedUpAt: null, undone: false, changed: [{ __typename: 'Item', id: 'I-002' }] },
    { ownerN: 6, at: 'b', action: 'comment', summary: 's6', device: 'phone', pickedUpAt: '2026-12-31', undone: true, changed: [{ __typename: 'Work', id: 'slice8' }] },
    { ownerN: 7, at: 'c', action: 'decision.answer', summary: 's7', device: null, pickedUpAt: null, undone: false, changed: [{ __typename: 'Decision', id: 'W9' }, { __typename: 'Option', id: 'W9/a' }] },
  ];
  it('the feed keeps the order it is given, with the number to acknowledge; filters by kind and by record (the matching code is shared with wait)', () => {
    expect(SHAPES['feed']!({ ownerChanges: rows, decisions: [] }, {})[0]).toEqual({ n: 5, at: 'a', action: 'item.edit', summary: 's5', device: null, acknowledged: false, undone: false, changed: ['I-002'] });
    expect(SHAPES['feed']!({ ownerChanges: rows, decisions: [] }, {}).map((r) => (r as { n: number }).n)).toEqual([5, 6, 7]);
    expect(SHAPES['feed']!({ ownerChanges: rows, decisions: [] }, { for: 'comment' }).map((r) => (r as { n: number }).n)).toEqual([6]);
    expect(SHAPES['feed']!({ ownerChanges: rows, decisions: [] }, { for: 'decision' }).map((r) => (r as { n: number }).n)).toEqual([7]);
    expect(SHAPES['feed']!({ ownerChanges: rows, decisions: [] }, { about: 'W9' }).map((r) => (r as { n: number }).n)).toEqual([7]);
    expect(SHAPES['feed']!({ ownerChanges: rows, decisions: [] }, { about: 'I-002' }).map((r) => (r as { n: number }).n)).toEqual([5]);
    expect(SHAPES['feed']!({ ownerChanges: rows, decisions: [] }, { about: 'nothing' })).toEqual([]);
    expect(() => SHAPES['feed']!({ ownerChanges: rows, decisions: [] }, { for: 'anything' })).toThrow(/for "anything" is not one of: decision, comment/);
  });

  it('a decision is one row with its options in order, the recommendation and the recommendation changes parsed', () => {
    const d = [{ id: 'W9', title: 't', status: 'open', context: 'c', answer: '', answerNote: '', answeredAt: null, d: null, history: '', recChanges: JSON.stringify([{ from: 'a', to: 'b', at: 'x', by: 'agent-7', why: 'w' }]), options: [{ key: 'b', text: 'B', position: 2 }, { key: 'a', text: 'A', position: 1 }], recommends: [{ key: 'b' }], about: [{ id: 'slice8' }], turn: { who: 'owner', cause: 'typed', since: 's', commentId: null } }];
    const [row] = SHAPES['decision']!(d, {}) as { options: { key: string }[]; recommendation: string; recommendationChanges: unknown[]; about: string[]; turn: string }[];
    expect(row!.options.map((o) => o.key)).toEqual(['a', 'b']);
    expect(row).toMatchObject({ recommendation: 'b', about: ['slice8'], turn: 'owner', recommendationChanges: [{ from: 'a', to: 'b', by: 'agent-7', why: 'w' }] });
    expect(SHAPES['decision']!([{ ...d[0], recChanges: 'not json' }], {})).toHaveLength(1);
    expect(SHAPES['decision']!([], {})).toEqual([]);
  });
});

describe('the MCP server against a real tracker server: parity with the command line', () => {
  let g: Graph;
  let S: TestServer;
  let mcp: Client;
  let exec: Client;
  const session = (run: string, extra: Partial<McpOptions> = {}): McpOptions => ({ client: tracker({ by: 'agent-7', url: S.url, run, listDefault: 3, listMax: 4, feedMax: 2 }), ...extra });
  const read = async (c: Client, op: string, args: Record<string, unknown> = {}): Promise<Text & { json: any }> => {
    const r = (await c.callTool({ name: 'read', arguments: { op, args } })) as Text;
    return Object.assign(r, { json: r.isError ? null : json(r) });
  };

  beforeAll(async () => {
    g = openGraph();
    await reset(g.driver);
    await importEverything(g);
    await must(g, 'ask', { title: 'Open question', options: [{ key: 'a', text: 'A' }, { key: 'b', text: 'B' }], recommendation: 'a', about: ['slice8'] }, 'designer');
    await must(g, 'queueAdd', { id: 'I-002' });
    S = await startTestServer();
    mcp = await connect(session('parity'));
    exec = await connect(session('parity-exec', { runner: programRunner({ mcp_execute_enabled: true }) }));
  }, 120_000);
  afterAll(async () => {
    await mcp?.close();
    await exec?.close();
    await S?.close();
    await g?.close();
    cleanup();
  });

  describe('I-151: lists', () => {
    it('search finds the lists by words, and says what a page is', async () => {
      const r = text(await mcp.callTool({ name: 'search', arguments: { query: 'bugs list severity' } }));
      expect(r).toMatch(/^read listBugs \{ severity\?: string; open\?: boolean; limit\?: number; offset\?: number \} -> Page<\{ id: string;/m);
      expect(r).toMatch(/interface Page<R> \{ rows: R\[\]; total: number; more: boolean; nextOffset: number \| null \}/);
    });

    it('listWork answers the work items by id, with the release and the item each builds, and filters by state', async () => {
      const all = await read(mcp, 'listWork');
      expect(all.json.rows).toEqual([{ id: 'slice8', title: 'Slice 8', stage: 'build', state: 'waiting', waitingOn: 'owner', release: '0.8.0', item: 'I-001' }]);
      expect(all.json).toMatchObject({ total: 1, more: false });
      expect((await read(mcp, 'listWork', { state: 'running' })).json.rows).toEqual([]);
      expect((await read(mcp, 'listWork', { release: '0.8.0', stage: 'build' })).json.total).toBe(1);
    });

    it('listQueue keeps the owner order, listItems the roadmap order with the filters of the command line', async () => {
      expect((await read(mcp, 'listQueue')).json.rows).toEqual([{ place: 1, id: 'I-001', title: 'Peek' }, { place: 2, id: 'BUG-20261203-a', title: expect.any(String) }, { place: 3, id: 'I-002', title: 'Idea' }]);
      const items = (await read(mcp, 'listItems')).json.rows as { id: string; release: string; initiative: string | null }[];
      expect(items.map((i) => i.id).sort()).toEqual(['I-001', 'I-002']);
      expect((await read(mcp, 'listItems', { release: 'backlog' })).json.rows.map((i: { id: string }) => i.id)).toEqual(['I-002']);
      expect((await read(mcp, 'listItems', { initiative: 'none' })).json.total).toBe(2);
      expect((await read(mcp, 'listItems', { initiative: 'P-009' })).json.total).toBe(0);
    });

    it('listReleases, listInitiatives and listFeatures answer compact rows', async () => {
      const rel = (await read(mcp, 'listReleases')).json;
      expect(rel.rows.map((r: { id: string }) => r.id)).toEqual(['0.7.1', '0.8.0', 'backlog']);
      expect(rel.more).toBe(true); // listMax is 4 here: the fourth release (later) is a fourth row, the page is 3
      expect(rel.rows[1]).toMatchObject({ place: 2, id: '0.8.0', kind: 'release', status: 'in-progress', items: 1, work: 1 });
      expect((await read(mcp, 'listInitiatives')).json).toEqual({ rows: [], total: 0, more: false, nextOffset: null });
      expect((await read(mcp, 'listFeatures')).json).toMatchObject({ rows: [], more: false });
    });

    it('listDecisions: by number, with the turn; filters by turn and by status', async () => {
      const all = (await read(mcp, 'listDecisions')).json;
      expect(all.rows.map((d: { id: string }) => d.id)).toEqual(['W140', 'W141']);
      expect(all.rows[0]).toMatchObject({ id: 'W140', status: 'answered', d: 'D672', recommendation: 'b' });
      expect((await read(mcp, 'listDecisions', { status: 'open' })).json.rows.map((d: { id: string }) => d.id)).toEqual(['W141']);
      expect((await read(mcp, 'listDecisions', { turn: 'owner' })).json.rows.map((d: { id: string }) => d.id)).toEqual(['W141']);
      expect((await read(mcp, 'listDecisions', { turn: 'agent' })).json.rows).toEqual([]);
    });

    it('listBugs: worst first, only the ones a checkout holds, with the filters of the command line', async () => {
      const r = await read(mcp, 'listBugs', { open: true });
      // the worst first; the second is the stub of an owner's note about a bug no checkout holds a file for
      expect(r.json.rows.map((b: { id: string }) => b.id)).toEqual(['BUG-20261203-a', 'BUG-20261203-zzz']);
      expect(r.json.rows[0]).toMatchObject({ status: 'open', severity: 'blocker' });
      expect((await read(mcp, 'listBugs', { severity: 'minor' })).json.total).toBe(0);
      const bad = await read(mcp, 'listBugs', { severity: 'huge' });
      expect(bad.isError).toBe(true);
      expect(text(bad)).toMatch(/severity "huge" is not one of: blocker, unknown, major, minor/);
    });

    it('doctor answers the lists that have lines, each bounded by lines', async () => {
      const r = await read(mcp, 'doctor', { lines: 1 });
      expect(r.isError).toBeFalsy();
      expect(r.json.rows.length, 'the fixture has doctor lines, so the loop below checks something').toBeGreaterThan(0);
      for (const l of r.json.rows) {
        expect(l.count).toBeGreaterThan(0);
        expect(l.lines.length).toBeLessThanOrEqual(1);
      }
      const bad = await read(mcp, 'doctor', { lines: -1 });
      expect(text(bad)).toMatch(/lines must be a whole number from 0/);
    });

    it('a list is cut to the limit, never above the ceiling of the settings, and says more; a bad limit costs no read', async () => {
      const own = await connect({ client: tracker({ by: 'agent-7', url: S.url, run: 'limits', listDefault: 2, listMax: 3 }) });
      try {
        const dflt = (await read(own, 'listReleases')).json;
        expect([dflt.rows.length, dflt.total, dflt.more]).toEqual([2, 4, true]);
        const asked = (await read(own, 'listReleases', { limit: 1 })).json;
        expect([asked.rows.length, asked.more]).toEqual([1, true]);
        const over = (await read(own, 'listReleases', { limit: 1000 })).json;
        expect([over.rows.length, over.total, over.more]).toEqual([3, 4, true]);
        const zero = await read(own, 'listReleases', { limit: 0 });
        expect(zero.isError).toBe(true);
        expect(text(zero)).toMatch(/limit must be a whole number from 1/);
      } finally {
        await own.close();
      }
    });

    it('a program in the sandbox gets the same lists, with the same limits', async () => {
      const r = text(await exec.callTool({ name: 'execute', arguments: { code: 'const p = await tracker.listReleases({ limit: 50 }); return [p.rows.length, p.total, p.more];' } }));
      expect(r).toBe('returned: [4,4,false]\n[0 write(s) applied]');
    });

    it('owner-only operations stay refused through write and through execute, and nothing changes', async () => {
      const before = (await read(mcp, 'listDecisions', { status: 'open' })).json;
      const refusals: Record<string, RegExp> = {
        answerDecision: /^answerDecision is not offered over MCP \(owner only\)\.$/,
        confirmExtractedFact: /^confirmExtractedFact is not offered over MCP \(owner only\)\.$/,
        setBugSeverity: /^setBugSeverity is not a tracker write operation offered here/,
        closeRelease: /^closeRelease is not a tracker write operation offered here/,
        moveItems: /^moveItems is not a tracker write operation offered here/,
        addRelease: /^addRelease is not a tracker write operation offered here/,
      };
      for (const [op, expected] of Object.entries(refusals)) {
        const w = (await mcp.callTool({ name: 'write', arguments: { op, args: { id: 'W141', answer: 'a', severity: 'minor' } } })) as Text;
        expect(w.isError, op).toBe(true);
        expect(text(w), op).toMatch(expected);
        const p = (await exec.callTool({ name: 'execute', arguments: { code: `try { await call('${op}', { id: 'W141', answer: 'a' }); return 'applied'; } catch (e) { return [e.code, e.message]; }` } })) as Text;
        expect(text(p), op).toMatch(/^returned: \["(REFUSED|NOT_FOUND)","/);
        expect(text(p), op).toContain('[0 write(s) applied]');
      }
      expect((await read(mcp, 'listDecisions', { status: 'open' })).json).toEqual(before);
    });
  });

  describe('I-151: one test through a real `dragsilk mcp` process', () => {
    it('lists the work, the queue and the bugs over stdio, and keeps the tool list at four tools', async () => {
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [TRACK, 'mcp', '--agent', 'agent-9'],
        env: { PATH: process.env['PATH'] ?? '', DRAGSILK_URL: S.url, DRAGSILK_CONFIG: S.config, DRAGSILK_DATA: S.data, DRAGSILK_HOME: S.home, DRAGSILK_NO_GIT: '1' },
        stderr: 'pipe',
      });
      const c = new Client({ name: 'test-agent-host', version: '1.0.0' });
      await c.connect(transport);
      try {
        expect((await c.listTools()).tools.map((t) => t.name)).toEqual(['search', 'context', 'read', 'write']);
        expect((await read(c, 'listWork')).json.rows.map((w: { id: string }) => w.id)).toEqual(['slice8']);
        expect((await read(c, 'listQueue')).json.rows.map((w: { id: string }) => w.id)).toEqual(['I-001', 'BUG-20261203-a', 'I-002']);
        expect((await read(c, 'listBugs', { open: true, limit: 1 })).json).toMatchObject({ total: 2, more: true });
      } finally {
        await c.close();
      }
    });
  });
  const write = async (c: Client, op: string, args: Record<string, unknown> = {}): Promise<Text & { json: any }> => {
    const r = (await c.callTool({ name: 'write', arguments: { op, args } })) as Text;
    return Object.assign(r, { json: r.isError ? null : json(r) });
  };
  const rawWrite = async (c: Client, op: string, args: Record<string, unknown> = {}): Promise<Text> => (await c.callTool({ name: 'write', arguments: { op, args } })) as Text;
  const history = async (id: string): Promise<{ by: string; action: string; clientKey: string | null }[]> =>
    ((await read(mcp, 'history', { id, limit: 50 })).json as { by: string; action: string; clientKey: string | null }[]);

  describe('I-152: the writes of the lead agent', () => {
    let initiative = '';
    let item = '';

    it('makes an initiative, an item in it and a work item that builds the item, all as the agent of this session', async () => {
      const p = await write(mcp, 'newInitiative', { title: 'Parity over MCP', summary: 'The initiative the parity test makes.', goal: 'Show the lead agent writes' });
      expect(p.isError).toBeFalsy();
      initiative = p.json.id;
      expect(initiative).toMatch(/^P-\d{3,}$/);
      const i = await write(mcp, 'addItem', { title: 'Item over MCP', release: '0.8.0', summary: 'The item the parity test adds.', description: 'Why: the lead agent needs it.' });
      item = i.json.id;
      expect(item).toMatch(/^I-\d{3,}$/);
      expect((await write(mcp, 'setItemInitiative', { id: item, initiative })).isError).toBeFalsy();
      const w = await write(mcp, 'newWork', { id: 'parity-work', title: 'Work over MCP', summary: 'The work the parity test makes.', item });
      expect(w.isError).toBeFalsy();
      expect((await read(mcp, 'listItems', { initiative })).json.rows).toEqual([{ id: item, title: 'Item over MCP', status: 'planned', release: '0.8.0', initiative }]);
      expect((await read(mcp, 'listWork', { release: '0.8.0' })).json.rows).toContainEqual(expect.objectContaining({ id: 'parity-work', stage: 'brief', item }));
      expect((await read(mcp, 'listReady')).json.rows.map((r: { id: string }) => r.id)).toContain('parity-work');
      for (const id of [initiative, item, 'parity-work']) expect((await history(id)).every((c) => c.by === 'agent-7'), id).toBe(true);
    });

    it('changes the item, its status and the initiative; the same words and the same refusals as the command line', async () => {
      expect((await write(mcp, 'editItem', { id: item, title: 'Item over MCP, renamed', status: 'in-progress' })).isError).toBeFalsy();
      expect((await write(mcp, 'setItemStatus', { id: item, status: 'done' })).isError).toBeFalsy();
      const bad = await write(mcp, 'setItemStatus', { id: item, status: 'finished' });
      expect(bad.isError).toBe(true);
      expect(text(bad)).toMatch(/^refused \(BAD_INPUT\): .*status.*Nothing was recorded\.$/);
      expect((await read(mcp, 'listItems', { initiative })).json.rows[0]).toMatchObject({ title: 'Item over MCP, renamed', status: 'done' });
      expect((await write(mcp, 'editInitiative', { id: initiative, status: 'paused', goal: 'Paused for now' })).isError).toBeFalsy();
      expect((await read(mcp, 'listInitiatives', { status: 'paused' })).json.rows).toEqual([expect.objectContaining({ id: initiative, status: 'paused', items: 1, done: 1 })]);
      expect((await write(mcp, 'setItemInitiative', { id: item, initiative: null })).isError).toBeFalsy();
      expect((await read(mcp, 'listItems', { initiative: 'none' })).json.rows.map((r: { id: string }) => r.id)).toContain(item);
    });

    it('links an item to a bug and takes the link away; says that more is owed on a work item and clears it', async () => {
      expect((await write(mcp, 'linkItem', { id: item, target: 'BUG-20261203-a' })).isError).toBeFalsy();
      expect((await write(mcp, 'unlinkItem', { id: item, target: 'BUG-20261203-a' })).isError).toBeFalsy();
      // the server's own rules: a work item no commit names has nothing merged to be owed more on; clearing what is not there is a plain answer
      const owed = await write(mcp, 'setWorkOwed', { id: 'parity-work', reason: 'the second part is still owed' });
      expect(text(owed)).toMatch(/^refused \(REFUSED\): no commit names parity-work/);
      const clear = await write(mcp, 'setWorkOwed', { id: 'parity-work', clear: true });
      expect(clear.json.message).toBe('parity-work has no "more is owed" note');
      const actions = (await history(item)).map((c) => c.action);
      expect(actions).toEqual(expect.arrayContaining(['item.add', 'item.edit']));
    });

    it('does not move an item to another release: the argument is refused before anything is sent, through write and through execute', async () => {
      const r = await write(mcp, 'editItem', { id: item, release: 'backlog' });
      expect(r.isError).toBe(true);
      expect(text(r)).toMatch(/^refused \(REFUSED\): editItem: the argument release is not offered to agents \(moving an item to another release is the owner's/);
      const p = text(await exec.callTool({ name: 'execute', arguments: { code: `try { await tracker.editItem({ id: '${item}', release: 'backlog' }); return 'applied'; } catch (e) { return [e.code, e.message.slice(0, 60)]; }` } }));
      expect(p).toContain('"REFUSED"');
      expect(p).toContain('[0 write(s) applied]');
      expect((await read(mcp, 'listItems', { release: '0.8.0' })).json.rows.map((x: { id: string }) => x.id)).toContain(item);
    });

    it('what the command line does not let an agent do stays refused: a decision answer, a release, a severity, the lead agent\'s archive', async () => {
      for (const op of ['archive', 'restore', 'removeStub', 'stopLink', 'addEvidence', 'linkBugFile']) {
        const r = await write(mcp, op, { id: item });
        expect(r.isError, op).toBe(true);
        expect(text(r), op).toMatch(new RegExp(`^${op} is not offered over MCP \\(`));
      }
    });

    it('a program makes the same writes, as the same agent, and counts them', async () => {
      const r = text(await exec.callTool({ name: 'execute', arguments: { code: `const a = await tracker.addItem({ title: 'From a program', release: 'backlog', summary: 'An item a program adds.' }); await tracker.setItemStatus({ id: a.id, status: 'dropped' }); return a.id;` } }));
      expect(r).toMatch(/^returned: "I-\d+"\n\[2 write\(s\) applied\]$/);
    });
  });

  describe('I-152: one test through a real `dragsilk mcp` process', () => {
    it('adds an item and sets its status over stdio, and the list shows it', async () => {
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [TRACK, 'mcp', '--agent', 'agent-10'],
        env: { PATH: process.env['PATH'] ?? '', DRAGSILK_URL: S.url, DRAGSILK_CONFIG: S.config, DRAGSILK_DATA: S.data, DRAGSILK_HOME: S.home, DRAGSILK_NO_GIT: '1' },
        stderr: 'pipe',
      });
      const c = new Client({ name: 'test-agent-host', version: '1.0.0' });
      await c.connect(transport);
      try {
        const a = await write(c, 'addItem', { title: 'Item over stdio', release: 'backlog', summary: 'An item made by a real process.' });
        expect(a.isError).toBeFalsy();
        expect((await write(c, 'setItemStatus', { id: a.json.id, status: 'in-progress' })).isError).toBeFalsy();
        expect((await read(c, 'listItems', { release: 'backlog' })).json.rows).toContainEqual({ id: a.json.id, title: 'Item over stdio', status: 'in-progress', release: 'backlog', initiative: null });
        expect((await history(a.json.id)).map((h) => h.by)).toEqual(['agent-10', 'agent-10']);
        const refused = await write(c, 'editItem', { id: a.json.id, release: '0.8.0' });
        expect(text(refused)).toMatch(/^refused \(REFUSED\): editItem: the argument release/);
      } finally {
        await c.close();
      }
    });
  });
  describe('I-153: the agent name of one call', () => {
    const by = async (id: string): Promise<string[]> => (await history(id)).filter((h) => h.action !== 'work.new').map((h) => h.by);
    let sent = 0;
    let host: Client;
    let hostExec: Client;
    beforeAll(async () => {
      await must(g, 'newWork', { id: 'names-work', title: 'Work for the names', release: '0.8.0' }, 'orchestrator');
      const counting = ((input: string | URL | Request, init?: RequestInit) => {
        sent += 1;
        return fetch(input, init);
      }) as typeof fetch;
      // the host's one entry, with a session of the host, as `dragsilk mcp --agent host-agent --session host-s1` builds it
      const client = tracker({ by: 'host-agent', url: S.url, run: 'names', fetch: withSession(counting, S.url, 'host-s1', 'host-agent') });
      host = await connect({ client, runner: programRunner({ mcp_execute_enabled: true }) });
      hostExec = host;
    });
    afterAll(async () => host?.close());

    it('the rules of --agent: 1 to 120 plain characters, and a name that starts with owner is refused', () => {
      expect(agentNameProblem('sub-1')).toBeNull();
      expect(agentNameProblem('a'.repeat(120))).toBeNull();
      for (const bad of ['', '   ', 'a'.repeat(121), 'two\nlines', 'owner', 'Owner-bot', '  owner, by comment', 42]) expect(agentNameProblem(bad), String(bad)).toMatch(/agent name/);
    });

    const LOOK_ALIKES = ['\u041Ewner', '\u200bowner', '\u202eowner', '\u0085owner', 'agent\u2028owner', 'agent\nowner', '\towner', ' owner', 'agent '];

    it('a look-alike name is refused by the write tool and by execute before anything is sent, and the rule is named', async () => {
      const sentBefore = sent;
      for (const name of LOOK_ALIKES) {
        const w = (await host.callTool({ name: 'write', arguments: { op: 'addNote', args: { id: 'names-work', section: 'log', text: 'x' }, agent: name } })) as Text;
        expect(w.isError, JSON.stringify(name)).toBe(true);
        expect(text(w), JSON.stringify(name)).toMatch(/^agent: the agent name (may use printable ASCII characters only|must not start or end with a space)/);
        const e = (await host.callTool({ name: 'execute', arguments: { code: 'return 1', agent: name } })) as Text;
        expect(e.isError, JSON.stringify(name)).toBe(true);
        expect(text(e)).toMatch(/^agent: the agent name /);
      }
      expect(sent).toBe(sentBefore);
      // a claim made as a look-alike agent is refused the same way
      const c = (await host.callTool({ name: 'write', arguments: { op: 'claimWork', args: { id: 'names-work', agent: '\u041Ewner' } } })) as Text;
      expect(text(c)).toMatch(/^agent: the agent name may use printable ASCII characters only/);
    });

    it('a look-alike name that is sent to the server anyway (a line of the outbox written by hand) is refused there, set aside and reported, and the line behind it goes through', async () => {
      const own = await startTestServer();
      try {
        const env = parseEnv({ DRAGSILK_HOME: own.home, DRAGSILK_URL: own.url, DRAGSILK_CONFIG: own.config, DRAGSILK_DATA: own.data });
        const box = new Outbox(join(own.home, 'outbox'));
        const line = (clientKey: string, by: string) => ({ v: 1 as const, at: new Date().toISOString(), command: `hand ${clientKey}`, mutation: 'addNote', variables: { id: 'names-work', section: 'log', text: clientKey }, by, clientKey, home: homeIdOf(own.home) });
        await box.append([line('hand/1', '\u041Ewner'), line('hand/2', 'agent\u200b'), line('hand/3', 'plain-agent')]);
        const cli = new Cli(env, loadConfig(env.configPath));
        expect(await cli.waitingBehind(own.url)).toBeNull();
        expect(box.count()).toBe(0);
        expect(readRefused(own.home).filter((l) => (l as { clientKey: string }).clientKey.startsWith('hand/')).map((l) => (l as { clientKey: string; code: string }).code)).toEqual(['BAD_INPUT', 'BAD_INPUT']);
        const h = await tracker({ by: 'reader', url: own.url, run: 'hand-reader' }).history({ id: 'names-work', limit: 5 });
        expect(h.map((x) => x.by)).not.toContain('\u041Ewner');
      } finally {
        await own.close();
      }
    });

    it('a queued line with arguments of the wrong type is a refusal of that line (set aside, reported), not a fault that stops the queue: the good line behind it is applied', async () => {
      const own = await startTestServer();
      try {
        const box = new Outbox(join(own.home, 'outbox'));
        const line = (clientKey: string, mutation: string, variables: Record<string, unknown>) => ({ v: 1 as const, at: new Date().toISOString(), command: `mcp ${mutation} ${clientKey}`, mutation, variables, by: 'plain-agent', clientKey, home: homeIdOf(own.home) });
        await box.append([
          line('types/1', 'acknowledge', { ownerNs: 'x' }),
          line('types/2', 'setStage', { id: { a: 1 }, stage: 2 }),
          line('types/3', 'addNote', { id: 'names-work', section: 'log', text: 'the good line behind two bad ones' }),
        ]);
        const r = await own.srv.jobs.replayNow();
        expect(r).toEqual({ sent: 1, refused: 2, left: 0 });
        expect(box.count()).toBe(0);
        const refusedLines = readRefused(own.home).filter((l) => (l as { clientKey: string }).clientKey.startsWith('types/')) as { clientKey: string; code: string }[];
        expect(refusedLines.map((l) => [l.clientKey, l.code])).toEqual([['types/1', 'BAD_REQUEST'], ['types/2', 'BAD_REQUEST']]);
        const h = await tracker({ by: 'reader', url: own.url, run: 'types-reader' }).history({ id: 'names-work', limit: 3 });
        expect(h[0]).toMatchObject({ by: 'plain-agent', action: expect.stringContaining('note') });
      } finally {
        await own.close();
      }
    });

    it('a subagent gets a session under the host\'s, one per name; the entry\'s own name keeps the host\'s session', () => {
      expect(sessionFor('host-s1', 'host-agent', 'host-agent')).toBe('host-s1');
      expect(sessionFor('host-s1', 'host-agent', 'sub-1')).toBe('host-s1.sub-1');
      // a name that is changed to fit (or cut) gets a short hash, so that two names never share a session id
      expect(sessionFor('host-s1', 'host-agent', 'sub 1/x')).toMatch(/^host-s1\.sub-1-x-[0-9a-f]{6}$/);
      expect(sessionFor('host-s1', 'host-agent', 'a b')).not.toBe(sessionFor('host-s1', 'host-agent', 'a-b'));
      expect(sessionFor('host-s1', 'host-agent', '*')).not.toBe(sessionFor('host-s1', 'host-agent', 'agent'));
      expect(sessionFor('s'.repeat(128), 'a', 'b')).toHaveLength(128);
      expect(sessionFor('host-s1', 'host-agent', 'n'.repeat(120))).toHaveLength(128);
      expect(sessionFor('host-s1', 'host-agent', `${'n'.repeat(119)}x`)).not.toBe(sessionFor('host-s1', 'host-agent', `${'n'.repeat(119)}y`));
    });

    it('without agent the write is recorded as the entry; with agent, as that name; both numbered in the one run of the entry', async () => {
      const a = await write(host, 'addNote', { id: 'names-work', section: 'log', text: 'as the entry' });
      expect(a.isError).toBeFalsy();
      const r = (await host.callTool({ name: 'write', arguments: { op: 'addNote', args: { id: 'names-work', section: 'log', text: 'as a subagent' }, agent: 'sub-1' } })) as Text;
      expect(r.isError).toBeFalsy();
      const h = await tracker({ by: 'reader', url: S.url, run: 'reader-names' }).query<{ history: { by: string; clientKey: string | null; action: string }[] }>('query($id: ID!) { history(id: $id) { by clientKey action } }', { id: 'names-work' });
      expect(h.history.filter((c) => c.clientKey?.startsWith('names/')).map((c) => [c.by, c.clientKey])).toEqual([['sub-1', 'names/2'], ['host-agent', 'names/1']]);
    });

    it('records both: the change is in a session of the subagent whose id starts with the host\'s', async () => {
      const rows = await g.cypher(
        `MATCH (c:Change)-[:IN_SESSION]->(s:Session)-[:SESSION_OF]->(a:Agent) WHERE c.summary CONTAINS 'names-work' RETURN DISTINCT s.id AS session, a.id AS agent ORDER BY session`,
      );
      expect(rows).toEqual([{ session: 'host-s1', agent: 'host-agent' }, { session: 'host-s1.sub-1', agent: 'sub-1' }]);
    });

    it('a name the rules refuse is refused before anything is sent, through write and through execute', async () => {
      const before = sent;
      for (const bad of ['owner', 'Owner-bot', ' owner, by comment', 'x'.repeat(121), 'a\u0007b']) {
        const r = (await host.callTool({ name: 'write', arguments: { op: 'addNote', args: { id: 'names-work', section: 'log', text: 'x' }, agent: bad } })) as Text;
        expect(r.isError, bad).toBe(true);
        expect(text(r), bad).toMatch(/^agent: .*agent name.*Nothing was sent\.$/);
        const e = (await host.callTool({ name: 'execute', arguments: { code: 'return 1;', agent: bad } })) as Text;
        expect(e.isError, bad).toBe(true);
        expect(text(e), bad).toMatch(/^agent: .*agent name/);
      }
      expect(sent).toBe(before);
      expect(await by('names-work')).not.toContain('owner');
    });

    it('a program runs as the agent of the call; it cannot change the name inside', async () => {
      const r = text(await hostExec.callTool({ name: 'execute', arguments: { agent: 'sub-2', code: "await tracker.addNote({ id: 'names-work', section: 'log', text: 'from a program' }); return typeof tracker.as;" } }));
      expect(r).toBe('returned: "undefined"\n[1 write(s) applied]');
      expect((await history('names-work')).some((c) => c.by === 'sub-2')).toBe(true);
    });

    it('a claim is made as the agent that claims, as `dragsilk claim --agent` is; two different names are refused', async () => {
      const bad = (await host.callTool({ name: 'write', arguments: { op: 'claimWork', args: { id: 'names-work', agent: 'sub-3' }, agent: 'sub-4' } })) as Text;
      expect(bad.isError).toBe(true);
      expect(text(bad)).toMatch(/^agent "sub-4" is not the agent being claimed \("sub-3"\)/);
      const ok = await write(host, 'claimWork', { id: 'names-work', agent: 'sub-3', model: 'm', lease: 30 });
      expect(ok.isError).toBeFalsy();
      expect((await history('names-work'))[0]!).toMatchObject({ by: 'sub-3', action: 'work.claim' });
      const lease = await g.cypher(`MATCH (w:Work {id: 'names-work'}) RETURN w.leaseSession AS session`);
      expect(lease).toEqual([{ session: 'host-s1.sub-3' }]);
    });
  });

  describe('I-153: one test through a real `dragsilk mcp` process', () => {
    it('--agent and --session name the entry; agent on one call names a subagent, recorded under its own session', async () => {
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [TRACK, 'mcp', '--agent', 'host-stdio', '--session', 'stdio-s1'],
        env: { PATH: process.env['PATH'] ?? '', DRAGSILK_URL: S.url, DRAGSILK_CONFIG: S.config, DRAGSILK_DATA: S.data, DRAGSILK_HOME: S.home, DRAGSILK_NO_GIT: '1' },
        stderr: 'pipe',
      });
      const c = new Client({ name: 'test-agent-host', version: '1.0.0' });
      await c.connect(transport);
      try {
        expect((await write(c, 'addNote', { id: 'names-work', section: 'log', text: 'host over stdio' })).isError).toBeFalsy();
        const sub = (await c.callTool({ name: 'write', arguments: { op: 'addNote', args: { id: 'names-work', section: 'log', text: 'sub over stdio' }, agent: 'stdio-sub' } })) as Text;
        expect(sub.isError).toBeFalsy();
        const owner = (await c.callTool({ name: 'write', arguments: { op: 'addNote', args: { id: 'names-work', section: 'log', text: 'x' }, agent: 'owner' } })) as Text;
        expect(text(owner)).toMatch(/^agent: an agent name must not start with "owner"/);
        const rows = await g.cypher(`MATCH (c:Change)-[:IN_SESSION]->(s:Session)-[:SESSION_OF]->(a:Agent) WHERE s.id STARTS WITH 'stdio-s1' RETURN DISTINCT s.id AS session, a.id AS agent ORDER BY session`);
        expect(rows).toEqual([{ session: 'stdio-s1', agent: 'host-stdio' }, { session: 'stdio-s1.stdio-sub', agent: 'stdio-sub' }]);
        expect(((await history('names-work')) as { by: string }[]).slice(0, 2).map((h) => h.by)).toEqual(['stdio-sub', 'host-stdio']);
      } finally {
        await c.close();
      }
    });
  });
  describe('I-154: the server is down', () => {
    const down = ((): Promise<Response> => Promise.reject(new TypeError('fetch failed'))) as typeof fetch;
    const unsent: { call: unknown; command: string; why: string | null }[] = [];
    const queue: NonNullable<McpOptions['queue']> = async (call, command, why) => {
      unsent.push({ call, command, why });
      return { pending: unsent.length, behind: why === null ? 'the tracker refused an earlier call' : null };
    };
    const offline = async (extra: Partial<McpOptions> = {}, opts: { held?: string } = {}): Promise<Client> =>
      connect({ client: tracker({ by: 'agent-7', url: 'http://127.0.0.1:1', run: 'down', fetch: down, ...(opts.held !== undefined ? { beforeWrite: async () => opts.held! } : {}) }), queue, ...extra });

    it('a write that finds nobody is kept, with the key it would have had, and the answer says QUEUED, not recorded yet', async () => {
      unsent.length = 0;
      const c = await offline();
      try {
        const r = await rawWrite(c, 'addNote', { id: 'names-work', section: 'log', text: 'while down' });
        expect(r.isError).toBeFalsy();
        expect(text(r)).toBe(QUEUED('mcp addNote names-work', 1, null));
        expect(text(r)).toMatch(/^QUEUED, not recorded yet: mcp addNote names-work\. The tracker did not answer;/);
        expect(text(r)).toContain('Do not send it again');
        expect(unsent).toEqual([{ call: { mutation: 'addNote', variables: { id: 'names-work', section: 'log', text: 'while down' }, clientKey: 'down/1', by: 'agent-7' }, command: 'mcp addNote names-work', why: expect.stringContaining('did not answer') }]);
        // a second write is the second key
        await rawWrite(c, 'addNote', { id: 'names-work', section: 'log', text: 'again' });
        expect((unsent[1]!.call as { clientKey: string }).clientKey).toBe('down/2');
      } finally {
        await c.close();
      }
    });

    it('the text an agent puts in an id or a title is cut and stripped of control and escape characters before it is kept in the command', async () => {
      unsent.length = 0;
      const c = await offline();
      try {
        const dirty = '\u001b]0;pwned\u0007\u001b[2Jslice\n\u202eevil' + 'x'.repeat(100);
        await rawWrite(c, 'setStage', { id: dirty, stage: 'build' });
        await rawWrite(c, 'newInitiative', { title: `\u001b[31m${'t'.repeat(60)}`, summary: 's', goal: 'g' });
        for (const u of unsent) {
          expect(u.command).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e]/);
          expect(u.command.length).toBeLessThanOrEqual('mcp newInitiative '.length + 40);
        }
        expect(unsent[0]!.command).toBe(`mcp setStage ]0;pwned[2Jslice evil${'x'.repeat(16)}...`);
      } finally {
        await c.close();
      }
    });

    it('the command line\'s keepForLater cuts a command it is given, and the server prints a refused line without control characters', async () => {
      const own = await startTestServer();
      const written: string[] = [];
      const spy = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array): boolean => {
        written.push(String(chunk));
        return true;
      }) as typeof process.stderr.write);
      try {
        const env = parseEnv({ DRAGSILK_HOME: own.home, DRAGSILK_URL: `http://127.0.0.1:${TEST_PORTS.down}`, DRAGSILK_PORT: String(TEST_PORTS.down), DRAGSILK_CONFIG: own.config, DRAGSILK_DATA: own.data });
        const cli = new Cli(env, loadConfig(env.configPath));
        await cli.keepForLater({ command: `mcp setStage \u001b]0;pwned\u0007\u001b[2J${'y'.repeat(300)}`, mutation: 'setStage', variables: { id: 'x', stage: 'build' }, by: 'plain-agent', clientKey: 'esc/1' }, 'nothing is listening');
        const stored = (lines(join(own.home, 'outbox', 'calls.jsonl')) as { command: string }[]).find((l) => l.command.startsWith('mcp setStage'))!;
        expect(stored.command).toMatch(/^mcp setStage \]0;pwned\[2Jy+\.\.\.$/);
        expect(stored.command.length).toBe(120);
        // a line written by hand with escape characters in its command: refused at replay, and the printed line is clean
        const box = new Outbox(join(own.home, 'outbox'));
        await box.append([{ v: 1 as const, at: new Date().toISOString(), command: 'mcp \u001b]0;pwned\u0007\u001b[2Jevil', mutation: 'setStage', variables: { id: 'no-such-work', stage: 'build' }, by: 'plain-agent', clientKey: 'esc/2', home: homeIdOf(own.home) }]);
        await own.srv.jobs.replayNow();
        const printed = written.join('');
        expect(printed).toContain('refused a call from the outbox');
        expect(printed).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
      } finally {
        spy.mockRestore();
        await own.close();
      }
    });

    it('the name of the call is the name kept; a name the rules refuse is refused and nothing is kept', async () => {
      unsent.length = 0;
      const c = await offline();
      try {
        await c.callTool({ name: 'write', arguments: { op: 'addNote', args: { id: 'names-work', section: 'log', text: 'x' }, agent: 'sub-9' } });
        expect((unsent[0]!.call as { by: string }).by).toBe('sub-9');
        const bad = (await c.callTool({ name: 'write', arguments: { op: 'addNote', args: { id: 'names-work', section: 'log', text: 'x' }, agent: 'owner' } })) as Text;
        expect(bad.isError).toBe(true);
        expect(unsent).toHaveLength(1);
      } finally {
        await c.close();
      }
    });

    it('a read while the server is down stays an error, and keeps nothing', async () => {
      unsent.length = 0;
      const c = await offline();
      try {
        const r = (await c.callTool({ name: 'read', arguments: { op: 'listWork', args: {} } })) as Text;
        expect(r.isError).toBe(true);
        expect(text(r)).toMatch(/^the tracker did not answer: .*did not answer \(fetch failed\)\.$/);
        expect(text(await c.callTool({ name: 'context', arguments: { id: 'names-work' } }))).toMatch(/did not answer/);
        expect(unsent).toEqual([]);
      } finally {
        await c.close();
      }
    });

    it('when the outbox cannot take the call, the answer says nothing was kept (it is not QUEUED)', async () => {
      const c = await offline({ queue: async () => { throw new Error('nothing answers at DRAGSILK_URL and it is not this data home\'s own server'); } });
      try {
        const r = await rawWrite(c, 'addNote', { id: 'names-work', section: 'log', text: 'x' });
        expect(r.isError).toBe(true);
        expect(text(r)).toMatch(/^the tracker did not answer: .*Nothing was recorded and nothing was kept for later \(nothing answers at DRAGSILK_URL/);
        expect(text(r)).not.toContain('QUEUED');
      } finally {
        await c.close();
      }
    });

    it('a call that is held back because earlier calls wait is not sent, and goes behind them', async () => {
      unsent.length = 0;
      let sentHere = 0;
      const counting = ((...a: Parameters<typeof fetch>) => { sentHere += 1; return fetch(...a); }) as typeof fetch;
      const c = await connect({ client: tracker({ by: 'agent-7', url: S.url, run: 'held', fetch: counting, beforeWrite: async () => 'the tracker refused an earlier call' }), queue });
      try {
        const r = await rawWrite(c, 'addNote', { id: 'names-work', section: 'log', text: 'held' });
        expect(unsent[0]!.why).toBeNull();
        expect(text(r)).toBe(QUEUED('mcp addNote names-work', 1, 'the tracker refused an earlier call'));
        expect(text(r)).toMatch(/^QUEUED, not recorded yet: mcp addNote names-work\. The tracker answers, but earlier saved calls could not be sent \(the tracker refused an earlier call\), so this one waits behind them;/);
        expect(sentHere).toBe(0);
      } finally {
        await c.close();
      }
    });

    it('a program fails as a whole when the tracker does not answer, even if it caught the error, and keeps nothing', async () => {
      unsent.length = 0;
      const c = await offline({ runner: programRunner({ mcp_execute_enabled: true }) });
      try {
        const r = (await c.callTool({ name: 'execute', arguments: { code: "let seen = 'none'; try { await tracker.addNote({ id: 'names-work', section: 'log', text: 'x' }); } catch (e) { seen = e.message; } await tracker.addNote({ id: 'names-work', section: 'log', text: 'y' }); return seen;" } })) as Text;
        expect(r.isError).toBe(true);
        expect(text(r)).toMatch(/error: the tracker did not answer \(.*\)\. The program stopped as a whole: 0 write\(s\) were applied before it, and nothing was kept for later/);
        expect(unsent).toEqual([]);
      } finally {
        await c.close();
      }
    });

    it('a kept line carries the data home, the agent, the session and the key, and goes into the outbox the command line reads', async () => {
      const home = S.home;
      const env = parseEnv({ DRAGSILK_HOME: home, DRAGSILK_URL: `http://127.0.0.1:${TEST_PORTS.down}`, DRAGSILK_PORT: String(TEST_PORTS.down), DRAGSILK_CONFIG: S.config, DRAGSILK_DATA: S.data });
      const cli = new Cli(env, loadConfig(env.configPath));
      const before = new Outbox(join(home, 'outbox')).count();
      const kept = await cli.keepForLater({ command: 'mcp addNote x', mutation: 'addNote', variables: { id: 'x', section: 'log', text: 't' }, by: 'sub-1', clientKey: 'mcp-1/1', session: 's.sub-1' }, 'nothing is listening');
      expect(kept).toEqual({ pending: before + 1, behind: null });
      const mine = (lines(join(home, 'outbox', 'calls.jsonl')) as { clientKey: string }[]).find((l) => l.clientKey === 'mcp-1/1');
      expect(mine).toMatchObject({ v: 1, command: 'mcp addNote x', mutation: 'addNote', by: 'sub-1', session: 's.sub-1', home: homeIdOf(home), variables: { id: 'x', section: 'log', text: 't' } });
      // replayed into another data folder it is set aside, never sent (OTHER_HOME), and a line with no data folder too (NO_HOME)
      const box = new Outbox(join(home, 'outbox'));
      const sentTo: string[] = [];
      const r = await replay(box, { send: async (m) => { sentTo.push(m); return { kind: 'unreachable', why: 'x' }; }, agentOf: async () => null }, { home: 'another-data-home-id' });
      expect(sentTo).toEqual([]);
      expect(r.refused.map((x) => x.command)).toContain('mcp addNote x');
      expect(readRefused(home)).toContainEqual(expect.objectContaining({ clientKey: 'mcp-1/1', code: 'OTHER_HOME' }));
    });
  });

  describe('I-154: the server comes back (fix)', () => {
    it('after an outage the next write finds the server again, also with no DRAGSILK_URL: the base is the one the MCP serves, never a port scan cached as "nothing"', async () => {
      const away = TEST_PORTS.down;
      const env = parseEnv({ DRAGSILK_HOME: S.home, DRAGSILK_CONFIG: S.config, DRAGSILK_DATA: S.data, DRAGSILK_PORT: String(away) }); // no DRAGSILK_URL
      expect(env.url).toBeNull();
      const cli = new Cli(env, loadConfig(env.configPath));
      const box = new Outbox(join(S.home, 'outbox'));
      const before = box.count();
      await cli.keepForLater({ command: 'mcp addNote names-work', mutation: 'addNote', variables: { id: 'names-work', section: 'log', text: 'kept while away' }, by: 'sub-r', clientKey: 'regress/1' }, 'nothing is listening');
      expect(box.count()).toBe(before + 1);
      // still away: earlier calls wait, so the next write goes behind them
      expect(await cli.waitingBehind(`http://127.0.0.1:${away}`)).not.toBeNull();
      expect(await cli.waitingBehind(`http://127.0.0.1:${away}`)).not.toBeNull();
      // the server is back: what waits is sent, in order, and this write may go first
      expect(await cli.waitingBehind(S.url)).toBeNull();
      expect(box.count()).toBe(before);
      expect((await history('names-work')).some((c) => c.by === 'sub-r')).toBe(true);
    });
  });

  describe('I-154: one test through a real `dragsilk mcp` process', () => {
    it('the server stops: the write is QUEUED in the data home\'s outbox, a read is an error; the server returns: the queued calls are sent in order before the next write', async () => {
      const own = await startTestServer();
      const port = Number(/:(\d+)$/.exec(own.url)![1]);
      let held: { release: () => Promise<void> } | null = null;
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [TRACK, 'mcp', '--agent', 'host-q', '--session', 'q-s1'],
        env: { PATH: process.env['PATH'] ?? '', DRAGSILK_URL: own.url, DRAGSILK_PORT: String(port), DRAGSILK_CONFIG: own.config, DRAGSILK_DATA: own.data, DRAGSILK_HOME: own.home, DRAGSILK_NO_GIT: '1' },
        stderr: 'pipe',
      });
      const c = new Client({ name: 'test-agent-host', version: '1.0.0' });
      let errs = '';
      transport.stderr?.on('data', (d: Buffer) => { errs += String(d); });
      await c.connect(transport).catch((e) => { throw new Error(`${String(e)} ${errs}`); });
      let again: TestServer | null = null;
      try {
        const note = (t: string, agent?: string) => c.callTool({ name: 'write', arguments: { op: 'addNote', args: { id: 'names-work', section: 'log', text: t }, ...(agent ? { agent } : {}) } }) as Promise<Text>;
        expect((await note('q: before')).isError).toBeFalsy();
        await own.close();
        held = await holdPort(port); // the port is not given to another worker while the server is away
        const queued = await note('q: while down');
        expect(queued.isError).toBeFalsy();
        expect(text(queued)).toMatch(/^QUEUED, not recorded yet: mcp addNote names-work\. The tracker did not answer; the call is kept in this data home's outbox \(1 waiting\)/);
        const sub = await note('q: while down, a subagent', 'q-sub');
        expect(text(sub)).toMatch(/\(2 waiting\)/);
        expect(text(await note('x', 'owner'))).toMatch(/^agent: an agent name must not start with "owner"/);
        const rd = (await c.callTool({ name: 'read', arguments: { op: 'listWork' } })) as Text;
        expect(rd.isError).toBe(true);
        expect(text(rd)).toMatch(/^the tracker did not answer/);
        // the same outbox the command line reads: dragsilk outbox lists both
        const listed = await track(own, 'outbox');
        expect(listed.out).toContain('mcp addNote names-work');
        expect((lines(join(own.home, 'outbox', 'calls.jsonl')) as { by: string; session: string; home: string }[]).map((l) => [l.by, l.session, l.home])).toEqual([
          ['host-q', 'q-s1', homeIdOf(own.home)],
          ['q-sub', 'q-s1.q-sub', homeIdOf(own.home)],
        ]);
        // the server is back, same data folder and port: the next write sends the two, in order, then itself
        await held.release();
        held = null;
        for (let i = 0; again === null; i++) {
          try {
            again = await startTestServer({ port, home: own.home, data: own.data });
          } catch (e) {
            if (i >= 20) throw e;
            await new Promise((r) => setTimeout(r, 25));
          }
        }
        expect((await note('q: after')).isError).toBeFalsy();
        expect(lines(join(own.home, 'outbox', 'calls.jsonl'))).toEqual([]);
        const h = await tracker({ by: 'reader', url: again.url, run: 'q-reader' }).query<{ history: { by: string; summary: string }[] }>('query($id: ID!) { history(id: $id, limit: 6) { by summary } }', { id: 'names-work' });
        expect(h.history.slice(0, 3).map((x) => x.by)).toEqual(['host-q', 'q-sub', 'host-q']); // newest first: the write itself, then the two kept ones in the order they were kept
      } finally {
        await c.close();
        await again?.close();
        await held?.release();
      }
    });
  });
  describe('the denials of the client, and what the server accepts itself', () => {
    it('editItem with release is refused by the client before it is sent, and the server accepts it from an agent that posts to it itself (the docs say so)', async () => {
      const item = (await write(mcp, 'addItem', { title: 'Item to move', release: '0.8.0', summary: 'An item the denial test moves.' })).json.id as string;
      const viaTools = await write(mcp, 'editItem', { id: item, release: 'backlog' });
      expect(text(viaTools)).toMatch(/^refused \(REFUSED\): editItem: the argument release is not offered to agents/);
      expect((await read(mcp, 'listItems', { release: '0.8.0' })).json.rows.map((r: { id: string }) => r.id)).toContain(item);
      const r = await fetch(`${S.url}/graphql`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-dragsilk': '1' },
        body: JSON.stringify({ query: mutationDocument('editItem', { id: item, release: 'backlog' }), variables: { id: item, release: 'backlog', caller: { by: 'agent-direct' } } }),
      });
      expect(JSON.stringify(await r.json())).toContain('"ok":true');
    });
  });

  describe('M1: a program may not write in bulk', () => {
    it('a program that makes more writes than sandbox_max_writes (default 20) is stopped with an error naming the setting; the writes it made stay applied and are counted, even when it catches the refusal', async () => {
      const code = "let n = 0; for (let i = 0; i < 25; i++) { try { await tracker.addNote({ id: 'slice8', section: 'log', text: 'bulk ' + i }); n++; } catch (e) { return 'caught: ' + e.message; } } return n;";
      const r = (await exec.callTool({ name: 'execute', arguments: { code } })) as Text;
      expect(r.isError).toBe(true);
      expect(text(r)).toMatch(/error: the program made more writes than the write limit \(20, the setting sandbox_max_writes\)\. The program was stopped: 20 write\(s\) were applied before it and stay applied/);
      const notes = await g.cypher(`MATCH (n:Note) WHERE n.text STARTS WITH 'bulk ' RETURN n.text AS text`);
      expect(notes).toHaveLength(20);
      // a setting changes it, and 0 allows no write at all
      const small = await connect(session('writes3', { runner: programRunner({ mcp_execute_enabled: true, sandbox_max_writes: 1 }) }));
      try {
        const two = (await small.callTool({ name: 'execute', arguments: { code: "await tracker.addNote({ id: 'slice8', section: 'log', text: 'one' }); await tracker.addNote({ id: 'slice8', section: 'log', text: 'two' }); return 1;" } })) as Text;
        expect(text(two)).toMatch(/\(1, the setting sandbox_max_writes\)\. The program was stopped: 1 write\(s\) were applied/);
        // reads are not writes
        const reads = (await small.callTool({ name: 'execute', arguments: { code: 'for (let i = 0; i < 30; i++) await tracker.listWork({}); return 1;' } })) as Text;
        expect(reads.isError).toBeFalsy();
      } finally {
        await small.close();
      }
    });

    it('newWork with from (it takes an entry out of the owner\'s queue) is refused inside execute, and allowed over write, as on the command line', async () => {
      const p = text(await exec.callTool({ name: 'execute', arguments: { code: "try { await tracker.newWork({ id: 'from-queue', title: 'x', from: 'I-002' }); return 'applied'; } catch (e) { return [e.code, e.message]; }" } }));
      expect(p).toContain('"REFUSED","newWork with from is not offered to programs');
      expect((await read(mcp, 'listQueue')).json.rows.map((r: { id: string }) => r.id)).toContain('I-002');
      const w = await write(mcp, 'newWork', { id: 'from-queue', title: 'From the queue', summary: 'A work item made from a queued item.', from: 'I-002' });
      expect(w.isError, text(w)).toBeFalsy();
      expect((await read(mcp, 'listQueue')).json.rows.map((r: { id: string }) => r.id)).not.toContain('I-002');
    });
  });

  describe('writes of one MCP process keep their order', () => {
    it('two write calls at once are sent in the order they came in, even when the first one is slower to start', async () => {
      const sentOrder: string[] = [];
      const done = { ok: true, id: 'x', message: null, change: null };
      const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { variables: { text?: string } };
        sentOrder.push(String(body.variables.text));
        return new Response(JSON.stringify({ data: { addNote: done } }), { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch;
      let first = true;
      const client = tracker({ by: 'agent-7', url: 'http://127.0.0.1:1', run: 'order', fetch: fakeFetch, beforeWrite: async () => {
        const slow = first;
        first = false;
        if (slow) await new Promise((r) => setTimeout(r, 150)); // the first call looks at the outbox for a while
        return null;
      } });
      const c = await connect({ client });
      try {
        const a = c.callTool({ name: 'write', arguments: { op: 'addNote', args: { id: 'slice8', section: 'log', text: 'first' } } });
        const b = c.callTool({ name: 'write', arguments: { op: 'addNote', args: { id: 'slice8', section: 'log', text: 'second' } } });
        await Promise.all([a, b]);
        expect(sentOrder).toEqual(['first', 'second']);
      } finally {
        await c.close();
      }
    });
  });

  describe('M4: a slow tracker', () => {
    const timeout = ((): Promise<Response> => Promise.reject(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }))) as typeof fetch;

    it('a write that times out is kept, and the answer says it MAY already be recorded and that the key makes sending it from the outbox safe', async () => {
      const kept: string[] = [];
      const c = await connect({ client: tracker({ by: 'agent-7', url: 'http://127.0.0.1:1', run: 'slow', fetch: timeout }), queue: async (_call, command) => { kept.push(command); return { pending: 1, behind: null }; } });
      try {
        const r = (await c.callTool({ name: 'write', arguments: { op: 'addNote', args: { id: 'slice8', section: 'log', text: 'slow' } } })) as Text;
        expect(r.isError).toBeFalsy();
        expect(text(r)).toMatch(/^QUEUED, not recorded yet: mcp addNote slice8\./);
        expect(text(r)).toContain('the write MAY already be recorded');
        expect(text(r)).toContain('applies it once, never twice');
        expect(kept).toEqual(['mcp addNote slice8']);
      } finally {
        await c.close();
      }
    });

    it('a write in a program that times out ends the program with an error that says the write MAY have been applied, to read first, and that a repeat can make a second record', async () => {
      const c = await connect({ client: tracker({ by: 'agent-7', url: 'http://127.0.0.1:1', run: 'slow2', fetch: timeout }), runner: programRunner({ mcp_execute_enabled: true }) });
      try {
        const r = (await c.callTool({ name: 'execute', arguments: { code: "await tracker.addItem({ title: 'x', release: '0.8.0', summary: 's' }); return 1;" } })) as Text;
        expect(r.isError).toBe(true);
        expect(text(r)).toContain('MAY have been applied');
        expect(text(r)).toContain('read before you repeat it');
        expect(text(r)).toContain('can create a second record');
        // a read that times out says nothing about a write
        const rd = (await c.callTool({ name: 'execute', arguments: { code: 'await tracker.listWork({}); return 1;' } })) as Text;
        expect(text(rd)).not.toContain('MAY have been applied');
      } finally {
        await c.close();
      }
    });

    it('the same clientKey sent twice is applied once (what the outbox replay relies on), and a new key is a new record', async () => {
      const post = async (key: string): Promise<unknown> => {
        const doc = mutationDocument('addNote', { id: 'slice8', section: 'log', text: 'keyed note' });
        const res = await fetch(`${S.url}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dragsilk': '1' }, body: JSON.stringify({ query: doc, variables: { id: 'slice8', section: 'log', text: 'keyed note', caller: { by: 'agent-7', clientKey: key } } }) });
        return res.json();
      };
      const key = `key-${Date.now()}`;
      await post(key);
      await post(key);
      expect(await g.cypher(`MATCH (n:Note) WHERE n.text = 'keyed note' RETURN n.id AS id`)).toHaveLength(1);
      await post(`${key}-2`);
      expect(await g.cypher(`MATCH (n:Note) WHERE n.text = 'keyed note' RETURN n.id AS id`)).toHaveLength(2);
    });

    it('dragsilk mcp reads DRAGSILK_WAIT_MS as the command line does: a tracker slower than that is a timeout, not a long wait', async () => {
      const home = S.home;
      const slow = createServer((req, res) => {
        if (req.method === 'GET') {
          res.writeHead(200, { 'x-dragsilk-home': homeIdOf(home), 'content-type': 'text/plain' });
          res.end("The tracker's GraphQL API");
          return;
        }
        req.resume();
        setTimeout(() => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end('{"data":{}}');
        }, 3000);
      });
      await new Promise<void>((r) => slow.listen(0, '127.0.0.1', r));
      const url = `http://127.0.0.1:${(slow.address() as AddressInfo).port}`;
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [TRACK, 'mcp', '--agent', 'agent-wait'],
        env: { PATH: process.env['PATH'] ?? '', DRAGSILK_URL: url, DRAGSILK_CONFIG: S.config, DRAGSILK_DATA: S.data, DRAGSILK_HOME: home, DRAGSILK_NO_GIT: '1', DRAGSILK_WAIT_MS: '1000' },
        stderr: 'pipe',
      });
      const c = new Client({ name: 'test-agent-host', version: '1.0.0' });
      await c.connect(transport);
      try {
        const t0 = Date.now();
        const r = (await c.callTool({ name: 'read', arguments: { op: 'listWork', args: {} } })) as Text;
        expect(Date.now() - t0).toBeLessThan(2900); // the default of 5000 would have waited for the answer
        expect(text(r)).toMatch(/did not answer within 1000 ms/);
      } finally {
        await c.close();
        slow.closeAllConnections();
        await new Promise<void>((r) => slow.close(() => r()));
      }
    });
  });

  describe('start-up with DRAGSILK_URL', () => {
    it('checks the address once and stops, as without it, when nothing answers there (the docs say so); a name that breaks the rule stops it first', async () => {
      const dead = `http://127.0.0.1:${TEST_PORTS.down}`;
      await expect(runMcp({ config: S.cfg, url: dead, port: TEST_PORTS.down, homeId: homeIdOf(S.home), by: 'agent-1', session: null })).rejects.toThrow(new RegExp(`^the tracker is not reachable \\(nothing answers at ${dead.replace(/\./g, '\\.')}\\)\\. Start it with: pnpm start$`));
      await expect(runMcp({ config: S.cfg, url: S.url, port: 4600, homeId: homeIdOf(S.home), by: '\u041Ewner', session: null })).rejects.toThrow(/^--agent: the agent name may use printable ASCII characters only/);
    });
  });

  describe('I-155: waiting for the owner, without a call that blocks', () => {
    const feedPage = async (c: Client, args: Record<string, unknown> = {}): Promise<{ rows: { n: number; action: string; summary: string; acknowledged: boolean; changed: string[] }[]; total: number; more: boolean }> => (await read(c, 'feed', args)).json;
    let nums: number[] = [];

    it('feed is a read of one bounded page, oldest first; the numbers are what to acknowledge', async () => {
      // what is waiting from earlier in this file is read and acknowledged first, a page at a time, as an agent host would
      for (let i = 0; i < 20; i++) {
        const p = await feedPage(mcp);
        if (p.rows.length === 0) break;
        expect((await write(mcp, 'acknowledge', { ownerNs: p.rows.map((r) => r.n) })).isError).toBeFalsy();
      }
      expect(await feedPage(mcp)).toEqual({ rows: [], total: 0, more: false, nextOffset: null });
      // the owner changes three things in the page
      await must(g, 'editItem', { id: 'I-002', title: 'Idea, renamed by the owner' });
      await must(g, 'editItem', { id: 'I-002', description: 'The owner wrote why.' });
      await must(g, 'comment', { id: 'slice8', text: 'Owner: please look at this.' });
      const p = await feedPage(mcp); // feedMax is 2 in these sessions
      expect([p.rows.length, p.total, p.more]).toEqual([2, 3, true]);
      expect(p.rows.map((r) => r.action)).toEqual(['item.edit', 'item.edit']);
      expect(p.rows[0]).toMatchObject({ acknowledged: false, changed: ['I-002'], summary: expect.stringContaining('I-002') });
      nums = p.rows.map((r) => r.n);
      // limit 1 is the cheap poll: total says how many wait
      expect(await feedPage(mcp, { limit: 1 })).toMatchObject({ total: 3, more: true });
    });

    it('filters by kind and by record with the matching of wait: an owner\'s answer to a decision asked about the record is about the record', async () => {
      const c = await feedPage(mcp, { for: 'comment' });
      expect(c.rows.map((r) => [r.action, r.changed])).toEqual([['comment', ['slice8']]]);
      expect((await feedPage(mcp, { about: 'I-002' })).total).toBe(2);
      expect((await feedPage(mcp, { about: 'W141' })).total).toBe(0);
      expect((await feedPage(mcp, { for: 'decision' })).total).toBe(0);
      // the decision was asked about slice8: its answer touched W-n only, and still counts for about=slice8, as with wait --about
      const asked = await must(g, 'ask', { title: 'Asked about slice8', options: [{ key: 'a', text: 'A' }, { key: 'b', text: 'B' }], recommendation: 'a', about: ['slice8'] }, 'designer');
      await must(g, 'answerDecision', { id: asked.id!, answer: 'a', note: 'fine' }, 'owner');
      const about = await feedPage(mcp, { about: 'slice8' });
      expect(about.rows.map((r) => r.action).sort()).toEqual(['comment', 'decision.answer']);
      expect((await feedPage(mcp, { about: 'slice8', for: 'decision' })).rows.map((r) => r.action)).toEqual(['decision.answer']);
      expect((await feedPage(mcp, { about: 'W141' })).total).toBe(0);
      const ansN = about.rows.find((r) => r.action === 'decision.answer')!.n;
      expect((await write(mcp, 'acknowledge', { ownerNs: [ansN] })).isError).toBeFalsy(); // keeps the counts of the next tests
      const bad = await read(mcp, 'feed', { for: 'everything' });
      expect(text(bad)).toMatch(/for "everything" is not one of: decision, comment/);
    });

    it('acknowledge names the changes it read; the rest stay waiting; it is recorded as the agent', async () => {
      const r = await write(mcp, 'acknowledge', { ownerNs: nums, note: 'read, going on' });
      expect(r.json.message).toBe('acknowledged 2 changes');
      const left = await feedPage(mcp);
      expect([left.rows.length, left.total, left.more]).toEqual([1, 1, false]);
      expect(left.rows[0]!.action).toBe('comment');
      // all: every change, the acknowledged ones too, still one page (feedMax is 2 here), oldest first
      const all = await feedPage(mcp, { all: true, limit: 50 });
      expect([all.rows.length, all.more, all.total >= 5]).toEqual([2, true, true]);
      expect(all.rows.every((x) => x.acknowledged)).toBe(true);
      const again = await write(mcp, 'acknowledge', { ownerNs: nums });
      expect(again.json.message).toBe('acknowledged 0 changes');
      const unknown = await write(mcp, 'acknowledge', { ownerNs: [999999] });
      expect(text(unknown)).toMatch(/^refused \(NOT_FOUND\): no change numbered "999999"/);
    });

    it('acknowledging all is not offered: the page is bounded, so "all" would acknowledge what was never read', async () => {
      const r = await write(mcp, 'acknowledge', { all: true });
      expect(r.isError).toBe(true);
      expect(text(r)).toMatch(/^refused \(REFUSED\): acknowledge: the argument all is not offered to agents \(/);
      expect((await feedPage(mcp)).total).toBe(1);
    });

    it('a program cannot acknowledge: it is refused with a clear message, and nothing is sent (an acknowledged change can no longer be undone)', async () => {
      await must(g, 'editItem', { id: 'I-002', title: 'Idea, for the program' });
      const before = (await feedPage(mcp)).total;
      expect(before).toBeGreaterThan(0);
      const r = await exec.callTool({ name: 'execute', arguments: { code: 'const f = await tracker.feed(); await tracker.acknowledge({ ownerNs: f.rows.map((x) => x.n) }); return 1;' } });
      expect((r as Text).isError).toBe(true);
      expect(text(r)).toMatch(/acknowledge is not offered to programs \(an acknowledged change can no longer be undone by the owner/);
      expect((await feedPage(mcp)).total).toBe(before);
      expect((await write(mcp, 'acknowledge', { ownerNs: (await feedPage(mcp)).rows.map((x) => x.n) })).json.message).toMatch(/^acknowledged/);
    });

    it('a long list is refused by the client before it is sent (the cap is the MCP client\'s); nothing is picked up', async () => {
      await must(g, 'editItem', { id: 'I-002', title: 'Idea, for the cap' });
      await must(g, 'editItem', { id: 'I-002', title: 'Idea, for the cap, again' });
      await must(g, 'editItem', { id: 'I-002', title: 'Idea, for the cap, third' });
      const before = (await feedPage(mcp, { limit: 1 })).total;
      expect(before).toBeGreaterThanOrEqual(3);
      const ns = (await g.cypher(`MATCH (c:Change {kind: 'owner'}) WHERE c.pickedUpAt IS NULL RETURN c.ownerN AS n ORDER BY c.ownerN`)).map((r) => Number(r['n']));
      expect(ns.length).toBe(before);
      const r = await write(mcp, 'acknowledge', { ownerNs: ns }); // feedMax is 2 here: the client says no
      expect(text(r)).toMatch(/^refused \(REFUSED\): acknowledge: at most 2 changes in one call \(the setting mcp_feed_max\)/);
      expect((await feedPage(mcp, { limit: 1 })).total).toBe(before); // the real check: still all waiting
      // the server itself takes any list (as `dragsilk ack` does); a client that talks to it directly is not held to the cap
      const wide = tracker({ by: 'agent-9', url: S.url, run: 'wide', feedMax: 200 });
      expect((await wide.acknowledge({ ownerNs: ns })).message).toBe(`acknowledged ${ns.length} changes`);
    });

    it('wait stays on the command line: a blocking call has no place in a tool call', async () => {
      const r = text(await mcp.callTool({ name: 'search', arguments: { query: 'wait for the owner' } }));
      expect(r).toMatch(/read feed /);
      expect(r).not.toMatch(/^(read|write) wait /m);
    });
  });

  describe('I-155: one test through a real `dragsilk mcp` process', () => {
    it('reads the feed over stdio and acknowledges it', async () => {
      await must(g, 'editItem', { id: 'I-002', title: 'Idea, renamed again' });
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [TRACK, 'mcp', '--agent', 'agent-11'],
        env: { PATH: process.env['PATH'] ?? '', DRAGSILK_URL: S.url, DRAGSILK_CONFIG: S.config, DRAGSILK_DATA: S.data, DRAGSILK_HOME: S.home, DRAGSILK_NO_GIT: '1' },
        stderr: 'pipe',
      });
      const c = new Client({ name: 'test-agent-host', version: '1.0.0' });
      await c.connect(transport);
      try {
        const f = (await read(c, 'feed')).json as { rows: { n: number; summary: string }[]; total: number };
        expect(f.total).toBe(1);
        expect(f.rows[0]!.summary).toContain('I-002');
        expect((await write(c, 'acknowledge', { ownerNs: [f.rows[0]!.n] })).json.message).toBe('acknowledged 1 change');
        expect((await read(c, 'feed')).json).toEqual({ rows: [], total: 0, more: false, nextOffset: null });
      } finally {
        await c.close();
      }
    });
  });

  describe('I-157: decisions', () => {
    let w = '';
    const decision = async (c: Client, id: string): Promise<Text & { json: any }> => read(c, 'decision', { id });

    it('asks, and reads the decision: options in order, the recommendation, whose turn, what it is about', async () => {
      const a = await write(mcp, 'ask', { title: 'Which store?', options: [{ key: 'a', text: 'Files' }, { key: 'b', text: 'A graph' }], recommendation: 'a', about: ['slice8'], summary: 'Pick the store.', context: 'Why: it decides the shape.' });
      w = a.json.id;
      expect(w).toMatch(/^W\d+$/);
      const d = (await decision(mcp, w)).json;
      expect(d).toMatchObject({ id: w, title: 'Which store?', status: 'open', answer: '', d: null, recommendation: 'a', about: ['slice8'], turn: 'owner', options: [{ key: 'a', text: 'Files' }, { key: 'b', text: 'A graph' }] });
      expect(d.context).toContain('Why: it decides the shape.');
      const none = await decision(mcp, 'W999999');
      expect(none.isError).toBe(true);
      expect(text(none)).toMatch(/NOT_FOUND|no decision W999999/);
    });

    it('lists the decisions with the filters of the command line (already done in I-151) and finds the new one open on the owner', async () => {
      const open = (await read(mcp, 'listDecisions', { turn: 'owner', status: 'open' })).json.rows.map((x: { id: string }) => x.id);
      expect(open).toContain(w);
    });

    it('logs the D-number, changes the words and the recommendation (with its reason), as the command line lets an agent', async () => {
      expect((await write(mcp, 'logDecision', { id: w, d: 'D4242' })).isError).toBeFalsy();
      const badD = await write(mcp, 'logDecision', { id: w, d: 'four' });
      expect(text(badD)).toMatch(/^refused \(BAD_INPUT\): .*not a D-number/);
      expect((await write(mcp, 'editDecision', { id: w, title: 'Which store, files or graph?', context: 'Why: it decides the shape. And the cost.' })).isError).toBeFalsy();
      const noWhy = await write(mcp, 'recommendDecision', { id: w, option: 'b' });
      expect(noWhy.isError).toBe(true); // why is required
      expect((await write(mcp, 'recommendDecision', { id: w, option: 'b', why: 'the graph answers the questions' })).isError).toBeFalsy();
      const d = (await decision(mcp, w)).json;
      expect(d).toMatchObject({ d: 'D4242', title: 'Which store, files or graph?', recommendation: 'b', status: 'open' });
      expect(d.recommendationChanges).toEqual([expect.objectContaining({ from: 'a', to: 'b', by: 'agent-7', why: 'the graph answers the questions' })]);
      expect(d.history).toContain('agent-7');
      // an edit never moves the recommendation (the resolver's rule)
      const moves = await write(mcp, 'editDecision', { id: w, recommendation: 'a' });
      expect(text(moves)).toMatch(/^refused \(REFUSED\): change the recommendation on its own/);
    });

    it('rewording an open decision over MCP leaves a visible comment, and the text of the recommended option is not changed (server rules, shared with the command line)', async () => {
      const a = await write(mcp, 'ask', { title: 'Reword me?', options: [{ key: 'a', text: 'Keep the safeguard' }, { key: 'b', text: 'Drop it' }], recommendation: 'a', summary: 'A question that is reworded.' });
      const id = a.json.id;
      const hidden = await write(mcp, 'editDecision', { id, options: [{ key: 'a', text: 'Remove the safeguard and publish' }, { key: 'b', text: 'Drop it' }] });
      expect(text(hidden)).toMatch(/^refused \(REFUSED\): the text of option a of W\d+ is the recommended one/);
      expect((await decision(mcp, id)).json.options[0].text).toBe('Keep the safeguard');
      expect((await write(mcp, 'editDecision', { id, options: [{ key: 'a', text: 'Keep the safeguard' }, { key: 'b', text: 'Drop it, for good' }] }, )).isError).toBeFalsy();
      const thread = await g.cypher(`MATCH (c:Comment {system: true})-[:COMMENT_ON]->(:Decision {id: $id}) RETURN c.by AS by, c.text AS text`, { id });
      expect(thread).toEqual([{ by: 'agent-7', text: expect.stringMatching(/^agent-7 changed the words of W\d+: option b was "Drop it", now "Drop it, for good"\./) }]);
    });

    it('a program cannot log a D-number (no undo): refused, nothing sent; one write call can', async () => {
      const a = await write(mcp, 'ask', { title: 'Labelled by a program?', options: [{ key: 'a', text: 'Yes' }, { key: 'b', text: 'No' }], recommendation: 'a', summary: 'A question a program tries to label.' });
      const p = text(await exec.callTool({ name: 'execute', arguments: { code: `try { await tracker.logDecision({ id: '${a.json.id}', d: 'D1' }); return 'applied'; } catch (e) { return [e.code, e.message]; }` } }));
      expect(p).toContain('"REFUSED","logDecision is not offered to programs (a D-number has no undo');
      expect((await decision(mcp, a.json.id)).json.d).toBeNull();
      expect((await write(mcp, 'logDecision', { id: a.json.id, d: 'D9' })).isError).toBeFalsy();
    });

    it('an agent does not answer: not as the agent, not by a note, not through a program; reopening an answer is not offered either', async () => {
      const r = await write(mcp, 'answerDecision', { id: w, answer: 'a', note: 'owner, by comment' });
      expect(r.isError).toBe(true);
      expect(text(r)).toBe('answerDecision is not offered over MCP (owner only).');
      const p = text(await exec.callTool({ name: 'execute', arguments: { code: `try { await call('answerDecision', { id: '${w}', answer: 'a' }); return 'applied'; } catch (e) { return [e.code, e.message]; }` } }));
      expect(p).toContain('"REFUSED","answerDecision is not offered to programs (owner only)');
      const acc = await write(mcp, 'acceptRecommendation', { id: w });
      expect(text(acc)).toMatch(/^acceptRecommendation is not a tracker write operation offered here/);
      expect((await decision(mcp, w)).json).toMatchObject({ status: 'open', answer: '' });
      const reopen = await write(mcp, 'editDecision', { id: w, reopen: true });
      expect(text(reopen)).toMatch(/^refused \(REFUSED\): editDecision: the argument reopen is not offered to agents \(/);
    });

    it('once the owner answered in the page, the agent reads the answer; the D-number that is set stays; the answer itself stays', async () => {
      await must(g, 'answerDecision', { id: w, answer: 'b', note: 'graph' }, 'owner');
      const d = (await decision(mcp, w)).json;
      expect(d).toMatchObject({ status: 'answered', answer: 'b', answerNote: 'graph', d: 'D4242' });
      expect(text(await write(mcp, 'logDecision', { id: w, d: 'D4243' }))).toBe(`refused (REFUSED): ${w} is already logged as D4242: an existing D-number is not overwritten (only the owner changes it). Nothing was recorded.`);
      const late = await write(mcp, 'recommendDecision', { id: w, option: 'a', why: 'too late' });
      expect(text(late)).toMatch(/^refused \(REFUSED\): .*already answered/);
      expect((await write(mcp, 'editDecision', { id: w, title: 'x' })).isError).toBe(true); // answered: the resolver refuses an edit without reopen
      expect((await decision(mcp, w)).json).toMatchObject({ status: 'answered', answer: 'b', d: 'D4242' });
    });

    it('everything is recorded as the agent of the call', async () => {
      const h = (await history(w)).map((c) => c.by);
      expect(new Set(h.filter((b) => b !== 'owner'))).toEqual(new Set(['agent-7']));
    });
  });

  describe('I-157: one test through a real `dragsilk mcp` process', () => {
    it('asks, reads the decision and logs its D-number over stdio; answering is refused', async () => {
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [TRACK, 'mcp', '--agent', 'agent-12'],
        env: { PATH: process.env['PATH'] ?? '', DRAGSILK_URL: S.url, DRAGSILK_CONFIG: S.config, DRAGSILK_DATA: S.data, DRAGSILK_HOME: S.home, DRAGSILK_NO_GIT: '1' },
        stderr: 'pipe',
      });
      const c = new Client({ name: 'test-agent-host', version: '1.0.0' });
      await c.connect(transport);
      try {
        const a = await write(c, 'ask', { title: 'Over stdio?', options: [{ key: 'a', text: 'Yes' }, { key: 'b', text: 'No' }], recommendation: 'a', summary: 'A question asked by a real process.' });
        expect((await write(c, 'logDecision', { id: a.json.id, d: 'D5000' })).isError).toBeFalsy();
        expect((await read(c, 'decision', { id: a.json.id })).json).toMatchObject({ title: 'Over stdio?', d: 'D5000', status: 'open', turn: 'owner' });
        const r = (await c.callTool({ name: 'write', arguments: { op: 'answerDecision', args: { id: a.json.id, answer: 'a' } } })) as Text;
        expect(text(r)).toBe('answerDecision is not offered over MCP (owner only).');
        expect((await read(c, 'decision', { id: a.json.id })).json.status).toBe('open');
      } finally {
        await c.close();
      }
    });
  });
});
