// The features manifest's schema (src/registry/manifest.ts): the generated JSON Schema is the committed one, and it has the fields,
// the required keys and the closed objects of the design reference (design/open-source/slice-3/features.schema.json).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FEATURES_SCHEMA_FILE, featuresSchemaText } from '../scripts/gen-schemas.ts';
import { ROOT } from './helpers.ts';

type J = Record<string, unknown>;
// The design reference (design/open-source/slice-3/) is private: only the development checkout has it, so the comparison with it runs there only.
const DESIGN_FILE = join(ROOT, 'design/open-source/slice-3/features.schema.json');
const HAS_DESIGN = existsSync(DESIGN_FILE);
const design = (HAS_DESIGN ? JSON.parse(readFileSync(DESIGN_FILE, 'utf8')) : {}) as J;
const built = JSON.parse(featuresSchemaText()) as J;

/** Resolve a `$ref` of the design copy (`#/$defs/x`). */
const deref = (s: J): J => (typeof s['$ref'] === 'string' ? ((design['$defs'] as J)[(s['$ref'] as string).replace('#/$defs/', '')] as J) : s);
/** The shape that matters: property names, required keys, closed or not, and the same of every object below, items included. */
function shape(s0: unknown, root: J): unknown {
  const s = s0 as J;
  const d = root === design ? deref(s) : s;
  if (d['type'] === 'array') return { array: shape(d['items'], root) };
  if (d['type'] !== 'object' || d['properties'] === undefined) return d['type'] === 'object' ? 'object' : 'value';
  const props = d['properties'] as J;
  return {
    closed: d['additionalProperties'] === false,
    required: [...((d['required'] as string[] | undefined) ?? [])].sort(),
    props: Object.fromEntries(Object.keys(props).sort().map((k) => [k, shape(props[k], root)])),
  };
}

describe('features.schema.json', () => {
  it('is the committed file (node scripts/gen-schemas.ts writes it)', () => {
    expect(readFileSync(FEATURES_SCHEMA_FILE, 'utf8')).toBe(featuresSchemaText());
  });

  it.skipIf(!HAS_DESIGN)('has the fields, required keys and closed objects of the design reference', () => {
    const want = shape(design, design) as J;
    const got = shape(built, built) as J;
    // zod lists a field with a default (`commands[].shared`) as not required, as the design does
    expect(got).toEqual(want);
  });
});
