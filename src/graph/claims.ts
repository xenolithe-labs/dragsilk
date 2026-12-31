// Exclusive claims with a lease (I-121; docs/protocol.md).
//
// `claimNow` / `claimsNow` are THE answer to "is this work claimed now": the claim refusal below uses them, and so may any
// other read (the `ready` read of work dependencies). The time is a parameter, so a caller (or a test) gives its own clock.
import { mutate, optText, read, type App, type Caller, type Done } from './core.ts';
import { bad, notFound, refuse } from './errors.ts';
import { ensureSession } from './sessions.ts';
import type { Row, Tx } from './tx.ts';

/** The lease length when neither `--lease` nor the setting `lease_minutes` says one. Shorter than work_idle_hours (3 h). */
export const DEFAULT_LEASE_MINUTES = 60;
export const MAX_LEASE_MINUTES = 7 * 24 * 60;

/**
 * - `lease`:  a live lease; exclusive: any other claimant is refused.
 * - `lapsed`: a lease past its time and not ended; anyone may claim. Nothing was deleted.
 * - `open`:   claimed the way claims were made before leases (no lease), state running; not exclusive.
 * - `none`:   not claimed (never, handed back, or not running).
 */
export type ClaimKind = 'lease' | 'lapsed' | 'open' | 'none';

export interface ClaimNow {
  work: string;
  kind: ClaimKind;
  /** `lease` or `open`: somebody is on it now. */
  claimed: boolean;
  /** The lease holder (`lease`, `lapsed`), or the agent of the open claim (`open`). */
  agent: string | null;
  session: string | null;
  /** ISO time the lease ends or ended. */
  until: string | null;
  /** Whole minutes left of a live lease (0 otherwise). */
  minutesLeft: number;
}

/** The facts claimNow reads, as one row. Exported for a caller that reads them itself in a larger query. */
export interface ClaimFacts {
  work: string;
  state: string | null;
  claimed: boolean;
  leaseAgent: string | null;
  leaseSession: string | null;
  leaseUntil: string | null;
  untilMs: number | null;
  ended: boolean;
  openAgent: string | null;
}

/** Pure: the claim of one work item at `now` (ISO text or epoch milliseconds). */
export function claimOf(f: ClaimFacts, now: string | number): ClaimNow {
  const nowMs = typeof now === 'number' ? now : Date.parse(now);
  const base = { work: f.work, agent: null, session: null, until: null, minutesLeft: 0 };
  if (f.untilMs !== null && !f.ended) {
    const live = f.untilMs > nowMs;
    return {
      ...base,
      kind: live ? 'lease' : 'lapsed',
      claimed: live,
      agent: f.leaseAgent,
      session: f.leaseSession,
      until: f.leaseUntil,
      minutesLeft: live ? Math.ceil((f.untilMs - nowMs) / 60000) : 0,
    };
  }
  if (f.claimed && f.state === 'running') return { ...base, kind: 'open', claimed: true, agent: f.openAgent };
  return { ...base, kind: 'none', claimed: false };
}

const FACTS = `
  OPTIONAL MATCH (w)-[wb:WORKED_BY]->(a:Agent)
  WITH w, a ORDER BY wb.since DESC
  WITH w, collect(a.id)[0] AS openAgent
  RETURN w.id AS work, w.state AS state, w.claimedAt IS NOT NULL AS claimed, w.leaseAgent AS leaseAgent, w.leaseSession AS leaseSession,
         w.leaseUntil AS leaseUntil, w.leaseUntil.epochMillis AS untilMs, w.leaseEnded IS NOT NULL AS ended, openAgent`;

const facts = (r: Row): ClaimFacts => ({
  work: String(r['work']),
  state: (r['state'] as string | null) ?? null,
  claimed: r['claimed'] === true,
  leaseAgent: (r['leaseAgent'] as string | null) ?? null,
  leaseSession: (r['leaseSession'] as string | null) ?? null,
  leaseUntil: (r['leaseUntil'] as string | null) ?? null,
  untilMs: typeof r['untilMs'] === 'number' ? r['untilMs'] : null,
  ended: r['ended'] === true,
  openAgent: (r['openAgent'] as string | null) ?? null,
});

/** Is this work item claimed at `now`? Null when there is no such work item. */
export async function claimNow(tx: Tx, workId: string, now: string | number): Promise<ClaimNow | null> {
  const r = await tx.one(`MATCH (w:Work {id: $id}) ${FACTS}`, { id: workId });
  return r ? claimOf(facts(r), now) : null;
}

/** The same for many work items at once (one query). Unknown ids are left out of the map. */
export async function claimsNow(tx: Tx, workIds: readonly string[], now: string | number): Promise<Map<string, ClaimNow>> {
  const rows = await tx.all(`UNWIND $ids AS id MATCH (w:Work {id: id}) ${FACTS}`, { ids: [...workIds] });
  return new Map(rows.map((r) => { const c = claimOf(facts(r), now); return [c.work, c]; }));
}

/** The same claimant as the lease holder: the same session when the lease has one, else the same agent name. */
const isHolder = (c: ClaimNow, agent: string, session: string | null): boolean => (c.session ? c.session === session : c.agent === agent);

/** The words a second claimant is told (design note: "What a second claimant is told"). */
export function heldText(c: ClaimNow): string {
  return `${c.work} is claimed by ${c.agent ?? 'another agent'}${c.session ? ` (session ${c.session})` : ''} until ${c.until} (lease; ${c.minutesLeft} minute${c.minutesLeft === 1 ? '' : 's'} left). Nothing was changed. Wait for the lease to lapse, or ask the holder to hand back (dragsilk handback ${c.work}).`;
}

function leaseMinutes(app: App, asked: unknown): number {
  if (asked === undefined || asked === null) return app.config.lease_minutes ?? DEFAULT_LEASE_MINUTES;
  if (typeof asked !== 'number' || !Number.isInteger(asked) || asked < 0 || asked > MAX_LEASE_MINUTES) return bad(`--lease must be a whole number of minutes from 0 to ${MAX_LEASE_MINUTES}`);
  return asked;
}

/**
 * Inside claimWork, before it writes: refuse when another holds a live lease; otherwise set (or end) the lease.
 * `lease` = the minutes asked (`--lease`), null = not asked. A lease is taken when asked (> 0) or when the caller has a
 * session and did not ask for 0. Returns the text for the claim's message, or null.
 */
export async function leaseOnClaim(tx: Tx, app: App, a: { work: string; agent: string; session: string | null; model?: string | null; lease?: number | null; now: string }): Promise<{ message: string | null; note: string | null }> {
  const cur = await claimNow(tx, a.work, a.now);
  if (!cur) return notFound(`unknown work item "${a.work}"`);
  if (cur.kind === 'lease' && !isHolder(cur, a.agent, a.session)) return refuse(heldText(cur));
  const note = cur.kind === 'lapsed' && !isHolder(cur, a.agent, a.session) ? `took over from ${cur.agent ?? 'another agent'} (lease lapsed at ${cur.until})` : null;
  if (a.session) await ensureSession(tx, a.session, a.agent, a.now, a.model);
  const minutes = leaseMinutes(app, a.lease);
  const asked = a.lease !== undefined && a.lease !== null;
  // a lease is taken when asked, when the caller has a session, or kept when its holder claims again without asking
  const take = minutes > 0 && (asked || a.session !== null || cur.kind === 'lease');
  if (!take) {
    // a claim without a lease ends any lease left on the work (lapsed, or the holder's own): nothing is removed but the time
    if (cur.kind === 'lease' || cur.kind === 'lapsed') await tx.exec(`MATCH (w:Work {id: $id}) SET w.leaseEnded = datetime($now)`, { id: a.work, now: a.now });
    return { message: null, note };
  }
  const r = await tx.one(
    `MATCH (w:Work {id: $id})
     SET w.leaseAgent = $agent, w.leaseSession = $session, w.leaseMinutes = CASE WHEN $keep THEN coalesce(w.leaseMinutes, toInteger($minutes)) ELSE toInteger($minutes) END,
         w.leaseSince = CASE WHEN $renew THEN coalesce(w.leaseSince, datetime($now)) ELSE datetime($now) END
     WITH w SET w.leaseUntil = datetime($now) + duration('PT' + toString(w.leaseMinutes) + 'M')
     REMOVE w.leaseEnded
     RETURN w.leaseUntil AS until, w.leaseMinutes AS minutes`,
    { id: a.work, agent: a.agent, session: a.session, minutes, now: a.now, renew: cur.kind === 'lease', keep: cur.kind === 'lease' && !asked },
  );
  return { message: `lease until ${String(r?.['until'])} (${String(r?.['minutes'])} minutes; renewed by every write${a.session ? ` of session ${a.session}` : ''} or dragsilk renew ${a.work})`, note };
}

/** Inside handBack: the lease ends (kept, with the time it ended). */
export async function endLease(tx: Tx, workId: string, now: string): Promise<void> {
  await tx.exec(`MATCH (w:Work {id: $id}) WHERE w.leaseUntil IS NOT NULL AND w.leaseEnded IS NULL SET w.leaseEnded = datetime($now)`, { id: workId, now });
}

/** `dragsilk renew <slug> [--minutes N]`: the holder extends its lease from now. */
export function renewLease(app: App, a: { id: string; minutes?: number | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    const id = optText(a.id, 'id', 200) ?? '';
    const cur = await claimNow(tx, id, ctx.now);
    if (!cur) return notFound(`unknown work item "${id.slice(0, 80)}"`);
    if (cur.kind !== 'lease' && cur.kind !== 'lapsed') return refuse(`${id} has no lease to renew. Claim it with a lease: dragsilk claim ${id} --agent … --lease <minutes>`);
    const session = ctx.session ?? null;
    if (!isHolder(cur, ctx.by, session)) {
      if (cur.kind === 'lease') return refuse(heldText(cur));
      return refuse(`the lapsed lease on ${id} is ${cur.agent ?? 'another agent'}'s${cur.session ? ` (session ${cur.session})` : ''}, not yours. Claim it instead: dragsilk claim ${id}`);
    }
    const asked = a.minutes ?? null;
    if (asked !== null && (!Number.isInteger(asked) || asked < 1 || asked > MAX_LEASE_MINUTES)) return bad(`--minutes must be a whole number from 1 to ${MAX_LEASE_MINUTES}`);
    const r = await tx.one(
      `MATCH (w:Work {id: $id}) SET w.leaseMinutes = coalesce(toInteger($m), w.leaseMinutes), w.leaseUntil = datetime($now) + duration('PT' + toString(coalesce(toInteger($m), w.leaseMinutes)) + 'M'), w.updated = datetime($now)
       RETURN w.leaseUntil AS until, w.uid AS uid`,
      { id, m: asked, now: ctx.now },
    );
    const until = String(r?.['until']);
    return { action: 'work.renew', summary: `${ctx.by} renewed the lease on ${id} until ${until}`, from: cur.until, to: until, touched: [String(r?.['uid'])] };
  });
}

/** The GraphQL read `workClaim(id)`. */
export async function workClaim(app: App, id: string): Promise<ClaimNow | null> {
  return read(app, (tx) => claimNow(tx, id, (app.clock?.() ?? new Date()).toISOString()));
}

/** The GraphQL read `agentSession(id)`: the record and the work its changes touched (derived, never copied). */
export async function agentSession(app: App, id: string): Promise<Row | null> {
  return read(app, async (tx) => {
    const s = await tx.one(
      `MATCH (s:Session {id: $id})
       OPTIONAL MATCH (c:Change)-[:IN_SESSION]->(s)
       OPTIONAL MATCH (c)-[:CHANGED]->(w:Work)
       RETURN s.id AS id, s.agent AS agent, s.model AS model, s.startedAt AS startedAt, s.lastSeen AS lastSeen, count(DISTINCT c) AS changes, collect(DISTINCT w.id) AS work`,
      { id },
    );
    return s ? { ...s, work: ((s['work'] as string[]) ?? []).sort() } : null;
  });
}
