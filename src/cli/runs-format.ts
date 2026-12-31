// What `dragsilk runs`, `dragsilk run`, `dragsilk bugs found-by` and `dragsilk tests report` print (test knowledge S1). Pure: the text is made
// from the answers of the tracker, so a test can read it. Every read starts with an "as of" line; nothing prints a zero for a thing
// the tracker cannot answer yet.
import type { Report } from '../runs/report.ts';
import type { AsOf, RunPage, RunRowOut, RunsList } from '../runs/read.ts';
import type { BugsFoundBy } from '../runs/report.ts';

export const fmtWhen = (iso: string | null): string => (iso ? `${iso.slice(0, 16).replace('T', ' ')}Z` : '-');
export function fmtMs(ms: number | null): string {
  if (ms === null) return '-';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}
const n = (v: number | null): string => (v === null ? '-' : v.toLocaleString('en-US'));
const short = (s: string | null): string => (s ? s.slice(0, 8) : '-');

export function pad(rows: string[][]): string {
  if (rows.length === 0) return '';
  const w = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(w[i]!))).join('  ')).join('\n');
}

export function asOfLines(a: AsOf): string[] {
  const parts = a.machines.map((m) => (m.newestRunAt ? `${m.machine} newest run ${fmtWhen(m.newestRunAt)} (${m.tool}, ${m.level}, commit ${short(m.commit)}${m.tree ? `, tree ${short(m.tree)}` : ''})` : `${m.machine}: no runs`));
  return [
    `As of: ${parts.join('; ')}. ${a.runs} runs imported${a.lastImportAt ? `, the last on ${fmtWhen(a.lastImportAt)}` : ''}. Inbox: ${a.inbox}`,
    `Not recorded: ${a.notRecorded.join('; ')}.`,
  ];
}

const causeText = (r: RunRowOut): string => (r.cause ? `${r.cause.class}${r.cause.scope !== 'run' ? ` (${r.cause.scope})` : ''}` : ['failed', 'killed', 'crashed'].includes(r.result) ? 'not classified' : '');

export function runsText(l: RunsList): string {
  const out = [...asOfLines(l.asOf)];
  if (l.message) out.push('', l.message);
  if (l.rows.length > 0) {
    out.push('');
    out.push(pad(l.rows.map((r) => [fmtWhen(r.startedAt), r.machine, r.level, r.tool, r.result, fmtMs(r.durationMs), r.failedStage ? `at ${r.failedStage}` : '', causeText(r), r.narrowed.length ? `narrowed: ${r.narrowed.join(', ')}` : '', r.id])));
    const bad = l.rows.filter((r) => ['failed', 'killed', 'crashed'].includes(r.result));
    out.push('', `${l.rows.length} of ${l.total} runs shown, wall time of all ${l.total}: ${fmtMs(l.wallMs)}; ${bad.length} failed or killed in these rows, ${bad.filter((r) => r.cause === null).length} not classified (dragsilk run cause <run> <class>)`);
  }
  return out.join('\n');
}

export function runText(p: RunPage): string {
  const r = p.run;
  const out = [...asOfLines(p.asOf), ''];
  out.push(`${r.id}  ${r.tool}, ${r.level}  ${r.result}${r.failedStage ? ` at ${r.failedStage}${r.failedAt ? ` (${r.failedAt})` : ''}` : ''}`);
  out.push(`started ${fmtWhen(r.startedAt)}, ${fmtMs(r.durationMs)} wall time${r.timeToFirstFailureMs !== null ? `, ${fmtMs(r.timeToFirstFailureMs)} to the first red` : ''}${r.workers !== null ? `, ${r.workers} workers` : ''}`);
  out.push(`commit ${r.commit ?? '-'}${p.commitKnown ? '' : r.commit ? ' (not read from git yet)' : ''}; tree ${r.tree ?? 'not in this record'}; ${r.dirty === null ? 'clean or dirty: not in this record' : r.dirty ? 'dirty' : 'clean'}; project ${r.project ?? '-'}`);
  out.push(`${r.narrowed.length ? `narrowed: ${r.narrowed.join(', ')}` : 'not narrowed'}; read from ${p.source}`);
  out.push('', 'Stages');
  out.push(pad(p.stages.map((s) => [s.stage, s.tier, s.status, fmtMs(s.durationMs), s.queueMs !== null && s.queueMs >= 1000 ? `queue ${fmtMs(s.queueMs)}` : '', s.countsRecorded ? `${n(s.ran)} cases: ${n(s.passed)} passed, ${n(s.failed)} failed, ${n(s.skipped)} skipped, ${n(s.flaky)} flaky, ${n(s.heldFailing)} held failing` : s.flaky ? `${s.flaky} flaky` : 'cases not recorded', s.whyText ?? ''])));
  out.push('', `Failures${p.failuresCapped > 0 ? ` (first 200 per stage; ${p.failuresCapped} more not stored)` : ''}`);
  if (p.failures.length === 0) out.push('  none recorded in this run');
  for (const f of p.failures) out.push(`  [${f.signature}] ${f.stage}: ${f.outcome}${f.retriedBy ? ` (${f.retriedBy})` : ''}  ${f.file}${f.project ? ` [${f.project}]` : ''} › ${f.title}${f.errorLine ? `\n      ${f.errorLine}` : ''}${f.pixels !== null ? `\n      ${f.pixels} pixels differ` : ''}`);
  out.push('', 'Cause');
  if (p.causes.length === 0) out.push(['failed', 'killed', 'crashed'].includes(r.result) ? '  not classified. Class it: dragsilk run cause <run> product|test|infra-memory|infra-port|infra-container|infra-other|operator|voided|unknown' : '  none needed (the run did not fail)');
  for (const c of p.causes) out.push(`  ${c.class} for ${c.scope}${c.bug ? `, ${c.bug}` : ''}${c.note ? `: ${c.note}` : ''} (${c.by}, ${fmtWhen(c.at)})`);
  out.push('', rawLine(p));
  return out.join('\n');
}

const kb = (b: number | null): string => (b === null ? '-' : b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);

/** The raw report line of a run: names, sizes and the hash only; never content. */
export function rawLine(p: RunPage): string {
  const r = p.run;
  if (r.rawState === 'kept') return `Raw report: kept, ${kb(r.rawBytes)} compressed (${kb(r.rawWholeBytes)} whole), sha256 ${(r.rawSha256 ?? '').slice(0, 16)}...; files: ${r.rawFiles.map((f) => `${f.name} (${kb(f.bytes)})`).join(', ')}\n  open it on this machine: dragsilk run raw ${r.id} [--file <name>] [--out <folder>] (unredacted: it is for local use only)`;
  if (r.rawState === 'over-limit') return `Raw report: not kept, the files were ${kb(r.rawWholeBytes)}, over the limit (setting runs_raw_max_mb); only the reduced copy is archived`;
  return `Raw report: none (no raw report: archived before ${p.rawSince ?? 'raw reports were first kept'})`;
}

export function bugsText(b: BugsFoundBy): string {
  const out = [`Bugs by who found them${b.since ? ` (found since ${b.since})` : ''}: ${b.total} bugs, from the bug nodes as they are.`];
  const bySource = new Map<string, Map<string, number>>();
  for (const c of b.counts) {
    const m = bySource.get(c.source) ?? new Map<string, number>();
    bySource.set(c.source, m);
    m.set(`${c.severity}/${c.kind}`, (m.get(`${c.severity}/${c.kind}`) ?? 0) + c.count);
  }
  const rows: string[][] = [['source', 'bugs', 'by severity/kind']];
  for (const [source, m] of [...bySource].sort((x, y) => [...y[1].values()].reduce((a, c) => a + c, 0) - [...x[1].values()].reduce((a, c) => a + c, 0))) {
    rows.push([source, String([...m.values()].reduce((a, c) => a + c, 0)), [...m].sort().map(([k, v]) => `${k} ${v}`).join(', ')]);
  }
  out.push('', pad(rows));
  out.push('', `Escaped every tier (found by owner, user or agent; product bugs): ${b.escapedTotal}${b.escapedBySeverity.length ? ` (${b.escapedBySeverity.map((s) => `${s.severity} ${s.count}`).join(', ')})` : ''}`);
  for (const e of b.escaped.slice(0, 10)) out.push(`  ${e.id}  ${e.severity}  ${e.source}${e.area ? `  ${e.area}` : ''}  ${e.title.slice(0, 80)}`);
  if (b.escaped.length > 10) out.push(`  ... and ${b.escapedTotal - 10} more (--json lists the first 50)`);
  out.push('', 'Not answered in S1:');
  for (const x of b.notAnswered) out.push(`  - ${x}`);
  return out.join('\n');
}

export function reportText(r: Report): string {
  const out = [...asOfLines(r.asOf), `Window: ${r.since ? `runs since ${fmtWhen(r.since)}` : 'every imported run'} (${r.windowRuns} runs${r.voided > 0 ? `; ${r.voided} voided runs are left out of every table below but CAUSES` : ''}).`];
  if (r.message) out.push('', r.message);
  out.push('', `SIZE   ${r.sizeNote}`);
  if (r.size.length === 0) out.push('  nothing to show');
  else {
    const green = (t: Report['size'][number]): string => (t.lastWholeGreen ? `${short(t.lastWholeGreen.commit)}${t.lastWholeGreen.tree ? ` tree ${short(t.lastWholeGreen.tree)}` : ' (tree not recorded)'} ${t.lastWholeGreen.at.slice(0, 10)} on ${t.lastWholeGreen.machine}` : 'none in these runs');
    out.push(pad([['  tier', 'files', 'cases', 'seconds', 'last run', 'last whole run green on'], ...r.size.map((t) => [`  ${t.tier}`, n(t.files), t.cases === null ? 'not recorded' : `${n(t.cases)} (${t.casesRunAt?.slice(0, 10)})`, t.seconds === null ? '-' : `${n(t.seconds)} (${t.secondsRunAt?.slice(0, 10)})`, t.lastRunStatus ?? 'none recorded', green(t)])]));
  }
  out.push('', 'RUNS');
  if (r.runs.length === 0) out.push('  no runs');
  else out.push(pad([['  level', 'runs', 'green', 'red', 'killed', 'running', 'wall time'], ...r.runs.map((l) => [`  ${l.level}`, String(l.runs), String(l.green), String(l.red), String(l.killed), String(l.running), fmtMs(l.wallMs)])]));
  const c = r.causes;
  const classed = Object.entries(c.byClass).filter(([, v]) => v > 0).map(([k, v]) => `${k} ${v}`);
  out.push('', `CAUSES  of ${c.redOrKilled} red or killed runs: ${[...classed, `not classified ${c.notClassified}`].join(', ')}   (suggested causes: not built yet, S3)`);
  out.push('', `REPEATS  runs of one tool and level on a commit that already had a run (a hint of reruns: a proof record holds no tree, so "same tree" cannot be said): ${r.repeats.length === 0 ? 'none' : `${r.repeats.length} commits`}`);
  for (const x of r.repeats) out.push(`  ${short(x.commit)}  ${x.tool} ${x.level}: ${x.runs} runs, ${x.failedBefore} of the earlier ones failed; wall time of the later runs ${fmtMs(x.laterWallMs)}`);
  out.push('', 'TIME    where the time goes: stages by total time in the window');
  if (r.time.length === 0) out.push('  no stage times');
  else out.push(pad([['  stage', 'tier', 'runs', 'total', 'queue wait', 'longest'], ...r.time.map((t) => [`  ${t.stage}`, t.tier, String(t.runs), fmtMs(t.totalMs), fmtMs(t.queueMs), fmtMs(t.maxMs)])]));
  out.push('', 'FAILS MOST  test files by runs they failed in (real-app and picture tiers only; the proof records no per-case result of the other tiers)');
  if (r.failsMost.length === 0) out.push('  no failures recorded in these runs');
  else out.push(pad([['  file', 'tier', 'runs', 'failures', 'flaky in a run', 'last', 'e.g.'], ...r.failsMost.map((f) => [`  ${f.file}`, f.tier, String(f.runs), String(f.failures), String(f.flakyInRun), f.lastAt.slice(0, 10), f.sampleTitle.slice(0, 60)])]));
  out.push('', `FLAKY   inside one run (rule F2: failed, then passed on retry): ${r.flaky.length === 0 ? 'none recorded' : ''}`);
  for (const f of r.flaky) out.push(`  ${f.count}x  ${f.file}${f.project ? ` [${f.project}]` : ''} › ${f.title.slice(0, 80)}`);
  out.push('        across runs on one tree (F1) and under load (F3): not answered in S1');
  const b = r.bugs;
  out.push('', `BUGS    ${b.total} bugs. Found by: ${[...new Set(b.counts.map((x) => x.source))].map((s) => `${s} ${b.counts.filter((x) => x.source === s).reduce((a, x) => a + x.count, 0)}`).join(', ')}`);
  out.push(`        escaped every tier (owner, user, agent; product): ${b.escapedTotal}${b.escapedBySeverity.length ? ` (${b.escapedBySeverity.map((s) => `${s.severity} ${s.count}`).join(', ')})` : ''}; catches with no bug file: not answered in S1`);
  out.push('', 'GIT');
  if ('notComputed' in r.git) out.push(`  not computed: ${r.git.notComputed}`);
  else {
    const g = r.git;
    out.push(`  ${g.commits} commits on ${g.ref}${g.since ? ` since ${g.since.slice(0, 10)}` : ''} (${g.repo}); commits of type test: ${g.testCommits}${g.testShare !== null ? ` (${Math.round(g.testShare * 100)} %)` : ''}`);
    out.push(`  picture writes: ${n(g.pictureWrites)} in ${g.pictureCommits} commits; ${g.picturesNoProduct} commits changed pictures and no product path (${g.picturesNoProductParentHasProduct} of them follow a commit that changed product)`);
    out.push(`  (${g.note})`);
  }
  out.push('', 'FEEDBACK  a failed run\'s own time to its first red, by level (commit to first red: not answered in S1)');
  if (r.feedback.length === 0) out.push('  no failed runs');
  for (const f of r.feedback) out.push(`  ${f.level}: ${f.medianToFirstRedMs === null ? 'no time recorded' : `median ${fmtMs(f.medianToFirstRedMs)} to the first red over ${f.redRuns} red runs`}`);
  out.push('', 'NOT ANSWERED IN S1 (no number is printed for these, zero or otherwise)');
  for (const x of r.notAnswered) out.push(`  - ${x.what}: ${x.why}`);
  return out.join('\n');
}

/** `7d`, `12h`, a date (`2026-12-01`) or a full ISO time, as an ISO time; or the reason it is not one. */
export function parseSince(v: string, now = Date.now()): { iso: string } | { error: string } {
  const rel = /^(\d{1,4})([dh])$/.exec(v);
  if (rel) return { iso: new Date(now - Number(rel[1]) * (rel[2] === 'd' ? 86_400_000 : 3_600_000)).toISOString() };
  if (/^\d{4}-\d{2}-\d{2}$/.test(v) || /^\d{4}-\d{2}-\d{2}T[\d:.]+Z?$/.test(v)) {
    const t = Date.parse(v.length === 10 ? `${v}T00:00:00.000Z` : v.endsWith('Z') ? v : `${v}Z`);
    if (Number.isFinite(t)) return { iso: new Date(t).toISOString() };
  }
  return { error: `--since "${v.slice(0, 40)}" is not a time: use 7d, 12h, 2026-12-01 or 2026-12-01T10:00:00Z` };
}

/** `<run>`: `machine/runId`, or a run id (or a prefix of one) on any machine. */
export const splitRun = (v: string): { machine: string | null; runId: string } => {
  const i = v.indexOf('/');
  return i > 0 ? { machine: v.slice(0, i), runId: v.slice(i + 1) } : { machine: null, runId: v };
};
