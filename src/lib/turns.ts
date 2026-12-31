// Whose turn it is (item "comment-turns"): the shapes the server sends (`turns` in the GraphQL schema) and the words every reader uses
// for them (the page, `dragsilk list decisions`, `dragsilk show`, the health check), so one fact reads the same everywhere. Pure: no database.

/** Who has to act next. */
export type TurnWho = 'owner' | 'agent';

/**
 * Why it is that party's turn.
 *  - `no-comment`: nobody commented since the question was asked (or reopened): a decision waits on the owner.
 *  - `typed`: a work item waits on the owner because an agent typed it; no comment has moved it since.
 *  - `owner-comment`: the latest comment is the owner's: the agent has to reply.
 *  - `agent-reply`: the latest comment is an agent's: the turn is back with the owner.
 *  - `decision-answered`: a work item typed waiting on the owner whose waiting note or ABOUT link names only decisions that are now answered: the next step is the agent's.
 */
export type TurnCause = 'no-comment' | 'typed' | 'owner-comment' | 'agent-reply' | 'decision-answered';

export interface TurnRowOut {
  id: string;
  /** decision | work | bug */
  kind: 'decision' | 'work' | 'bug';
  who: TurnWho;
  cause: TurnCause;
  /** When the turn passed to `who`: the latest comment, or (no comment) when the question was asked, reopened or the work was set to waiting. null when the record has no such date. */
  since: string | null;
  /** The comment that caused it (`CM-123`), or null. */
  commentId: string | null;
  /** Who wrote that comment. */
  by: string | null;
  /** Work only: the typed `waitingOn` (the base the derived value sits on). */
  typedWaitingOn: string | null;
  /** Cause `decision-answered` only: the W-numbers whose answer moved the turn (`since` is the latest of their answers). Empty otherwise. */
  answeredIds: string[];
}

export interface TurnsOut {
  asOf: string;
  /** The setting `owner_comment_reply_hours`. */
  replyHours: number;
  rows: TurnRowOut[];
}

/** "14:06" for a time today, else "24 Dec 14:06" (local time of whoever reads). Empty for no date. */
export function turnTime(iso: string | null, now: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number): string => String(n).padStart(2, '0');
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
  const same = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (same) return hm;
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${hm}`;
}

/**
 * The chip text of a turn on the owner's page, plain words: "Your turn", "Your turn: the agent replied 14:20", "Agent's turn: replying to your comment 14:06".
 * `time` is the formatted `since` (see turnTime). A turn that nobody has moved says only "Your turn".
 */
export function turnChipLabel(t: Pick<TurnRowOut, 'who' | 'cause'>, time: string): string {
  const at = time ? ` ${time}` : '';
  if (t.cause === 'decision-answered') return `Agent's turn: your answer${at}`;
  if (t.who === 'agent') return `Agent's turn: replying to your comment${at}`;
  if (t.cause === 'agent-reply') return `Your turn: the agent replied${at}`;
  return 'Your turn';
}

/** "you commented 14:06" / "the agent replied 14:20": why a work item's effective waiting-on is what it is. null while it is only what was typed. */
export function turnReason(t: Pick<TurnRowOut, 'cause'> & Partial<Pick<TurnRowOut, 'answeredIds' | 'since'>>, time: string): string | null {
  const at = time ? ` ${time}` : '';
  if (t.cause === 'decision-answered') return answeredWords(t);
  if (t.cause === 'owner-comment') return `you commented${at}`;
  if (t.cause === 'agent-reply') return `the agent replied${at}`;
  return null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "W140 was answered on 29 Dec: next step is the agent's" ("W140 and W141 were answered, the last on 29 Dec: ..." for several). The day is the UTC day, as every other date word of work state. */
export function answeredWords(t: Partial<Pick<TurnRowOut, 'answeredIds' | 'since'>>): string {
  const ids = t.answeredIds ?? [];
  const d = t.since ? new Date(t.since) : null;
  const day = d && !Number.isNaN(d.getTime()) ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}` : 'a date not known';
  if (ids.length > 1) return `${ids.join(' and ')} were answered, the last on ${day}: next step is the agent's`;
  return `${ids[0] ?? 'The decision'} was answered on ${day}: next step is the agent's`;
}
