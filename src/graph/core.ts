// The frame every mutation runs in: ONE write transaction that
//   (a) takes the lock of the counter node (so changes are numbered one after the other),
//   (b) replays an earlier answer when the call carries a known clientKey,
//   (c) lets the operation validate and change the graph,
//   (d) records the Change node: CHANGED (dated) to what was touched, MADE_BY (dated) to who did it, NEXT from the
//       change before, and for owner changes the owner's own number and what undo needs.
// An operation that refuses throws a Refusal: the transaction is rolled back and nothing was written.
import type { Driver } from 'neo4j-driver';
import type { TrackerConfig } from '../config.ts';
import { createHash } from 'node:crypto';
import { agentNameFormatProblem, looksLikeOwner, OWNER_BY_COMMENT, OWNER_NAME_MESSAGE } from '../lib/names.ts';
import { Refusal, bad, refuse } from './errors.ts';
import { withRead, withWrite } from '../db/access.ts';
import type { LoadedProfile } from '../profile/types.ts';
import type { Row, Tx } from './tx.ts';
import { checkSessionId, touchSession } from './sessions.ts';

export interface App {
  driver: Driver;
  config: TrackerConfig;
  /** data/evidence/files; null in tests that do not touch the disk. */
  evidenceDir: string | null;
  /** Called after a mutation has committed (the server sends a "changed" event). */
  onCommit: () => void;
  /** Called when a background pass of the code check has new answers (the server sends the same "changed" event, so the page asks again and the "checking" cards fill in). */
  onMarkers?: () => void;
  /** Where outbox/ lives (health counts it). Null in tests that do not look at it. */
  homeDir?: string | null;
  /** Test knowledge: the archive of imported run files (`data/runs`), which a rebuild of the observations reads. Null/unset: nothing is archived. */
  runsDir?: string | null;
  /** The project profiles read at start (src/profile/load.ts). Unset in code that builds an App by hand: no profile. */
  profiles?: readonly LoadedProfile[];
  /** The clock of `ctx.now` (tests move it; leases expire by it). Unset: the system clock. */
  clock?: () => Date;
}

export interface Caller {
  by: string;
  clientKey?: string | null;
  /** The agent session this write belongs to (DRAGSILK_SESSION; docs/protocol.md). Optional. */
  session?: string | null;
  /**
   * Set by the resolvers, never by the client (the GraphQL input type has no such field): where the call came from.
   * `page` = the owner's page (same origin); `other` = anything else (track, an agent's script). Unset = code inside
   * the server (the upload, tests), which is trusted.
   */
  transport?: 'page' | 'other';
  /** Set by the resolvers from the paired-device cookie, never by the client: the name of the phone the call came from. Null/unset = the computer or code inside the server. */
  device?: string | null;
  /** Set by the resolvers: the mutation's name and a hash of its arguments, stored with the clientKey. */
  action?: string;
  argsHash?: string;
}

export interface Done {
  ok: boolean;
  id: string | null;
  change: { id: string; n: number; ownerN: number | null; summary: string } | null;
  message: string | null;
}

export type ChangeKind = 'owner' | 'agent' | 'sync' | 'import';

export interface Ctx {
  by: string;
  kind: ChangeKind;
  isOwner: boolean;
  /** ISO time of this call. */
  now: string;
  /** The number this change gets if the operation records one. */
  n: number;
  ownerN: number | null;
  /** The mutation's name and a hash of its arguments, stored with the clientKey (null for code inside the server). */
  keyAction: string | null;
  keyHash: string | null;
  /** The paired device the call came from (its name now), or null. */
  device: string | null;
  /** The checked session id of the call, or null/unset: no session. */
  session?: string | null;
}

export interface Outcome {
  /** The old dotted name: bug.severity, queue.add, work.stage ... */
  action: string;
  /** One sentence in plain words. */
  summary: string;
  from?: unknown;
  to?: unknown;
  /** `uid`s of the records touched. */
  touched: string[];
  /** Where each moved item was and is: kept as properties of its CHANGED edge (never in the capped from/to text). */
  moves?: MoveEdge[];
  /** The queue was touched. */
  queue?: boolean;
  /** The record id the caller gets back (a created record). */
  id?: string;
  /** What `undo` needs (owner changes only). */
  undo?: unknown;
  message?: string;
  /** The legacy import only: the change is picked up at once (a new undo is not: review 1). */
  pickedUp?: { by: string; note: string };
  /** Set on an undo: the id (C-000017) of the change it undid. */
  undoes?: string;
}

export interface MoveEdge {
  /** The item's uid (it must also be in `touched`). */
  uid: string;
  fromRelease?: string | null;
  toRelease?: string | null;
  fromPosition?: number | null;
  toPosition?: number | null;
  fromInitiative?: string | null;
  toInitiative?: string | null;
}

export interface Skipped {
  skipped: true;
  id?: string;
  message?: string;
}

export type Op = (tx: Tx, ctx: Ctx) => Promise<Outcome | Skipped>;

const CONTROL = /[\u0000-\u001f\u007f]/;
/** Exactly the page's name, or the orchestrator's "owner, by comment". Nothing else is the owner. */
export const isOwnerBy = (by: string): boolean => by === 'owner' || by === OWNER_BY_COMMENT;

/**
 * Who may use which name. `owner` is the owner's own name: a call that comes from anything but the page may not use it
 * (an agent that did would write into the owner's history). "owner, by comment" is the one name the CLI may use, for an
 * answer the owner gave in a comment. Any other name that starts with "owner" is refused for everybody.
 */
/** The only mutations a caller that is not the page may make as "owner, by comment": an answer the owner gave in a comment. */
export const BY_COMMENT_MUTATIONS: readonly string[] = ['answerDecision', 'acceptRecommendation', 'comment', 'importRuns'];

export function checkByAllowed(by: string, transport: Caller['transport'], action?: string | null): void {
  if (!looksLikeOwner(by)) return;
  if (by === OWNER_BY_COMMENT) {
    // Review 6: from anything but the page this name made every ownerOnly mutation pass, and was never in the feed.
    if (transport === 'other' && !(action != null && BY_COMMENT_MUTATIONS.includes(action))) {
      refuse(`the name "${OWNER_BY_COMMENT}" is only for an answer the owner gave in a comment (${BY_COMMENT_MUTATIONS.join(', ')}). Use your own agent name; to change the plan ask the owner: dragsilk ask ...`);
    }
    return;
  }
  if (by === 'owner') {
    if (transport === 'other') refuse('the name "owner" is only for the owner\'s page. Use your own agent name.');
    return;
  }
  refuse(OWNER_NAME_MESSAGE);
}

/** An operation only the owner may do (the page, or the orchestrator applying a comment). */
export function ownerOnly(ctx: Ctx, what: string): void {
  if (!ctx.isOwner) refuse(`only the owner can ${what}; ask the owner: dragsilk ask …`);
}

/** An operation that is an agent's, not the owner's. */
export function agentOnly(ctx: Ctx, what: string): void {
  if (ctx.isOwner) refuse(`${what} is for agents, not for the owner`);
}

/** A stable hash of the arguments of a call (keys sorted), for the clientKey check. */
export function hashArgs(args: unknown): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, norm(x)]));
    return v;
  };
  return createHash('sha256').update(JSON.stringify(norm(args))).digest('hex');
}

export function checkCaller(c: Caller): { by: string; clientKey: string | null; session: string | null } {
  const by = typeof c?.by === 'string' ? c.by : '';
  if (by.trim() === '') return bad('"caller.by" must say who is calling');
  // the one rule of an agent name (src/lib/names.ts); the page's own two names are plain ASCII and pass it as well. The reserved
  // names are checked by checkByAllowed, which says which of them this transport may use.
  const why = agentNameFormatProblem(by);
  if (why !== null) return bad(`"caller.by": ${why}`);
  const key = c.clientKey ?? null;
  if (key !== null && (typeof key !== 'string' || key.length < 1 || key.length > 200 || CONTROL.test(key))) return bad('"caller.clientKey" must be 1 to 200 plain characters');
  return { by, clientKey: key, session: checkSessionId(c.session) };
}

export const changeId = (n: number): string => `C-${String(n).padStart(6, '0')}`;

const asText = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > 2000 ? `${s.slice(0, 2000)} [cut: ${s.length - 2000} characters]` : s;
};

function doneOf(row: Row): Done {
  return {
    ok: true,
    id: (row['resultId'] as string | null) ?? null,
    change: { id: row['id'] as string, n: row['n'] as number, ownerN: (row['ownerN'] as number | null) ?? null, summary: row['summary'] as string },
    message: (row['resultMessage'] as string | null) ?? null,
  };
}

/** Used by the sync and the import: another kind of change, and (import) the legacy author, date and owner number. */
export interface Force {
  kind: ChangeKind;
  by?: string;
  at?: string;
  ownerN?: number;
}

export async function mutate(app: App, caller: Caller, op: Op, force?: Force): Promise<Done> {
  const checked = checkCaller(caller);
  const clientKey = checked.clientKey;
  const by = force?.by ?? checked.by;
  if (!force) checkByAllowed(checked.by, caller.transport, caller.action);
  if (clientKey?.startsWith('legacy:') && checked.by !== 'migrate') return refuse('a clientKey that starts with "legacy:" belongs to the migration');
  let fresh = false;
  {
    const result = await withWrite(app.driver, async (tx): Promise<Done> => {
      fresh = false;
      const ctr = await tx.one(`MATCH (c:Counter {id: 'change'}) SET c.lock = coalesce(c.lock, 0) + 1 RETURN c.value AS v`);
      if (!ctr) throw new Refusal("The tracker's database is not set up. Run: pnpm db:up", 503, 'REFUSED');
      if (clientKey) {
        const prior = await tx.one(
          `MATCH (c:Change {clientKey: $k}) RETURN c.id AS id, c.n AS n, c.ownerN AS ownerN, c.summary AS summary, c.resultId AS resultId, c.resultMessage AS resultMessage, c.keyAction AS keyAction, c.keyHash AS keyHash`,
          { k: clientKey },
        );
        if (prior) {
          // The same key means the same call. A different call under a used key would otherwise be answered with the first one's result.
          const sameAction = !prior['keyAction'] || !caller.action || prior['keyAction'] === caller.action;
          const sameArgs = !prior['keyHash'] || !caller.argsHash || prior['keyHash'] === caller.argsHash;
          if (!sameAction || !sameArgs) return refuse('this clientKey was already used for a different call. Nothing was changed. Use a new key for a new call.');
          return doneOf(prior);
        }
      }
      const isOwner = force ? force.kind === 'owner' : isOwnerBy(by);
      const kind: ChangeKind = force ? force.kind : isOwner ? 'owner' : 'agent';
      const n = (ctr['v'] as number) + 1;
      let ownerN: number | null = null;
      if (isOwner && force?.ownerN !== undefined) ownerN = force.ownerN;
      else if (isOwner) {
        const o = await tx.one(`MATCH (c:Counter {id: 'ownerChange'}) RETURN c.value AS v`);
        ownerN = ((o?.['v'] as number | undefined) ?? 0) + 1;
      }
      const ctx: Ctx = { by, kind, isOwner, now: force?.at ?? (app.clock?.() ?? new Date()).toISOString(), n, ownerN, keyAction: caller.action ?? null, keyHash: caller.argsHash ?? null, device: force ? null : (caller.device ?? null), session: force ? null : checked.session };
      const out = await op(tx, ctx);
      if ('skipped' in out) {
        return { ok: true, id: out.id ?? null, change: null, message: out.message ?? null };
      }
      await recordChange(tx, ctx, out, clientKey);
      fresh = true;
      return {
        ok: true,
        id: out.id ?? null,
        change: { id: changeId(n), n, ownerN, summary: out.summary },
        message: out.message ?? null,
      };
    });
    if (fresh) app.onCommit();
    return result;
  }
}

/** Create the Change node and everything that hangs on it. */
export async function recordChange(tx: Tx, ctx: Ctx, out: Outcome, clientKey: string | null, extra: { pickedUp?: { by: string; note: string } } = {}): Promise<void> {
  // An undo is NOT picked up for the agent (review 1): it shows in `dragsilk feed`, and so does the change it reversed.
  const autoPick = extra.pickedUp ?? out.pickedUp ?? (ctx.isOwner && ctx.by === OWNER_BY_COMMENT ? { by: 'orchestrator', note: 'applied by the orchestrator' } : null);
  await tx.exec(
    `CREATE (c:Change {id: $id, n: toInteger($n), kind: $kind, at: datetime($now), action: $action, summary: $summary, by: $by, undone: false})
     SET c.ownerN = CASE WHEN $ownerN IS NULL THEN null ELSE toInteger($ownerN) END,
         c.from = $from, c.to = $to, c.clientKey = $clientKey, c.keyAction = $keyAction, c.keyHash = $keyHash, c.undo = $undo,
         c.resultId = $resultId, c.resultMessage = $resultMessage,
         c.pickedUpAt = CASE WHEN $pickedUpBy IS NULL THEN null ELSE datetime($now) END,
         c.pickedUpBy = $pickedUpBy, c.pickedUpNote = $pickedUpNote, c.device = $device`,
    {
      id: changeId(ctx.n),
      n: ctx.n,
      kind: ctx.kind,
      now: ctx.now,
      action: out.action,
      summary: out.summary,
      by: ctx.by,
      ownerN: ctx.ownerN,
      from: asText(out.from),
      to: asText(out.to),
      clientKey,
      keyAction: clientKey ? ctx.keyAction : null,
      keyHash: clientKey ? ctx.keyHash : null,
      undo: out.undo === undefined ? null : JSON.stringify(out.undo),
      resultId: out.id ?? null,
      resultMessage: out.message ?? null,
      pickedUpBy: autoPick?.by ?? null,
      pickedUpNote: autoPick?.note ?? null,
      device: ctx.device,
    },
  );
  await tx.exec(`MATCH (p:Change {n: toInteger($n) - 1}), (c:Change {n: toInteger($n)}) CREATE (p)-[:NEXT]->(c)`, { n: ctx.n });
  const uids = [...new Set(out.touched)];
  if (uids.length > 0) {
    await tx.exec(
      `MATCH (c:Change {n: toInteger($n)})
       UNWIND $uids AS u
       MATCH (t:Record {uid: u})
       CREATE (c)-[:CHANGED {at: datetime($now)}]->(t)`,
      { n: ctx.n, uids, now: ctx.now },
    );
  }
  if (out.moves && out.moves.length > 0) {
    await tx.exec(
      `UNWIND $moves AS m
       MATCH (:Change {n: toInteger($n)})-[r:CHANGED]->(:Record {uid: m.uid})
       SET r.fromRelease = m.fromRelease, r.toRelease = m.toRelease, r.fromPosition = m.fromPosition, r.toPosition = m.toPosition,
           r.fromInitiative = m.fromInitiative, r.toInitiative = m.toInitiative`,
      { n: ctx.n, moves: out.moves.map((m) => ({ uid: m.uid, fromRelease: m.fromRelease ?? null, toRelease: m.toRelease ?? null, fromPosition: m.fromPosition ?? null, toPosition: m.toPosition ?? null, fromInitiative: m.fromInitiative ?? null, toInitiative: m.toInitiative ?? null })) },
    );
  }
  if (out.undoes) {
    await tx.exec(`MATCH (c:Change {n: toInteger($n)}), (o:Change {id: $oid}) CREATE (c)-[:UNDOES]->(o)`, { n: ctx.n, oid: out.undoes });
  }
  if (out.queue) {
    await tx.exec(`MATCH (c:Change {n: toInteger($n)}), (q:Queue {id: 'queue'}) CREATE (c)-[:CHANGED {at: datetime($now)}]->(q)`, { n: ctx.n, now: ctx.now });
  }
  if (ctx.isOwner) {
    await tx.exec(`MATCH (c:Change {n: toInteger($n)}), (o:Owner {id: 'owner'}) CREATE (c)-[:MADE_BY {at: datetime($now)}]->(o)`, { n: ctx.n, now: ctx.now });
  } else {
    await tx.exec(`MATCH (c:Change {n: toInteger($n)}) MERGE (a:Agent {id: $by}) CREATE (c)-[:MADE_BY {at: datetime($now)}]->(a)`, { n: ctx.n, by: ctx.by, now: ctx.now });
  }
  if (ctx.session) await touchSession(tx, ctx);
  await tx.exec(`MATCH (c:Counter {id: 'change'}) SET c.value = toInteger($n)`, { n: ctx.n });
  if (ctx.ownerN !== null) await tx.exec(`MATCH (c:Counter {id: 'ownerChange'}) SET c.value = CASE WHEN c.value < toInteger($o) THEN toInteger($o) ELSE c.value END`, { o: ctx.ownerN });
}

// ---- small validators shared by the modules ----

export function reqText(v: unknown, what: string, max = 20000): string {
  if (typeof v !== 'string') return bad(`"${what}" must be text`);
  const s = v.trim();
  if (!s) return bad(`"${what}" must not be empty`);
  if (s.length > max) return bad(`"${what}" is longer than ${max} characters`);
  return s;
}

const CONTROL_ANY = /[\u0000-\u001f\u007f\u2028\u2029]/;
const CONTROL_NOT_LAYOUT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029]/;

/** A one-line title: trimmed, not empty, at most `max` characters, no control characters (no newline, no ESC). */
export function lineText(v: unknown, what: string, max: number): string {
  const s = reqText(v, what, max);
  if (CONTROL_ANY.test(s)) return bad(`"${what}" must be one line of plain text (no new line or control characters)`);
  return s;
}

/** Longer text (a goal, a note): may run over several lines and hold tabs, but no other control characters. */
export function noteText(v: unknown, what: string, max: number): string | undefined {
  const s = optText(v, what, max);
  if (s !== undefined && CONTROL_NOT_LAYOUT.test(s)) return bad(`"${what}" must be plain text (no control characters)`);
  return s;
}

export function optText(v: unknown, what: string, max = 20000): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') return bad(`"${what}" must be text`);
  if (v.length > max) return bad(`"${what}" is longer than ${max} characters`);
  return v;
}

export function oneOf<T extends string>(v: unknown, allowed: readonly T[], what: string): T {
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) return bad(`${what} "${String(v).slice(0, 40)}" is not one of: ${allowed.join(', ')}`);
  return v as T;
}

/** A log line for the work's own history: `2026-12-25 10:12 who: text` is not needed; Note nodes carry time and author. */
export const oneLine = (s: string): string => s.replace(/\s*\n\s*/g, ' ').trim();

/** Run a read-only function in one read transaction. */
export function read<T>(app: App, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withRead(app.driver, fn);
}
