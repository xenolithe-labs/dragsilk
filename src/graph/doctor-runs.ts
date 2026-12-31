// The doctor's lists for the run inbox (brief 3e): folders that hold files but no run record, and tier names the profile does not list.
// Registered by one line in src/graph/resolvers.ts: `import './doctor-runs.ts';`. Read only.
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { inboxOf } from '../runs/import.ts';
import { listInbox } from '../runs/files.ts';
import { RUN_RECORD_FILE } from '../runs/record.ts';
import { runsProfileOf } from '../runs/tiers.ts';
import { DOCTOR_WHY, registerDoctorList } from './doctor.ts';

const MAX = 200;
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

DOCTOR_WHY['runs-folder-unread'] =
  `A folder of the run inbox holds files but no ${RUN_RECORD_FILE}, so no run is read from it. The tracker reads one record per run folder (format in docs/project-files.md, Test runs): ask the tool that wrote the folder to write the record, or convert the folder with the project's own converter.`;
DOCTOR_WHY['runs-unknown-tier'] =
  'Information only: a stage of an imported run names a tier that the project profile (sources.runs.tiers) does not list. The run is kept as written; add the tier to the profile to give it a level and a place in the report.';

const hasFiles = (dir: string): boolean => {
  try {
    return readdirSync(dir).some((n) => !n.startsWith('.') && lstatSync(join(dir, n)).isFile());
  } catch {
    return false;
  }
};

registerDoctorList(async ({ app }) => {
  const lines = [];
  for (const f of listInbox(inboxOf(app)).folders) {
    if (f.bad !== null) continue;
    let unread = false;
    try {
      unread = !readdirSync(f.dir).includes(RUN_RECORD_FILE) && (hasFiles(f.dir) || readdirSync(f.dir).some((n) => !n.startsWith('.') && lstatSync(join(f.dir, n)).isDirectory()));
    } catch {
      /* gone while reading */
    }
    if (unread) lines.push({ id: `${f.machine}/${f.folder}`, text: `${f.machine}/${f.folder} holds files but no ${RUN_RECORD_FILE}: no run is read from it`, command: null });
  }
  return { key: 'runs-folder-unread', title: `Run inbox folders with no ${RUN_RECORD_FILE}`, information: false, beforeRule: false, lines: lines.slice(0, MAX), total: lines.length };
});

registerDoctorList(async ({ app, tx }) => {
  const known = new Set(runsProfileOf(app).tiers.map((t) => t.name));
  // with no tier table at all there is nothing to compare with: the report says so, the doctor stays quiet
  const rows = known.size === 0 ? [] : await tx.all(`MATCH (s:StageResult) WHERE NOT s.tier IN $known RETURN s.tier AS tier, count(DISTINCT s.runKey) AS runs ORDER BY tier`, { known: [...known] });
  return { key: 'runs-unknown-tier', title: 'Tier names in runs that the profile does not list', information: true, beforeRule: false, lines: rows.slice(0, MAX).map((r) => ({ id: str(r['tier']), text: `tier ${str(r['tier'])} (in ${Number(r['runs'])} run${Number(r['runs']) === 1 ? '' : 's'}) is not in sources.runs.tiers`, command: null })), total: rows.length };
});
