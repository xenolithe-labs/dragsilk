// The doctor's lists for checks proved by a run and checks a stage owes (items I-119 and I-123,
// docs/project-files.md). Registered by one line in src/graph/resolvers.ts: `import './doctor-run-checks.ts';`.
// Read only.
import { clean, shq } from '../git/safe.ts';
import { DOCTOR_WHY, registerDoctorList } from './doctor.ts';
import { proofProblem, workTip } from './check-runs.ts';
import { owedByProject, owedChecksOfWork } from './owed-checks.ts';
import { STAGES } from './work.ts';
import type { App } from './core.ts';
import type { Row, Tx } from './tx.ts';

const MAX = 200;
const MERGED_AT = (STAGES as readonly string[]).indexOf('merged');
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

DOCTOR_WHY['check-proof-lost'] =
  'A check names the run that proved it, and that no longer holds: the run is gone from the tracker, its result or commit changed when it was read again, or the work has a newer commit than the run (before the work is merged). Run the check again on the newest commit and record it with --run.';
DOCTOR_WHY['checks-owed'] =
  "The project profile says which checks each stage owes (owed_checks). The work is past that stage and has no passing check of that name. Run it and record it, with the run that proves it.";
DOCTOR_WHY['owed-check-claimed'] =
  'Information only: a check the profile says is owed was typed as passed with no run that proves it, on work that is merged. It is claimed, not proved.';

registerDoctorList(async ({ tx }) => {
  const rows = await tx.all(
    `MATCH (c:Check)-[:RAN_FOR]->(w:Work) WHERE c.run IS NOT NULL AND c.runAt = c.at AND coalesce(w.archived, false) = false AND coalesce(w.state, '') <> 'dropped'
     OPTIONAL MATCH (r:Run {id: c.run})
     RETURN w.id AS work, w.stage AS stage, c.name AS name, c.result AS result, c.run AS run, c.runCommit AS runCommit, properties(r) AS r ORDER BY w.id, c.name`,
  );
  const lines = [];
  for (const row of rows) {
    const work = str(row['work']);
    const name = str(row['name']);
    const run = row['r'] as Row | null;
    let why: string | null;
    if (run === null) why = `run ${str(row['run'])} is no longer in the tracker`;
    else if (str(run['commit']) !== str(row['runCommit'])) why = `run ${str(row['run'])} now names commit ${str(run['commit']).slice(0, 8) || 'none'}, not ${str(row['runCommit']).slice(0, 8)}`;
    else {
      const before = (STAGES as readonly string[]).indexOf(str(row['stage'])) < MERGED_AT;
      why = proofProblem(str(row['result']), run, before ? await workTip(tx, work) : null, { checkTip: before });
    }
    if (why === null) continue;
    lines.push({ id: work, text: `${work}: check "${clean(name, 200)}" ${str(row['result'])} is no longer proved: ${why}`, command: `dragsilk check ${work} ${shq(name)} ${str(row['result'])} --run <run on the newest commit>` });
  }
  return { key: 'check-proof-lost', title: 'Checks whose run no longer proves them', information: false, beforeRule: false, lines: lines.slice(0, MAX), total: lines.length };
});

/** The open work of the projects that declare owed checks: archived and dropped work is skipped. */
async function owedRows(app: App, tx: Tx) {
  const owed = owedByProject(app);
  if (owed.size === 0) return [];
  const works = await tx.all(`MATCH (w:Work) WHERE coalesce(w.archived, false) = false AND coalesce(w.state, '') <> 'dropped' RETURN w.id AS id, w.uid AS uid, w.stage AS stage ORDER BY w.id`);
  const out = [];
  for (const w of works) out.push(await owedChecksOfWork(tx, owed, { id: str(w['id']), uid: str(w['uid']), stage: str(w['stage']) }));
  return out;
}

registerDoctorList(async ({ app, tx }) => {
  const lines = (await owedRows(app, tx)).flatMap((o) =>
    o.checks
      .filter((c) => c.due && c.result !== 'pass')
      .map((c) => ({
        id: o.work,
        text: `${o.work} is at stage ${o.stage} and has no passing check "${clean(c.name, 200)}", which stage ${c.stage} owes (${c.result === null ? 'not recorded' : c.result})`,
        command: `dragsilk check ${o.work} ${shq(c.name)} pass --run <run>`,
      })),
  );
  return { key: 'checks-owed', title: 'Work past a stage without the checks that stage owes', information: false, beforeRule: false, lines: lines.slice(0, MAX), total: lines.length };
});

registerDoctorList(async ({ app, tx }) => {
  const lines = (await owedRows(app, tx))
    .filter((o) => (STAGES as readonly string[]).indexOf(o.stage) >= MERGED_AT)
    .flatMap((o) =>
      o.checks
        .filter((c) => c.result === 'pass' && !c.proved)
        .map((c) => ({ id: o.work, text: `${o.work} is merged and its owed check "${clean(c.name, 200)}" is claimed, not proved (no run)`, command: null })),
    );
  return { key: 'owed-check-claimed', title: 'Owed checks on merged work that are claimed, not proved', information: true, beforeRule: false, lines: lines.slice(0, MAX), total: lines.length };
});
