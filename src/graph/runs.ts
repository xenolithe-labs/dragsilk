// Test knowledge S1, the graph side: the cause of a run (the one judgement; design 1.4, D4), the import as a mutation, and the doctor
// lists of the runs. A cause is a `Judgement {kind: 'run-cause'}` keyed by machine, run id and optionally a stage and a failure
// signature: it hangs on no Run node, so it survives a rebuild of the observations. Nothing here creates or changes a bug.
import { bad, notFound, refuse } from './errors.ts';
import { checkByAllowed, checkCaller, isOwnerBy, mutate, noteText, type App, type Caller, type Done, type Outcome, type Skipped } from './core.ts';
import { registerDoctorList, DOCTOR_WHY } from './doctor.ts';
import { mergeProps } from '../db/write.ts';
import { addMissingRaw, importRuns, rebuildObservations, runKey } from '../runs/import.ts';
import { findRun } from '../runs/read.ts';
import { CAUSE_CLASSES, Refused } from '../runs/types.ts';
import type { Row } from './tx.ts';
import { inboxOf } from '../runs/import.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const BUG_ID = /^BUG-[A-Za-z0-9-]{1,150}$/;
const SIG = /^[0-9a-f]{8,64}$/;
const STAGE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export interface SetRunCause {
  /** null = any machine (the run is a prefix of a run id that names one run). */
  machine: string | null;
  runId: string;
  class?: string | null;
  stage?: string | null;
  signature?: string | null;
  bug?: string | null;
  note?: string | null;
  /** Take the cause away (also for a run that is gone: the orphan the doctor lists). */
  remove?: boolean | null;
  caller: Caller;
}

/** The id of a cause judgement: one per run, stage and signature (the latest word replaces the earlier). */
export const causeId = (machine: string, runId: string, stage: string | null, signature: string | null): string => `run-cause:${machine}/${runId}${stage ? `:${stage}` : ''}${signature ? `:${signature}` : ''}`;

/** An owner's word wins (the rule of code-links.ts): an agent may not overwrite or remove a cause the owner set. */
function ownerWins(ctx: { isOwner: boolean }, by: unknown): void {
  if (!ctx.isOwner && isOwnerBy(str(by))) refuse("only the owner can change the owner's cause; ask the owner: dragsilk ask …");
}

export function setRunCause(app: App, a: SetRunCause): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const stage = a.stage ? (STAGE.test(a.stage) ? a.stage : bad('"stage" is not a stage id')) : null;
    const signature = a.signature ? (SIG.test(a.signature) ? a.signature : bad('"signature" is 8 to 64 lower case hex digits (as `dragsilk run` prints it)')) : null;
    if (a.remove === true) {
      if (!a.machine) return bad('to take a cause away name the run as machine/runId');
      const id = causeId(a.machine, a.runId, stage, signature);
      const prev = await tx.one(`MATCH (j:Judgement {id: $id, kind: 'run-cause'}) RETURN properties(j) AS p`, { id });
      if (!prev) return notFound(`no cause on ${a.machine}/${str(a.runId).slice(0, 80)}${stage ? ` for stage ${stage}` : ''}${signature ? ` and signature ${signature}` : ''}`);
      ownerWins(ctx, (prev['p'] as Row)['by']);
      await tx.exec(`MATCH (j:Judgement {id: $id}) DETACH DELETE j`, { id });
      return { action: 'run.cause', summary: `${ctx.by} took the cause away from ${a.machine}/${a.runId}${stage ? ` (${stage})` : ''}`, from: str((prev['p'] as Row)['class']), to: null, touched: [], id, undo: ctx.isOwner ? { t: 'judgement', id, prev: prev['p'] as Record<string, unknown> } : undefined };
    }
    if (!a.class || !(CAUSE_CLASSES as readonly string[]).includes(a.class)) return bad(`"class" ${str(a.class).slice(0, 40)} is not one of: ${CAUSE_CLASSES.join(', ')}`);
    const run = await findRun(tx, a.machine, a.runId);
    if (!run) return notFound(`no run ${a.machine ? `${a.machine}/` : ''}${str(a.runId).slice(0, 80)}; see: dragsilk runs`);
    const machine = str(run['machine']);
    const runId = str(run['runId']);
    if (stage && !(await tx.one(`MATCH (:StageResult {runKey: $k, stage: $s}) RETURN 1 AS x`, { k: runKey(machine, runId), s: stage }))) return bad(`run ${machine}/${runId} has no stage "${stage}"`);
    if (signature && !(await tx.one(`MATCH (f:Failure {runKey: $k, signature: $sig}) RETURN 1 AS x`, { k: runKey(machine, runId), sig: signature }))) return bad(`run ${machine}/${runId} has no failure with the signature ${signature}`);
    const bug = a.bug ? (BUG_ID.test(a.bug) ? a.bug : bad('"bug" is a bug id (BUG-…)')) : null;
    if (bug && !(await tx.one(`MATCH (b:Bug {id: $id}) RETURN 1 AS x`, { id: bug }))) return notFound(`unknown bug ${bug}`);
    const note = noteText(a.note ?? undefined, 'note', 500) ?? null;
    // a cause of `product` names the bug, or says the fix is in this branch (design 2.7); the tracker never makes or changes a bug
    if (a.class === 'product' && !bug && !/fixed in this branch/i.test(note ?? '')) return bad('a cause of "product" asks for --bug BUG-… or the words "fixed in this branch" in --note');
    const id = causeId(machine, runId, stage, signature);
    const prev = await tx.one(`MATCH (j:Judgement {id: $id}) RETURN properties(j) AS p`, { id });
    if (prev) ownerWins(ctx, (prev['p'] as Row)['by']);
    await mergeProps(tx, 'Judgement', 'id', id, {
      id, kind: 'run-cause', machine, runId, ...(stage ? { stage } : {}), ...(signature ? { signature } : {}), class: a.class, ...(bug ? { bug } : {}), ...(note ? { note } : {}),
      state: 'confirmed', by: ctx.by, at: ctx.now, project: str(run['project']),
    });
    const scope = signature ? `the failure ${signature}${stage ? ` in ${stage}` : ''}` : stage ? `stage ${stage}` : 'the run';
    return {
      action: 'run.cause',
      summary: `${ctx.by} classed ${scope} of ${machine}/${runId} as ${a.class}`,
      from: prev ? str((prev['p'] as Row)['class']) : null,
      to: a.class,
      touched: [],
      id,
      undo: ctx.isOwner ? { t: 'judgement', id, prev: prev ? (prev['p'] as Record<string, unknown>) : null } : undefined,
    };
  });
}

/**
 * `importRuns`: read the inbox now (every folder again), or with `rebuild` wipe the observations and read the archive again. A plain
 * import writes no Change row and is open to agents; a rebuild is owner only ("owner, by comment" for the orchestrator) and leaves a Change row.
 */
export async function importRunsMutation(app: App, a: { rebuild?: boolean | null; rawMissing?: boolean | null; note?: string | null; acceptLoss?: string[] | null; caller: Caller }): Promise<Done> {
  try {
    if (a.rebuild) {
      const s = await rebuildObservations(app, a.caller, noteText(a.note ?? undefined, 'note', 300), { acceptLoss: a.acceptLoss ?? [] });
      return { ok: true, id: null, change: null, message: s.message };
    }
    const checked = checkCaller(a.caller);
    checkByAllowed(checked.by, a.caller.transport, a.caller.action);
    if (a.rawMissing) return { ok: true, id: null, change: null, message: (await addMissingRaw(app)).message };
    const s = await importRuns(app, { force: true });
    return { ok: true, id: null, change: null, message: s.message };
  } catch (e) {
    if (e instanceof Refused) return bad(e.message);
    throw e;
  }
}

// ── the doctor ──

DOCTOR_WHY['run-files-refused'] = 'A run folder in the inbox was not imported, whole: nothing of it is in the graph. Fix or remove the folder; it is read again when the folder changes (or the settings or the run format it reads do), or at once by dragsilk tests import.';
DOCTOR_WHY['run-cause-missing'] = 'Information only: a failed run of the merge level or above that nobody has classed counts as "not classified" in every report. `dragsilk run cause` takes a few seconds.';
DOCTOR_WHY['run-commit-unknown'] = 'Information only: the run names a commit the tracker has not read from git (a branch not fetched, a commit that was removed, or the git sync has not run). A later sync links it.';
DOCTOR_WHY['runs-inbox-stale'] = 'Information only: the run inbox does not exist, has never held a run, or its newest run started more than three days ago; the report says "as of" the newest run it holds.';

const MAX = 200;
const THREE_DAYS_MS = 3 * 24 * 3600 * 1000;

registerDoctorList(async ({ tx }) => {
  const rows = await tx.all(`MATCH (f:RunFile {state: 'refused'}) RETURN f.machine AS m, f.folder AS folder, f.reason AS reason ORDER BY m, folder`);
  return {
    key: 'run-files-refused',
    title: 'Run folders in the inbox that were refused (not imported)',
    information: false,
    beforeRule: false,
    lines: rows.slice(0, MAX).map((r) => ({ id: `${str(r['m'])}/${str(r['folder'])}`, text: `${str(r['m'])}/${str(r['folder'])}: ${str(r['reason'])}`, command: 'fix or remove the folder in the inbox, then: dragsilk tests import' })),
    total: rows.length,
  };
});

registerDoctorList(async ({ tx }) => {
  const cutoff = new Date(Date.now() - THREE_DAYS_MS).toISOString();
  const rows = await tx.all(
    `MATCH (r:Run) WHERE r.result IN ['failed', 'killed', 'crashed'] AND r.level IN ['merge', 'batch', 'release'] AND r.startedAt < $cutoff
       AND NOT EXISTS { MATCH (j:Judgement {kind: 'run-cause', machine: r.machine, runId: r.runId}) WHERE j.stage IS NULL AND j.signature IS NULL }
       AND NOT EXISTS { MATCH (j:Judgement {kind: 'run-cause', machine: r.machine, runId: r.runId, stage: r.failedStage}) WHERE j.signature IS NULL }
     RETURN r.id AS id, r.level AS level, r.failedStage AS stage, r.startedAt AS at ORDER BY r.startedAt DESC`,
    { cutoff },
  );
  return {
    key: 'run-cause-missing',
    title: 'Failed runs (merge level and above) with no cause after 3 days',
    information: true,
    beforeRule: false,
    lines: rows.slice(0, MAX).map((r) => ({ id: str(r['id']), text: `${str(r['id'])} (${str(r['level'])}, failed at ${str(r['stage']) || '?'}, ${str(r['at']).slice(0, 10)}) has no cause`, command: `dragsilk run cause ${str(r['id'])} product|test|infra-memory|infra-port|infra-container|infra-other|operator|voided|unknown` })),
    total: rows.length,
  };
});

registerDoctorList(async ({ tx }) => {
  const rows = await tx.all(`MATCH (r:Run) WHERE r.commit IS NOT NULL AND NOT (r)-[:AT_COMMIT]->(:Commit) RETURN r.id AS id, r.commit AS sha ORDER BY r.startedAt DESC`);
  return {
    key: 'run-commit-unknown',
    title: 'Runs on a commit this repository does not have (or git has not been read yet)',
    information: true,
    beforeRule: false,
    lines: rows.slice(0, MAX).map((r) => ({ id: str(r['id']), text: `${str(r['id'])} ran on ${str(r['sha']).slice(0, 10)}, which the tracker has not read from git`, command: null })),
    total: rows.length,
  };
});

registerDoctorList(async ({ app, tx }) => {
  const inbox = inboxOf(app);
  const lines: { id: string | null; text: string; command: string | null }[] = [];
  // the newest run's own time, not the time of the last import (a rebuild resets that)
  const row = await tx.one(`MATCH (r:Run) RETURN max(r.startedAt) AS at, count(r) AS n`);
  const newest = row?.['at'];
  const { existsSync } = await import('node:fs');
  if (!existsSync(inbox)) lines.push({ id: null, text: `the run inbox ${inbox} does not exist: no run is read`, command: 'write a dragsilk-run.json into <inbox>/<machine>/<run-id>/ (docs/project-files.md, Test runs)' });
  else if (Number(row?.['n'] ?? 0) === 0) lines.push({ id: null, text: `the run inbox ${inbox} exists and no run has ever been imported from it`, command: 'write a dragsilk-run.json into <inbox>/<machine>/<run-id>/ (docs/project-files.md, Test runs)' });
  else if (typeof newest === 'string' && Date.now() - Date.parse(newest) > THREE_DAYS_MS) lines.push({ id: null, text: `the newest run in the graph started on ${newest.slice(0, 10)}`, command: 'write a dragsilk-run.json into <inbox>/<machine>/<run-id>/ (docs/project-files.md, Test runs)' });
  return { key: 'runs-inbox-stale', title: 'The run inbox is missing or has had nothing new for 3 days', information: true, beforeRule: false, lines, total: lines.length };
});


DOCTOR_WHY['run-cause-orphan'] = 'A cause is kept when its run is gone (a folder removed, a rebuild from an incomplete archive). Nothing shows it any more: take it away, or import the run again.';
DOCTOR_WHY['run-project-missing'] = 'Information only: the project of a run is kept as a property, but there is no Project node to link it to (the projects migration has not run).';

registerDoctorList(async ({ tx }) => {
  const rows = await tx.all(`MATCH (j:Judgement {kind: 'run-cause'}) WHERE NOT EXISTS { MATCH (r:Run {machine: j.machine, runId: j.runId}) } RETURN j.machine AS m, j.runId AS runId, j.stage AS stage, j.signature AS sig, j.class AS class ORDER BY m, runId`);
  return {
    key: 'run-cause-orphan',
    title: 'Causes of runs that are not in the graph any more',
    information: false,
    beforeRule: false,
    lines: rows.slice(0, MAX).map((r) => ({ id: `${str(r['m'])}/${str(r['runId'])}`, text: `${str(r['m'])}/${str(r['runId'])}: cause ${str(r['class'])}${r['stage'] ? ` for stage ${str(r['stage'])}` : ''}${r['sig'] ? ` and signature ${str(r['sig'])}` : ''}, but no such run`, command: `dragsilk run cause ${str(r['m'])}/${str(r['runId'])} --remove${r['stage'] ? ` --stage ${str(r['stage'])}` : ''}${r['sig'] ? ` --signature ${str(r['sig'])}` : ''}` })),
    total: rows.length,
  };
});

registerDoctorList(async ({ tx }) => {
  const rows = await tx.all(`MATCH (r:Run) WHERE NOT (r)-[:OF_PROJECT]->(:Project) RETURN r.id AS id, r.project AS project ORDER BY r.startedAt DESC`);
  return { key: 'run-project-missing', title: 'Runs with no link to a Project node', information: true, beforeRule: false, lines: rows.slice(0, MAX).map((r) => ({ id: str(r['id']), text: `${str(r['id'])} is of project ${str(r['project'])}, which has no Project node`, command: `pnpm project:init <folder> --name ${str(r['project'])}` })), total: rows.length };
});

DOCTOR_WHY['runs-rebuild-unfinished'] = 'A rebuild of the run observations stopped part way: the runs the tracker shows are incomplete. The archive is intact; run the rebuild again and it finishes.';
DOCTOR_WHY['runs-rebuild-loss'] = 'Information only: an owner gave up run folders the archive no longer had, so the graph does not hold them any more.';
DOCTOR_WHY['run-archive-damaged'] = 'A file of the run archive is missing or damaged. The sync writes it again from the inbox folder when that is still there; otherwise a rebuild will be refused until the folder is restored from the backup or given up with --accept-loss.';

registerDoctorList(async ({ tx }) => {
  const rows = await tx.all(`MATCH (f:RunFile {id: '!rebuild/'}) RETURN f.reason AS reason`);
  return { key: 'runs-rebuild-unfinished', title: 'A rebuild of the run observations did not finish', information: false, beforeRule: false, lines: rows.map((r) => ({ id: null, text: str(r['reason']), command: 'dragsilk tests import --rebuild --owner-word "<what the owner said>"' })), total: rows.length };
});

registerDoctorList(async ({ tx }) => {
  const rows = await tx.all(`MATCH (c:Change {action: 'runs.rebuild'}) WHERE c.to IS NOT NULL RETURN c.n AS n, c.by AS by, c.summary AS summary, c.to AS to ORDER BY c.n DESC`);
  return { key: 'runs-rebuild-loss', title: 'Rebuilds that gave up lost run folders', information: true, beforeRule: false, lines: rows.slice(0, MAX).map((r) => ({ id: null, text: `change ${str(r['n'])}: ${str(r['summary'])} (${str(r['to'])})`, command: null })), total: rows.length };
});

DOCTOR_WHY['run-raw-damaged'] = 'Information only: the raw report file of an archived run is damaged (wrong size or hash), or its record in the identity file is malformed. A rebuild does not need it and is never refused for it. The sync writes it again from the inbox folder when that is still there.';
DOCTOR_WHY['run-raw-missing'] = 'Information only: the identity file lists a raw report file that is not in the folder. Raw files are part of a backup by default (D741) and are unredacted (D689); they are left out only when runs_backup_raw is false, and a restore from such a backup lacks them. The sync writes it again from the inbox folder when that is still there.';
DOCTOR_WHY['run-raw-over-limit'] = 'Information only: the raw files of this run were larger than the setting runs_raw_max_mb, so only the reduced copy is archived. Raise the setting and run dragsilk tests archive-raw --missing while the run is still in the inbox, or leave it.';
DOCTOR_WHY['run-raw-none'] = 'Information only: runs archived before raw reports were kept have none. They stay valid and nothing rewrites them; dragsilk tests archive-raw --missing adds a raw report where the run is still in the inbox.';

registerDoctorList(async ({ app }) => {
  const { rawScan } = await import('../runs/files.ts');
  const scan = app.runsDir ? rawScan(app.runsDir) : { damaged: [], missing: [], overLimit: [], kept: 0, none: 0 };
  return { key: 'run-raw-damaged', title: 'Raw report files of archived runs that are damaged', information: true, beforeRule: false, lines: scan.damaged.slice(0, MAX).map((r) => ({ id: `${r.machine}/${r.folder}`, text: `${r.machine}/${r.folder}: ${r.reason} (the reduced archive is fine; a rebuild does not need it)`, command: 'dragsilk tests import' })), total: scan.damaged.length };
});

registerDoctorList(async ({ app }) => {
  const { rawScan } = await import('../runs/files.ts');
  const scan = app.runsDir ? rawScan(app.runsDir) : { damaged: [], missing: [], overLimit: [], kept: 0, none: 0 };
  return { key: 'run-raw-missing', title: 'Raw report files the archive lists but does not hold', information: true, beforeRule: false, lines: scan.missing.slice(0, MAX).map((r) => ({ id: `${r.machine}/${r.folder}`, text: `${r.machine}/${r.folder}: the raw file is not here (a backup made with runs_backup_raw set to false leaves raw files out, so a restore from it has none; D741). The reduced archive is fine; the sync writes it again from the inbox when the folder is still there`, command: null })), total: scan.missing.length };
});

registerDoctorList(async ({ app }) => {
  const { rawScan } = await import('../runs/files.ts');
  const scan = app.runsDir ? rawScan(app.runsDir) : { damaged: [], missing: [], overLimit: [], kept: 0, none: 0 };
  return { key: 'run-raw-over-limit', title: 'Runs archived without their raw report (over the size limit)', information: true, beforeRule: false, lines: scan.overLimit.slice(0, MAX).map((r) => ({ id: `${r.machine}/${r.folder}`, text: `${r.machine}/${r.folder}: raw files ${Math.round(r.rec.wholeBytes / 1024 / 1024)} MB, over the limit of ${r.rec.state === 'over-limit' ? r.rec.limitMb : '?'} MB (runs_raw_max_mb): archived reduced only`, command: null })), total: scan.overLimit.length };
});

registerDoctorList(async ({ tx }) => {
  const none = Number((await tx.one(`MATCH (r:Run) WHERE r.rawState IS NULL RETURN count(r) AS c`))?.['c'] ?? 0);
  const since = (await tx.one(`MATCH (r:Run {rawState: 'kept'}) RETURN min(r.rawAt) AS at`))?.['at'];
  const lines = none === 0 ? [] : [{ id: null, text: `${none} run${none === 1 ? ' has' : 's have'} no raw report (archived before ${typeof since === 'string' ? since.slice(0, 10) : 'raw reports were first kept'})`, command: 'dragsilk tests archive-raw --missing   (adds the ones still in the inbox)' }];
  return { key: 'run-raw-none', title: 'Runs with no raw report', information: true, beforeRule: false, lines, total: lines.length };
});

registerDoctorList(async ({ app }) => {
  const { archiveDamage } = await import('../runs/files.ts');
  const rows = app.runsDir ? archiveDamage(app.runsDir) : [];
  return { key: 'run-archive-damaged', title: 'Archived run folders that are damaged or unfinished', information: false, beforeRule: false, lines: rows.slice(0, MAX).map((r) => ({ id: `${r.machine}/${r.folder}`, text: `${r.machine}/${r.folder}: ${r.reason}`, command: 'put the folder back in the inbox and run: dragsilk tests import (it writes the archive again); or restore data/runs from the backup' })), total: rows.length };
});
