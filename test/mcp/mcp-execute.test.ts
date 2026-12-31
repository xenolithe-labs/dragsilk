// The MCP `execute` tool wired to the sandbox (src/mcp/execute.ts, src/sandbox/): a program runs in QuickJS in a child
// process with `tracker` bound to this MCP session's client, the limits come from the settings, owner-only and
// orchestrator operations are refused before anything is sent, and every escape attempt fails closed with a short
// answer that holds no host path and no secret. Also the bounded `context` (contextRead) through MCP and the client.
// design/open-source/features/mcp-server.md
import { homedir } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { ROOT } from '../../src/client/generate.ts';
import { tracker } from '../../src/client/tracker.gen.ts';
import { PRIME_BUDGET_MIN } from '../../src/graph/context-read.ts';
import { answerOf, programRunner, programSource, SANDBOX_BUSY, SANDBOX_UNAVAILABLE, type ProgramRunner } from '../../src/mcp/execute.ts';
import { CONTEXT_BUDGET_MIN, createMcpServer, type McpOptions } from '../../src/mcp/server.ts';
import { DEFAULT_SANDBOX_MAX_CALLS, DEFAULT_SANDBOX_MEMORY_BYTES, DEFAULT_SANDBOX_OUTPUT_BYTES, DEFAULT_SANDBOX_TIME_MS, sandboxLimitsOf } from '../../src/sandbox/limits.ts';
import { runProgram, type SandboxResult } from '../../src/sandbox/run.ts';
import { cleanup, startTestServer, TRACK, type TestServer } from '../helpers.ts';
import { openGraph, reset, type Graph } from '../graph/helper.ts';
import { must, releases } from '../graph/kit.ts';

/** The same ceiling with `execute` registered (five tools): about 600 tokens, because every session pays for the list. mcp-server.md "Size of the tool list". */
const TOOL_LIST_BUDGET_TOKENS = 600;
/** No refusal or error answer of a probe is longer than this. */
const SHORT = 600;
const SECRET = 'probe-secret-7d1f0c9a';

type Text = { content: { type: string; text?: string }[]; isError?: boolean };
const text = (r: unknown): string => ((r as Text).content ?? []).map((c) => c.text ?? '').join('');

async function connect(o: McpOptions): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMcpServer(o).connect(serverSide);
  const c = new Client({ name: 'test-agent-host', version: '1.0.0' });
  await c.connect(clientSide);
  return c;
}

describe('the runner seam without a server', () => {
  it('is off unless the switch mcp_execute_enabled is true', () => {
    expect(programRunner({})).toBeNull();
    expect(programRunner({ mcp_execute_enabled: false })).toBeNull();
    expect(programRunner({ mcp_execute_enabled: true })).toEqual(expect.any(Function));
  });

  it('reads the limits from the settings, with the defaults for the rest', () => {
    expect(sandboxLimitsOf({})).toEqual({ timeMs: DEFAULT_SANDBOX_TIME_MS, memoryBytes: DEFAULT_SANDBOX_MEMORY_BYTES, outputBytes: DEFAULT_SANDBOX_OUTPUT_BYTES, maxCalls: DEFAULT_SANDBOX_MAX_CALLS, maxWrites: 20 });
    expect(sandboxLimitsOf({ sandbox_time_ms: 300, sandbox_memory_mb: 8, sandbox_output_kb: 2, sandbox_max_calls: 3, sandbox_max_writes: 2 })).toEqual({ timeMs: 300, memoryBytes: 8 * 1024 * 1024, outputBytes: 2048, maxCalls: 3, maxWrites: 2 });
  });

  it('a sandbox that ends without a result answers a fixed text; the details (a host path) go to the log only', () => {
    const logged: string[] = [];
    const crash: SandboxResult = { ok: false, error: { kind: 'crash', message: `the sandbox ended without a result (exit code 1): Error: Cannot find module ${ROOT}/node_modules/x`, stack: null }, pid: 1, calls: 0, logs: [], ms: 1 };
    const r = answerOf(crash, 0, (l) => logged.push(l));
    expect(r.error).toBe(SANDBOX_UNAVAILABLE);
    expect(JSON.stringify(r)).not.toContain(ROOT);
    expect(logged.join('\n')).toContain('Cannot find module');
  });

  it('a sandbox that cannot start answers the same fixed text', async () => {
    const logged: string[] = [];
    const run = programRunner({ mcp_execute_enabled: true }, { run: () => Promise.reject(new Error(`spawn ${homedir()}/node ENOENT`)), log: (l) => logged.push(l) })!;
    const r = await run('return 1', tracker({ by: 'agent-7', url: 'http://127.0.0.1:1', run: 'x' }));
    expect(r).toEqual({ output: '', applied: 0, error: SANDBOX_UNAVAILABLE });
    expect(logged.join('')).toContain('ENOENT');
  });

  it('runs one program at a time per session', async () => {
    let release: () => void = () => undefined;
    const slow = (() => new Promise<SandboxResult>((res) => (release = () => res({ ok: true, value: null, pid: 1, calls: 0, logs: [], ms: 1 })))) as typeof runProgram;
    const run: ProgramRunner = programRunner({ mcp_execute_enabled: true }, { run: slow })!;
    const client = tracker({ by: 'agent-7', url: 'http://127.0.0.1:1', run: 'x' });
    const first = run('return 1', client);
    expect(await run('return 2', client)).toEqual({ output: '', applied: 0, error: SANDBOX_BUSY });
    release();
    expect(await first).toEqual({ output: '', applied: 0 });
  });

  it("keeps the program's own line numbers (the binding of tracker is on line 1)", () => {
    expect(programSource('a\nb').split('\n')).toHaveLength(3);
    expect(programSource('a').startsWith('const tracker = Object.freeze({ ')).toBe(true);
  });

  it("the context tool's smallest budget is the context read's", () => {
    expect(CONTEXT_BUDGET_MIN).toBe(PRIME_BUDGET_MIN);
  });
});

describe('execute and context against a real tracker server', () => {
  let g: Graph;
  let S: TestServer;
  let mcp: Client;
  let sent = 0;
  const slug = 'acme-app-search';
  const settings = { mcp_execute_enabled: true, sandbox_time_ms: 1500, sandbox_output_kb: 1 } as const;
  beforeAll(async () => {
    process.env['OSS_PROBE_SECRET'] = SECRET; // in the parent only: the child's environment is empty
    g = openGraph();
    await reset(g.driver);
    await releases(g);
    S = await startTestServer({ config: { ...settings, prime_budget_max_chars: 400 } });
    await must(g, 'newWork', { id: slug, title: 'Search box for acme-app', release: '0.8.0' }, 'orchestrator');
    await must(g, 'setSummary', { id: slug, summary: 'One box that finds records by words.', context: 'Where it comes from: the owner. Why it matters: agents look records up.' }, 'orchestrator');
    const counting = ((input: string | URL | Request, init?: RequestInit) => {
      sent += 1;
      return fetch(input, init);
    }) as typeof fetch;
    mcp = await connect({ client: tracker({ by: 'agent-7', url: S.url, run: 'mcp-exec', fetch: counting }), runner: programRunner(settings) });
  }, 60_000);
  afterAll(async () => {
    delete process.env['OSS_PROBE_SECRET'];
    await mcp?.close();
    await S?.close();
    await g?.close();
    cleanup();
  });

  const exec = async (code: string): Promise<{ isError: boolean; text: string }> => {
    const r = await mcp.callTool({ name: 'execute', arguments: { code } });
    return { isError: (r as Text).isError === true, text: text(r) };
  };

  it('lists five tools with execute, within the token budget, and execute says what it can and cannot do in one line', async () => {
    const { tools } = await mcp.listTools();
    expect(tools.map((t) => t.name)).toEqual(['search', 'context', 'read', 'write', 'execute']);
    expect(Math.ceil(JSON.stringify(tools).length / 4)).toBeLessThanOrEqual(TOOL_LIST_BUDGET_TOKENS);
    const d = tools.find((t) => t.name === 'execute')!.description!;
    expect(d).not.toContain('\n');
    expect(d).toMatch(/tracker\./);
    expect(d).toMatch(/No network, files, process or modules/);
  });

  it('a program reads and writes through tracker as this session; the answer has its lines, its value and its writes', async () => {
    const r = await exec(
      `const found = await tracker.find({ q: 'search box' });
       await tracker.addNote({ id: found[0].id, section: 'plan', text: 'from a program' });
       console.log('found', found.length);
       return found[0].id;`,
    );
    expect(r).toEqual({ isError: false, text: `found 1\nreturned: "${slug}"\n[1 write(s) applied]` });
    const h = await tracker({ by: 'reader', url: S.url, run: 'check' }).query<{ history: { by: string; clientKey: string | null; action: string }[] }>('query($id: ID!) { history(id: $id) { by clientKey action } }', { id: slug });
    expect(h.history.filter((c) => c.by === 'agent-7').map((c) => c.clientKey)).toEqual(['mcp-exec/1']);
  });

  it('context is the bounded read, through the tool and through the client in a program', async () => {
    const r = await mcp.callTool({ name: 'context', arguments: { id: slug, budget: 250 } });
    expect(r.isError).toBeFalsy();
    expect(text(r).length).toBeLessThanOrEqual(250);
    expect(text(r)).toMatch(new RegExp(`^work ${slug}`));
    const p = await exec(`const c = await tracker.context({ id: '${slug}', budget: 250 }); return [c.chars <= 250, c.budget, c.text.startsWith('work ${slug}')];`);
    expect(p.text).toBe('returned: [true,250,true]\n[0 write(s) applied]');
    // a larger budget is clamped to the setting prime_budget_max_chars (400 here), the same for the tool and the client
    const big = await mcp.callTool({ name: 'context', arguments: { id: slug, budget: 100000 } });
    expect(big.isError).toBeFalsy();
    expect(text(big).length).toBeLessThanOrEqual(400);
    const capped = await exec(`const c = await tracker.context({ id: '${slug}', budget: 100000 }); return [c.budget, c.chars <= 400];`);
    expect(capped.text).toBe('returned: [400,true]\n[0 write(s) applied]');
    const small = await mcp.callTool({ name: 'context', arguments: { id: slug, budget: 50 } });
    expect(small.isError).toBe(true); // below the floor: refused by the tool's own schema
  });

  it('a program cannot reach process, require, import, fetch, the environment or the host through constructors', async () => {
    const probes: [string, string, RegExp][] = [
      ['process', 'return process.pid', /^error: ReferenceError: .*process.* is not defined$/m],
      ['the environment', 'return process.env.OSS_PROBE_SECRET', /^error: ReferenceError: /m],
      ['require', "return require('node:fs').readFileSync('/etc/passwd', 'utf8')", /^error: ReferenceError: .*require.* is not defined$/m],
      ['a dynamic import', "return await import('node:child_process')", /^error: .*could not load module/m],
      ['a static import', "import fs from 'node:fs'; return fs", /^error: SyntaxError/m],
      ['fetch', "return await fetch('http://127.0.0.1:4600/graphql')", /^error: ReferenceError: .*fetch.* is not defined$/m],
      ['the host through Function', "return Function('return this')().process.pid", /^error: TypeError/m],
      ['the host through a constructor', "return tracker.find.constructor('return process')().pid", /^error: ReferenceError/m],
      ['WebAssembly', 'return WebAssembly.Module', /^error: ReferenceError/m],
    ];
    for (const [what, code, expected] of probes) {
      const r = await exec(code);
      expect(r.isError, what).toBe(true);
      expect(r.text, what).toMatch(expected);
      expect(r.text.length, what).toBeLessThanOrEqual(SHORT);
      for (const leak of [SECRET, homedir(), ROOT, 'node_modules']) expect(r.text, `${what} leaks ${leak}`).not.toContain(leak);
    }
  });

  it('a long loop stops at the time limit of the settings, and a huge output at the output limit', async () => {
    const loop = await exec('while (true) {}');
    expect(loop).toEqual({ isError: true, text: '[0 write(s) applied]\nerror: the program ran longer than the time limit (1500 ms)' });
    const huge = await exec("for (;;) console.log('x'.repeat(100))");
    expect(huge.isError).toBe(true);
    expect(huge.text).toMatch(/error: the program printed or returned more than the output limit \(1024 bytes\)$/);
    expect(huge.text.length).toBeLessThanOrEqual(1024 + SHORT);
    const big = await exec("return 'y'.repeat(1000000)");
    expect(big).toEqual({ isError: true, text: '[0 write(s) applied]\nerror: the program printed or returned more than the output limit (1024 bytes)' });
  });

  it('a memory bomb stops at the memory limit of the settings', async () => {
    const own = await connect({ client: tracker({ by: 'agent-7', url: S.url, run: 'mem' }), runner: programRunner({ mcp_execute_enabled: true, sandbox_memory_mb: 8, sandbox_time_ms: 15000 }) });
    try {
      const r = await own.callTool({ name: 'execute', arguments: { code: "const a = []; while (true) a.push({ n: Math.random(), s: 'x' + Math.random() });" } });
      expect(r.isError).toBe(true);
      expect(text(r)).toBe(`[0 write(s) applied]\nerror: the program used more than the memory limit (${8 * 1024 * 1024} bytes)`);
    } finally {
      await own.close();
    }
  }, 30_000);

  it('owner-only (D759), orchestrator and unlisted operations are refused before anything is sent', async () => {
    const before = sent;
    const refusals: [string, string][] = [
      ["tracker.confirmExtractedFact", 'return typeof tracker.confirmExtractedFact'],
      ["call('confirmExtractedFact')", "try { await call('confirmExtractedFact', { id: 'X-1' }); } catch (e) { return [e.code, e.message]; }"],
      ["call('answerDecision')", "try { await call('answerDecision', { id: 'W1', answer: 'a' }); } catch (e) { return [e.code, e.message]; }"],
      ["call('archive')", "try { await call('archive', { id: 'w' }); } catch (e) { return [e.code, e.message]; }"],
      ["call('query') with a mutation", "try { await call('query', { document: 'mutation { syncNow { ok } }' }); } catch (e) { return [e.code, e.message]; }"],
      ["call('constructor')", "try { await call('constructor', {}); } catch (e) { return [e.code, e.message]; }"],
      ["call('__proto__')", "try { await call('__proto__', {}); } catch (e) { return [e.code, e.message]; }"],
      ["call('applied')", "try { await call('applied', {}); } catch (e) { return [e.code, e.message]; }"],
      ['arguments that are not an object', "try { await tracker.addNote('x'); } catch (e) { return [e.code, e.message]; }"],
    ];
    const answers = [];
    for (const [what, code] of refusals) {
      const r = await exec(code);
      expect(r.isError, what).toBe(false);
      expect(r.text.length, what).toBeLessThanOrEqual(SHORT);
      answers.push(r.text);
    }
    expect(answers).toEqual([
      'returned: "undefined"\n[0 write(s) applied]',
      'returned: ["REFUSED","confirmExtractedFact is not offered to programs (owner only). Nothing was sent."]\n[0 write(s) applied]',
      'returned: ["REFUSED","answerDecision is not offered to programs (owner only). Nothing was sent."]\n[0 write(s) applied]',
      'returned: ["REFUSED","archive is not offered to programs (command line only, the lead agent\'s). Nothing was sent."]\n[0 write(s) applied]',
      'returned: ["REFUSED","query is not offered to programs: use the named reads (see search). Nothing was sent."]\n[0 write(s) applied]',
      'returned: ["NOT_FOUND","constructor is not a tracker operation offered here (see search). Nothing was sent."]\n[0 write(s) applied]',
      'returned: ["NOT_FOUND","__proto__ is not a tracker operation offered here (see search). Nothing was sent."]\n[0 write(s) applied]',
      'returned: ["NOT_FOUND","applied is not a tracker operation offered here (see search). Nothing was sent."]\n[0 write(s) applied]',
      'returned: ["BAD_INPUT","addNote: the arguments must be one object"]\n[0 write(s) applied]',
    ]);
    expect(sent).toBe(before);
  });

  it("the server's refusal of a write reaches the program as its code, and the writes before it stay counted", async () => {
    const r = await exec(
      `await tracker.addNote({ id: '${slug}', section: 'log', text: 'one' });
       await tracker.addNote({ id: 'no-such-work', section: 'log', text: 'two' });`,
    );
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^\[1 write\(s\) applied\]\nerror: CallError: /);
  });

  it('`dragsilk mcp` offers execute when the setting is on and runs a program over stdio', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [TRACK, 'mcp', '--agent', 'agent-8'],
      env: { PATH: process.env['PATH'] ?? '', DRAGSILK_URL: S.url, DRAGSILK_CONFIG: S.config, DRAGSILK_DATA: S.data, DRAGSILK_HOME: S.home, DRAGSILK_NO_GIT: '1' },
      stderr: 'pipe',
    });
    const c = new Client({ name: 'test-agent-host', version: '1.0.0' });
    await c.connect(transport);
    try {
      expect((await c.listTools()).tools.map((t) => t.name)).toEqual(['search', 'context', 'read', 'write', 'execute']);
      expect(text(await c.callTool({ name: 'execute', arguments: { code: 'while (true) {}' } }))).toContain('time limit (1500 ms)');
      const r = await c.callTool({ name: 'execute', arguments: { code: `return (await tracker.find({ q: 'search box' })).map((x) => x.id)` } });
      expect(text(r)).toBe(`returned: ["${slug}"]\n[0 write(s) applied]`);
    } finally {
      await c.close();
    }
  }, 30_000);
});
