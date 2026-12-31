// `dragsilk tests report` (test knowledge S1; design 4.2): one page that answers what the run records and git can answer today, and says,
// line by line, what it cannot answer yet. An empty window prints "no runs", never zeros. Every number that is computed by a rule
// names the rule; nothing here is stored, and nothing writes.
import { sourceRepoOf } from '../profile/compile.ts';
import { referenceBranchOf } from '../profile/lines.ts';
import { repoRoot } from '../env.ts';
import { commitType } from '../git/commits.ts';
import { GitRepo, GitError } from '../git/run.ts';
import { read, type App } from '../graph/core.ts';
import type { Row, Tx } from '../graph/tx.ts';
import { asOf, checkSince, FAILED_RESULTS, settling, type AsOf, type CauseOut } from './read.ts';
import { NO_TIER_TABLE, classOfPath, runsProfileOf, tierOfTestFile, tiersWithPathRule, type RunsProfile, type TierSpec } from './tiers.ts';
import { CAUSE_CLASSES } from './types.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const num = (v: unknown): number | null => (v == null ? null : Number(v));

const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
};

// ───────────── bugs found by (from the bug nodes as they are) ─────────────

export interface BugsFoundBy {
  since: string | null;
  counts: { source: string; severity: string; kind: string; count: number }[];
  total: number;
  escaped: { id: string; severity: string; source: string; area: string | null; title: string }[];
  escapedTotal: number;
  escapedBySeverity: { severity: string; count: number }[];
  notAnswered: string[];
}
export const ESCAPED_SOURCES = ['owner', 'user', 'agent'];

export async function bugsFoundBy(app: App, since: string | null, project: string | null = null): Promise<BugsFoundBy> {
  const s = checkSince(since);
  return read(app, (tx) => bugsFoundByTx(tx, s ? s.slice(0, 10) : null, project));
}
export async function bugsFoundByTx(tx: Tx, since: string | null, project: string | null = null): Promise<BugsFoundBy> {
  const counts = (await tx.all(
    `MATCH (b:Bug) WHERE coalesce(b.gone, false) = false AND ($since IS NULL OR b.found >= $since) AND ($project IS NULL OR EXISTS { MATCH (b)-[:OF_PROJECT]->(:Project {id: $project}) }) RETURN coalesce(b.source, 'not stated') AS source, coalesce(b.effectiveSeverity, b.severity, 'unknown') AS severity, coalesce(b.kind, 'not stated') AS kind, count(*) AS n ORDER BY source, severity, kind`,
    { since, project },
  )).map((r) => ({ source: str(r['source']), severity: str(r['severity']), kind: str(r['kind']), count: Number(r['n']) }));
  const esc = await tx.all(
    `MATCH (b:Bug) WHERE coalesce(b.gone, false) = false AND ($since IS NULL OR b.found >= $since) AND ($project IS NULL OR EXISTS { MATCH (b)-[:OF_PROJECT]->(:Project {id: $project}) }) AND b.source IN $src AND b.kind = 'product' RETURN b.id AS id, coalesce(b.effectiveSeverity, b.severity, 'unknown') AS severity, b.source AS source, b.area AS area, b.title AS title ORDER BY b.found DESC, b.id LIMIT 50`,
    { since, project, src: ESCAPED_SOURCES },
  );
  const escCount = await tx.all(`MATCH (b:Bug) WHERE coalesce(b.gone, false) = false AND ($since IS NULL OR b.found >= $since) AND ($project IS NULL OR EXISTS { MATCH (b)-[:OF_PROJECT]->(:Project {id: $project}) }) AND b.source IN $src AND b.kind = 'product' RETURN coalesce(b.effectiveSeverity, b.severity, 'unknown') AS severity, count(*) AS n ORDER BY n DESC`, { since, project, src: ESCAPED_SOURCES });
  return {
    since,
    counts,
    total: counts.reduce((s, c) => s + c.count, 0),
    escaped: esc.map((r) => ({ id: str(r['id']), severity: str(r['severity']), source: str(r['source']), area: r['area'] == null ? null : str(r['area']), title: str(r['title']) })),
    escapedTotal: escCount.reduce((s, r) => s + Number(r['n']), 0),
    escapedBySeverity: escCount.map((r) => ({ severity: str(r['severity']), count: Number(r['n']) })),
    notAnswered: [
      'catches with no bug file (rule C1: a test went red, product code changed, the test did not): needs per-run file lists and git pairs, S3',
      'which tier or test found a logged bug: the bug file has only source (test, e2e, ...); decision D7 (found_by) is open',
    ],
  };
}

// ───────────── git lines ─────────────

export interface GitLines {
  repo: string;
  ref: string;
  since: string | null;
  commits: number;
  testCommits: number;
  testShare: number | null;
  pictureWrites: number;
  pictureCommits: number;
  picturesNoProduct: number;
  picturesNoProductParentHasProduct: number;
  note: string;
}
export interface GitLinesFailed {
  notComputed: string;
}

/** Parse `git log --name-status` printed with the marker format of `gitLines`. Exported for the test. */
export function parseNameStatus(out: string): { sha: string; parent: string | null; subject: string; paths: { status: string; path: string }[] }[] {
  const commits: { sha: string; parent: string | null; subject: string; paths: { status: string; path: string }[] }[] = [];
  let cur: (typeof commits)[number] | null = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('\u0001')) {
      const [sha, parents, subject] = line.slice(1).split('\u0002');
      cur = { sha: sha ?? '', parent: (parents ?? '').split(' ')[0] || null, subject: subject ?? '', paths: [] };
      commits.push(cur);
    } else if (cur && line.includes('\t')) {
      const [status, ...rest] = line.split('\t');
      cur.paths.push({ status: status ?? '', path: rest.join('\t') });
    }
  }
  return commits;
}

/** The git lines of the report (design 3.8, 5.1 item 5): computed, never stored. The rules are in `classOfPath` (tier by path rule). */
export async function gitLines(repo: GitRepo, ref: string, since: string | null, rp: RunsProfile): Promise<GitLines | GitLinesFailed> {
  try {
    const tip = (await repo.resolveRef(ref)) ?? (await repo.resolveRef('HEAD'));
    if (!tip) return { notComputed: `the repository ${repo.name} has no ${ref} and no HEAD` };
    const args = ['log', tip, '--no-merges', '--no-renames', '--name-status', '--format=%x01%H%x02%P%x02%s', ...(since ? [`--since=${since}`] : [])];
    const commits = parseNameStatus(await repo.run(args, { timeoutMs: 180_000, maxBytes: 256 * 1024 * 1024 }));
    const hasProduct = new Map<string, boolean>();
    let testCommits = 0, pictureWrites = 0, pictureCommits = 0, alone = 0, aloneParent = 0;
    for (const c of commits) hasProduct.set(c.sha, c.paths.some((p) => classOfPath(p.path, rp) === 'product'));
    for (const c of commits) {
      if (commitType(c.subject) === 'test') testCommits++;
      const pics = c.paths.filter((p) => classOfPath(p.path, rp) === 'baseline' && p.status !== 'D').length;
      pictureWrites += pics;
      if (c.paths.some((p) => classOfPath(p.path, rp) === 'baseline')) {
        pictureCommits++;
        if (!hasProduct.get(c.sha)) {
          alone++;
          if (c.parent && hasProduct.get(c.parent)) aloneParent++;
        }
      }
    }
    return {
      repo: repo.name, ref, since, commits: commits.length, testCommits, testShare: commits.length ? testCommits / commits.length : null,
      pictureWrites, pictureCommits, picturesNoProduct: alone, picturesNoProductParentHasProduct: aloneParent,
      note: 'merge commits are not counted; "product" and "picture" are by path rule (the profile, sources.runs); "the parent" is the first parent of the commit',
    };
  } catch (e) {
    return { notComputed: e instanceof GitError ? e.message : e instanceof Error ? e.message : String(e) };
  }
}

/** Test files per tier at `ref`, by path rule (design 5.1 item 6). */
export async function filesPerTier(repo: GitRepo, ref: string, tiers: readonly TierSpec[]): Promise<{ ref: string; counts: Map<string, number> } | { notComputed: string }> {
  try {
    const tip = (await repo.resolveRef(ref)) ?? (await repo.resolveRef('HEAD'));
    if (!tip) return { notComputed: `the repository ${repo.name} has no ${ref} and no HEAD` };
    const out = await repo.run(['ls-tree', '-r', '--name-only', '-z', tip], { timeoutMs: 120_000, maxBytes: 256 * 1024 * 1024 });
    const counts = new Map<string, number>();
    for (const p of out.split('\0')) {
      const t = p ? tierOfTestFile(p, tiers) : null;
      if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return { ref, counts };
  } catch (e) {
    return { notComputed: e instanceof Error ? e.message : String(e) };
  }
}

// ───────────── the report ─────────────

export interface TierRow {
  tier: string;
  test: boolean;
  files: number | null;
  cases: number | null;
  casesRunAt: string | null;
  seconds: number | null;
  secondsRunAt: string | null;
  lastWholeGreen: { runId: string; machine: string; commit: string | null; tree: string | null; at: string } | null;
  lastRunStatus: string | null;
}
export interface Report {
  asOf: AsOf;
  since: string | null;
  windowRuns: number;
  /** Runs in the window that a person voided: in no table below but CAUSES. */
  voided: number;
  size: TierRow[];
  sizeNote: string;
  runs: { level: string; runs: number; green: number; red: number; killed: number; running: number; wallMs: number }[];
  causes: { redOrKilled: number; byClass: Record<string, number>; notClassified: number };
  /** Runs of one tool and level on one commit more than once: a hint of reruns (the tree is not in a proof record, so "same tree" cannot be said). */
  repeats: { tool: string; level: string; commit: string; runs: number; failedBefore: number; laterWallMs: number }[];
  time: { stage: string; tier: string; runs: number; totalMs: number; queueMs: number; maxMs: number }[];
  failsMost: { file: string; tier: string; failures: number; runs: number; flakyInRun: number; lastAt: string; sampleTitle: string; signatures: number }[];
  flaky: { file: string; title: string; project: string; count: number }[];
  bugs: BugsFoundBy;
  git: GitLines | GitLinesFailed;
  feedback: { level: string; redRuns: number; medianToFirstRedMs: number | null; medianQueueMs: number | null }[];
  notAnswered: { what: string; why: string }[];
  message: string | null;
}

/** What S1 cannot answer, in the order of the report (design 4.2). Printed under the report and in `--json`: never a zero in their place. */
export const NOT_ANSWERED_S1: { what: string; why: string }[] = [
  { what: 'rerun time by tree, and time per release', why: 'proof runs do not record the tree, and release membership needs git ancestry: S3. Runs that repeat a commit are listed under REPEATS as a hint, not as rerun time' },
  { what: 'suggested causes', why: 'the tracker suggests nothing yet; every failed run is "not classified" until a person classes it: S3' },
  { what: 'flaky across runs (rules F1 and F3)', why: 'needs per-test results of passing runs: S2. Only flakes inside one run (F2) are shown' },
  { what: 'cases and failures of the tiers that write stage lines only', why: 'no per-case file exists for them today; the run records stage lines only' },
  { what: 'candidates to cut (never failed and slow)', why: 'needs runs per test file: S2/S3. Shown for no tier' },
  { what: 'held tests (fixme, fail, flaky-skip) and tests that never ran', why: 'needs the tests manifest (P16): S2' },
  { what: 'catches (a test found a product bug)', why: 'needs red-to-green pairs and the files each run changed: S3' },
  { what: 'feedback time from commit to first red', why: 'needs the commit time of each run and the first run that included it: S3. Only the run\'s own time to its first red is shown' },
];

interface StageRow {
  runKey: string;
  runId: string;
  machine: string;
  level: string;
  startedAt: string;
  commit: string | null;
  tree: string | null;
  narrowed: string[];
  result: string;
  stage: string;
  tier: string;
  status: string;
  durationMs: number | null;
  queueMs: number | null;
  ran: number | null;
}

/** The git lines are read from a log of the whole history: asked again within a minute they are not read again. */
const gitCache = new Map<string, { at: number; value: Promise<unknown> }>();
function cached<T>(key: string, make: () => Promise<T>): Promise<T> {
  const hit = gitCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.value as Promise<T>;
  const value = make();
  gitCache.set(key, { at: Date.now(), value });
  if (gitCache.size > 20) gitCache.delete(gitCache.keys().next().value as string);
  void value.catch(() => gitCache.delete(key));
  return value;
}

export async function testsReport(app: App, o0: { since: string | null }): Promise<Report> {
  const checked = checkSince(o0.since);
  const o = { since: checked === null ? null : checked.length === 10 ? `${checked}T00:00:00.000Z` : checked };
  const repoSetting = sourceRepoOf(app, 'runs');
  const ref = referenceBranchOf(app.config, repoSetting);
  const repo = repoSetting ? new GitRepo(repoSetting.name, repoSetting.path) : null;
  const rp = runsProfileOf(app);
  const rpKey = JSON.stringify(rp);
  // git first (it does not hold a database transaction open)
  const git = repo ? await cached(`git\u0000${repo.path}\u0000${ref}\u0000${o.since}\u0000${rpKey}`, () => gitLines(repo, ref, o.since, rp)) : { notComputed: 'no repository in the settings (repos; runs_repo names the one the runs are of), so git has nothing to read' };
  const files = repo ? await cached(`files\u0000${repo.path}\u0000${ref}\u0000${rpKey}`, () => filesPerTier(repo, ref, rp.tiers)) : { notComputed: 'no repository in the settings (repos; runs_repo names the one the runs are of)' };
  return read(app, async (tx) => {
    const a = await asOf(app, tx);
    const bugs = await bugsFoundByTx(tx, o.since ? o.since.slice(0, 10) : null);
    const since = o.since;
    const allRuns = (await tx.all(`MATCH (r:Run) RETURN properties(r) AS r ORDER BY r.startedAt DESC`)).map((x) => x['r'] as Row);
    // causes
    const causeRows = new Map<string, CauseOut[]>();
    for (const x of await tx.all(`MATCH (j:Judgement {kind: 'run-cause'}) RETURN properties(j) AS p`)) {
      const p = x['p'] as Row;
      const k = `${str(p['machine'])}/${str(p['runId'])}`;
      (causeRows.get(k) ?? causeRows.set(k, []).get(k)!).push({ class: str(p['class']), scope: '', stage: p['stage'] == null ? null : str(p['stage']), signature: p['signature'] == null ? null : str(p['signature']), bug: null, note: null, by: '', at: '' });
    }
    const settle = (r: Row): CauseOut | null => settling({ failedStage: r['failedStage'] == null ? null : str(r['failedStage']) }, causeRows.get(str(r['id'])) ?? []);
    // a voided run does not count: it is in no table but the CAUSES line, and the report says how many it left out
    const voidedKeys = new Set(allRuns.filter((r) => settle(r)?.class === 'voided').map((r) => str(r['id'])));
    const inWindow0 = allRuns.filter((r) => since === null || str(r['startedAt']) >= since);
    const runRows = inWindow0.filter((r) => !voidedKeys.has(str(r['id'])));
    const voidedInWindow = inWindow0.length - runRows.length;
    const byClass: Record<string, number> = Object.fromEntries(CAUSE_CLASSES.map((c) => [c, 0]));
    let red = 0, notClassified = 0;
    for (const r of inWindow0) {
      if (!FAILED_RESULTS.includes(str(r['result']))) continue;
      red++;
      const c = settle(r);
      if (c) byClass[c.class] = (byClass[c.class] ?? 0) + 1;
      else notClassified++;
    }
    // runs that repeat a commit (same tool, level and commit): a hint of reruns, oldest first
    const groups = new Map<string, Row[]>();
    for (const r of runRows) {
      if (r['commit'] == null) continue;
      const k = `${str(r['tool'])}\u0000${str(r['level'])}\u0000${str(r['commit'])}`;
      (groups.get(k) ?? groups.set(k, []).get(k)!).push(r);
    }
    const repeats: Report['repeats'] = [...groups.values()].filter((g) => g.length > 1).map((g) => {
      const sorted = [...g].sort((x, y) => (str(x['startedAt']) < str(y['startedAt']) ? -1 : 1));
      return { tool: str(sorted[0]!['tool']), level: str(sorted[0]!['level']), commit: str(sorted[0]!['commit']), runs: sorted.length, failedBefore: sorted.slice(0, -1).filter((x) => FAILED_RESULTS.includes(str(x['result']))).length, laterWallMs: sorted.slice(1).reduce((a, x) => a + (num(x['durationMs']) ?? 0), 0) };
    }).sort((x, y) => y.laterWallMs - x.laterWallMs);
    // runs by level
    const levels = new Map<string, Report['runs'][number]>();
    for (const r of runRows) {
      const level = str(r['level']);
      const l = levels.get(level) ?? { level, runs: 0, green: 0, red: 0, killed: 0, running: 0, wallMs: 0 };
      levels.set(level, l);
      l.runs++;
      const res = str(r['result']);
      if (res === 'passed') l.green++;
      else if (res === 'failed') l.red++;
      else if (res === 'killed' || res === 'crashed') l.killed++;
      else l.running++;
      l.wallMs += num(r['durationMs']) ?? 0;
    }
    // stages (all runs, for the size rows; the window for the time rows)
    const stageRows: StageRow[] = (await tx.all(
      `MATCH (s:StageResult)-[:PART_OF]->(r:Run) RETURN r.id AS runKey, r.runId AS runId, r.machine AS machine, r.level AS level, r.startedAt AS startedAt, r.commit AS commit, r.tree AS tree, r.narrowed AS narrowed, r.result AS result,
              s.stage AS stage, s.tier AS tier, s.status AS status, s.durationMs AS durationMs, s.queueMs AS queueMs, CASE WHEN s.countsRecorded = true THEN s.ran ELSE null END AS ran`,
    )).map((x) => ({ runKey: str(x['runKey']), runId: str(x['runId']), machine: str(x['machine']), level: str(x['level']), startedAt: str(x['startedAt']), commit: x['commit'] == null ? null : str(x['commit']), tree: x['tree'] == null ? null : str(x['tree']), narrowed: ((x['narrowed'] as unknown[] | null) ?? []).map(str), result: str(x['result']), stage: str(x['stage']), tier: str(x['tier']), status: str(x['status']), durationMs: num(x['durationMs']), queueMs: num(x['queueMs']), ran: num(x['ran']) }));
    const liveStages = stageRows.filter((s) => !voidedKeys.has(s.runKey));
    const withRule = tiersWithPathRule(rp.tiers);
    const size: TierRow[] = rp.tiers.map((t) => {
      const ofTier = liveStages.filter((s) => s.tier === t.name);
      const mine = ofTier.filter((s) => s.status === 'passed' || s.status === 'failed').sort((x, y) => (x.startedAt < y.startedAt ? 1 : -1));
      const perRun = new Map<string, StageRow[]>();
      for (const s of mine) (perRun.get(s.runKey) ?? perRun.set(s.runKey, []).get(s.runKey)!).push(s);
      const withCases = [...perRun.values()].find((g) => g.some((s) => s.ran !== null && s.ran > 0));
      const withSeconds = [...perRun.values()].find((g) => g.some((s) => s.durationMs !== null));
      // a whole green run: the run passed, was not narrowed, and EVERY stage of the tier in it passed (a skipped, killed or unfinished one is not green)
      const everyOfTier = new Map<string, StageRow[]>();
      for (const s of ofTier) (everyOfTier.get(s.runKey) ?? everyOfTier.set(s.runKey, []).get(s.runKey)!).push(s);
      const whole = [...everyOfTier.values()].sort((x, y) => (x[0]!.startedAt < y[0]!.startedAt ? 1 : -1)).find((g) => g[0]!.result === 'passed' && g[0]!.narrowed.length === 0 && g.every((s) => s.status === 'passed'));
      const last = [...perRun.values()][0];
      const fileCount = 'counts' in files && withRule.includes(t.name) ? (files.counts.get(t.name) ?? 0) : null;
      return {
        tier: t.name,
        test: t.test,
        files: fileCount,
        cases: withCases ? withCases.reduce((s, x) => s + (x.ran ?? 0), 0) : null,
        casesRunAt: withCases ? withCases[0]!.startedAt : null,
        seconds: withSeconds ? Math.round(withSeconds.reduce((s, x) => s + (x.durationMs ?? 0), 0) / 1000) : null,
        secondsRunAt: withSeconds ? withSeconds[0]!.startedAt : null,
        lastWholeGreen: whole ? { runId: whole[0]!.runId, machine: whole[0]!.machine, commit: whole[0]!.commit, tree: whole[0]!.tree, at: whole[0]!.startedAt } : null,
        lastRunStatus: last ? (last.some((s) => s.status === 'failed') ? 'failed' : 'passed') : null,
      };
    }).filter((r) => r.files !== null || r.cases !== null || r.seconds !== null || r.lastRunStatus !== null);
    // time per stage in the window
    const inWindow = new Set(runRows.map((r) => str(r['id'])));
    const timeBy = new Map<string, Report['time'][number]>();
    for (const s of stageRows) {
      if (!inWindow.has(s.runKey) || s.durationMs === null) continue;
      const k = `${s.stage}\u0000${s.tier}`;
      const t = timeBy.get(k) ?? { stage: s.stage, tier: s.tier, runs: 0, totalMs: 0, queueMs: 0, maxMs: 0 };
      timeBy.set(k, t);
      t.runs++;
      t.totalMs += s.durationMs;
      t.queueMs += s.queueMs ?? 0;
      t.maxMs = Math.max(t.maxMs, s.durationMs);
    }
    // failures
    const fails = await tx.all(
      `MATCH (f:Failure) MATCH (r:Run {id: f.runKey}) WHERE ($since IS NULL OR r.startedAt >= $since) AND NOT f.runKey IN $voided
       RETURN f.file AS file, f.tier AS tier, f.title AS title, f.project AS project, f.outcome AS outcome, f.signature AS sig, f.runKey AS runKey, f.at AS at, f.testKey AS testKey`,
      { since, voided: [...voidedKeys] },
    );
    const byFile = new Map<string, { file: string; tier: string; failures: number; runs: Set<string>; flaky: number; lastAt: string; title: string; sigs: Set<string> }>();
    const flakyBy = new Map<string, { file: string; title: string; project: string; count: number }>();
    for (const f of fails) {
      const file = str(f['file']);
      const e = byFile.get(file) ?? { file, tier: str(f['tier']), failures: 0, runs: new Set<string>(), flaky: 0, lastAt: '', title: str(f['title']), sigs: new Set<string>() };
      byFile.set(file, e);
      e.failures++;
      e.runs.add(str(f['runKey']));
      e.sigs.add(str(f['sig']));
      if (str(f['outcome']) === 'flaky') e.flaky++;
      if (str(f['at']) > e.lastAt) e.lastAt = str(f['at']);
      if (str(f['outcome']) === 'flaky') {
        const k = `${file}\u0000${str(f['title'])}\u0000${str(f['project'])}`;
        const fl = flakyBy.get(k) ?? { file, title: str(f['title']), project: str(f['project']), count: 0 };
        flakyBy.set(k, fl);
        fl.count++;
      }
    }
    // feedback: the run's own time to its first red
    const fb = new Map<string, { level: string; ttf: number[]; queue: number[] }>();
    for (const r of runRows) {
      if (!FAILED_RESULTS.includes(str(r['result']))) continue;
      const level = str(r['level']);
      const e = fb.get(level) ?? { level, ttf: [], queue: [] };
      fb.set(level, e);
      const t = num(r['timeToFirstFailureMs']);
      if (t !== null) e.ttf.push(t);
    }
    for (const s of stageRows) {
      if (!inWindow.has(s.runKey) || s.queueMs === null) continue;
      const e = fb.get(s.level) ?? { level: s.level, ttf: [], queue: [] };
      fb.set(s.level, e);
      e.queue.push(s.queueMs);
    }
    return {
      asOf: a,
      since,
      windowRuns: runRows.length,
      voided: voidedInWindow,
      size,
      sizeNote: `${rp.tiers.length === 0 ? `${NO_TIER_TABLE}: runs are shown without a tier table. ` : ''}files: by path rule (the tests manifest is not read yet), "-" = no path rule for that tier (Rust inline tests, contracts, dataset and perf specs are inside other counts); cases and seconds: from the newest run that recorded them (cases: real-app, dataset, perf and pictures only); "whole" = a run that was not narrowed (a proof run in mode affected never is: what its stages select is not in its record)`,
      runs: [...levels.values()].sort((x, y) => (x.level < y.level ? -1 : 1)),
      causes: { redOrKilled: red, byClass, notClassified },
      repeats,
      time: [...timeBy.values()].sort((x, y) => y.totalMs - x.totalMs).slice(0, 10),
      failsMost: [...byFile.values()].sort((x, y) => y.runs.size - x.runs.size || y.failures - x.failures || (x.file < y.file ? -1 : 1)).slice(0, 10).map((e) => ({ file: e.file, tier: e.tier, failures: e.failures, runs: e.runs.size, flakyInRun: e.flaky, lastAt: e.lastAt, sampleTitle: e.title, signatures: e.sigs.size })),
      flaky: [...flakyBy.values()].sort((x, y) => y.count - x.count).slice(0, 10),
      bugs,
      git,
      feedback: [...fb.values()].sort((x, y) => (x.level < y.level ? -1 : 1)).map((e) => ({ level: e.level, redRuns: e.ttf.length, medianToFirstRedMs: median(e.ttf), medianQueueMs: median(e.queue) })),
      notAnswered: NOT_ANSWERED_S1,
      message: a.runs === 0 ? 'no runs have been imported yet; the report below holds only what git and the bug files say' : runRows.length === 0 ? 'no runs in this window' : null,
    };
  });
}
