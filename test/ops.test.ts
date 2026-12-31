// The table of mutations that `dragsilk` and the outbox send (src/cli/ops.ts) against graphql/schema.graphql, and the
// answers of the tracker sorted into outage, refusal and fault.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Kind, parse, print, type FieldDefinitionNode } from 'graphql';
import { describe, expect, it } from 'vitest';
import { MUTATION_ARGS, classify, mutationDocument } from '../src/cli/ops.ts';
import { refToken, substitute } from '../src/cli/outbox.ts';

const schema = parse(readFileSync(join(import.meta.dirname, '..', 'graphql', 'schema.graphql'), 'utf8'));
const mutation = schema.definitions.find((d) => d.kind === Kind.OBJECT_TYPE_DEFINITION && d.name.value === 'Mutation');

describe('src/cli/ops.ts', () => {
  it('every argument of every mutation in the table has the type the schema says', () => {
    // `extend type Mutation` blocks (I-117) count as the schema too: the built schema merges them
    const extensions = schema.definitions.flatMap((d) => (d.kind === Kind.OBJECT_TYPE_EXTENSION && d.name.value === 'Mutation' ? (d.fields ?? []) : []));
    const defs: readonly FieldDefinitionNode[] = [...(mutation && mutation.kind === Kind.OBJECT_TYPE_DEFINITION ? (mutation.fields ?? []) : []), ...extensions];
    const fields = new Map(defs.map((f) => [f.name.value, f]));
    for (const [name, args] of Object.entries(MUTATION_ARGS)) {
      const f = fields.get(name);
      expect(f, `mutation ${name} is in the schema`).toBeDefined();
      const real = Object.fromEntries((f!.arguments ?? []).filter((a) => a.name.value !== 'caller').map((a) => [a.name.value, print(a.type)]));
      for (const [arg, type] of Object.entries(args as Record<string, string>)) expect(real[arg], `${name}(${arg})`).toBe(type);
      expect(print(f!.arguments!.find((a) => a.name.value === 'caller')!.type)).toBe('CallerInput!');
    }
  });

  it('builds a document that declares only the variables that are given', () => {
    expect(mutationDocument('setStage', { id: 'x', stage: 'build' })).toBe('mutation($id: ID!, $stage: String!, $caller: CallerInput!) { setStage(id: $id, stage: $stage, caller: $caller) { ok id message change { id n ownerN summary } } }');
    expect(() => mutationDocument('setStage', { nope: 1 })).toThrow(/no argument "nope"/);
    expect(() => mutationDocument('dropEverything', {})).toThrow(/unknown mutation/);
  });

  it('sorts answers: an outage can wait, a refusal is final, a fault is neither', () => {
    const done = { ok: true, id: 'x', message: null, change: null };
    expect(classify(200, { data: { setStage: done } }, 'setStage')).toEqual({ kind: 'ok', done });
    expect(classify(503, { errors: [{ message: 'db down', extensions: { code: 'DB_DOWN' } }] }, 'setStage')).toEqual({ kind: 'unreachable', why: 'db down' });
    expect(classify(503, { errors: [{ message: 'password', extensions: { code: 'DB_AUTH' } }] }, 'setStage').kind).toBe('unreachable');
    expect(classify(200, { data: null, errors: [{ message: 'no', extensions: { code: 'NOT_FOUND' } }] }, 'setStage')).toEqual({ kind: 'refused', code: 'NOT_FOUND', message: 'no' });
    for (const code of ['BAD_INPUT', 'REFUSED', 'TOO_LARGE']) expect(classify(200, { data: null, errors: [{ message: 'm', extensions: { code } }] }, 'x').kind).toBe('refused');
    expect(classify(400, { errors: [{ message: 'bad document' }] }, 'x')).toEqual({ kind: 'refused', code: 'BAD_REQUEST', message: 'bad document' });
    expect(classify(500, { errors: [{ message: 'internal error', extensions: { code: 'INTERNAL' } }] }, 'x').kind).toBe('fault');
    expect(classify(403, null, 'x').kind).toBe('fault');
  });

  it('puts the ids of earlier calls where a later call names them with a placeholder object, and says which one is missing', () => {
    expect(substitute({ links: [{ $ref: 'k1' }], other: { x: [refToken('k2')] } }, { k1: 'W153', k2: 'I-070' })).toEqual({ value: { links: ['W153'], other: { x: ['I-070'] } }, missing: null });
    expect(substitute([{ $ref: 'k3' }], { k3: null }).missing).toBe('k3');
    expect(substitute([{ $ref: 'k4' }], {}).missing).toBe('k4');
  });

  it('never treats text that looks like a placeholder as one (an agent may write {{ref:k1}} in a note)', () => {
    const v = { links: ['{{ref:k1}}'], note: 'see {{ref:k1}} and {"$ref":"k1"}', title: '{{ref:k2}}' };
    expect(substitute(v, { k1: 'W153', k2: 'I-070' })).toEqual({ value: v, missing: null });
  });
});
