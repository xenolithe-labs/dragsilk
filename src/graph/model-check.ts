// What the database holds that src/model/model.ts does not declare (W176 C). Read only; used by `dragsilk doctor` and the tests.
// Four checks: a label, an edge type, a property of a node or edge type, and an edge between node types the model does not allow.
// Also: a declared node type with an `id` and no uniqueness constraint on it (the one thing Community can enforce).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from '../env.ts';
import { ALL_EDGE_TYPES, ALL_LABELS, EDGES, NODES, nodeTypeOf } from '../model/model.ts';
import type { Tx } from './tx.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

export interface ModelFinding {
  /** label | edge-type | property | edge-property | edge-ends | constraint */
  what: string;
  /** The line a person reads. */
  text: string;
  count: number;
}

/** Labels of the Neo4j built-ins are not ours (there are none in a plain database, but be safe about `__`). */
export async function modelFindings(tx: Tx): Promise<ModelFinding[]> {
  const out: ModelFinding[] = [];
  for (const r of await tx.all(`CALL db.labels() YIELD label RETURN label ORDER BY label`)) {
    const l = str(r['label']);
    if (ALL_LABELS.has(l)) continue;
    const c = Number((await tx.one(`MATCH (n) WHERE $l IN labels(n) RETURN count(n) AS c`, { l }))?.['c'] ?? 0);
    if (c > 0) out.push({ what: 'label', text: `label ${l} is not in the declared model (${c} nodes)`, count: c });
  }
  for (const r of await tx.all(`CALL db.relationshipTypes() YIELD relationshipType AS t RETURN t ORDER BY t`)) {
    const t = str(r['t']);
    if (ALL_EDGE_TYPES.has(t)) continue;
    const c = Number((await tx.one(`MATCH ()-[r]->() WHERE type(r) = $t RETURN count(r) AS c`, { t }))?.['c'] ?? 0);
    if (c > 0) out.push({ what: 'edge-type', text: `edge type ${t} is not in the declared model (${c} edges)`, count: c });
  }
  // properties per node type: group by the label set, so a property of another type is not hidden by a union
  const props = await tx.all(`MATCH (n) UNWIND keys(n) AS k RETURN labels(n) AS labels, k, count(*) AS c`);
  for (const r of props) {
    const labels = (r['labels'] as string[]) ?? [];
    const type = nodeTypeOf(labels);
    if (type === null) continue; // an undeclared label set is already reported as a label or has none we know
    if (!NODES[type]!.props.includes(str(r['k']))) out.push({ what: 'property', text: `${type} nodes carry the property ${str(r['k'])}, which the declared model does not list (${r['c']} nodes)`, count: Number(r['c']) });
  }
  const typeless = await tx.all(`MATCH (n) WITH labels(n) AS labels, count(*) AS c RETURN labels, c`);
  for (const r of typeless) {
    const labels = (r['labels'] as string[]) ?? [];
    if (labels.length > 0 && labels.every((l) => ALL_LABELS.has(l)) && nodeTypeOf(labels) === null) out.push({ what: 'label', text: `the label set ${labels.join(':')} is not a declared node type (${r['c']} nodes)`, count: Number(r['c']) });
  }
  const eprops = await tx.all(`MATCH ()-[r]->() UNWIND keys(r) AS k RETURN type(r) AS t, k, count(*) AS c`);
  for (const r of eprops) {
    const spec = EDGES[str(r['t'])];
    if (spec && !spec.props.includes(str(r['k']))) out.push({ what: 'edge-property', text: `${str(r['t'])} edges carry the property ${str(r['k'])}, which the declared model does not list (${r['c']} edges)`, count: Number(r['c']) });
  }
  const ends = await tx.all(`MATCH (a)-[r]->(b) RETURN type(r) AS t, labels(a) AS la, labels(b) AS lb, count(*) AS c`);
  for (const r of ends) {
    const spec = EDGES[str(r['t'])];
    if (!spec) continue;
    const a = nodeTypeOf((r['la'] as string[]) ?? []);
    const b = nodeTypeOf((r['lb'] as string[]) ?? []);
    if (a === null || b === null) continue;
    if (!spec.from.includes(a) || !spec.to.includes(b)) out.push({ what: 'edge-ends', text: `${str(r['t'])} edges run from ${a} to ${b}, which the declared model does not allow (${r['c']} edges)`, count: Number(r['c']) });
  }
  const have = new Set((await tx.all(`SHOW CONSTRAINTS YIELD labelsOrTypes, properties, type WHERE type = 'UNIQUENESS' RETURN labelsOrTypes, properties`)).map((r) => `${(r['labelsOrTypes'] as string[])[0]}.${(r['properties'] as string[])[0]}`));
  for (const [name, spec] of Object.entries(NODES)) {
    if (spec.cache || !spec.props.includes('id')) continue;
    const label = spec.labels[0]!;
    if (!have.has(`${label}.id`) && name !== 'Judgement') out.push({ what: 'constraint', text: `no uniqueness constraint on ${label}.id (db/constraints.cypher)`, count: 1 });
  }
  return out;
}

/** The statements of db/constraints.cypher that the model needs, for the test that every id-carrying type has one. */
export function constraintsText(): string {
  return readFileSync(join(repoRoot, 'db', 'constraints.cypher'), 'utf8');
}
