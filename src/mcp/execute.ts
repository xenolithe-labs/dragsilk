// The seam between the MCP server (I-116) and the sandbox that runs an agent's program (I-135, D717: QuickJS in
// WebAssembly in a permission-restricted child process, src/sandbox/). A program sees one name besides the language's
// own built-ins and `console.log`: `tracker`, one function per operation of the typed client's agent table
// (src/client/agent-ops.ts), each one call through the sandbox's only seam to this process's typed client. That client
// carries the MCP caller's agent name (never the owner's: bind() refuses those) and the session's run id; the program
// cannot change either. Only names of AGENT_MUTATIONS and AGENT_READS run: owner-only operations (D759: confirming an
// extracted fact), the orchestrator's, the client's free `query` and anything else are refused before anything is sent.
// The limits are the settings `sandbox_*` (src/sandbox/limits.ts); the tool is offered only when `mcp_execute_enabled`
// is true. See docs/mcp.md.
import { AGENT_MUTATIONS, AGENT_READS, NOT_FOR_AGENTS } from '../client/agent-ops.ts';
import { TrackerUnreachable, type Tracker } from '../client/tracker.gen.ts';
import { sandboxLimitsOf, type SandboxSettings } from '../sandbox/limits.ts';
import { runProgram, type SandboxCall, type SandboxResult } from '../sandbox/run.ts';

/** What one program run gives back: what it printed, how many writes it applied, and its error if it stopped on one. */
export interface ProgramResult {
  output: string;
  applied: number;
  error?: string;
}

/**
 * Runs one program written against the typed client. `client` is the client the program's `tracker` is bound to (the
 * caller is fixed by the MCP server, never by the program); the runner enforces its own limits (time, memory, writes).
 */
export type ProgramRunner = (code: string, client: Tracker) => Promise<ProgramResult>;

/** The names a program may call: exactly the agent table of the typed client. */
const OFFERED: ReadonlySet<string> = new Set([...Object.keys(AGENT_MUTATIONS), ...Object.keys(AGENT_READS)]);

/** The most characters of a program's own error message shown back (its name and message, never a stack). */
const MAX_ERROR_CHARS = 500;

/** The answer when the sandbox could not run the program. The details (they may hold host paths) go to the log only. */
export const SANDBOX_UNAVAILABLE = 'the sandbox could not run the program (it did not start, or it ended without a result). Nothing more was run; ask the owner to look at the MCP server log.';
export const SANDBOX_BUSY = 'another program of this session is still running: wait for its answer, then send the next one. Nothing was run.';

/**
 * The program as the sandbox runs it: `tracker` first, then the program's text as the body of an inner async function, on
 * the same first line so the program's own line numbers stay. The program may shadow `tracker`; it gains nothing by it.
 */
export function programSource(code: string): string {
  const fns = [...OFFERED].map((n) => `${n}: (a) => call(${JSON.stringify(n)}, a)`).join(', ');
  return `const tracker = Object.freeze({ ${fns} }); return await (async () => {${code}\n})();`;
}

/**
 * Writes of the agent table that a program does not get, with the reason. A program loops and can guess numbers: the owner's
 * undo is lost for good once a change is acknowledged, so acknowledging stays a call of an agent that read the feed (the write tool).
 */
export const NOT_IN_PROGRAMS: Readonly<Record<string, string>> = {
  // (see also NOT_IN_PROGRAMS_WITH below: operations that are refused only for some arguments)
  logDecision: 'a D-number has no undo and a loop could label every open decision with a wrong one: call write logDecision for one decision',
  acknowledge: 'an acknowledged change can no longer be undone by the owner, so a program does not acknowledge: read the feed, then call write acknowledge with the numbers you read',
};

/** An operation that a program may call, except with one of these arguments (a side effect on the owner's own lists). */
export const NOT_IN_PROGRAMS_WITH: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  newWork: { from: 'it takes an entry out of the owner\'s queue, which a program does not do: call write newWork' },
};

const refused = (message: string, code: string): Error => Object.assign(new Error(message), { code });

/** Why `op` is not run for a program. */
function refusalOf(op: string): Error {
  if (Object.hasOwn(NOT_FOR_AGENTS, op)) return refused(`${op} is not offered to programs (${(NOT_FOR_AGENTS as Record<string, string>)[op]}). Nothing was sent.`, 'REFUSED');
  if (op === 'query') return refused('query is not offered to programs: use the named reads (see search). Nothing was sent.', 'REFUSED');
  return refused(`${op} is not a tracker operation offered here (see search). Nothing was sent.`, 'NOT_FOUND');
}

/**
 * The sandbox's one seam, bound to `client`: a name of the agent table with an object of arguments runs that one
 * function; anything else is refused before anything is sent. `onWrite` counts this program's applied writes.
 */
export function bridge(client: Tracker, onWrite: () => void, outage?: { message: string | null; timedOut?: boolean }, writes?: { max: number; made: number; message: string | null }): SandboxCall {
  const fns = client as unknown as Record<string, (a: Record<string, unknown>) => Promise<unknown>>; // the generated functions, by name (bind() makes one per table entry)
  return async (op, args) => {
    if (Object.hasOwn(NOT_IN_PROGRAMS, op)) throw refused(`${op} is not offered to programs (${NOT_IN_PROGRAMS[op]}). Nothing was sent.`, 'REFUSED');
    if (!OFFERED.has(op)) throw refusalOf(op);
    for (const [k, why] of Object.entries(NOT_IN_PROGRAMS_WITH[op] ?? {})) {
      if (args !== null && typeof args === 'object' && !Array.isArray(args) && Object.hasOwn(args, k) && (args as Record<string, unknown>)[k] != null) throw refused(`${op} with ${k} is not offered to programs (${why}). Nothing was sent.`, 'REFUSED');
    }
    if (writes !== undefined && Object.hasOwn(AGENT_MUTATIONS, op)) {
      if (writes.message !== null) throw refused(writes.message, 'LIMIT');
      if (writes.made >= writes.max) {
        writes.message = `the program made more writes than the write limit (${writes.max}, the setting sandbox_max_writes). The program was stopped; the ${writes.made} write(s) it made stay applied.`;
        throw refused(writes.message, 'LIMIT');
      }
      writes.made += 1;
    }
    if (args !== null && (typeof args !== 'object' || Array.isArray(args))) throw refused(`${op}: the arguments must be one object`, 'BAD_INPUT');
    // the tracker did not answer once: nothing more of this program is sent (the program ends as a whole, see programRunner)
    if (outage?.message) throw refused('the tracker did not answer earlier in this program: nothing more was sent', 'UNREACHABLE');
    let answer: unknown;
    try {
      answer = await fns[op]!((args ?? {}) as Record<string, unknown>);
    } catch (e) {
      if (outage !== undefined && e instanceof TrackerUnreachable) {
        outage.message = e.message;
        if (e.timedOut && Object.hasOwn(AGENT_MUTATIONS, op)) outage.timedOut = true;
      }
      throw e;
    }
    if (Object.hasOwn(AGENT_MUTATIONS, op)) onWrite();
    return answer;
  };
}

/** The MCP answer of one sandbox result. Only fixed texts and the program's own words reach the agent. */
export function answerOf(r: SandboxResult, applied: number, log: (line: string) => void): ProgramResult {
  const lines = [...r.logs];
  if (r.ok) {
    if (r.value !== null && r.value !== undefined) lines.push(`returned: ${JSON.stringify(r.value)}`);
    return { output: lines.join('\n'), applied };
  }
  const e = r.error;
  if (e.kind === 'crash') {
    log(`execute: ${e.message}`);
    return { output: lines.join('\n'), applied, error: SANDBOX_UNAVAILABLE };
  }
  const message = e.message.length > MAX_ERROR_CHARS ? `${e.message.slice(0, MAX_ERROR_CHARS)}…` : e.message;
  return { output: lines.join('\n'), applied, error: message };
}

export interface RunnerSettings extends SandboxSettings {
  mcp_execute_enabled?: boolean | undefined;
}

export interface RunnerDeps {
  /** The sandbox (a test passes one that fails to start). */
  run?: typeof runProgram;
  /** Where the details of a sandbox failure go (default: stderr, the MCP server's log). */
  log?: (line: string) => void;
}

/**
 * The sandbox's runner when the switch `mcp_execute_enabled` is on, else null (then the `execute` tool is not offered).
 * One program at a time per MCP process: a second one while the first runs is refused.
 */
export function programRunner(s: RunnerSettings, deps: RunnerDeps = {}): ProgramRunner | null {
  if (s.mcp_execute_enabled !== true) return null;
  const limits = sandboxLimitsOf(s);
  const run = deps.run ?? runProgram;
  const log = deps.log ?? ((line: string) => void process.stderr.write(`${line}\n`));
  let busy = false;
  return async (code, client) => {
    if (busy) return { output: '', applied: 0, error: SANDBOX_BUSY };
    busy = true;
    let applied = 0;
    const outage: { message: string | null; timedOut?: boolean } = { message: null };
    const writes = { max: limits.maxWrites, made: 0, message: null as string | null };
    try {
      const r = await run(programSource(code), { call: bridge(client, () => void applied++, outage, writes), limits });
      const answer = answerOf(r, applied, log);
      // a program that went past the write limit is stopped, even if it caught the refusal; what it applied stays applied and is counted
      if (writes.message !== null) return { ...answer, error: `${writes.message.replace(/ The program was stopped; the \d+ write\(s\) it made stay applied\./, '')} The program was stopped: ${applied} write(s) were applied before it and stay applied; read to see what was recorded.` };
      // a program fails as a whole when the tracker did not answer, even if it caught the error: nothing of it is kept for later (I-154)
      if (outage.message !== null) return { ...answer, error: `the tracker did not answer (${outage.message}). The program stopped as a whole: ${applied} write(s) were applied before it, and nothing was kept for later (the writes of a program are not queued). Read to see what was recorded, then run what is missing again.${outage.timedOut === true ? ' The last write timed out: the tracker may only have been slow, so it MAY have been applied and may still be: read before you repeat it. A repeated call gets a new key, so repeating addItem, newWork, newInitiative or ask can create a second record.' : ''}` };
      return answer;
    } catch (e) {
      log(`execute: the sandbox could not start: ${e instanceof Error ? e.message : String(e)}`);
      return { output: '', applied, error: SANDBOX_UNAVAILABLE };
    } finally {
      busy = false;
    }
  };
}
