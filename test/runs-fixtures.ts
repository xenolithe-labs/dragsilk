// Synthetic run format 1 fixtures shared by the run import tests (runs-archive, runs-raw, runs-rebuild, runs-limits, runs-report): an invented
// project (`acme-app`), invented ids, no project's tools. Everything is written into temp folders; nothing here reads a real report.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LoadedProfile } from '../src/profile/types.ts';
import { RUN_RECORD_FILE } from '../src/runs/record.ts';
import { TEST_CONFIG, reset, type Graph } from './graph/helper.ts';
import { tmp } from './helpers.ts';

export type Rec = Record<string, unknown>;

/** A format 1 record of a failed run with one stage that failed once, one that passed, and one attachment named `out.log`. */
export const runRecord = (id: string, over: Rec = {}): Rec => ({
  format: 1,
  run_id: id,
  tool: 'ci',
  level: 'merge',
  commit: 'b'.repeat(40),
  started_at: '2026-12-30T10:00:00.000Z',
  duration_ms: 9000,
  result: 'failed',
  failed_stage: 'unit',
  stages: [
    { stage: 'unit', tier: 'unit', status: 'failed', duration_ms: 5000, counts: { ran: 3, passed: 2, failed: 1, skipped: 0, flaky: 0 } },
    { stage: 'lint', tier: 'lint', status: 'passed', duration_ms: 1000 },
  ],
  failures: [{ stage: 'unit', tier: 'unit', file: 'src/a.test.ts', title: 'adds', outcome: 'failed', error_line: 'expected 2, got 3', attempt: 1 }],
  attachments: [{ name: 'out.log', kind: 'log' }],
  ...over,
});

/** Write `<inbox>/<machine>/<id>/dragsilk-run.json` and the attachment `out.log` (more files in `extra`). Returns the run folder. */
export function putRun(inbox: string, machine: string, id: string, rec: Rec = runRecord(id), extra: Record<string, string | Buffer> = { 'out.log': 'log text\n' }): string {
  const dir = join(inbox, machine, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, RUN_RECORD_FILE), JSON.stringify(rec));
  for (const [n, c] of Object.entries(extra)) writeFileSync(join(dir, n), c);
  return dir;
}

/** An inbox with one folder per `[machine, id]`. */
export function inboxWith(items: [machine: string, id: string][]): string {
  const inbox = tmp('runs-inbox-');
  for (const [m, id] of items) putRun(inbox, m, id);
  return inbox;
}

/** The app of a test: the inbox and (unless `runsDir` is null) a fresh archive folder, both under the temp dir. */
export const appOf = (g: Graph, inbox: string, over: Record<string, unknown> = {}, runsDir: string | null = join(tmp('runs-archive-'), 'runs')): Graph['app'] => ({
  ...g.app,
  config: { ...TEST_CONFIG, runs_inbox: inbox, ...over },
  runsDir,
});

/** An empty graph with the project the runs belong to. */
export async function freshGraph(g: Graph): Promise<void> {
  await reset(g.driver);
  await g.cypher(`CREATE (:Project {id: 'acme-app', title: 'acme-app', status: 'active', position: 1})`);
}

const OBSERVED = ['Run', 'StageResult', 'Failure', 'Test', 'Machine', 'Tier', 'RunFile'];
/** Every observation as sorted text lines (nodes and edges), without the times of the import itself: two equal graphs give equal lists. */
export async function observations(g: Graph): Promise<string[]> {
  const nodes = await g.cypher(`MATCH (n) WHERE any(l IN labels(n) WHERE l IN $labels) RETURN labels(n)[0] AS l, properties(n) AS p`, { labels: OBSERVED });
  const edges = await g.cypher(`MATCH (a)-[r]->(b) WHERE any(l IN labels(a) WHERE l IN $labels) RETURN type(r) AS t, a.id AS a, b.id AS b`, { labels: OBSERVED });
  return [
    ...nodes.map((r) => {
      const { importedAt: _i, seenAt: _s, fingerprint: _f, ...p } = r['p'] as Record<string, unknown>;
      void _i; void _s; void _f;
      return `${String(r['l'])} ${JSON.stringify(Object.fromEntries(Object.entries(p).sort()))}`;
    }),
    ...edges.map((e) => `EDGE ${String(e['t'])} ${String(e['a'])} ${String(e['b'])}`),
  ].sort();
}

export const runCount = async (g: Graph): Promise<number> => Number((await g.cypher(`MATCH (r:Run) RETURN count(r) AS n`))[0]!['n']);

/** A profile with a run tier table (what `sources.runs.tiers` holds), built by hand. */
export function profileWithTiers(tiers: { name: string; level: string; test: boolean; paths?: string[] }[]): LoadedProfile {
  return {
    id: 'acme-app', dir: '/x', file: '/x/project.json', sha256: '0'.repeat(64),
    profile: { format: 1, id: 'acme-app', repos: [], commit: {}, sources: { runs: { tiers } } } as unknown as LoadedProfile['profile'],
  };
}
