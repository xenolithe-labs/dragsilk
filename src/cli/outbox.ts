// The outbox: write commands of `dragsilk` that could not reach the tracker wait here, one JSON line each, and are sent
// in order when it is back (by the next `dragsilk` command that reaches it, by `dragsilk outbox --replay`, and by the server
// when it starts). Files, all under <home>/outbox/ (git-ignored):
//   calls.jsonl     what is waiting, oldest first
//   refused.jsonl   calls the tracker refused for their content when they were replayed, with the reason
//   sent.jsonl      the clientKey of every call that was sent (for move-to-data-home.ts --carry: another copy of it reached the database)
//   resolved.json   ids that earlier calls created, for later lines that name them with a placeholder object {"$ref": "<clientKey>"}
//   agents.json     the last agent seen on each work item (so `by` is right when the tracker is not there)
// A call keeps ONE clientKey from its first attempt on, so a call that was applied but whose answer was lost is
// applied once however often it is sent. Every change of these files takes a lock (a folder .lock) that is waited for
// without blocking the event loop.
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { isMutationName, type CallOutcome } from './ops.ts';

export interface OutboxLine {
  v: 1;
  at: string;
  /** The command in words, for people: "stage pane-host build". */
  command: string;
  mutation: string;
  variables: Record<string, unknown>;
  /** Who is calling; null = the agent working on `byFromWork`, found out when the line is sent. */
  by: string | null;
  byFromWork?: string;
  clientKey: string;
  /** The id this call creates is named by a later line with the placeholder {"$ref": "<clientKey>"}. */
  provides?: boolean;
  /** I-120: the agent session the call was made in (DRAGSILK_SESSION), sent with it when it is replayed. */
  session?: string;
  /** N-6: the id of the data home the call was made in (`homeIdOf`); a replay into another data home sets the line aside. */
  home?: string;
}

export interface RefusedLine extends OutboxLine {
  refusedAt: string;
  code: string;
  reason: string;
}

/**
 * A placeholder for the id an earlier call creates. It is an OBJECT, written only by the CLI itself: a string that
 * happens to look like a placeholder in an agent's text (a note, a title) is only text and is never replaced.
 */
export interface Ref {
  $ref: string;
}
export const refToken = (key: string): Ref => ({ $ref: key });
const isRef = (v: unknown): v is Ref => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && typeof (v as Ref).$ref === 'string';
export const newClientKey = (): string => `track-${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`;

const LOCK_STALE_MS = 30_000;
const badKey = (l: string): string => `bad-${l.length}-${l.slice(0, 20)}`;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface Raw {
  text: string;
  line: OutboxLine | null;
  key: string;
}

export class Outbox {
  readonly dir: string;
  readonly calls: string;
  readonly refused: string;
  readonly resolvedFile: string;
  readonly agentsFile: string;
  readonly faultsFile: string;
  private readonly lock: string;

  constructor(dir: string) {
    this.dir = dir;
    this.calls = join(dir, 'calls.jsonl');
    this.refused = join(dir, 'refused.jsonl');
    this.resolvedFile = join(dir, 'resolved.json');
    this.agentsFile = join(dir, 'agents.json');
    this.faultsFile = join(dir, 'faults.json');
    this.lock = join(dir, '.lock');
  }

  /** Run `fn` while holding the lock. Waits up to `waitMs` (async sleeps, the event loop keeps running). */
  async locked<T>(fn: () => T | Promise<T>, waitMs = 10_000): Promise<T> {
    mkdirSync(this.dir, { recursive: true });
    const until = Date.now() + waitMs;
    for (;;) {
      try {
        mkdirSync(this.lock);
        writeFileSync(join(this.lock, 'pid'), String(process.pid));
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        if (this.breakIfStale()) continue;
        if (Date.now() > until) throw new Error(`the outbox is locked by another process (${this.lock}); try again in a moment`);
        await sleep(20);
      }
    }
    try {
      return await fn();
    } finally {
      rmSync(this.lock, { recursive: true, force: true });
    }
  }

  /** Who holds the lock now: its folder's change time and the pid in it (null = no pid file). */
  private holder(): { mtimeMs: number; pid: string | null } {
    const mtimeMs = statSync(this.lock).mtimeMs;
    let pid: string | null = null;
    try {
      pid = readFileSync(join(this.lock, 'pid'), 'utf8');
    } catch {
      /* no pid file (yet) */
    }
    return { mtimeMs, pid };
  }

  private breakIfStale(): boolean {
    try {
      const seen = this.holder();
      const age = Date.now() - seen.mtimeMs;
      let alive = true;
      try {
        const pid = Number(seen.pid);
        if (Number.isInteger(pid) && pid > 0) process.kill(pid, 0);
        else if (seen.pid === null) throw Object.assign(new Error('no pid'), { code: 'ENOENT' });
      } catch (e) {
        alive = (e as NodeJS.ErrnoException).code === 'EPERM' || seen.pid === null ? age < 5000 : false;
      }
      if (alive && age < LOCK_STALE_MS) return false;
      // The lock may have been released and taken by another process while we looked: only the holder we judged is broken.
      const now = this.holder();
      if (now.pid !== seen.pid || now.mtimeMs !== seen.mtimeMs) return false;
      const gone = `${this.lock}.stale-${process.pid}-${randomBytes(4).toString('hex')}`;
      renameSync(this.lock, gone);
      rmSync(gone, { recursive: true, force: true });
      return true;
    } catch {
      return true; // released meanwhile: try again at once
    }
  }

  private readRaw(): Raw[] {
    let text: string;
    try {
      text = readFileSync(this.calls, 'utf8');
    } catch {
      return [];
    }
    return text
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => {
        try {
          const o = JSON.parse(l) as OutboxLine;
          const ok =
            o !== null && typeof o === 'object' && typeof o.mutation === 'string' && typeof o.clientKey === 'string' && o.clientKey.length > 0 &&
            typeof o.command === 'string' && (o.by === null || typeof o.by === 'string') &&
            o.variables !== null && typeof o.variables === 'object' && !Array.isArray(o.variables);
          return { text: l, line: ok ? o : null, key: ok ? o.clientKey : badKey(l) };
        } catch {
          return { text: l, line: null, key: badKey(l) };
        }
      });
  }

  /** What is waiting, oldest first. A line that is not valid is returned with `mutation: ''` so it is not lost from sight. */
  pending(): OutboxLine[] {
    return this.readRaw().map((r) => r.line ?? { v: 1, at: '', command: `(unreadable line: ${r.text.slice(0, 60)})`, mutation: '', variables: {}, by: null, clientKey: r.key });
  }

  count(): number {
    return this.readRaw().length;
  }

  refusedLines(): RefusedLine[] {
    let text: string;
    try {
      text = readFileSync(this.refused, 'utf8');
    } catch {
      return [];
    }
    // one line that cannot be read is shown as such; it never hides the others
    return text
      .split('\n')
      .filter((l) => l.trim())
      .map((l): RefusedLine => {
        try {
          const o = JSON.parse(l) as RefusedLine;
          if (o !== null && typeof o === 'object' && typeof o.command === 'string') return o;
        } catch {
          /* shown below */
        }
        return { v: 1, at: '', command: `(unreadable line: ${l.slice(0, 60)})`, mutation: '', variables: {}, by: null, clientKey: badKey(l), refusedAt: '', code: 'BAD_LINE', reason: 'this line of refused.jsonl cannot be read' };
      });
  }

  /**
   * R5-1, `pnpm db:adopt --moved-from`: the calls waiting in calls.jsonl that were queued in a folder this data home was (`from`, its ids, proven
   * by the move) are this data home's: their `home` becomes `to`. Every other line stays as it is. Returns how many were rewritten.
   */
  async rehome(from: ReadonlySet<string>, to: string): Promise<number> {
    if (!existsSync(this.calls)) return 0;
    return this.locked(() => {
      let n = 0;
      const out = this.readRaw().map((r) => {
        if (r.line === null || typeof r.line.home !== 'string' || !from.has(r.line.home)) return r.text;
        n++;
        return JSON.stringify({ ...r.line, home: to });
      });
      if (n === 0) return 0;
      const tmp = `${this.calls}.${process.pid}.tmp`;
      writeFileSync(tmp, `${out.join('\n')}\n`);
      renameSync(tmp, this.calls);
      return n;
    });
  }

  /**
   * R5-1, `dragsilk outbox --resend`: a call a replay set aside ONLY because it was saved in another data folder (code OTHER_HOME) whose id is one
   * of `from` (a folder this data home provably was) goes back into calls.jsonl, with this data home's id and the same clientKey (so it is applied
   * once however often it is sent), and leaves refused.jsonl (a line `resent.jsonl` says when). Every other set-aside line stays, with the reason
   * it is not sent: nothing is dropped.
   */
  async resend(from: ReadonlySet<string>, to: string): Promise<{ resent: RefusedLine[]; kept: { line: RefusedLine; why: string }[] }> {
    return this.locked(() => {
      const all = this.refusedLines();
      const resent: RefusedLine[] = [];
      const kept: { line: RefusedLine; why: string }[] = [];
      for (const l of all) {
        if (l.code !== 'OTHER_HOME') kept.push({ line: l, why: `set aside for its content (${l.code}): it is not sent again` });
        else if (typeof l.home !== 'string' || !from.has(l.home)) kept.push({ line: l, why: 'saved in another data folder, not a data folder this one was (no pnpm db:adopt --moved-from of this data home names it): it is not sent here' });
        else resent.push(l);
      }
      if (resent.length === 0) return { resent, kept };
      const back = resent.map(({ refusedAt: _a, code: _c, reason: _r, ...line }) => JSON.stringify({ ...line, home: to }));
      const size = existsSync(this.calls) ? statSync(this.calls).size : 0;
      const prefix = size > 0 && readFileSync(this.calls)[size - 1] !== 10 ? '\n' : '';
      appendFileSync(this.calls, `${prefix}${back.map((l) => `${l}\n`).join('')}`);
      // a call that provides an id had it noted as missing when it was set aside: it is created again by this send
      const res = this.resolved();
      for (const l of resent) if (l.provides && Object.hasOwn(res, l.clientKey)) delete res[l.clientKey];
      writeFileSync(this.resolvedFile, JSON.stringify(res));
      appendFileSync(join(this.dir, 'resent.jsonl'), resent.map((l) => `${JSON.stringify({ clientKey: l.clientKey, at: new Date().toISOString(), from: l.home })}\n`).join(''));
      const keep = new Set(resent.map((l) => l.clientKey));
      const text = readFileSync(this.refused, 'utf8').split('\n').filter((l) => l.trim()).filter((l) => {
        try {
          return !keep.has((JSON.parse(l) as RefusedLine).clientKey);
        } catch {
          return true;
        }
      });
      const tmp = `${this.refused}.${process.pid}.tmp`;
      writeFileSync(tmp, text.length ? `${text.join('\n')}\n` : '');
      renameSync(tmp, this.refused);
      return { resent, kept };
    });
  }

  async append(lines: OutboxLine[]): Promise<number> {
    return this.locked(() => {
      const fd = openSync(this.calls, 'a');
      try {
        // a file whose last line was cut short (no newline) gets one first, so the new line stands alone
        const size = statSync(this.calls).size;
        let prefix = '';
        if (size > 0) {
          const b = readFileSync(this.calls);
          if (b[size - 1] !== 10) prefix = '\n';
        }
        appendFileSync(fd, prefix + lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      return this.count();
    });
  }

  /** Take the line with this key out of calls.jsonl (and set it aside as refused, or note the id it created). Returns false when it was already gone. */
  async finish(line: OutboxLine, how: { id?: string | null } | { refused: { code: string; reason: string } }): Promise<boolean> {
    return this.locked(() => {
      const all = this.readRaw();
      const at = all.findIndex((r) => r.key === line.clientKey);
      if (at < 0) return false;
      if ('refused' in how) {
        const out: RefusedLine = { ...line, refusedAt: new Date().toISOString(), code: how.refused.code, reason: how.refused.reason };
        appendFileSync(this.refused, `${JSON.stringify(out)}\n`);
        if (line.provides) this.setResolved(line.clientKey, null);
      } else {
        if (line.provides && how.id) this.setResolved(line.clientKey, how.id);
        // review 3 (M-1 to M-3): the key of a call that was sent stays known, so `move-to-data-home.ts --carry` can tell that another
        // copy of this call has reached the database (one short line per sent call; never read by the replay itself)
        appendFileSync(join(this.dir, 'sent.jsonl'), `${JSON.stringify({ clientKey: line.clientKey, at: new Date().toISOString() })}\n`);
      }
      const rest = all.filter((_, i) => i !== at).map((r) => r.text);
      const tmp = `${this.calls}.${process.pid}.tmp`;
      writeFileSync(tmp, rest.length ? `${rest.join('\n')}\n` : '');
      renameSync(tmp, this.calls);
      if (rest.length === 0) rmSync(this.resolvedFile, { force: true });
      const faults = this.faults();
      if (faults[line.clientKey] !== undefined) {
        delete faults[line.clientKey];
        writeFileSync(this.faultsFile, JSON.stringify(faults));
      }
      return true;
    });
  }

  private faults(): Record<string, number> {
    try {
      return JSON.parse(readFileSync(this.faultsFile, 'utf8')) as Record<string, number>;
    } catch {
      return {};
    }
  }

  /** The tracker failed (a fault of its own, not a refusal) on this call once more; returns how many times it has now. */
  async bumpFault(key: string): Promise<number> {
    return this.locked(() => {
      const f = this.faults();
      f[key] = (f[key] ?? 0) + 1;
      writeFileSync(this.faultsFile, JSON.stringify(f));
      return f[key]!;
    });
  }

  resolved(): Record<string, string | null> {
    try {
      return JSON.parse(readFileSync(this.resolvedFile, 'utf8')) as Record<string, string | null>;
    } catch {
      return {};
    }
  }

  private setResolved(key: string, id: string | null): void {
    const r = this.resolved();
    r[key] = id;
    const tmp = `${this.resolvedFile}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(r));
    renameSync(tmp, this.resolvedFile);
  }

  agents(): Record<string, string> {
    try {
      return JSON.parse(readFileSync(this.agentsFile, 'utf8')) as Record<string, string>;
    } catch {
      return {};
    }
  }

  /** Remember the agent of a work item (best effort; a failure here never fails a command). */
  rememberAgent(slug: string, agent: string): void {
    try {
      const a = this.agents();
      if (a[slug] === agent) return;
      a[slug] = agent;
      mkdirSync(this.dir, { recursive: true });
      const tmp = `${this.agentsFile}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(a));
      renameSync(tmp, this.agentsFile);
    } catch {
      /* the cache is a convenience */
    }
  }
}

// ---- replay ----

export interface Sender {
  send(mutation: string, variables: Record<string, unknown>, caller: { by: string; clientKey: string; session?: string }): Promise<CallOutcome>;
  /** The agent working on this work item, or null. */
  agentOf(slug: string): Promise<string | null>;
}

export interface ReplayReport {
  sent: number;
  refused: { command: string; reason: string }[];
  /** ids created by sent lines that others may need: command -> id */
  created: { command: string; id: string }[];
  left: number;
  stopped: null | { kind: 'unreachable' | 'fault' | 'time'; why: string };
}

/** After this many faults of the tracker on the same call it is set aside as refused (code FAULT). */
export const FAULT_LIMIT = 3;

/** Put the ids of earlier calls where a line names them. `missing` = the key of an id that is not there (null = ok). */
export function substitute(value: unknown, resolved: Record<string, string | null>): { value: unknown; missing: string | null } {
  let missing: string | null = null;
  const walk = (v: unknown): unknown => {
    if (isRef(v)) {
      const id = Object.hasOwn(resolved, v.$ref) ? resolved[v.$ref] : undefined;
      if (typeof id === 'string') return id;
      missing ??= v.$ref;
      return v;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return { value: walk(value), missing };
}

export async function replay(box: Outbox, sender: Sender, opts: { budgetMs?: number; home?: string } = {}): Promise<ReplayReport> {
  const until = Date.now() + (opts.budgetMs ?? 30_000);
  const report: ReplayReport = { sent: 0, refused: [], created: [], left: 0, stopped: null };
  // read once: a line that arrives while we send is for the next replay (and `finish` finds the line by its key)
  for (const line of box.pending()) {
    if (Date.now() > until) {
      report.stopped = { kind: 'time', why: 'the time for one replay ran out; the rest goes next time' };
      break;
    }
    const refuse = async (code: string, reason: string): Promise<void> => {
      if (await box.finish(line, { refused: { code, reason } })) report.refused.push({ command: line.command, reason });
    };
    if (opts.home !== undefined && typeof line.home === 'string' && line.home !== opts.home) {
      await refuse('OTHER_HOME', `the call was saved in another data folder (data home id ${line.home.slice(0, 16)}), not this one: it is not sent here by itself. If this data folder was moved or renamed from that one (pnpm db:adopt --moved-from), dragsilk outbox --resend sends it`);
      continue;
    }
    // review 4: a line of the code before data homes says no data folder: it could be any installation's. Only the move script gives it one
    // (move-to-data-home.ts --apply and --carry write the data home they copy it into); a line that still has none is set aside, never sent
    if (opts.home !== undefined && typeof line.home !== 'string') {
      await refuse('NO_HOME', 'the call says no data folder (it was saved by the code before data homes, or copied by hand): it is never sent by itself. If it is this data folder\'s, carry it with scripts/move-to-data-home.ts --carry, which writes the data folder into it');
      continue;
    }
    if (line.mutation === '' || !isMutationName(line.mutation)) {
      await refuse('BAD_LINE', line.mutation === '' ? 'the line in the outbox is not a valid call' : `the line names a call this tracker does not have ("${line.mutation.slice(0, 40)}")`);
      continue;
    }
    const sub = substitute(line.variables, box.resolved());
    if (sub.missing !== null) {
      const known = Object.hasOwn(box.resolved(), sub.missing);
      await refuse('DEPENDS', known ? 'it needs the id of an earlier call that was refused' : 'it needs the id of an earlier call that is not in the outbox');
      continue;
    }
    const by = line.by ?? (line.byFromWork ? await sender.agentOf(line.byFromWork).catch(() => null) : null) ?? 'agent';
    const out = await sender.send(line.mutation, sub.value as Record<string, unknown>, { by, clientKey: line.clientKey, ...(typeof line.session === 'string' ? { session: line.session } : {}) });
    if (out.kind === 'ok') {
      await box.finish(line, { id: out.done.id });
      report.sent++;
      if (line.provides && out.done.id) report.created.push({ command: line.command, id: out.done.id });
    } else if (out.kind === 'refused') await refuse(out.code, out.message);
    else if (out.kind === 'unreachable') {
      report.stopped = { kind: 'unreachable', why: out.why };
      break;
    } else {
      // a fault of the tracker: one call that it cannot handle must not hold back all the others for ever
      const n = await box.bumpFault(line.clientKey);
      if (n >= FAULT_LIMIT) {
        await refuse('FAULT', `the tracker failed ${n} times on this call (${out.message}); set aside so that the calls behind it can go on`);
        continue;
      }
      report.stopped = { kind: 'fault', why: out.message };
      break;
    }
  }
  report.left = box.count();
  return report;
}
