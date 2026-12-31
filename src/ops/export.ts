// The whole graph as text, for git and for a restore: one JSON line per node and per edge, in a fixed order, so that two
// exports of the same graph are the same bytes and a diff shows only what changed.
//
//   {"k":"node","labels":["Item","Record"],"id":"I-001","props":{...}}
//   {"k":"edge","type":"IN_RELEASE","from":{"label":"Item","id":"I-001"},"to":{"label":"Release","id":"0.8.0"},"props":{...}}
//
// A node is named by (its first label that is not Record, its id): a work slug may equal a release id. Property values
// keep their type: an integer is {"$int":"5"}, a float with no fraction is {"$float":"1"}, a DateTime is
// {"$datetime":"2026-12-24T18:00:00.000000000Z"}; strings, booleans, other numbers and lists are themselves.
// Left out, because they change with no change of the data: Counter.lock, Bug.syncedAt, Bug.syncRun and the times and
// problem texts the server keeps on the Meta node. No password and nothing from .secrets is ever read here.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import neo4j, { type Driver } from 'neo4j-driver';
import { runOne, withReadRaw } from '../db/access.ts';
import { CACHE_EDGES, CACHE_LABELS, OBSERVATION_LABELS } from '../lib/cache-types.ts';
import { recordsInText } from '../db/home-marker.ts';
import { MARK_QUERY, markOfRow, ownMarkProblem, type HomeMarker } from '../db/ownership.ts';

const SKIP: Record<string, (k: string) => boolean> = {
  Counter: (k) => k === 'lock',
  // the proof that the gate read this record's file in the last import: a cache's own bookkeeping, rebuilt by the next import
  Research: (k) => k === 'readKey',
  Bug: (k) => k === 'syncedAt' || k === 'syncRun',
  // dataHome / dataHomeId: which data home the database belongs to (db:adopt, N-3): a fact of this machine, never carried by a restore
  Meta: (k) => k.endsWith('At') || k === 'exportProblem' || k === 'backupProblem' || k === 'dataHome' || k === 'dataHomeId',
};

export function encodeValue(v: unknown): unknown {
  if (neo4j.isInt(v)) return { $int: v.toString() };
  if (neo4j.isDateTime(v)) return { $datetime: v.toString() };
  if (typeof v === 'number') return Number.isInteger(v) || !Number.isFinite(v) ? { $float: String(v) } : v;
  if (typeof v === 'string' || typeof v === 'boolean') return v;
  if (Array.isArray(v)) return v.map(encodeValue);
  throw new Error(`a property of a type the export does not know (${Object.prototype.toString.call(v)})`);
}

const sortedProps = (p: Record<string, unknown>, skip: (k: string) => boolean): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(p).sort()) {
    if (p[k] === null || p[k] === undefined || skip(k)) continue;
    out[k] = encodeValue(p[k]);
  }
  return out;
};

const primary = (labels: string[]): string => labels.filter((l) => l !== 'Record').sort()[0] ?? 'Record';

export interface ExportResult {
  nodes: number;
  edges: number;
  bytes: number;
  path: string;
  /** false = the file already held exactly this text */
  changed: boolean;
  text: string;
}

/** The text of the export (read in one transaction, so it is one moment of the graph). */
export async function exportText(driver: Driver): Promise<{ text: string; nodes: number; edges: number; records: number; mark: HomeMarker | null }> {
  {
    const { nodes, edges, mark } = await withReadRaw(driver, async (q) => {
      // R3-5: whose database this is, read in the same transaction as the graph (one moment, one connection)
      const mark = markOfRow((await q(MARK_QUERY))[0]);
      // the cache (commits, files, packages ...: what git and the registry say) is rebuilt from git and the project files by the sync, so it is not exported
      // observations (test runs) are not exported either (D3): they are rebuilt from the archived run files. By label only: RAN_FOR and OF_PROJECT also join records.
      const cache = { cache: [...CACHE_LABELS, ...OBSERVATION_LABELS], cacheEdges: [...CACHE_EDGES] };
      const n = await q(`MATCH (n) WHERE none(l IN labels(n) WHERE l IN $cache) RETURN labels(n) AS labels, properties(n) AS p`, cache);
      const e = await q(
        `MATCH (a)-[r]->(b) WHERE none(l IN labels(a) WHERE l IN $cache) AND none(l IN labels(b) WHERE l IN $cache) AND NOT type(r) IN $cacheEdges
         RETURN type(r) AS t, labels(a) AS la, a.id AS aid, labels(b) AS lb, b.id AS bid, properties(r) AS p`,
        cache,
      );
      return { nodes: n, edges: e, mark };
    });
    const nodeLines: { sort: string; line: string }[] = [];
    let records = 0;
    for (const r of nodes) {
      const labels = (r.get('labels') as string[]).slice().sort();
      if (labels.includes('Record')) records++;
      const p = r.get('p') as Record<string, unknown>;
      const label = primary(labels);
      const id = p['id'];
      if (typeof id !== 'string') throw new Error(`a ${label} node has no text id: the export names every node by its id`);
      const line = JSON.stringify({ k: 'node', labels, id, props: sortedProps(p, SKIP[label] ?? (() => false)) });
      nodeLines.push({ sort: `${label}\u0000${id}`, line });
    }
    const edgeLines: { sort: string; line: string }[] = [];
    for (const r of edges) {
      const t = r.get('t') as string;
      const fromLabel = primary(r.get('la') as string[]);
      const toLabel = primary(r.get('lb') as string[]);
      const aid = r.get('aid') as unknown;
      const bid = r.get('bid') as unknown;
      if (typeof aid !== 'string' || typeof bid !== 'string') throw new Error(`an edge ${t} joins a node that has no text id`);
      const props = sortedProps(r.get('p') as Record<string, unknown>, () => false);
      const line = JSON.stringify({ k: 'edge', type: t, from: { label: fromLabel, id: aid }, to: { label: toLabel, id: bid }, props });
      edgeLines.push({ sort: `${t}\u0000${fromLabel}\u0000${aid}\u0000${toLabel}\u0000${bid}\u0000${JSON.stringify(props)}`, line });
    }
    const cmp = (a: { sort: string }, b: { sort: string }): number => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0);
    nodeLines.sort(cmp);
    edgeLines.sort(cmp);
    const all = [...nodeLines, ...edgeLines].map((l) => l.line);
    return { text: all.length ? `${all.join('\n')}\n` : '', nodes: nodeLines.length, edges: edgeLines.length, records, mark };
  }
}

export interface ExportOptions {
  /** R3-5: the data home being exported: the database's mark must be this data home's, or nothing is written. null: no check (tests only). */
  homeDir: string | null;
  setMeta?: boolean;
  /** R3-5: refuse when the records fall by more than this percent since the last export (the setting export_shrink_max_percent, default 50). */
  maxShrinkPercent?: number;
  /** R3-5: the fall is meant (`dragsilk export --allow-shrink`). */
  allowShrink?: boolean;
}

export const DEFAULT_SHRINK_PERCENT = 50;

/** Write the export to `path` (only when the text differs) and, with `setMeta`, note the time on the Meta node. */
export async function exportGraph(driver: Driver, path: string, opts: ExportOptions): Promise<ExportResult> {
  const { text, nodes, edges, records, mark } = await exportText(driver);
  if (opts.homeDir !== null) {
    const theirs = ownMarkProblem(mark, opts.homeDir, 'the database');
    if (theirs) throw new Error(`${theirs} The export was not written.`);
  }
  let old: string | null = null;
  try {
    old = readFileSync(path, 'utf8');
  } catch {
    /* first export */
  }
  // N-2, second line of defence: a new or wrong database (no records) never replaces an export that holds records; the first line is db:up and the server's start
  const had = old === null ? 0 : recordsInText(old);
  if (had > 0 && records === 0 && !opts.allowShrink) {
    throw new Error(`the database holds no records, but ${path} holds ${had}: the export was not replaced (an empty or wrong database would hide them). Check which database this data home uses (docs/move-to-data-home.md, pnpm db:adopt); to keep an empty graph on purpose, run dragsilk export --allow-shrink once.`);
  }
  // R3-5: a large fall is a wrong database far more often than a cleanup; the git history keeps the old export either way
  const max = opts.maxShrinkPercent ?? DEFAULT_SHRINK_PERCENT;
  const fall = had > 0 ? Math.round(((had - records) / had) * 100) : 0;
  if (fall > max && !opts.allowShrink) {
    throw new Error(`the database holds ${records} records, but ${path} held ${had} at the last export: a fall of ${fall}%, more than export_shrink_max_percent (${max}). The export was not replaced. Check which database this data home uses; if the records were removed on purpose, run dragsilk export --allow-shrink once.`);
  }
  const changed = old !== text;
  if (changed) {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, text);
    renameSync(tmp, path);
  }
  if (opts.setMeta !== false) {
    await runOne(driver, `MERGE (m:Meta {id: 'meta'}) SET m.lastExportAt = datetime(), m.exportProblem = null`);
  }
  return { nodes, edges, bytes: Buffer.byteLength(text), path, changed, text };
}
