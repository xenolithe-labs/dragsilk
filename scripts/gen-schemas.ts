// `node scripts/gen-schemas.ts`: writes schema/project.schema.json from the zod schema of the project profile (src/profile/schema.ts),
// schema/bug.schema.json from the front matter of a bug file (src/lib/bugs.ts), schema/run.schema.json from the zod schema of the run
// record (src/runs/record.ts) and schema/features.schema.json from the zod schema of the features manifest (src/registry/manifest.ts).
// The files are committed; test/profile-schema.test.ts, test/runs-schema.test.ts and test/registry-schema.test.ts regenerate them and
// fail when they differ.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { repoRoot } from '../src/env.ts';
import { ProjectSchema } from '../src/profile/schema.ts';
import { bugFrontMatterSchema } from '../src/lib/bugs.ts';
import { RunRecordSchema } from '../src/runs/record.ts';
import { FeaturesManifestSchema } from '../src/registry/manifest.ts';

/** The JSON Schema text of the profile, as committed. */
export function projectSchemaText(): string {
  const body = z.toJSONSchema(ProjectSchema, { io: 'input', target: 'draft-2020-12' }) as Record<string, unknown>;
  const { $schema, ...rest } = body;
  return `${JSON.stringify({ $schema, $id: 'project.schema.json', title: 'Project profile, format 1', ...rest }, null, 2)}\n`;
}

/** The JSON Schema text of a bug file's front matter (format 1), as committed. */
export const BUG_SCHEMA_DESCRIPTION =
  "The front matter of <sources.bugs.path>/<id>.md, read as an object of strings (key: value lines between --- lines). Also checked by the reader: id matches the profile's commit.issue_id_pattern and equals the file name without .md; no key appears twice. The body is free Markdown and is shown through the read gate.";
export function bugSchemaText(): string {
  const body = z.toJSONSchema(bugFrontMatterSchema(), { io: 'input', target: 'draft-2020-12' }) as Record<string, unknown>;
  const { $schema, ...rest } = body;
  return `${JSON.stringify({ $schema, $id: 'bug.schema.json', title: 'Bug file front matter, format 1', description: BUG_SCHEMA_DESCRIPTION, ...rest }, null, 2)}\n`;
}

export const BUG_SCHEMA_FILE = join(repoRoot, 'schema', 'bug.schema.json');
export const PROJECT_SCHEMA_FILE = join(repoRoot, 'schema', 'project.schema.json');

/** The JSON Schema text of the run record (format 1), as committed. The reader also checks what a schema cannot say: see `readRunRecord`. */
export function runSchemaText(): string {
  const body = z.toJSONSchema(RunRecordSchema, { io: 'input', target: 'draft-2020-12' }) as Record<string, unknown>;
  const { $schema, ...rest } = body;
  // keys that start with x- are the writer's own data and are ignored anywhere (the reader strips them): the schema must let them through
  const open = (o: unknown): void => {
    if (typeof o === 'object' && o !== null) (o as Record<string, unknown>)['patternProperties'] = { '^x-': {} };
  };
  open(rest);
  const props = rest['properties'] as Record<string, { items?: unknown }>;
  open(props['stages']?.items);
  open(props['failures']?.items);
  return `${JSON.stringify({ $schema, $id: 'run.schema.json', title: 'Test run record, format 1', description: '<runs_inbox>/<machine>/<run-id>/dragsilk-run.json. The reader also checks: run_id equals the folder name; machine (when given) equals the folder machine; at most 200 failures per stage (the rest go into failures_capped); the file is within runs_max_file_mb (and at most 16 MB); keys starting with x- are ignored anywhere; attempt counts from 1.', ...rest }, null, 2)}\n`;
}

export const RUN_SCHEMA_FILE = join(repoRoot, 'schema', 'run.schema.json');
/** The JSON Schema text of the features manifest, format 1, as committed. Keys starting with `x-` are allowed anywhere (the reader drops them first). */
export function featuresSchemaText(): string {
  const body = z.toJSONSchema(FeaturesManifestSchema, { io: 'input', target: 'draft-2020-12', unrepresentable: 'any' }) as Record<string, unknown>;
  const { $schema, ...rest } = body;
  const xKeys = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(xKeys);
    if (v === null || typeof v !== 'object') return v;
    const o = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, xKeys(x)]));
    return o['additionalProperties'] === false && o['type'] === 'object' ? { ...o, patternProperties: { '^x-': {} } } : o;
  };
  const description = 'features.json (sources.features). Also checked by the reader: feature ids unique; at most 3000 file patterns in all; every path is checked against the reference commit (a missing one is a doctor line, not a refusal); the file is at most 8 MB. Keys starting with x- are ignored anywhere.';
  return `${JSON.stringify({ $schema, $id: 'features.schema.json', title: 'Feature manifest, format 1', description, ...(xKeys(rest) as Record<string, unknown>) }, null, 2)}\n`;
}

export const FEATURES_SCHEMA_FILE = join(repoRoot, 'schema', 'features.schema.json');

if (import.meta.main) {
  writeFileSync(PROJECT_SCHEMA_FILE, projectSchemaText());
  process.stdout.write(`wrote ${PROJECT_SCHEMA_FILE}\n`);
  writeFileSync(BUG_SCHEMA_FILE, bugSchemaText());
  process.stdout.write(`wrote ${BUG_SCHEMA_FILE}\n`);
  writeFileSync(RUN_SCHEMA_FILE, runSchemaText());
  process.stdout.write(`wrote ${RUN_SCHEMA_FILE}\n`);
  writeFileSync(FEATURES_SCHEMA_FILE, featuresSchemaText());
  process.stdout.write(`wrote ${FEATURES_SCHEMA_FILE}\n`);
}
