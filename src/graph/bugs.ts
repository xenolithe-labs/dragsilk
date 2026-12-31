// Bugs: the owner's severity, and the derived things that must stay true: Bug.effectiveSeverity, Bug.severityPending
// and the HOLDS edges (bug to release). The bug FILES are synced by sync.ts; both call recomputeBugs().
import { mutate, oneOf, optText, ownerOnly, type App, type Caller, type Ctx, type Done } from './core.ts';
import { notFound, refuse } from './errors.ts';
import { resolveAs } from './ids.ts';
import type { Row, Tx } from './tx.ts';

export const SEVERITIES = ['blocker', 'major', 'minor', 'unknown'] as const;
const SEV_RANK: Record<string, number> = { blocker: 3, major: 2, minor: 1 };

/** The bug log asks for a reason only when a known severity is lowered (or set back to unknown). */
export function isLowering(from: string | null, to: string): boolean {
  if (!from || !(from in SEV_RANK)) return false;
  return to === 'unknown' || (SEV_RANK[to] ?? 0) < (SEV_RANK[from] ?? 0);
}

/**
 * Make the derived fields true again for these bugs (all bugs when `ids` is null):
 * - effectiveSeverity = the owner's severity if set, else the repository's;
 * - severityPending = the owner's severity differs from the repository's;
 * - HOLDS: the bug is open in a checkout that CARRIES a release, and (the owner's severity, else that checkout's own
 *   severity) is blocker or unknown. A release that is marked released is never held (round 3: closing a release).
 */
export async function recomputeBugs(tx: Tx, ids: string[] | null): Promise<void> {
  const scope = ids === null ? 'MATCH (b:Bug)' : 'UNWIND $ids AS bid MATCH (b:Bug {id: bid})';
  await tx.exec(
    `${scope}
     SET b.effectiveSeverity = coalesce(b.ownerSeverity, b.severity),
         b.severityPending = (b.ownerSeverity IS NOT NULL AND b.ownerSeverity <> b.severity)
     WITH b OPTIONAL MATCH (b)-[h:HOLDS]->(:Release) DELETE h`,
    { ids },
  );
  await tx.exec(
    `${scope}
     WHERE coalesce(b.gone, false) = false
     MATCH (b)-[s:SEEN_IN]->(:Worktree)-[:CARRIES]->(r:Release)
     WHERE r.status <> 'released' AND s.status = 'open' AND coalesce(b.ownerSeverity, s.severity) IN ['blocker', 'unknown']
     MERGE (b)-[:HOLDS]->(r)`,
    { ids },
  );
}

/**
 * A bug the sync has not read yet (an agent logs it right after writing its file in its own worktree, or the import
 * brings the owner's judgement first) gets a placeholder that the next sync completes: it carries `stub: true`.
 * Returns true when the placeholder was just made.
 */
export async function ensureBug(tx: Tx, id: string): Promise<boolean> {
  const r = await tx.one(
    `OPTIONAL MATCH (e:Bug {id: $id}) WITH e IS NULL AS missing
     MERGE (b:Bug:Record {id: $id}) ON CREATE SET b.uid = 'bug:' + $id, b.title = $id, b.severity = 'unknown', b.status = 'open',
       b.effectiveSeverity = 'unknown', b.severityPending = false, b.stub = true, b.gone = false
     RETURN missing`,
    { id },
  );
  return r?.['missing'] === true;
}

export function setBugSeverity(app: App, a: { id: string; severity: string; reason?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    ownerOnly(ctx, "set a bug's severity");
    const severity = oneOf(a.severity, SEVERITIES, 'severity');
    const reason = (optText(a.reason, 'reason', 2000) ?? '').trim();
    const bug = await resolveAs(tx, a.id, ['bug'], 'id');
    const cur = (await tx.one(
      `MATCH (b:Bug {id: $id}) RETURN b.severity AS severity, b.ownerSeverity AS os, b.ownerReason AS reason, b.ownerSeverityAt AS at`,
      { id: bug.id },
    )) as Row;
    const from = (cur['os'] as string | null) ?? (cur['severity'] as string | null) ?? null;
    if (!reason && isLowering(from, severity)) return refuse(`a reason is needed when the severity is lowered (it was ${from}, you chose ${severity})`);
    await tx.exec(`MATCH (b:Bug {id: $id}) SET b.ownerSeverity = $s, b.ownerReason = $reason, b.ownerSeverityAt = datetime($now)`, { id: bug.id, s: severity, reason, now: ctx.now });
    await recomputeBugs(tx, [bug.id]);
    return {
      action: 'bug.severity',
      summary: `${ctx.by} set the severity of ${bug.id} to ${severity}${from ? ` (was ${from})` : ''}${reason ? `: ${reason}` : ''}`,
      from,
      to: severity,
      touched: [bug.uid],
      undo: ctx.isOwner ? { t: 'overlay', id: bug.id, prev: cur['os'] ? { severity: cur['os'], reason: cur['reason'] ?? '', at: cur['at'] ?? null } : null } : undefined,
    };
  });
}

export async function undoOverlay(tx: Tx, u: { id: string; prev: { severity: string; reason: string; at: string | null } | null }): Promise<string[]> {
  const hit = await tx.one(`MATCH (b:Bug {id: $id}) RETURN b.id AS id`, { id: u.id });
  if (!hit) return notFound(`unknown bug ${u.id}`);
  await tx.exec(
    `MATCH (b:Bug {id: $id}) SET b.ownerSeverity = $s, b.ownerReason = $reason, b.ownerSeverityAt = CASE WHEN $at IS NULL THEN null ELSE datetime($at) END`,
    { id: u.id, s: u.prev?.severity ?? null, reason: u.prev?.reason ?? null, at: u.prev?.at ?? null },
  );
  await recomputeBugs(tx, [u.id]);
  return [`bug:${u.id}`];
}
export type { Ctx };
