// The ONE rule for "somebody holds this work item" (I-117). The ready read (src/graph/work-deps.ts) asks only this
// function, with every stored property of the work item. The answer is the lease rule's (src/graph/claims.ts, I-121):
// a live lease holds it, a lapsed lease does not, a claim without a lease holds it while the work is running.
import { claimOf } from './claims.ts';

/** The stored properties of a Work node, as the database gives them (dates as ISO text). */
export type WorkProps = Readonly<Record<string, unknown>>;

const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : v != null && typeof v === 'object' ? String(v) : null);

/** Claimed at `now`: `claimOf` of the same facts claimNow reads, taken from the stored properties. */
export function isClaimed(w: WorkProps, now: Date = new Date()): boolean {
  const leaseUntil = text(w['leaseUntil']);
  const untilMs = leaseUntil === null ? null : Date.parse(leaseUntil);
  return claimOf(
    {
      work: String(w['id'] ?? ''),
      state: typeof w['state'] === 'string' ? w['state'] : null,
      claimed: w['claimedAt'] != null,
      leaseAgent: text(w['leaseAgent']),
      leaseSession: text(w['leaseSession']),
      leaseUntil,
      untilMs: untilMs === null || Number.isNaN(untilMs) ? null : untilMs,
      ended: w['leaseEnded'] != null,
      openAgent: null,
    },
    now.getTime(),
  ).claimed;
}
