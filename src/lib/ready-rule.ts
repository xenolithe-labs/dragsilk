// I-117: the words of "ready" and "finished" (docs/protocol.md), pure, for the server's ready
// read (src/graph/work-deps.ts) and the lines of `dragsilk depends` alike. "Claimed" is src/graph/claim-rule.ts.
import { STAGES } from './types.ts';

/** The stages before the code is in: a work item here can still be started; a dependency here still blocks. */
export const OPEN_STAGES: readonly string[] = STAGES.slice(0, STAGES.indexOf('merged'));
/** The states in which a work item may be picked up. `waiting`, `blocked` and `paused` are someone's word not to. */
export const READY_STATES: readonly string[] = ['queued', 'running'];
/** A dependency in one of these states no longer blocks (a dropped one does not either). */
export const FINISHED_STATES: readonly string[] = ['done', 'dropped'];

/** A dependency no longer blocks when it is done or dropped, at `merged` or later, or archived. */
export const isFinished = (d: { stage: string; state: string; archived?: boolean | null }): boolean =>
  FINISHED_STATES.includes(d.state) || !OPEN_STAGES.includes(d.stage) || d.archived === true;
