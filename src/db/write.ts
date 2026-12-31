// Typed write helpers (M9): the way to write a map of properties whose keys are not in the statement (a judgement, a restored node,
// a cache row). Each takes a node type, an edge type and property names as ARGUMENTS, checks every one against the declared model
// (src/model/model.ts) and builds the Cypher itself; only then does it use the trusted path past the guard. The guard refuses
// `SET n = $m` and `SET n += $m` everywhere else.
import { EDGES, NODES, nodeTypeOf } from '../model/model.ts';
import { runTrusted } from './trusted.ts';
import type { Row, Tx } from './tx.ts';

const PLAIN = /^[A-Za-z][A-Za-z0-9_]*$/;

/** The node type for a type name (`Item`) or an exact label set (`['Item', 'Record']`), or a plain Error. */
function nodeType(labels: string | readonly string[]): { name: string; labels: readonly string[] } {
  const list = typeof labels === 'string' ? [labels] : labels;
  for (const l of list) if (!PLAIN.test(l)) throw new Error(`label "${l.slice(0, 40)}" is not a plain name: refused`);
  const byName = typeof labels === 'string' ? NODES[labels] : undefined;
  if (byName) return { name: labels as string, labels: byName.labels };
  const name = nodeTypeOf(list);
  if (name === null) throw new Error(`label ${list.join(':')} is not a node type of the data model (src/model/model.ts)`);
  return { name, labels: NODES[name]!.labels };
}

function checkKeys(type: string, allowed: readonly string[], keys: Iterable<string>): void {
  for (const k of keys) if (!allowed.includes(k)) throw new Error(`property ${k} is not a property of ${type} in the data model (src/model/model.ts)`);
}

const labelText = (labels: readonly string[]): string => labels.join(':');

/** `CREATE (n:Type) SET n = props`. */
export async function createProps(tx: Tx, type: string, props: Row): Promise<void> {
  const t = nodeType(type);
  checkKeys(t.name, NODES[t.name]!.props, Object.keys(props));
  await runTrusted(tx, `CREATE (n:${labelText(t.labels)}) SET n = $p`, { p: props });
}

/** `MERGE (n:Type {key: value}) SET n += props`. */
export async function mergeProps(tx: Tx, type: string, key: string, value: unknown, props: Row): Promise<void> {
  const t = nodeType(type);
  const allowed = NODES[t.name]!.props;
  checkKeys(t.name, allowed, [key, ...Object.keys(props)]);
  await runTrusted(tx, `MERGE (n:${labelText(t.labels)} {${key}: $k}) SET n += $p`, { k: value, p: props });
}

/** Many nodes of one type (or label set) from rows of properties. */
export async function createNodes(tx: Tx, labels: string | readonly string[], rows: readonly Row[]): Promise<void> {
  const t = nodeType(labels);
  const keys = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r)) keys.add(k);
  checkKeys(t.name, NODES[t.name]!.props, keys);
  if (rows.length === 0) return;
  await runTrusted(tx, `UNWIND $rows AS r CREATE (n:${labelText(t.labels)}) SET n = r`, { rows });
}

function edgeType(type: string, fromLabel: string, toLabel: string): void {
  const spec = EDGES[type];
  if (!PLAIN.test(type) || !spec) throw new Error(`edge type ${type.slice(0, 40)} is not in the data model (src/model/model.ts)`);
  const ends = (label: string, allowed: readonly string[]): boolean => {
    if (!PLAIN.test(label)) throw new Error(`label "${label.slice(0, 40)}" is not a plain name: refused`);
    return Object.entries(NODES).some(([name, n]) => n.labels.includes(label) && allowed.includes(name));
  };
  if (!ends(fromLabel, spec.from) || !ends(toLabel, spec.to)) throw new Error(`${type} from ${fromLabel} to ${toLabel} is not allowed by the data model (src/model/model.ts)`);
}

/** Many edges of one type between nodes found by `id`: rows of {a, b, props}. Returns how many were made. */
export async function createEdges(tx: Tx, type: string, fromLabel: string, toLabel: string, rows: readonly { a: unknown; b: unknown; props: Row }[]): Promise<number> {
  edgeType(type, fromLabel, toLabel);
  const keys = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r.props)) keys.add(k);
  checkKeys(type, EDGES[type]!.props, keys);
  if (rows.length === 0) return 0;
  const res = await runTrusted(tx, `UNWIND $rows AS r MATCH (a:${fromLabel} {id: r.a}) MATCH (b:${toLabel} {id: r.b}) CREATE (a)-[x:${type}]->(b) SET x = r.props RETURN count(x) AS c`, { rows });
  return Number(res[0]?.['c'] ?? 0);
}

/** One edge with properties between two nodes found by a key each; `datetimeKeys` are properties that come back from JSON as text and are made dates again. */
export async function createEdgeProps(tx: Tx, o: { type: string; fromLabel: string; fromKey: string; from: unknown; toLabel: string; toKey: string; to: unknown; props: Row; datetimeKeys?: readonly string[] }): Promise<void> {
  edgeType(o.type, o.fromLabel, o.toLabel);
  const dates = o.datetimeKeys ?? [];
  checkKeys(o.type, EDGES[o.type]!.props, [...Object.keys(o.props), ...dates]);
  for (const k of [o.fromKey, o.toKey]) if (!PLAIN.test(k)) throw new Error(`key "${k.slice(0, 40)}" is not a plain name: refused`);
  const fix = dates.map((k) => ` SET x.${k} = CASE WHEN x.${k} IS NULL THEN null ELSE datetime(toString(x.${k})) END`).join('');
  await runTrusted(tx, `MATCH (a:${o.fromLabel} {${o.fromKey}: $a}), (b:${o.toLabel} {${o.toKey}: $b}) CREATE (a)-[x:${o.type}]->(b) SET x = $p${fix}`, { a: o.from, b: o.to, p: o.props });
}
