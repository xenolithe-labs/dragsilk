// Whose turn it is (item "comment-turns"), derived from facts, never typed: the same pattern as work-facts.ts (one batched read of the graph,
// the typed fields stay untouched). The page, `dragsilk list decisions|queue`, `dragsilk show`, the health check and the GraphQL fields
// Decision.turn / Work.turn / Work.effectiveWaitingOn all read this one function, so they cannot disagree.
//
// THE RULE (one place; docs: README "Whose turn it is", PROTOCOL.md, API.md):
//   Decision, open:  no comment since it was asked (or reopened) -> owner. The LATEST comment decides: by the owner -> agent, by an agent -> owner.
//                    An answered decision has no turn: an owner comment that comes with his answer hands nothing over, and a comment older than a
//                    reopen does not count (a reopen clears the answer, so the old comment belonged to the old answer).
//   Open bug with comments: the same, on the bug's own comments. A bug with no comment has no turn.
//   Work waiting on the owner (typed `state waiting`, `waitingOn owner`): PRECEDENCE: the typed `waitingOn` is the BASE and is never overwritten.
//                    The effective value is the base, unless a comment written AFTER the work was set to waiting says otherwise. The latest such
//                    comment, on the work or on an OPEN decision that is ABOUT it, decides: owner -> effective `agent`, agent -> effective `owner`.
//                    Remove the comments (or answer the decision) and the effective value is the typed one again. A work item typed
//                    waiting on an agent or a machine is not moved by comments.
//   Who is "the owner": `isOwnerBy(comment.by)` (core.ts), the same function that makes an owner Change, i.e. the feed entry. Only COMMENT_ON counts,
//   not ALSO_ABOUT (a text mention).
import { DEFAULT_OWNER_COMMENT_REPLY_HOURS } from '../config.ts';
import type { TurnCause, TurnRowOut, TurnsOut, TurnWho } from '../lib/turns.ts';
import { isOwnerBy, read, type App } from './core.ts';
import type { Row, Tx } from './tx.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const ms = (v: unknown): number | null => {
  if (typeof v !== 'string' || v === '') return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
};

/** A point in the one sequence of changes: the time and (when known) the change number, to order two events of the same millisecond. */
export interface Mark {
  at: number | null;
  n: number | null;
}

export interface CommentIn {
  id: string;
  by: string;
  mark: Mark;
}

export interface DecisionIn {
  id: string;
  status: string;
  archived: boolean;
  created: string | null;
  /** When it was answered (null while open or when no date is known). */
  answeredAt?: string | null;
  /** The latest change that reopened it: comments before it belonged to the answer that was cleared. */
  reopened: (Mark & { atIso: string }) | null;
  comments: CommentIn[];
}

export interface WorkIn {
  id: string;
  state: string;
  waitingOn: string;
  archived: boolean;
  /** The latest stage or handback change: the one that set the work to waiting (a stage call without `--state` leaves waiting). */
  waitSet: (Mark & { atIso: string }) | null;
  comments: CommentIn[];
  /** Open decisions that are ABOUT the work, ids. */
  aboutDecisions: string[];
  /** The waiting note: the W-numbers it names are decisions the work waits on. */
  waitingNote?: string;
  /** Every decision that is ABOUT the work, whatever its status, ids. */
  aboutAll?: string[];
}

export interface BugIn {
  id: string;
  status: string;
  gone: boolean;
  comments: CommentIn[];
}

const ownerN = (id: string): number | null => {
  const m = /^CM-(\d+)$/.exec(id);
  return m ? Number(m[1]) : null;
};

/** Order of two comments: by time, then by change number. */
const compare = (a: CommentIn, b: CommentIn): number => {
  const ta = a.mark.at ?? 0;
  const tb = b.mark.at ?? 0;
  if (ta !== tb) return ta - tb;
  return (a.mark.n ?? 0) - (b.mark.n ?? 0);
};

/** Is the comment after the event (strictly)? */
const after = (c: CommentIn, e: Mark | null): boolean => {
  if (e === null || e.at === null || c.mark.at === null) return true;
  if (c.mark.at !== e.at) return c.mark.at > e.at;
  return c.mark.n !== null && e.n !== null ? c.mark.n > e.n : true;
};

const iso = (t: number | null): string | null => (t === null ? null : new Date(t).toISOString());

function latest(cs: CommentIn[]): CommentIn | null {
  let best: CommentIn | null = null;
  for (const c of cs) if (best === null || compare(c, best) > 0) best = c;
  return best;
}

/**
 * The decisions a work item waits on: the W-numbers its waiting note names and the decisions ABOUT it. One that was answered BEFORE the work was set
 * to waiting is history, not something it waits for: it is left out. Returns the answered ones (after the wait began) and the ones still open.
 */
function decisionsWaitedOn(w: WorkIn, byId: Map<string, DecisionIn>): { answered: DecisionIn[]; open: DecisionIn[] } {
  // a W-number inside a link (`https://x/W12`, `?id=W12`) or written `#W12` is a reference, not a decision it waits for
  const prose = (w.waitingNote ?? '').replace(/\S*:\/\/\S*/g, ' ').replace(/#W\d+/g, ' ');
  const named = new Set<string>([...(prose.match(/\bW\d+\b/g) ?? []), ...(w.aboutAll ?? [])]);
  const answered: DecisionIn[] = [];
  const open: DecisionIn[] = [];
  for (const id of named) {
    const d = byId.get(id);
    if (!d || d.archived) continue;
    if (d.status === 'open') open.push(d);
    else if (d.status === 'answered') {
      const at = ms(d.answeredAt);
      if (w.waitSet === null || w.waitSet.at === null || at === null || at >= w.waitSet.at) answered.push(d);
    }
  }
  const num = (d: DecisionIn): number => Number(d.id.slice(1));
  return { answered: answered.sort((a, b) => num(a) - num(b)), open };
}

const fromComment = (id: string, kind: TurnRowOut['kind'], c: CommentIn, typed: string | null): TurnRowOut => {
  const owner = isOwnerBy(c.by);
  const who: TurnWho = owner ? 'agent' : 'owner';
  const cause: TurnCause = owner ? 'owner-comment' : 'agent-reply';
  return { id, kind, who, cause, since: iso(c.mark.at), commentId: c.id, by: c.by, typedWaitingOn: typed, answeredIds: [] };
};

/** The pure rule. `decisions` carries each decision's comments; a work item's turn also reads the comments of its open ABOUT decisions. */
export function computeTurns(input: { decisions: DecisionIn[]; work: WorkIn[]; bugs: BugIn[] }): TurnRowOut[] {
  const out: TurnRowOut[] = [];
  const byId = new Map(input.decisions.map((d) => [d.id, d]));
  const counted = (d: DecisionIn): CommentIn[] => d.comments.filter((c) => after(c, d.reopened));
  for (const d of input.decisions) {
    if (d.status !== 'open' || d.archived) continue;
    const last = latest(counted(d));
    if (last === null) out.push({ id: d.id, kind: 'decision', who: 'owner', cause: 'no-comment', since: d.reopened?.atIso ?? d.created, commentId: null, by: null, typedWaitingOn: null, answeredIds: [] });
    else out.push(fromComment(d.id, 'decision', last, null));
  }
  for (const w of input.work) {
    if (w.archived || w.state !== 'waiting' || w.waitingOn !== 'owner') continue;
    const mine = w.comments.filter((c) => after(c, w.waitSet));
    for (const id of w.aboutDecisions) {
      const d = byId.get(id);
      if (d && d.status === 'open') mine.push(...counted(d).filter((c) => after(c, w.waitSet)));
    }
    const last = latest(mine);
    // every decision it waits on is answered (none still open): the next step is the agent's, unless a later comment says otherwise
    const waited = decisionsWaitedOn(w, byId);
    if (waited.answered.length > 0 && waited.open.length === 0) {
      const answeredAt = Math.max(...waited.answered.map((d) => ms(d.answeredAt) ?? 0));
      if (last === null || (last.mark.at ?? 0) <= answeredAt) {
        out.push({ id: w.id, kind: 'work', who: 'agent', cause: 'decision-answered', since: answeredAt > 0 ? iso(answeredAt) : w.waitSet?.atIso ?? null, commentId: null, by: null, typedWaitingOn: 'owner', answeredIds: waited.answered.map((d) => d.id) });
        continue;
      }
    }
    if (last === null) out.push({ id: w.id, kind: 'work', who: 'owner', cause: 'typed', since: w.waitSet?.atIso ?? null, commentId: null, by: null, typedWaitingOn: 'owner', answeredIds: [] });
    else out.push(fromComment(w.id, 'work', last, 'owner'));
  }
  for (const b of input.bugs) {
    if (b.status !== 'open' || b.gone) continue;
    const last = latest(b.comments);
    if (last !== null) out.push(fromComment(b.id, 'bug', last, null));
  }
  return out;
}

const mark = (r: Row): Mark => ({ at: ms(r['at']), n: r['n'] == null ? null : Number(r['n']) });

async function load(tx: Tx): Promise<{ decisions: DecisionIn[]; work: WorkIn[]; bugs: BugIn[] }> {
  const decisions = new Map<string, DecisionIn>();
  for (const r of await tx.all(`MATCH (d:Decision) RETURN d.id AS id, d.status AS status, coalesce(d.archived, false) AS archived, d.created AS created, d.answeredAt AS answeredAt`)) {
    decisions.set(str(r['id']), { id: str(r['id']), status: str(r['status']), archived: r['archived'] === true, created: r['created'] == null ? null : str(r['created']), answeredAt: r['answeredAt'] == null ? null : str(r['answeredAt']), reopened: null, comments: [] });
  }
  for (const r of await tx.all(`MATCH (c:Change {action: 'decision.edit'})-[:CHANGED]->(d:Decision) WHERE c.summary CONTAINS 'and reopened it' RETURN d.id AS id, c.at AS at, c.n AS n ORDER BY c.n`)) {
    const d = decisions.get(str(r['id']));
    if (d) d.reopened = { ...mark(r), atIso: str(r['at']) };
  }
  const work = new Map<string, WorkIn>();
  for (const r of await tx.all(`MATCH (w:Work) WHERE w.state = 'waiting' AND w.waitingOn = 'owner' RETURN w.id AS id, w.state AS state, w.waitingOn AS waitingOn, coalesce(w.archived, false) AS archived, coalesce(w.waitingNote, '') AS waitingNote`)) {
    work.set(str(r['id']), { id: str(r['id']), state: str(r['state']), waitingOn: str(r['waitingOn']), archived: r['archived'] === true, waitSet: null, comments: [], aboutDecisions: [], waitingNote: str(r['waitingNote']), aboutAll: [] });
  }
  for (const r of await tx.all(`MATCH (c:Change)-[:CHANGED]->(w:Work) WHERE c.action IN ['work.stage', 'work.handback'] AND w.state = 'waiting' AND w.waitingOn = 'owner' RETURN w.id AS id, c.at AS at, c.n AS n ORDER BY c.n`)) {
    const w = work.get(str(r['id']));
    if (w) w.waitSet = { ...mark(r), atIso: str(r['at']) };
  }
  for (const r of await tx.all(`MATCH (d:Decision)-[:ABOUT]->(w:Work) RETURN d.id AS d, d.status AS status, w.id AS w`)) {
    const w = work.get(str(r['w']));
    w?.aboutAll?.push(str(r['d']));
    if (str(r['status']) === 'open') w?.aboutDecisions.push(str(r['d']));
  }
  const bugs = new Map<string, BugIn>();
  for (const r of await tx.all(`MATCH (b:Bug) WHERE b.status = 'open' RETURN b.id AS id, b.status AS status, coalesce(b.gone, false) AS gone`)) {
    bugs.set(str(r['id']), { id: str(r['id']), status: str(r['status']), gone: r['gone'] === true, comments: [] });
  }
  for (const r of await tx.all(`MATCH (c:Comment)-[:COMMENT_ON]->(t) WHERE (t:Decision OR t:Work OR t:Bug) AND coalesce(c.system, false) = false RETURN t.id AS target, labels(t) AS labels, c.id AS id, c.by AS by, c.at AS at`)) {
    const labels = (r['labels'] as unknown[]).map(str);
    const comment: CommentIn = { id: str(r['id']), by: str(r['by']), mark: { at: ms(r['at']), n: ownerN(str(r['id'])) } };
    const target = str(r['target']);
    if (labels.includes('Decision')) decisions.get(target)?.comments.push(comment);
    else if (labels.includes('Work')) work.get(target)?.comments.push(comment);
    else if (labels.includes('Bug')) bugs.get(target)?.comments.push(comment);
  }
  return { decisions: [...decisions.values()], work: [...work.values()], bugs: [...bugs.values()] };
}

const memo = new WeakMap<Tx, Promise<TurnRowOut[]>>();

/** The turn of every open decision, every work item waiting on the owner and every open bug with comments, in one read. Memoized for the transaction. */
export function loadTurns(tx: Tx): Promise<TurnRowOut[]> {
  const hit = memo.get(tx);
  if (hit) return hit;
  const p = load(tx).then(computeTurns);
  memo.set(tx, p);
  return p;
}

export const replyHours = (app: App): number => app.config.owner_comment_reply_hours ?? DEFAULT_OWNER_COMMENT_REPLY_HOURS;

/** `Query.turns`. */
export function turnsOut(app: App): Promise<TurnsOut> {
  return read(app, async (tx) => ({ asOf: new Date().toISOString(), replyHours: replyHours(app), rows: (await loadTurns(tx)).sort((a, b) => a.id.localeCompare(b.id)) }));
}

/** The effective `waitingOn` of a work item: the typed one, moved by the turn when the work waits on the owner. */
export const effectiveWaitingOn = (typed: string | null, turn: TurnRowOut | undefined): string | null => (turn && turn.kind === 'work' ? turn.who : typed);

// One read per GraphQL request for all the Decision.turn / Work.turn fields of a list (never one query per row).
const perRequest = new WeakMap<object, Promise<Map<string, TurnRowOut>>>();

export function turnOf(app: App, ctx: unknown, id: string): Promise<TurnRowOut | null> {
  const load1 = (): Promise<Map<string, TurnRowOut>> => read(app, async (tx) => new Map((await loadTurns(tx)).map((t) => [t.id, t])));
  const key = ctx !== null && typeof ctx === 'object' ? ctx : null;
  let p = key ? perRequest.get(key) : undefined;
  if (!p) {
    p = load1();
    if (key) perRequest.set(key, p);
  }
  return p.then((m) => m.get(id) ?? null);
}
