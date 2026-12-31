// A change (core.ts: `MATCH (t:Record {uid: u})`, then CHANGED to it) can point at any node that carries the label
// Record. The GraphQL union `Changed` must name every such node type: when one is missing, every read that touches the
// changes of a record of that type fails with 'Abstract type "Changed" was resolved to a type "X" that does not exist'
// (round 4: Research, found only by the end-to-end run). The list is derived from schema.graphql, not written by hand.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Kind, parse, type ConstDirectiveNode, type DefinitionNode, type ObjectTypeDefinitionNode, type UnionTypeDefinitionNode } from 'graphql';
import { describe, expect, it } from 'vitest';

const defs: readonly DefinitionNode[] = parse(readFileSync(join(import.meta.dirname, '..', 'graphql', 'schema.graphql'), 'utf8')).definitions;

function labelsOf(d: readonly ConstDirectiveNode[] | undefined): string[] {
  const node = (d ?? []).find((x) => x.name.value === 'node');
  const arg = node?.arguments?.find((a) => a.name.value === 'labels');
  return arg && arg.value.kind === Kind.LIST ? arg.value.values.flatMap((v) => (v.kind === Kind.STRING ? [v.value] : [])) : [];
}

const objects = defs.filter((d): d is ObjectTypeDefinitionNode => d.kind === Kind.OBJECT_TYPE_DEFINITION);
const recordTypes = objects.filter((o) => labelsOf(o.directives).includes('Record')).map((o) => o.name.value);
const changed = defs.find((d): d is UnionTypeDefinitionNode => d.kind === Kind.UNION_TYPE_DEFINITION && d.name.value === 'Changed');
const members = (changed?.types ?? []).map((t) => t.name.value);

describe('graphql/schema.graphql: the Changed union', () => {
  it('finds the record types it checks (the derivation itself works)', () => {
    expect(recordTypes).toEqual(expect.arrayContaining(['Release', 'Item', 'Work', 'Bug', 'Decision', 'Option', 'Evidence', 'Initiative', 'Research']));
  });

  it('has every node type labelled Record as a member', () => {
    expect(recordTypes.filter((t) => !members.includes(t))).toEqual([]);
  });

  it('names only node types that exist in the schema', () => {
    const nodeTypes = objects.filter((o) => (o.directives ?? []).some((x) => x.name.value === 'node')).map((o) => o.name.value);
    expect(members.filter((m) => !nodeTypes.includes(m))).toEqual([]);
  });
});
