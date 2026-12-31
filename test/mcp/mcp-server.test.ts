// The MCP server (I-116): a small fixed tool list over the typed client's operation table, driven by a real MCP client
// over an in-memory transport against a real test server, and once over stdio as `dragsilk mcp`.
// design/open-source/features/mcp-server.md
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { AGENT_MUTATIONS, AGENT_READS } from '../../src/client/agent-ops.ts';
import { tracker } from '../../src/client/tracker.gen.ts';
import { createMcpServer, type McpOptions } from '../../src/mcp/server.ts';
import { withSession } from '../../src/mcp/session.ts';
import { cleanup, startTestServer, TRACK, trackEnv, writeConfigFile, testConfig, type TestServer } from '../helpers.ts';
import { openGraph, reset, type Graph } from '../graph/helper.ts';
import { must, releases } from '../graph/kit.ts';

/**
 * The tool list's size budget in tokens (characters / 4). Every session of every agent pays for the whole list before it does anything,
 * so it is a fixed ceiling, not today's size: a new description or argument has to fit under it or be shortened. The study
 * (CODE-EXECUTION.md) put three code-mode tools at about 600; the operations behind the tools are found with `search`, not listed here.
 */
const TOOL_LIST_BUDGET_TOKENS = 600;

type Text = { content: { type: string; text?: string }[]; isError?: boolean };
const text = (r: unknown): string => ((r as Text).content ?? []).map((c) => c.text ?? '').join('');

async function connect(o: McpOptions): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMcpServer(o).connect(serverSide);
  const c = new Client({ name: 'test-agent-host', version: '1.0.0' });
  await c.connect(clientSide);
  return c;
}

describe('the MCP server against a real tracker server', () => {
  let g: Graph;
  let S: TestServer;
  let mcp: Client;
  let sent = 0;
  const slug = 'acme-app-search';
  beforeAll(async () => {
    g = openGraph();
    await reset(g.driver);
    await releases(g);
    S = await startTestServer();
    await must(g, 'newWork', { id: slug, title: 'Search box for acme-app', release: '0.8.0' }, 'orchestrator');
    const counting = ((input: string | URL | Request, init?: RequestInit) => {
      sent += 1;
      return fetch(input, init);
    }) as typeof fetch;
    mcp = await connect({ client: tracker({ by: 'agent-7', url: S.url, run: 'mcp-test', fetch: counting }) });
  });
  afterAll(async () => {
    await mcp?.close();
    await S?.close();
    await g?.close();
    cleanup();
  });

  it('lists four tools, no execute unless mcp_execute_enabled is true, and the list stays within its token budget', async () => {
    const { tools } = await mcp.listTools();
    expect(tools.map((t) => t.name)).toEqual(['search', 'context', 'read', 'write']);
    const ro = Object.fromEntries(tools.map((t) => [t.name, t.annotations?.readOnlyHint]));
    expect(ro).toEqual({ search: true, context: true, read: true, write: false });
    const tokens = Math.ceil(JSON.stringify(tools).length / 4);
    expect(tokens).toBeLessThanOrEqual(TOOL_LIST_BUDGET_TOKENS);
  });

  it('search finds an operation by words and says which ones are not offered', async () => {
    const r = await mcp.callTool({ name: 'search', arguments: { query: 'stage of a work item' } });
    expect(text(r)).toMatch(/^write setStage \{ id: string; stage: string; state\?: WorkState/m);
    expect(text(r)).toMatch(/types: .*type WorkState = 'running'/);
    const all = await mcp.callTool({ name: 'search', arguments: { limit: 30 } });
    // every agent mutation and declared read of src/client/agent-ops.ts
    const ops = Object.keys(AGENT_MUTATIONS).length + Object.keys(AGENT_READS).length;
    expect(text(all)).toMatch(new RegExp(`^${Math.min(ops, 30)} of ${ops} matching \\(${ops} operations in all\\):`)); // one search shows 30 at most
    const owner = await mcp.callTool({ name: 'search', arguments: { query: 'answerDecision' } });
    expect(text(owner)).toContain('not offered: answerDecision (owner only)');
  });

  it('a read: context and a read by name answer what the server holds', async () => {
    const ctx = await mcp.callTool({ name: 'context', arguments: { id: slug } });
    expect(ctx.isError).toBeFalsy();
    // the bounded read (contextRead): its text, never longer than the default budget
    expect(text(ctx)).toMatch(new RegExp(`^work ${slug} .*: Search box for acme-app`));
    const found = await mcp.callTool({ name: 'read', arguments: { op: 'find', args: { q: 'search box' } } });
    expect(JSON.parse(text(found))).toEqual([expect.objectContaining({ id: slug })]);
  });

  it('a write is one mutation recorded with the agent name and the run of this MCP session', async () => {
    const claim = await mcp.callTool({ name: 'write', arguments: { op: 'claimWork', args: { id: slug, agent: 'agent-7', model: 'm' } } });
    expect(claim.isError).toBeFalsy();
    const note = await mcp.callTool({ name: 'write', arguments: { op: 'addNote', args: { id: slug, section: 'plan', text: 'one box, one query' } } });
    expect(JSON.parse(text(note))).toMatchObject({ ok: true });
    const t = tracker({ by: 'reader', url: S.url, run: 'check' });
    const h = await t.query<{ history: { by: string; clientKey: string | null }[] }>('query($id: ID!) { history(id: $id) { by clientKey } }', { id: slug });
    expect(h.history.filter((c) => c.by === 'agent-7').map((c) => c.clientKey).sort()).toEqual(['mcp-test/1', 'mcp-test/2']);
  });

  it('an owner-only operation is refused before anything is sent, and so is a read through write', async () => {
    const before = sent;
    const r = await mcp.callTool({ name: 'write', arguments: { op: 'answerDecision', args: { id: 'W1', answer: 'a' } } });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe('answerDecision is not offered over MCP (owner only).');
    const rr = await mcp.callTool({ name: 'write', arguments: { op: 'history', args: { id: slug } } });
    expect(text(rr)).toBe('history is a read: use the read tool.');
    const unknown = await mcp.callTool({ name: 'read', arguments: { op: 'setSeverity', args: {} } });
    expect(text(unknown)).toMatch(/not a tracker read operation offered here/);
    expect(sent).toBe(before);
  });

  it("the server's refusal comes back as a tool error with its code", async () => {
    const r = await mcp.callTool({ name: 'write', arguments: { op: 'addNote', args: { id: 'no-such-work', section: 'plan', text: 'x' } } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^refused \(NOT_FOUND\): .*Nothing was recorded\.$/);
  });

  it('every answer is cut to the output cap and says so', async () => {
    const small = await connect({ client: tracker({ by: 'agent-7', url: S.url, run: 'cap' }), maxChars: 600 });
    try {
      const r = await small.callTool({ name: 'search', arguments: { limit: 30 } });
      expect(text(r).length).toBeLessThanOrEqual(600);
      expect(text(r)).toMatch(/\[cut: 600 of \d+ characters shown\. Ask for less/);
    } finally {
      await small.close();
    }
  });

  it('execute is offered only when the seam passes a runner, and the runner gets the same client', async () => {
    const client = tracker({ by: 'agent-7', url: S.url, run: 'exec' });
    const withRunner = await connect({ client, runner: async (code, c) => ({ output: `ran ${code.length} characters as ${c.run}`, applied: 0 }) });
    try {
      expect((await withRunner.listTools()).tools.map((t) => t.name)).toContain('execute');
      expect(text(await withRunner.callTool({ name: 'execute', arguments: { code: 'print(1)' } }))).toBe('ran 8 characters as exec\n[0 write(s) applied]');
    } finally {
      await withRunner.close();
    }
  });

  it('`dragsilk mcp` serves over stdio: it lists the tools and records a write; stdout carries only the protocol', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [TRACK, 'mcp', '--agent', 'agent-8'],
      env: { PATH: process.env['PATH'] ?? '', DRAGSILK_URL: S.url, DRAGSILK_CONFIG: S.config, DRAGSILK_DATA: S.data, DRAGSILK_HOME: S.home, DRAGSILK_NO_GIT: '1' },
      stderr: 'pipe',
    });
    const c = new Client({ name: 'test-agent-host', version: '1.0.0' });
    await c.connect(transport);
    try {
      expect((await c.listTools()).tools.map((t) => t.name)).toEqual(['search', 'context', 'read', 'write']);
      const r = await c.callTool({ name: 'write', arguments: { op: 'addNote', args: { id: slug, section: 'log', text: 'from stdio' } } });
      expect(JSON.parse(text(r))).toMatchObject({ ok: true });
    } finally {
      await c.close();
    }
  });

  it('the switch: with mcp_enabled false `dragsilk mcp` refuses to start', async () => {
    const off = writeConfigFile(testConfig({ mcp_enabled: false }));
    const r = await trackEnv({ url: S.url, data: S.data, home: S.home, config: off }, {}, 'mcp');
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toContain('the MCP server is switched off (setting mcp_enabled: false)');
  });
});

describe('the session of I-120', () => {
  const answer = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const write = { query: 'mutation', variables: { id: 'x', caller: { by: 'agent-7', clientKey: 'r/1' } } };

  it('is added to caller only when the server says CallerInput has it, and asked once', async () => {
    const seen: string[] = [];
    const base = (async (_u: string | URL | Request, init?: RequestInit) => {
      const b = String(init?.body);
      seen.push(b);
      return b.includes('__type') ? answer({ data: { __type: { inputFields: [{ name: 'by' }, { name: 'clientKey' }, { name: 'session' }] } } }) : answer({ data: {} });
    }) as typeof fetch;
    const f = withSession(base, 'http://127.0.0.1:1', 'S1');
    await f('http://127.0.0.1:1/graphql', { method: 'POST', body: JSON.stringify(write) });
    await f('http://127.0.0.1:1/graphql', { method: 'POST', body: JSON.stringify(write) });
    await f('http://127.0.0.1:1/graphql', { method: 'POST', body: JSON.stringify({ query: '{ link(id: "x") }', variables: {} }) });
    expect(seen.filter((b) => b.includes('__type'))).toHaveLength(1);
    const writes = seen.filter((b) => b.includes('"caller"')).map((b) => (JSON.parse(b) as typeof write).variables.caller);
    expect(writes).toEqual([{ by: 'agent-7', clientKey: 'r/1', session: 'S1' }, { by: 'agent-7', clientKey: 'r/1', session: 'S1' }]);
  });

  it('is left out on a server without sessions, so writes work as before', async () => {
    const seen: string[] = [];
    const base = (async (_u: string | URL | Request, init?: RequestInit) => {
      seen.push(String(init?.body));
      return answer({ data: { __type: { inputFields: [{ name: 'by' }, { name: 'clientKey' }] } } });
    }) as typeof fetch;
    await withSession(base, 'http://127.0.0.1:1', 'S1')('http://127.0.0.1:1/graphql', { method: 'POST', body: JSON.stringify(write) });
    expect(JSON.parse(seen[1]!)).toEqual(write);
  });
});
