// `dragsilk restore-graph <file> --into <bolt url>`: load an export (src/ops/export.ts) into an EMPTY database: the
// constraints first, then the nodes, then the edges. A database that holds anything is refused untouched.
import { readFileSync } from 'node:fs';
import neo4j, { type Driver } from 'neo4j-driver';
import { readAuthFile } from '../db/auth.ts';
import { makeDriver } from '../db/driver.ts';
import { applyConstraints } from '../db/setup.ts';
import { withRead, withWrite } from '../db/access.ts';
import { createEdges, createNodes } from '../db/write.ts';

const BOLT_RE = /^(bolt|neo4j)(\+s|\+ssc)?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
const NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/;
const BATCH = 500;

const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})?(?:\[(.+)\])?$/;

export function decodeValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(decodeValue);
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o['$int'] === 'string') return neo4j.int(o['$int']);
    if (typeof o['$float'] === 'string') return Number(o['$float']);
    if (typeof o['$datetime'] === 'string') {
      const m = DATETIME_RE.exec(o['$datetime']);
      if (!m) throw new Error(`"${o['$datetime']}" is not a DateTime`);
      const nano = Number((m[7] ?? '').padEnd(9, '0') || '0');
      let offset = 0;
      if (m[8] && m[8] !== 'Z') {
        const sign = m[8].startsWith('-') ? -1 : 1;
        offset = sign * (Number(m[8].slice(1, 3)) * 3600 + Number(m[8].slice(4, 6)) * 60);
      }
      return new neo4j.types.DateTime(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), nano, m[9] ? undefined : offset, m[9]);
    }
    throw new Error('an object value the export does not use');
  }
  return v;
}

interface NodeLine {
  k: 'node';
  labels: string[];
  id: string;
  props: Record<string, unknown>;
}
interface EdgeLine {
  k: 'edge';
  type: string;
  from: { label: string; id: string };
  to: { label: string; id: string };
  props: Record<string, unknown>;
}

export interface RestoreResult {
  nodes: number;
  edges: number;
  byLabel: Record<string, number>;
  byType: Record<string, number>;
}

function parseExport(file: string): { nodes: NodeLine[]; edges: EdgeLine[] } {
  const nodes: NodeLine[] = [];
  const edges: EdgeLine[] = [];
  readFileSync(file, 'utf8').split('\n').forEach((l, i) => {
    if (!l.trim()) return;
    let o: NodeLine | EdgeLine;
    try {
      o = JSON.parse(l) as NodeLine | EdgeLine;
    } catch {
      throw new Error(`${file} line ${i + 1} is not JSON`);
    }
    if (o.k === 'node') {
      if (!o.labels.every((x) => NAME_RE.test(x))) throw new Error(`${file} line ${i + 1}: a label is not a plain name`);
      nodes.push(o);
    } else if (o.k === 'edge') {
      if (![o.type, o.from.label, o.to.label].every((x) => NAME_RE.test(x))) throw new Error(`${file} line ${i + 1}: an edge type or label is not a plain name`);
      edges.push(o);
    } else throw new Error(`${file} line ${i + 1}: neither a node nor an edge`);
  });
  return { nodes, edges };
}

const props = (p: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, decodeValue(v)]));

export async function restoreInto(driver: Driver, file: string, log: (s: string) => void = () => undefined): Promise<RestoreResult> {
  const { nodes, edges } = parseExport(file);
  const count = await withRead(driver, async (tx) => Number((await tx.one('MATCH (n) RETURN count(n) AS c'))?.['c'] ?? 0));
  if (count > 0) throw new Error(`the database is not empty (${count} nodes). A restore goes into an empty database only; nothing was changed.`);
  // every label, edge type and property of the file is checked against the declared model by the typed helpers (src/db/write.ts): a file
  // that carries anything the model does not know is refused, before the first node when the first batch holds it
  const cons = await applyConstraints(driver);
  log(`constraints and indexes applied (${cons})`);
  const byLabel: Record<string, number> = {};
  const byType: Record<string, number> = {};
  const groups = new Map<string, NodeLine[]>();
  for (const n of nodes) {
    const k = n.labels.join(':');
    groups.set(k, [...(groups.get(k) ?? []), n]);
  }
  for (const [labels, list] of groups) {
    for (let i = 0; i < list.length; i += BATCH) {
      const rows = list.slice(i, i + BATCH).map((n) => props(n.props));
      await withWrite(driver, (tx) => createNodes(tx, labels.split(':'), rows));
    }
    for (const l of labels.split(':')) if (l !== 'Record') byLabel[l] = (byLabel[l] ?? 0) + list.length;
  }
  log(`${nodes.length} nodes loaded`);
  const egroups = new Map<string, EdgeLine[]>();
  for (const e of edges) {
    const k = `${e.type}\u0000${e.from.label}\u0000${e.to.label}`;
    egroups.set(k, [...(egroups.get(k) ?? []), e]);
  }
  for (const [k, list] of egroups) {
    const [type, fl, tl] = k.split('\u0000') as [string, string, string];
    let made = 0;
    for (let i = 0; i < list.length; i += BATCH) {
      const rows = list.slice(i, i + BATCH).map((e) => ({ a: e.from.id, b: e.to.id, props: props(e.props) }));
      made += await withWrite(driver, (tx) => createEdges(tx, type, fl, tl, rows));
    }
    if (made !== list.length) throw new Error(`${type} from ${fl} to ${tl}: ${list.length} edges in the file, ${made} could be made (an end node is missing). The database now holds a partial restore: remove it and start again.`);
    byType[type] = (byType[type] ?? 0) + made;
  }
  log(`${edges.length} edges loaded`);
  return { nodes: nodes.length, edges: edges.length, byLabel, byType };
}

/** The ports a restore never goes into: the dev databases (7687, 7474) and the database this tracker itself uses. */
export const NEVER_RESTORE_PORTS = [7687, 7474] as const;

/**
 * Throws the plain reason when this address may not be restored into. `confirmed` = the caller typed --yes-this-database.
 * `livePort` is the port of the LIVE database (the default of the tracker's own settings, not whatever DRAGSILK_NEO4J_URI says: a private copy
 * is reached through that variable and is exactly where a restore belongs). `liveOk` = the caller typed --live-database.
 */
export function checkRestoreTarget(boltUrl: string, livePort: number, confirmed: boolean, liveOk = false): void {
  if (!BOLT_RE.test(boltUrl)) throw new Error('the database address must be a bolt:// address on this computer (127.0.0.1 or localhost)');
  const port = Number(/:(\d+)$/.exec(boltUrl)?.[1] ?? 7687);
  if ((NEVER_RESTORE_PORTS as readonly number[]).includes(port)) throw new Error(`port ${port} is a development database of this computer: a restore never goes into it`);
  if (port === livePort && !liveOk) throw new Error(`port ${port} is the live database (the database this tracker is using right now): a restore does not go into it unless you add --live-database. After a lost volume the new, empty database of the data home is made by pnpm db:up --no-seed (README, "Restore"): add --live-database only when that is the database on this port.`);
  if (!confirmed) throw new Error(`a restore writes into the database on port ${port}. Say that it is the one you mean: add --yes-this-database`);
}

export async function restoreGraph(o: { file: string; boltUrl: string; passwordFile: string; livePort: number; confirmed: boolean; liveOk?: boolean; log?: (s: string) => void }): Promise<RestoreResult> {
  checkRestoreTarget(o.boltUrl, o.livePort, o.confirmed, o.liveOk === true);
  const driver = makeDriver(o.boltUrl, readAuthFile(o.passwordFile));
  try {
    try {
      await driver.verifyConnectivity();
    } catch {
      throw new Error(`no database answers at ${o.boltUrl}`);
    }
    return await restoreInto(driver, o.file, o.log);
  } finally {
    await driver.close();
  }
}
