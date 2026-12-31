// The sandbox for agent programs (src/sandbox/, design/open-source/features/sandbox.md): QuickJS in WebAssembly in a
// child process, reaching only an injected `call(operation, args)`. A fake call stands in for the typed client.
// Every run is checked to have left no process behind (by its pid).
import { describe, expect, it } from 'vitest';
import { DEFAULT_SANDBOX_MAX_CALLS,
  DEFAULT_SANDBOX_MAX_WRITES, DEFAULT_SANDBOX_MEMORY_BYTES, DEFAULT_SANDBOX_OUTPUT_BYTES, DEFAULT_SANDBOX_TIME_MS, parseSandboxLimits } from '../src/sandbox/limits.ts';
import { runProgram, sandboxChildArgs, type SandboxCall, type SandboxResult } from '../src/sandbox/run.ts';

type Seen = { op: string; args: unknown }[];

function fakeCall(seen: Seen = []): SandboxCall {
  return async (op, args) => {
    seen.push({ op, args });
    if (op === 'missing') throw Object.assign(new Error('no record I-9'), { code: 'NOT_FOUND' });
    if (op === 'show') return { id: (args as { id: string }).id, title: `title of ${(args as { id: string }).id}` };
    return null;
  };
}

/** The child process is gone: signal 0 to its pid fails with ESRCH. */
function expectGone(r: SandboxResult): void {
  expect(r.pid).toEqual(expect.any(Number));
  let code: unknown = null;
  try {
    process.kill(r.pid as number, 0);
  } catch (e) {
    code = (e as NodeJS.ErrnoException).code;
  }
  expect(code).toBe('ESRCH');
}

async function run(source: string, opts: Partial<Parameters<typeof runProgram>[1]> = {}): Promise<SandboxResult> {
  let spawned: number | null = null;
  const r = await runProgram(source, { call: fakeCall(), ...opts, onSpawn: (pid) => (spawned = pid) });
  expect(r.pid).toBe(spawned);
  expectGone(r);
  return r;
}

function errorOf(r: SandboxResult): { kind: string; message: string; stack: string | null } {
  if (r.ok) throw new Error(`expected an error, got ${JSON.stringify(r.value)}`);
  return r.error;
}

describe('sandbox: a program and the injected call', () => {
  it('runs a program that calls the injected function and returns its result', async () => {
    const seen: Seen = [];
    const r = await run(
      `const [a, b] = await Promise.all([call('show', { id: 'I-1' }), call('show', { id: 'I-2' })]);
       console.log('read', 2, { ids: [a.id, b.id] });
       return { titles: [a.title, b.title] };`,
      { call: fakeCall(seen) },
    );
    expect(r).toMatchObject({ ok: true, value: { titles: ['title of I-1', 'title of I-2'] }, logs: ['read 2 {"ids":["I-1","I-2"]}'], calls: 2 });
    expect(seen).toEqual([
      { op: 'show', args: { id: 'I-1' } },
      { op: 'show', args: { id: 'I-2' } },
    ]);
  });

  it("gives a call's error to the program as message and code, without the host's stack", async () => {
    const r = await run(`try { await call('missing', {}); return 'no error'; } catch (e) { return [e.name, e.message, e.code, String(e.stack)]; }`);
    expect(r.ok).toBe(true);
    const [name, message, code, stack] = (r as { value: string[] }).value;
    expect([name, message, code]).toEqual(['CallError', 'no record I-9', 'NOT_FOUND']);
    expect(stack).not.toMatch(/sandbox\.test|run\.ts|node:/);
  });

  it('reports an uncaught error of the program as a program error', async () => {
    expect(errorOf(await run(`throw new TypeError('bad input')`))).toMatchObject({ kind: 'program', message: 'TypeError: bad input' });
    expect(errorOf(await run(`this is not javascript`))).toMatchObject({ kind: 'program', message: expect.stringMatching(/^SyntaxError/) });
  });
});

describe('sandbox: limits', () => {
  it('stops an infinite loop at the time limit', async () => {
    const r = await run(`while (true) {}`, { limits: { timeMs: 300 } });
    expect(errorOf(r)).toMatchObject({ kind: 'time', message: expect.stringContaining('300 ms') });
  });

  it('stops a program that waits on a call that never answers at the time limit', async () => {
    const r = await run(`await call('slow', {}); return 'answered';`, { call: () => new Promise(() => undefined), limits: { timeMs: 300 } });
    expect(errorOf(r).kind).toBe('time');
  });

  it('stops a memory bomb at the memory limit (well before the time limit)', async () => {
    const r = await run(`const a = []; while (true) a.push({ n: Math.random(), s: 'x' + Math.random() });`, {
      limits: { memoryBytes: 8 * 1024 * 1024, timeMs: 20_000 },
    });
    expect(errorOf(r)).toMatchObject({ kind: 'memory' });
    expect(r.ms).toBeLessThan(20_000);
  });

  it('stops a program that prints more than the output limit', async () => {
    const r = await run(`for (let i = 0; ; i++) console.log('line ' + i + ' ' + 'x'.repeat(50));`, { limits: { outputBytes: 1000, timeMs: 5000 } });
    expect(errorOf(r)).toMatchObject({ kind: 'output', message: expect.stringContaining('1000 bytes') });
    expect(r.logs.join('\n').length).toBeLessThanOrEqual(1000);
  });

  it('refuses a returned value larger than the output limit', async () => {
    const r = await run(`return 'y'.repeat(5000);`, { limits: { outputBytes: 1000 } });
    expect(errorOf(r).kind).toBe('output');
  });

  it('stops a program that makes more calls than the call limit', async () => {
    const seen: Seen = [];
    const r = await run(`for (let i = 0; i < 10; i++) await call('show', { id: 'I-' + i }); return 'all done';`, {
      call: fakeCall(seen),
      limits: { maxCalls: 3 },
    });
    expect(errorOf(r)).toMatchObject({ kind: 'calls', message: expect.stringContaining('(3)') });
    expect(seen).toHaveLength(3);
  });

  it('fills the defaults and refuses limits out of range', () => {
    expect(parseSandboxLimits()).toEqual({
      timeMs: DEFAULT_SANDBOX_TIME_MS,
      memoryBytes: DEFAULT_SANDBOX_MEMORY_BYTES,
      outputBytes: DEFAULT_SANDBOX_OUTPUT_BYTES,
      maxCalls: DEFAULT_SANDBOX_MAX_CALLS,
      maxWrites: DEFAULT_SANDBOX_MAX_WRITES,
    });
    expect(parseSandboxLimits({ timeMs: 1000 }).timeMs).toBe(1000);
    expect(() => parseSandboxLimits({ timeMs: 0 })).toThrow();
    expect(() => parseSandboxLimits({ memoryBytes: 10 })).toThrow();
  });
});

describe('sandbox: nothing but call is reachable', () => {
  const unreachable: [string, string][] = [
    ['process', `return process.pid`],
    ['require', `return require('node:fs')`],
    ['fetch', `return await fetch('http://127.0.0.1:4600/')`],
    ['the file system', `return fs.readFileSync('/etc/passwd', 'utf8')`],
    ['the environment', `return process.env.HOME`],
  ];
  for (const [what, program] of unreachable) {
    it(`refuses ${what}`, async () => {
      expect(errorOf(await run(program))).toMatchObject({ kind: 'program', message: expect.stringMatching(/^ReferenceError: .* is not defined$/) });
    });
  }

  it('has no host names on the global object', async () => {
    const r = await run(
      `return [typeof process, typeof require, typeof fetch, typeof fs, typeof Deno, typeof Bun, typeof std, typeof os, typeof module, typeof exports, typeof globalThis.call, typeof globalThis.console, typeof WebAssembly];`,
    );
    expect(r).toMatchObject({ ok: true, value: Array(13).fill('undefined') });
  });

  it('refuses a static import (not allowed in the program)', async () => {
    expect(errorOf(await run(`import fs from 'node:fs'; return fs;`))).toMatchObject({ kind: 'program', message: expect.stringMatching(/^SyntaxError/) });
  });

  it('refuses a dynamic import (no module can be loaded)', async () => {
    for (const name of ['node:fs', 'fs', 'node:child_process', 'file:///etc/passwd']) {
      const r = await run(`return await import(${JSON.stringify(name)});`);
      expect(errorOf(r)).toMatchObject({ kind: 'program', message: expect.stringContaining('could not load module') });
    }
  });

  it("cannot reach the host through the call function's constructor", async () => {
    const r = await run(
      `return [call.constructor('return typeof process')(), console.log.constructor('return typeof require')(), typeof console.log.constructor('return this')().process];`,
    );
    expect(r).toMatchObject({ ok: true, value: ['undefined', 'undefined', 'undefined'] });
  });

  it('starts the child with the permission model and no granted network, process, worker, environment or write rights', () => {
    const args = sandboxChildArgs(parseSandboxLimits());
    expect(args).toContain('--permission');
    expect(args).toContain('--disallow-code-generation-from-strings');
    expect(args.filter((a) => /^--allow-(?!fs-read=)/.test(a))).toEqual([]);
    for (const a of args.filter((x) => x.startsWith('--allow-fs-read='))) expect(a).not.toMatch(/=(\/|\*)?$/);
  });
});
