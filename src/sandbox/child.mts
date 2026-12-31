// The child process of the sandbox (docs/mcp.md). Started by src/sandbox/run.ts with Node's
// permission model on (reads only of the QuickJS packages and this file; no writes, network, child processes,
// workers or environment), an empty environment and a small V8 heap. It runs ONE program in QuickJS compiled to
// WebAssembly and then exits; the parent kills it if it does not.
//
// Inside QuickJS the program sees the standard ECMAScript built-ins and two names, both passed as parameters of its
// own async function body (nothing is put on the global object): `call(operation, args)`, which returns a promise of
// the parent's answer, and `console.log(...)`, which collects lines for the result. No module loader is installed,
// so `import` cannot load anything.
//
// This file imports nothing from the project at run time (only erased types), so the permission model can allow
// reading exactly this file and the engine's packages.
import type * as Core from 'quickjs-emscripten-core';
import type { QuickJSContext, QuickJSDeferredPromise, QuickJSHandle, QuickJSRuntime, QuickJSSyncVariant } from 'quickjs-emscripten-core';
import type { FromChild, SandboxErrorKind, ToChild } from './protocol.ts';

/** The interpreter's own stack (bytes); deep recursion ends as a program error, not a crash. */
const STACK_BYTES = 512 * 1024;
const MAX_OP = 200;
const MAX_MESSAGE = 2_000;
const MAX_STACK_TEXT = 4_000;

// Runs inside QuickJS. The program's text becomes the body of an async function whose only parameters are `call` and
// `console`; the closure's own names (hostCall, hostLog, stringify, parse) are not reachable from that body.
const PRELUDE = `(function (hostCall, hostLog) {
  'use strict';
  const stringify = JSON.stringify, parse = JSON.parse, AsyncFunction = (async function () {}).constructor;
  const text = (v) => { if (typeof v === 'string') return v; try { const s = stringify(v); return s === undefined ? String(v) : s; } catch (e) { return String(v); } };
  const console = Object.freeze({ log: (...parts) => { hostLog(parts.map(text).join(' ')); } });
  const call = (operation, args) => {
    if (typeof operation !== 'string') return Promise.reject(new TypeError('call: the operation must be a string'));
    let json;
    try { json = stringify(args === undefined ? null : args); } catch (e) { return Promise.reject(new TypeError('call: the arguments must be JSON')); }
    if (json === undefined) return Promise.reject(new TypeError('call: the arguments must be JSON'));
    return hostCall(operation, json).then((answer) => parse(answer));
  };
  return (source) => {
    const body = new AsyncFunction('call', 'console', source);
    return body(call, console).then((v) => { const s = stringify(v); return s === undefined ? 'null' : s; });
  };
})`;

const writeOut = process.stdout.write.bind(process.stdout);
// Anything the engine's glue prints must not mix with the protocol lines on stdout.
const toStderr = (...a: unknown[]): void => void process.stderr.write(`${a.map(String).join(' ')}\n`);
console.log = toStderr;
console.info = toStderr;
console.warn = toStderr;
console.debug = toStderr;

let finished = false;
let timer: NodeJS.Timeout | null = null;

function send(msg: FromChild): void {
  writeOut(`${JSON.stringify(msg)}\n`);
}

function finish(msg: Extract<FromChild, { t: 'done' }>): void {
  if (finished) return;
  finished = true;
  if (timer) clearTimeout(timer);
  // Nothing is disposed: after an interrupt or out of memory the engine's handles may be in any state, and the
  // process ends here anyway.
  writeOut(`${JSON.stringify(msg)}\n`, () => process.exit(0));
}

function cut(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

type Run = {
  rt: QuickJSRuntime;
  ctx: QuickJSContext;
  main: QuickJSHandle | null;
  pending: Map<number, QuickJSDeferredPromise>;
  logs: string[];
  outBytes: number;
  calls: number;
  abort: SandboxErrorKind | null;
  deadline: number;
  limits: Extract<ToChild, { t: 'run' }>['limits'];
};

let run: Run | null = null;

function fail(r: Run, kind: SandboxErrorKind, message: string, stack: string | null = null): void {
  finish({ t: 'done', ok: false, kind, message: cut(message, MAX_MESSAGE), stack: stack === null ? null : cut(stack, MAX_STACK_TEXT), logs: r.logs });
}

function dumpError(ctx: QuickJSContext, h: QuickJSHandle): { name: string; message: string; stack: string | null } {
  try {
    const d: unknown = ctx.dump(h);
    if (d && typeof d === 'object') {
      const o = d as Record<string, unknown>;
      return {
        name: typeof o.name === 'string' ? o.name : 'Error',
        message: typeof o.message === 'string' ? o.message : String(d),
        stack: typeof o.stack === 'string' ? o.stack : null,
      };
    }
    return { name: 'Error', message: String(d), stack: null };
  } catch {
    return { name: 'Error', message: 'the program failed with an error that could not be read', stack: null };
  }
}

function classify(r: Run, e: { name: string; message: string }): SandboxErrorKind {
  if (r.abort) return r.abort;
  if (e.name === 'InternalError' && e.message === 'interrupted' && Date.now() >= r.deadline) return 'time';
  if (e.name === 'InternalError' && e.message === 'out of memory') return 'memory';
  return 'program';
}

function failWithError(r: Run, h: QuickJSHandle): void {
  const e = dumpError(r.ctx, h);
  const kind = classify(r, e);
  const message =
    kind === 'time'
      ? `the program ran longer than the time limit (${r.limits.timeMs} ms)`
      : kind === 'memory'
        ? `the program used more than the memory limit (${r.limits.memoryBytes} bytes)`
        : kind === 'program'
          ? `${e.name}: ${e.message}`
          : abortMessage(r, kind);
  fail(r, kind, message, kind === 'program' ? e.stack : null);
}

function abortMessage(r: Run, kind: SandboxErrorKind): string {
  if (kind === 'output') return `the program printed or returned more than the output limit (${r.limits.outputBytes} bytes)`;
  if (kind === 'calls') return `the program made more calls than the call limit (${r.limits.maxCalls})`;
  return kind;
}

/** After every entry into the interpreter: run its queued jobs, then see whether the program is done. */
function step(r: Run): void {
  if (finished) return;
  if (r.abort) return fail(r, r.abort, abortMessage(r, r.abort));
  const jobs = r.rt.executePendingJobs();
  if (jobs.error) return failWithError(r, jobs.error);
  if (r.abort) return fail(r, r.abort, abortMessage(r, r.abort));
  if (!r.main) return;
  const st = r.ctx.getPromiseState(r.main);
  if (st.type === 'fulfilled') {
    if (r.ctx.typeof(st.value) !== 'string') return fail(r, 'program', 'the program returned a value that is not JSON');
    const value = r.ctx.getString(st.value);
    if (r.outBytes + Buffer.byteLength(value, 'utf8') > r.limits.outputBytes) return fail(r, 'output', abortMessage(r, 'output'));
    return finish({ t: 'done', ok: true, value, logs: r.logs });
  }
  if (st.type === 'rejected') return failWithError(r, st.error);
  if (r.pending.size === 0) return fail(r, 'program', 'the program waits for a promise that nothing will settle');
}

async function start(m: Extract<ToChild, { t: 'run' }>): Promise<void> {
  const core = (await import(m.coreUrl)) as typeof Core;
  const variant = ((await import(m.variantUrl)) as { default: QuickJSSyncVariant }).default;
  const mod = await core.newQuickJSWASMModuleFromVariant(variant);
  const rt = mod.newRuntime();
  rt.setMemoryLimit(m.limits.memoryBytes);
  rt.setMaxStackSize(STACK_BYTES);
  const ctx = rt.newContext();
  const r: Run = {
    rt,
    ctx,
    main: null,
    pending: new Map(),
    logs: [],
    outBytes: 0,
    calls: 0,
    abort: null,
    deadline: Date.now() + m.limits.timeMs,
    limits: m.limits,
  };
  run = r;
  rt.setInterruptHandler(() => r.abort !== null || Date.now() >= r.deadline);
  // The interrupt handler only runs while the interpreter runs; this covers a program that waits on a call.
  timer = setTimeout(() => fail(r, 'time', `the program ran longer than the time limit (${m.limits.timeMs} ms)`), m.limits.timeMs);

  const hostLog = ctx.newFunction('log', (lineH) => {
    const line = ctx.getString(lineH);
    r.outBytes += Buffer.byteLength(line, 'utf8') + 1;
    if (r.outBytes > r.limits.outputBytes) r.abort ??= 'output';
    else r.logs.push(line);
  });
  const hostCall = ctx.newFunction('call', (opH, argsH) => {
    const op = ctx.getString(opH);
    const args = ctx.getString(argsH);
    const d = ctx.newPromise();
    r.calls++;
    if (r.calls > r.limits.maxCalls) {
      r.abort ??= 'calls';
      return d.handle;
    }
    if (op.length === 0 || op.length > MAX_OP) {
      d.reject(ctx.newError({ name: 'CallError', message: `call: the operation name must be 1 to ${MAX_OP} characters` }));
      return d.handle;
    }
    const id = r.calls;
    r.pending.set(id, d);
    send({ t: 'call', id, op, args });
    return d.handle;
  });

  const factory = ctx.evalCode(PRELUDE, 'sandbox-prelude.js');
  if (factory.error) return failWithError(r, factory.error);
  const runner = ctx.callFunction(factory.value, ctx.undefined, hostCall, hostLog);
  if (runner.error) return failWithError(r, runner.error);
  const main = ctx.callFunction(runner.value, ctx.undefined, ctx.newString(m.source));
  if (main.error) return failWithError(r, main.error);
  r.main = main.value;
  step(r);
}

function reply(m: Extract<ToChild, { t: 'reply' }>): void {
  const r = run;
  if (!r || finished) return;
  const d = r.pending.get(m.id);
  if (!d) return;
  r.pending.delete(m.id);
  try {
    if (m.ok) d.resolve(r.ctx.newString(m.value));
    else {
      const err = r.ctx.newError({ name: 'CallError', message: m.message });
      if (m.code !== null) r.ctx.setProp(err, 'code', r.ctx.newString(m.code));
      d.reject(err);
    }
  } catch {
    return fail(r, 'memory', `a call's answer did not fit in the memory limit (${r.limits.memoryBytes} bytes)`);
  }
  step(r);
}

let buffered = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk: string) => {
  buffered += chunk;
  for (let i = buffered.indexOf('\n'); i >= 0; i = buffered.indexOf('\n')) {
    const line = buffered.slice(0, i);
    buffered = buffered.slice(i + 1);
    // The parent is trusted (it wrote these lines); its shape is ToChild by construction.
    const m = JSON.parse(line) as ToChild;
    if (m.t === 'run') {
      start(m).catch((e: unknown) => {
        const message = e instanceof Error ? e.message : String(e);
        finish({ t: 'done', ok: false, kind: 'crash', message: cut(`the sandbox failed to start or run: ${message}`, MAX_MESSAGE), stack: null, logs: run?.logs ?? [] });
      });
    } else reply(m);
  }
});
// The parent went away: nothing to report to.
process.stdin.on('end', () => process.exit(0));
