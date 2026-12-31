// Runs one untrusted program (text written by a model) in QuickJS compiled to WebAssembly, inside a child process
// (docs/mcp.md). The program can reach exactly one thing outside itself: the `call`
// function the caller passes in (later the typed client of the tracker), as `call(operation, args)`. The answer is the
// program's returned value and printed lines, or a structured error; on any limit the child is killed. The promise
// settles only after the child process has exited.
import { spawn } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseSandboxLimits, type SandboxLimits, type SandboxLimitsInput } from './limits.ts';
import { FromChildSchema, type SandboxErrorKind, type ToChild } from './protocol.ts';

/** The one seam to the outside: an operation name and JSON arguments in, a JSON-serialisable answer out. A thrown
 * error reaches the program as a rejected promise with the error's `message` and string `code` only (no host stack). */
export type SandboxCall = (operation: string, args: unknown) => Promise<unknown>;

export type SandboxError = { kind: SandboxErrorKind; message: string; stack: string | null };

export type SandboxResult = {
  /** The child's process id (null if it could not be started). The process has exited when the result arrives. */
  pid: number | null;
  /** Calls the program asked for, including any refused by the call limit. */
  calls: number;
  /** Lines the program printed with console.log, up to the output limit. */
  logs: string[];
  ms: number;
} & ({ ok: true; value: unknown } | { ok: false; error: SandboxError });

export type RunOptions = {
  call: SandboxCall;
  /** Changes to the default limits (src/sandbox/limits.ts). */
  limits?: SandboxLimitsInput;
  /** Called with the child's pid as soon as it is started (for tests and for logging). */
  onSpawn?: (pid: number) => void;
};

/** Start-up of the child and the engine is not counted in the program's time; the parent's hard kill waits this much longer. */
const KILL_GRACE_MS = 2_000;
const MAX_SOURCE_BYTES = 1024 * 1024;
/** One protocol line from the child may not be longer than the output limit plus this (call arguments, framing). */
const LINE_SLACK_BYTES = 1024 * 1024;
const MAX_STDERR = 4_000;
const MAX_CALL_MESSAGE = 2_000;

type EnginePaths = { childFile: string; coreUrl: string; variantUrl: string; readable: string[] };
let engine: EnginePaths | null = null;

/** The folder of an installed package (its real path), found from a file that depends on it. */
function packageRoot(name: string, fromFile: string): string {
  let dir = dirname(realpathSync(createRequire(fromFile).resolve(name)));
  for (;;) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: unknown };
      if (pkg.name === name) return dir;
    } catch {
      // no package.json here: keep going up
    }
    const up = dirname(dir);
    if (up === dir) throw new Error(`cannot find the folder of package ${name}`);
    dir = up;
  }
}

/** Where a dependency `name` of the package at `root` is looked up by Node (pnpm: a link beside the package). */
function linkedPath(root: string, name: string): string {
  const parts = root.split(sep);
  const i = parts.lastIndexOf('node_modules');
  return i < 0 ? root : join(parts.slice(0, i + 1).join(sep), name);
}

function esmEntry(root: string): string {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { exports?: { '.'?: { import?: unknown } } };
  const entry = pkg.exports?.['.']?.import;
  if (typeof entry !== 'string') throw new Error(`package at ${root} has no ESM entry`);
  return pathToFileURL(join(root, entry)).href;
}

function enginePaths(): EnginePaths {
  if (engine) return engine;
  const here = fileURLToPath(import.meta.url);
  const childFile = realpathSync(join(dirname(here), 'child.mts'));
  const core = packageRoot('quickjs-emscripten-core', here);
  const variant = packageRoot('@jitl/quickjs-wasmfile-release-sync', here);
  const ffi = packageRoot('@jitl/quickjs-ffi-types', join(core, 'package.json'));
  const readable = [...new Set([core, variant, ffi, linkedPath(core, '@jitl/quickjs-ffi-types'), linkedPath(variant, '@jitl/quickjs-ffi-types')])];
  engine = Object.freeze({ childFile, coreUrl: esmEntry(core), variantUrl: esmEntry(variant), readable });
  return engine;
}

function childArgs(p: EnginePaths, limits: SandboxLimits): string[] {
  // The V8 heap of the child holds the engine's glue and the protocol strings; the program's own memory is inside
  // WebAssembly and bounded by the interpreter's limit.
  const heapMb = 64 + 2 * Math.ceil(limits.memoryBytes / (1024 * 1024));
  return [
    '--permission',
    `--allow-fs-read=${p.childFile}`,
    ...p.readable.map((d) => `--allow-fs-read=${d}${sep}`),
    '--disallow-code-generation-from-strings',
    `--max-old-space-size=${heapMb}`,
    p.childFile,
  ];
}

/** The child's command line arguments for these limits (exported for the test that checks no permission is granted). */
export function sandboxChildArgs(limits: SandboxLimits): string[] {
  return childArgs(enginePaths(), limits);
}

function errorText(e: unknown): { message: string; code: string | null } {
  const message = e instanceof Error ? e.message : String(e);
  const code = e !== null && typeof e === 'object' && 'code' in e && typeof e.code === 'string' ? e.code : null;
  return { message: message.length > MAX_CALL_MESSAGE ? `${message.slice(0, MAX_CALL_MESSAGE)}…` : message, code };
}

export async function runProgram(source: string, opts: RunOptions): Promise<SandboxResult> {
  const limits = parseSandboxLimits(opts.limits);
  const t0 = performance.now();
  const ms = (): number => Math.round(performance.now() - t0);
  if (Buffer.byteLength(source, 'utf8') > MAX_SOURCE_BYTES) {
    return { ok: false, error: { kind: 'program', message: `the program is longer than ${MAX_SOURCE_BYTES} bytes`, stack: null }, pid: null, calls: 0, logs: [], ms: ms() };
  }
  const paths = enginePaths();
  const child = spawn(process.execPath, childArgs(paths, limits), {
    env: {},
    cwd: dirname(paths.childFile),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pid = child.pid ?? null;
  if (pid !== null) opts.onSpawn?.(pid);

  return new Promise<SandboxResult>((resolve) => {
    type Outcome = { ok: true; value: unknown; logs: string[] } | { ok: false; error: SandboxError; logs: string[] };
    let outcome: Outcome | null = null;
    let calls = 0;
    let stderr = '';
    let pendingLine = '';
    const maxLine = limits.outputBytes + LINE_SLACK_BYTES;

    const settle = (o: Outcome): void => {
      if (outcome) return;
      outcome = o;
      clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    };
    const failWith = (kind: SandboxErrorKind, message: string, logs: string[] = []): void =>
      settle({ ok: false, error: { kind, message, stack: null }, logs });

    const timer = setTimeout(
      () => failWith('time', `the program ran longer than the time limit (${limits.timeMs} ms)`),
      limits.timeMs + KILL_GRACE_MS,
    );

    const send = (m: ToChild): void => {
      if (!outcome && child.stdin.writable) child.stdin.write(`${JSON.stringify(m)}\n`);
    };
    child.stdin.on('error', () => undefined); // the child may be gone already (EPIPE): its exit is handled below

    const onCall = (id: number, op: string, argsText: string): void => {
      calls++;
      if (calls > limits.maxCalls) return failWith('calls', `the program made more calls than the call limit (${limits.maxCalls})`);
      let args: unknown;
      try {
        args = JSON.parse(argsText);
      } catch {
        return failWith('crash', 'the sandbox sent call arguments that are not JSON');
      }
      Promise.resolve()
        .then(() => opts.call(op, args))
        .then(
          (answer) => {
            let value: string | undefined;
            try {
              value = JSON.stringify(answer);
            } catch {
              value = undefined;
            }
            if (value === undefined && answer !== undefined) send({ t: 'reply', id, ok: false, message: `the answer of ${op} is not JSON`, code: null });
            else send({ t: 'reply', id, ok: true, value: value ?? 'null' });
          },
          (e: unknown) => send({ t: 'reply', id, ok: false, ...errorText(e) }),
        );
    };

    const onLine = (line: string): void => {
      let raw: unknown;
      try {
        raw = JSON.parse(line);
      } catch {
        return failWith('crash', 'the sandbox sent a line that is not JSON');
      }
      const parsed = FromChildSchema.safeParse(raw);
      if (!parsed.success) return failWith('crash', 'the sandbox sent a message of an unknown shape');
      const m = parsed.data;
      if (m.t === 'call') return onCall(m.id, m.op, m.args);
      if (!m.ok) return settle({ ok: false, error: { kind: m.kind, message: m.message, stack: m.stack }, logs: m.logs });
      // The child is checked again here, in case it did not keep to the limits itself.
      const outBytes = m.logs.reduce((n, l) => n + Buffer.byteLength(l, 'utf8') + 1, 0) + Buffer.byteLength(m.value, 'utf8');
      if (outBytes > limits.outputBytes) return failWith('output', `the program printed or returned more than the output limit (${limits.outputBytes} bytes)`);
      let value: unknown;
      try {
        value = JSON.parse(m.value);
      } catch {
        return failWith('program', 'the program returned a value that is not JSON', m.logs);
      }
      settle({ ok: true, value, logs: m.logs });
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (outcome) return;
      pendingLine += chunk;
      for (let i = pendingLine.indexOf('\n'); i >= 0 && !outcome; i = pendingLine.indexOf('\n')) {
        const line = pendingLine.slice(0, i);
        pendingLine = pendingLine.slice(i + 1);
        onLine(line);
      }
      if (!outcome && pendingLine.length > maxLine) failWith('crash', `the sandbox sent a message longer than ${maxLine} bytes`);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      if (stderr.length < MAX_STDERR) stderr = (stderr + chunk).slice(0, MAX_STDERR);
    });

    child.on('error', (e) => {
      failWith('crash', `the sandbox could not be started: ${e.message}`);
      // Without a process there may be no 'close' to wait for.
      if (pid === null) resolve({ ...(outcome as Outcome), pid, calls, ms: ms() });
    });
    // 'close' comes after the process has exited and its pipes are drained: the child is gone when we resolve.
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (!outcome) {
        const why = signal ? `signal ${signal}` : `exit code ${code}`;
        failWith('crash', `the sandbox ended without a result (${why})${stderr ? `: ${stderr.trim()}` : ''}`);
      }
      const o = outcome as Outcome;
      resolve({ ...o, pid, calls, ms: ms() });
    });

    send({ t: 'run', source, limits, coreUrl: paths.coreUrl, variantUrl: paths.variantUrl });
  });
}
