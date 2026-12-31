// The tracker as `dragsilk` sees it: finding the server, sending a write (or putting it in the outbox when nobody
// answers), replaying what is waiting, and reading. Everything a command prints goes through the command itself;
// this class only talks on stderr.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { lastServerPort, lockPort } from '../server/lock.ts';
import type { TrackerConfig } from '../config.ts';
import { agentNameProblem, OWNER_BY_COMMENT } from '../lib/names.ts';
import { plainLine } from './terminal.ts';
import { homeIdOf, repoRoot, type Env } from '../env.ts';
import { LONG_WAIT_MS, NotReachable, WAIT_MS, findServer, runQuery, sendMutation } from './client.ts';
import type { CallOutcome, DoneOut } from './ops.ts';
import { Outbox, newClientKey, replay, substitute, type OutboxLine, type ReplayReport, type Sender } from './outbox.ts';

/** A plain refusal: exit code 1 and `dragsilk: <message>` on stderr. */
export class TrackError extends Error {
  /** The tracker understood the call and said no: nothing was recorded. */
  readonly refused: boolean;
  constructor(message: string, refused = false) {
    super(message);
    this.refused = refused;
  }
}
/** The tracker did not answer (nobody listens, or its database is down). A TrackError, so exit 1 everywhere; `sync`, `exists` and `doctor` turn it into exit 4 (contract P10). */
export class Unreachable extends TrackError {}
/** A wrong command line: exit code 64 (contract P10) and the usage text. */
export class Usage extends Error {}

export interface WriteSpec {
  /** The command in words, for the outbox and for people. */
  command: string;
  mutation: string;
  variables: Record<string, unknown>;
  /** Who is calling; null = the agent of work item `byFromWork`. */
  by: string | null;
  byFromWork?: string;
  /** Another call needs the id this one creates. */
  provides?: boolean;
  /** Fix the clientKey (the caller needs it to name this call's id in a later spec). */
  key?: string;
  /** Do not say "saved to the outbox" again for this spec (it belongs to a command that already said it). */
  quiet?: boolean;
}

/** An agent name that looks like the owner's is refused here, before anything is sent or saved. */
function checkAgentName(by: string | null): string | null {
  if (by === null || by === OWNER_BY_COMMENT) return by;
  const why = agentNameProblem(by);
  if (why !== null) throw new TrackError(`"${by.slice(0, 40)}": ${why}`, true);
  return by;
}

export type WriteResult = { queued: false; done: DoneOut } | { queued: true; pending: number };

/** The one line on stdout that says a command was saved, not done. `behind` = the tracker answers, but earlier saved calls are stuck. */
export const outboxLine = (command: string, pending: number, behind: string | null = null): string =>
  `QUEUED ${command} (outbox: ${pending} waiting, not sent yet; ${behind === null ? 'the tracker is not reachable' : `queued behind earlier calls that could not be sent: ${behind}`})`;

export class Tracker {
  readonly env: Env;
  readonly config: TrackerConfig;
  readonly outbox: Outbox;
  private base: string | null | undefined;
  /** Set once nobody answered: later calls in this process do not wait again. */
  private down: string | null = null;
  private replayDone = false;
  /** Why the calls already waiting could not be sent although the tracker answers (null = it did not answer, or nothing is stuck). */
  private stuck: string | null = null;
  /** DRAGSILK_URL names a server of another data home (or one that does not say whose it is): reads use it, writes are refused, the outbox is never sent to it. */
  private foreign = false;
  private foreignWhy: string | null = null;
  /** This data home's id (`homeIdOf`): sent with every write, kept on every outbox line (N-6, N-8). */
  private readonly homeId: string;

  constructor(env: Env, config: TrackerConfig) {
    this.env = env;
    this.config = config;
    this.outbox = new Outbox(join(env.homeDir, 'outbox'));
    this.homeId = homeIdOf(env.homeDir);
  }

  /** N-6: a write under a DRAGSILK_URL of another data home is refused, never sent and never queued. */
  private refuseForeignWrite(): void {
    if (this.foreign) throw new TrackError(`${this.foreignWhy ?? 'DRAGSILK_URL serves another data folder'}: nothing was sent and nothing was saved to the outbox. Unset DRAGSILK_URL (the command then finds this data folder's own server), or set DRAGSILK_HOME to the data folder that server serves.`);
  }

  /**
   * R3-6: the ports this data home's own server provably uses: the one in its lock (it runs, or ended without cleaning up), the one it last
   * listened on (`.server-port`, kept after a clean stop), DRAGSILK_PORT. NOT the settings' `port`: every data home made from the example names
   * 4600, so an agent's scratch home would claim the owner's address. A write under a DRAGSILK_URL where nothing answers is queued only for one
   * of these: anything else is another installation's address, and a call saved here would never reach it (or would reach this data home instead).
   */
  ownPorts(): number[] {
    const out = new Set<number>();
    // both files are bound to this folder: a copy of the data home holds the original's, which name the original's folder (R3-6 leftover)
    const locked = lockPort(this.env.homeDir);
    if (locked !== null) out.add(locked);
    const last = lastServerPort(this.env.homeDir);
    if (last !== null) out.add(last);
    if (this.env.port !== null) out.add(this.env.port);
    return [...out];
  }

  private refuseDeadForeignUrl(url: string): void {
    const port = Number(/:(\d+)$/.exec(url)?.[1] ?? 0);
    const own = this.ownPorts();
    if (own.includes(port)) return;
    throw new TrackError(`nothing answers at DRAGSILK_URL ${url}, and it is not the address of this data home's own server (${own.length ? `port ${own.join(' or ')}` : 'none known'}): nothing was sent and nothing was saved to the outbox. Start that server, or unset DRAGSILK_URL so track finds this data home's own server (its calls wait in this data home's outbox when it is down).`);
  }

  private note(s: string): void {
    process.stderr.write(`dragsilk: ${s}\n`);
  }

  /** The server's address, or null (and the reason in `down`). */
  async server(): Promise<string | null> {
    if (this.base === undefined) {
      const found = await findServer(this.env.url, { homeId: this.homeId, firstPort: this.config.port });
      if (found.warning) this.note(`${found.warning}: it is used for reads because you named it; writes are refused`);
      this.foreign = found.warning !== null;
      this.foreignWhy = found.warning;
      this.base = found.base;
      if (!this.base) this.down = found.reason;
    }
    return this.base;
  }

  get reason(): string {
    return this.down ?? 'the tracker did not answer';
  }

  private notReachableText(why: string): string {
    return `the tracker is not reachable (${why}). Start it with: pnpm start (in the code folder ${repoRoot})`;
  }

  private sender(): Sender | null {
    const base = this.base;
    if (!base) return null;
    return {
      send: (m, v, c) => sendMutation(base, m, v, c, WAIT_MS, this.homeId),
      agentOf: async (slug) => this.lookupAgent(base, slug),
    };
  }

  private async lookupAgent(base: string, slug: string): Promise<string | null> {
    try {
      const d = await runQuery<{ works: { workedByConnection: { edges: { properties: { since: string | null }; node: { id: string } }[] } }[] }>(
        base,
        `query($id: ID!) { works(where: { id: { eq: $id } }) { workedByConnection { edges { properties { since } node { id } } } } }`,
        { id: slug },
      );
      const edges = d.works[0]?.workedByConnection.edges ?? [];
      edges.sort((a, b) => String(b.properties.since ?? '').localeCompare(String(a.properties.since ?? '')));
      const agent = edges[0]?.node.id ?? null;
      if (agent) this.outbox.rememberAgent(slug, agent);
      return agent;
    } catch (e) {
      if (e instanceof NotReachable) this.down = e.message;
      return null;
    }
  }

  /** The agent for a work item: from the tracker, else from what was seen last time, else null. */
  async agentOf(slug: string): Promise<string | null> {
    if (this.env.by) return this.env.by;
    const base = await this.server();
    if (base && this.down === null) {
      const a = await this.lookupAgent(base, slug);
      if (a) return a;
    }
    return this.outbox.agents()[slug] ?? null;
  }

  /** Send what is waiting, once per process, before anything else. Says on stderr what happened. */
  async replayFirst(): Promise<ReplayReport | null> {
    if (this.replayDone) return null;
    this.replayDone = true;
    if (this.outbox.count() === 0) return null;
    const base = await this.server();
    if (!base) return null;
    return this.replayNow();
  }

  /** `dragsilk outbox --replay`, and the replay before a command. */
  async replayNow(): Promise<ReplayReport | null> {
    if (this.foreign) {
      this.note(`the ${this.outbox.count()} saved call(s) in this data folder's outbox are not sent to a server of another data folder; they wait for this data folder's own server`);
      return null;
    }
    const s = this.sender();
    if (!s) {
      await this.server();
      return null;
    }
    const r = await replay(this.outbox, s, { home: this.homeId });
    if (r.sent > 0) this.note(`sent ${r.sent} saved call${r.sent === 1 ? '' : 's'} from the outbox${r.created.length ? ` (${r.created.map((c) => `${c.command} -> ${c.id}`).join('; ')})` : ''}`);
    for (const x of r.refused) this.note(`the tracker refused a saved call and it was set aside in outbox/refused.jsonl: ${x.command}: ${x.reason}`);
    if (r.stopped?.kind === 'unreachable') this.down = r.stopped.why;
    else if (r.stopped) {
      this.stuck = r.stopped.why;
      this.note(`${r.left} saved call${r.left === 1 ? '' : 's'} still waiting in the outbox (${r.stopped.why})`);
    }
    return r;
  }

  /** Read with a query document. Throws TrackError with the plain "not reachable" words when nobody answers. */
  async read<T>(query: string, variables: Record<string, unknown> = {}, waitMs = WAIT_MS): Promise<T> {
    await this.replayFirst();
    const base = await this.server();
    if (!base || this.down) throw new Unreachable(this.notReachableText(this.reason));
    try {
      return await runQuery<T>(base, query, variables, waitMs);
    } catch (e) {
      if (e instanceof NotReachable) {
        this.down = e.message;
        throw new Unreachable(this.notReachableText(e.message));
      }
      throw new TrackError(e instanceof Error ? e.message : String(e));
    }
  }

  /** One write, or several that belong together and keep their order. `each` runs after every spec has been sent or saved. */
  async writeSeq(specs: WriteSpec[], each?: (i: number, r: WriteResult) => void | Promise<void>, waitMs = WAIT_MS): Promise<WriteResult[]> {
    await this.replayFirst();
    const base = await this.server();
    this.refuseForeignWrite();
    const live: Record<string, string | null> = {};
    const results: WriteResult[] = [];
    let queueing = base === null || this.down !== null || this.outbox.count() > 0;
    const keys = specs.map((s) => s.key ?? newClientKey());
    for (const [i, spec] of specs.entries()) {
      const key = keys[i]!;
      if (!queueing && base) {
        const by = checkAgentName(spec.by ?? (spec.byFromWork ? await this.agentOf(spec.byFromWork) : null) ?? this.env.by ?? 'agent') as string;
        if (this.down === null) {
          const sub = substitute(spec.variables, live);
          const out: CallOutcome = await sendMutation(base, spec.mutation, sub.value as Record<string, unknown>, { by, clientKey: key, ...this.sessionOf() }, waitMs, this.homeId);
          if (out.kind === 'ok') {
            if (spec.provides) live[key] = out.done.id;
            const r: WriteResult = { queued: false, done: out.done };
            results.push(r);
            await each?.(i, r);
            continue;
          }
          if (out.kind === 'refused') throw new TrackError(out.message, true);
          if (out.kind === 'fault') throw new TrackError(`${out.message}. Nothing was saved to the outbox; the call may or may not have been applied.`);
          this.down = out.why;
        }
        queueing = true;
      }
      // from here on every spec waits in the outbox, in order
      const by = checkAgentName(spec.by ?? (spec.byFromWork ? (this.env.by ?? this.outbox.agents()[spec.byFromWork] ?? null) : (this.env.by ?? 'agent')));
      const kept = await this.keepLine(spec, key, by, this.sessionOf().session);
      const r: WriteResult = { queued: true, pending: kept.pending };
      results.push(r);
      if (!spec.quiet) {
        this.note(
          `${kept.behind === null ? this.notReachableText(this.reason) : `the tracker answers, but earlier saved calls in the outbox could not be sent yet (${kept.behind}), so this one waits behind them`}. This report was saved to the outbox (outbox/calls.jsonl, ${kept.pending} waiting) and will be sent ${kept.behind === null ? 'when the tracker is back' : 'with the others'}: the next command that reaches the tracker sends it, and so does the server when it starts.`,
        );
        process.stdout.write(`${outboxLine(spec.command, kept.pending, kept.behind)}\n`);
      }
      await each?.(i, r);
    }
    return results;
  }

  /**
   * Put one call in the outbox: the rules of every command that cannot reach the tracker. A DRAGSILK_URL where nothing answers gets
   * nothing queued unless it is this data home's own address (R3-6); the line carries the data home (N-6), the agent, the session and
   * the call's clientKey, so a replay into another data folder sets it aside (OTHER_HOME, NO_HOME) and a call that was applied after
   * all is applied once. Says nothing: the caller words it.
   */
  private async keepLine(spec: WriteSpec, key: string, by: string | null, session: string | undefined): Promise<{ pending: number; behind: string | null }> {
    if (this.down !== null && this.env.url !== null) this.refuseDeadForeignUrl(this.env.url);
    const line: OutboxLine = {
      v: 1,
      at: new Date().toISOString(),
      command: spec.command,
      mutation: spec.mutation,
      variables: spec.variables,
      by,
      ...(by === null && spec.byFromWork ? { byFromWork: spec.byFromWork } : {}),
      clientKey: key,
      ...(spec.provides ? { provides: true } : {}),
      ...(session !== undefined ? { session } : {}),
      home: this.homeId,
    };
    const pending = (await this.outbox.append([line])) as number;
    return { pending, behind: this.down === null ? (this.stuck ?? 'earlier saved calls are still waiting') : null };
  }

  /**
   * The MCP server's door to the outbox (I-154): the typed client could not reach the tracker, or earlier calls are still waiting.
   * The same checks and the same line as a command line write that cannot be sent; nothing is printed (stdout is the protocol).
   * `why` is what the client saw (null: the tracker answers, but earlier calls are waiting and this one goes behind them).
   */
  async keepForLater(call: { command: string; mutation: string; variables: Record<string, unknown>; by: string; clientKey: string; session?: string }, why: string | null): Promise<{ pending: number; behind: string | null }> {
    this.refuseForeignWrite();
    if (why !== null) this.down = why;
    const by = checkAgentName(call.by);
    return this.keepLine({ command: plainLine(call.command, 120), mutation: call.mutation, variables: call.variables, by }, call.clientKey, by, call.session);
  }

  /**
   * Before an MCP write is sent: send what is waiting in the outbox (the command line does it before every command). The reason the
   * waiting calls are still stuck, or null when nothing waits and this call may go first.
   */
  async waitingBehind(base?: string): Promise<string | null> {
    // this process stays up for hours: what it saw before is not what is true now, and the server it was told to use is the one it writes to
    this.down = null;
    this.stuck = null;
    if (base !== undefined) this.base = base;
    if (this.outbox.count() === 0) return null;
    this.replayDone = false;
    await this.replayFirst();
    if (this.outbox.count() === 0) return null;
    return this.stuck ?? (this.down !== null ? this.down : 'earlier saved calls are still waiting');
  }

  /** I-120: the session every write carries, from DRAGSILK_SESSION (none: the field is left out). */
  private sessionOf(): { session?: string } {
    return this.env.session ? { session: this.env.session } : {};
  }

  /** One call that is NOT kept for later (sync, migrate, import): when nobody answers it is a plain error. */
  async callNow(mutation: string, variables: Record<string, unknown>, by: string, waitMs = LONG_WAIT_MS): Promise<DoneOut> {
    await this.replayFirst();
    const base = await this.server();
    this.refuseForeignWrite();
    if (!base || this.down !== null) throw new Unreachable(this.notReachableText(this.reason));
    checkAgentName(by);
    const out = await sendMutation(base, mutation, variables, { by, clientKey: newClientKey(), ...this.sessionOf() }, waitMs, this.homeId);
    if (out.kind === 'ok') return out.done;
    if (out.kind === 'unreachable') {
      this.down = out.why;
      throw new Unreachable(this.notReachableText(out.why));
    }
    throw new TrackError(out.message, out.kind === 'refused');
  }

  async write(spec: WriteSpec, waitMs = WAIT_MS): Promise<WriteResult> {
    return (await this.writeSeq([spec], undefined, waitMs))[0]!;
  }
}
