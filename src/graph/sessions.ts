// Agent sessions as records (I-120; docs/protocol.md). A session is one run of one agent:
// an id its harness gives, the agent name, the model, when it started and when it last wrote. Every change it made hangs
// on it (Change -IN_SESSION-> Session), and any write of it renews the leases it holds. No transcript, no secret, no path.
import { bad, refuse } from './errors.ts';
import type { Ctx } from './core.ts';
import type { Tx } from './tx.ts';

/** Letters, digits and `. _ : -`; no `/` or space, so no machine path can become a session id. */
export const SESSION_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** The session id of a caller, checked: null when there is none. */
export function checkSessionId(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !SESSION_RE.test(v)) return bad('"caller.session" must be 1 to 128 letters, digits and . _ : - (a session id, never a path)');
  return v;
}

/**
 * Make sure the session exists and belongs to `agent`; set its model when one is given. Refuses a session id that an
 * other agent already used: a session is one run of ONE agent, and a write that quietly went to nobody's session
 * would be worse than an error.
 */
export async function ensureSession(tx: Tx, id: string, agent: string, now: string, model?: string | null): Promise<void> {
  const had = await tx.one(`MATCH (s:Session {id: $id}) RETURN s.agent AS agent`, { id });
  if (had && had['agent'] !== agent) refuse(`session "${id}" belongs to agent ${String(had['agent'])}, not ${agent}. Nothing was changed. Give each agent its own DRAGSILK_SESSION.`);
  await tx.exec(
    `MERGE (s:Session {id: $id}) ON CREATE SET s.agent = $agent, s.startedAt = datetime($now)
     SET s.lastSeen = datetime($now), s.model = coalesce($model, s.model)
     MERGE (a:Agent {id: $agent}) MERGE (s)-[:SESSION_OF]->(a)`,
    { id, agent, now, model: model ?? null },
  );
}

/**
 * Called by recordChange for every write that carries a session (not the owner's: the owner has no session): the
 * session's last-seen time, the change's IN_SESSION edge, and every lease this session holds renewed from now.
 */
export async function touchSession(tx: Tx, ctx: Ctx): Promise<void> {
  if (!ctx.session || ctx.isOwner) return;
  await ensureSession(tx, ctx.session, ctx.by, ctx.now);
  await tx.exec(`MATCH (c:Change {n: toInteger($n)}), (s:Session {id: $s}) CREATE (c)-[:IN_SESSION]->(s)`, { n: ctx.n, s: ctx.session });
  await tx.exec(
    `MATCH (w:Work) WHERE w.leaseSession = $s AND w.leaseEnded IS NULL AND w.leaseUntil IS NOT NULL
     SET w.leaseUntil = datetime($now) + duration('PT' + toString(w.leaseMinutes) + 'M')`,
    { s: ctx.session, now: ctx.now },
  );
}
