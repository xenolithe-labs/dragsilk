// Checks proved by a run (item I-119, docs/project-files.md). `proveCheck` writes the same Check node as
// `recordCheck` (one per work and name) and also the run that proves it: its key, its commit, and `runAt`, which equals the
// check's `at`. A later plain `recordCheck` of the same name moves `at`, so the proof lapses with the claim it was for.
// The link is a property, not an edge: a Run is an observation that a re-import deletes and makes again (runs/import.ts).
import { mutate, oneOf, optText, reqText, type App, type Caller, type Done } from './core.ts';
import { Refusal, bad, notFound, refuse } from './errors.ts';
import { resolveAs } from './ids.ts';
import { CHECK_RESULTS } from './work.ts';
import type { Row, Tx } from './tx.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

/** The shape of a run id and of a machine name (`FOLDER_RE`, runs/files.ts; the `run_id` pattern of the run format 1). */
export const RUN_PART_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
/** The run results that agree with each check result. `not-run` names no run. */
export const AGREES: Readonly<Record<'pass' | 'fail', readonly string[]>> = { pass: ['passed'], fail: ['failed', 'killed', 'crashed'] };

/** `machine/run_id` or a bare `run_id`; null when either part does not have the shape (the caller refuses without echoing it). */
export function parseRunRef(raw: string): { machine: string | null; runId: string } | null {
  const parts = raw.trim().split('/');
  if (parts.length === 1) return RUN_PART_RE.test(parts[0]!) ? { machine: null, runId: parts[0]! } : null;
  if (parts.length === 2 && RUN_PART_RE.test(parts[0]!) && RUN_PART_RE.test(parts[1]!)) return { machine: parts[0]!, runId: parts[1]! };
  return null;
}

/** The run a reference names: the exact key, else one run whose id is or starts with it. Null when none; a refusal when several. */
export async function runByRef(tx: Tx, ref: { machine: string | null; runId: string }): Promise<Row | null> {
  if (ref.machine !== null) {
    const exact = await tx.one(`MATCH (r:Run {id: $id}) RETURN properties(r) AS r`, { id: `${ref.machine}/${ref.runId}` });
    if (exact) return exact['r'] as Row;
  }
  const rows = await tx.all(
    `MATCH (r:Run) WHERE ($m IS NULL OR r.machine = $m) AND (r.runId = $q OR r.runId STARTS WITH $q) RETURN properties(r) AS r ORDER BY r.startedAt DESC LIMIT 6`,
    { m: ref.machine, q: ref.runId },
  );
  const exactId = rows.filter((x) => str((x['r'] as Row)['runId']) === ref.runId);
  const pool = exactId.length > 0 ? exactId : rows;
  if (pool.length > 1) return bad(`the run names more than one run (${pool.slice(0, 5).map((x) => str((x['r'] as Row)['id'])).join(', ')}): give machine/run_id`);
  return pool[0] ? (pool[0]['r'] as Row) : null;
}

/** The commit a work item is at: its newest commit with its `Work:` trailer. Merge commits are left out (a merge is not the work's tip). */
export async function workTip(tx: Tx, work: string): Promise<string | null> {
  const r = await tx.one(`MATCH (c:Commit)-[:FOR_WORK]->(:Work {id: $w}) RETURN c.sha AS sha ORDER BY c.at DESC, c.sha DESC LIMIT 1`, { w: work });
  return r && r['sha'] != null ? str(r['sha']) : null;
}

/** Why a run does not prove a claim, or null when it does. The same words on write (a refusal) and in the doctor. */
export function proofProblem(result: string, run: Row, tip: string | null, o: { checkTip: boolean } = { checkTip: true }): string | null {
  const key = str(run['id']);
  const runResult = str(run['result']);
  const commit = str(run['commit']);
  if (runResult === 'running') return `run ${key} is still running: record the check when it has ended`;
  if (run['dirty'] === true) return `run ${key} ran on a checkout with changes that were not committed: it proves no commit`;
  if (!commit) return `run ${key} names no commit: it proves no commit`;
  const agrees = result === 'pass' || result === 'fail' ? AGREES[result] : [];
  if (!agrees.includes(runResult)) return `run ${key} ${runResult || 'has no result'}: it does not prove "${result}"`;
  if (o.checkTip) {
    if (tip === null) return 'the work has no commit yet: commit (or let the sync see the commit), then record the check';
    if (tip !== commit) return `run ${key} is at ${commit.slice(0, 8)}, the work is at ${tip.slice(0, 8)}: run it on the work's newest commit`;
  }
  return null;
}

async function workOf(tx: Tx, id: unknown) {
  try {
    return await resolveAs(tx, id, ['work'], 'id');
  } catch (e) {
    if (e instanceof Refusal && e.code === 'NOT_FOUND') return notFound(`unknown work item "${String(id).replace(/[\u0000-\u001f]/g, ' ').slice(0, 80)}"`);
    throw e;
  }
}

/** `dragsilk check <slug> "<name>" pass|fail --run <run>`: the check and the run that proves it, verified before anything is written. */
export function proveCheck(app: App, a: { id: string; name: string; result: string; run: string; note?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    const w = await workOf(tx, a.id);
    const name = reqText(a.name, 'name', 200);
    const result = oneOf(a.result, CHECK_RESULTS, 'result');
    const note = (optText(a.note, 'note', 5000) ?? '').trim();
    if (result === 'not-run') return bad('a check that did not run names no run: leave out --run');
    const ref = parseRunRef(typeof a.run === 'string' ? a.run : '');
    if (ref === null) return bad('--run is not a run id: machine/run_id, or a run_id (letters, digits, dot, dash, underscore)');
    const run = await runByRef(tx, ref);
    if (run === null) return notFound('no run with that id in the tracker: import it first (dragsilk tests import), then record the check');
    const problem = proofProblem(result, run, await workTip(tx, w.id));
    if (problem !== null) return refuse(problem);
    const key = str(run['id']);
    await tx.exec(
      `MATCH (w:Work {id: $w}) MERGE (c:Check {id: $id}) SET c.name = $name, c.result = $result, c.note = $note, c.at = datetime($now), c.run = $run, c.runCommit = $commit, c.runAt = datetime($now)
       MERGE (c)-[:RAN_FOR]->(w) SET w.updated = datetime($now)`,
      { w: w.id, id: `${w.id}#${name}`, name, result, note, now: ctx.now, run: key, commit: str(run['commit']) },
    );
    return { action: 'work.check', summary: `${w.id}: ${name} ${result}, proved by run ${key}${note ? ` (${note})` : ''}`, from: null, to: result, touched: [w.uid] };
  });
}
