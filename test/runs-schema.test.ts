// The run record's schema: the committed schema/run.schema.json is what the zod schema of the reader generates, and it names the same fields as the
// design reference (design/open-source/slice-3/run.schema.json), apart from the differences listed here.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RUN_SCHEMA_FILE, runSchemaText } from '../scripts/gen-schemas.ts';
import { ROOT } from './helpers.ts';

type Schema = { required: string[]; properties: Record<string, unknown> };
// The design reference (design/open-source/slice-3/) is private: only the development checkout has it, so the comparison with it runs there only.
const DESIGN_FILE = join(ROOT, 'design/open-source/slice-3/run.schema.json');
const HAS_DESIGN = existsSync(DESIGN_FILE);
const design = (HAS_DESIGN ? JSON.parse(readFileSync(DESIGN_FILE, 'utf8')) : {}) as Schema & { $defs: { stage: Schema; failure: Schema } };
const built = JSON.parse(runSchemaText()) as Schema & { properties: { stages: { items: Schema }; failures: { items: Schema } } };

describe('run.schema.json', () => {
  it('is the committed file', () => {
    expect(readFileSync(RUN_SCHEMA_FILE, 'utf8')).toBe(runSchemaText());
  });
  it.skipIf(!HAS_DESIGN)('names the same fields, required the same, as the design reference', () => {
    expect(Object.keys(built.properties).sort()).toEqual(Object.keys(design.properties).sort());
    expect(built.required).toEqual(design.required);
    expect(Object.keys(built.properties.stages.items.properties).sort()).toEqual(Object.keys(design.$defs.stage.properties).sort());
    expect(built.properties.stages.items.required).toEqual(design.$defs.stage.required);
    expect(Object.keys(built.properties.failures.items.properties).sort()).toEqual(Object.keys(design.$defs.failure.properties).sort());
    expect(built.properties.failures.items.required).toEqual(design.$defs.failure.required);
  });
  it('lets keys that start with x- through at the top, in a stage and in a failure, as the reader does', () => {
    expect(built.properties['patternProperties' as never]).toBeUndefined();
    expect((built as unknown as { patternProperties: unknown }).patternProperties).toEqual({ '^x-': {} });
    expect((built.properties.stages.items as unknown as { patternProperties: unknown }).patternProperties).toEqual({ '^x-': {} });
    expect((built.properties.failures.items as unknown as { patternProperties: unknown }).patternProperties).toEqual({ '^x-': {} });
  });
  it('differs from the design in three places, on purpose: a failure file is up to 1024 characters, failed_at is free text up to 200 (the proof says "ratchet"), a failure keeps a 1-based attempt', () => {
    expect(built.properties.failures.items.properties['file']).toMatchObject({ maxLength: 1024 });
    expect(built.properties['failed_at']).toEqual({ anyOf: [{ type: 'string', maxLength: 200 }, { type: 'null' }] });
    expect(built.properties.failures.items.properties['attempt']).toMatchObject({ minimum: 1 });
  });
});
