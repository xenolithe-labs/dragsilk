// The `features` format 1 (docs/project-files.md): one JSON manifest per project, read from git at the reference
// branch (`location: "repo"`, `.dragsilk/features.json`) or from the profile folder (`location: "profile"`, `features.json`). This file
// holds the zod schema (scripts/gen-schemas.ts writes schema/features.schema.json from it), the parse, and the mapping to the shape
// the import works with (`RegFeature`). The manifest is data: nothing in it is run, and a problem line never repeats its text, only
// the shape of where the problem is.
import { createHash } from 'node:crypto';
import { lstatSync, openSync, readSync, closeSync } from 'node:fs';
import { z } from 'zod';
import { GitError, type GitRepo } from '../git/run.ts';
import { clean, isFullSha, pathProblem } from '../git/safe.ts';
import { globProblem } from './glob.ts';
import { DOCUMENT_TYPES, FEATURE_ID_RE, MAX_FEATURE_ID, MAX_TOTAL_PATTERNS, type RegFeature } from './feature.ts';

/** The format numbers this build reads. */
export const FEATURES_FORMATS = [1] as const;
/** The largest manifest read (FORMATS.md 3.2). */
export const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
export { DEFAULT_REPO_MANIFEST } from '../profile/defaults.ts';
export const DEFAULT_PROFILE_MANIFEST = 'features.json';

const WORD = /^[a-z0-9][a-z0-9-]{0,39}$/;
const repoPath = z
  .string()
  .min(1)
  .max(300)
  .refine((p) => pathProblem(p) === null && !p.startsWith('-'), { message: 'is not a plain repository path' });
const featureId = z.string().max(MAX_FEATURE_ID).regex(FEATURE_ID_RE);
const initiativeId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}$/);

const FeatureSchema = z.strictObject({
  id: featureId,
  domain: z.string().min(1).max(60),
  status: z.string().regex(WORD),
  description: z.string().max(2000),
  since: z.string().max(40).optional(),
  attributes: z
    .record(z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/), z.string().regex(WORD))
    .refine((a) => Object.keys(a).length <= 10, { message: 'has more than 10 attributes' })
    .optional(),
  packages: z.array(z.string().min(1).max(300)).max(20).optional(),
  files: z
    .array(
      z
        .string()
        .min(1)
        .max(300)
        .refine((g) => globProblem(g) === null, { message: 'is not a pattern the tracker reads' }),
    )
    .max(200)
    .optional(),
  help: repoPath.optional(),
  documents: z.array(z.strictObject({ path: repoPath, type: z.enum(DOCUMENT_TYPES), note: z.string().max(300).optional() })).max(50).optional(),
  initiative: z.strictObject({ id: initiativeId, slice: z.string().max(40).optional() }).optional(),
  agent: z.strictObject({ state: z.enum(['built', 'owed', 'never']), tool: z.string().regex(/^[a-z0-9_]{1,80}$/).optional(), reason: z.string().max(300).optional() }).optional(),
  coverage: z.literal('manual').optional(),
});

export const FeaturesManifestSchema = z
  .strictObject({
    format: z.literal(1),
    generated_by: z.string().max(200).optional(),
    generated_from: z.strictObject({ ref: z.string().max(255).optional(), commit: z.string().regex(/^[0-9a-f]{40}$/).optional() }).optional(),
    generated_at: z.iso.datetime().optional(),
    packages: z.array(z.strictObject({ name: z.string().regex(/^[@A-Za-z0-9][A-Za-z0-9@._/-]{0,100}$/), folder: repoPath })).max(2000).optional(),
    features: z.array(FeatureSchema).max(5000),
    commands: z
      .array(z.strictObject({ name: z.string().regex(/^[A-Za-z0-9_.:-]{1,120}$/), features: z.array(featureId).max(100), shared: z.boolean().default(false), effect: z.string().max(300).optional() }))
      .max(2000)
      .optional(),
    tools: z.array(z.strictObject({ name: z.string().regex(/^[a-z0-9_]{1,80}$/), state: z.enum(['built', 'owed']), title: z.string().max(200).optional(), command: z.string().regex(/^[A-Za-z0-9_.-]{1,120}$/).optional() })).max(1000).optional(),
    initiatives: z.array(z.strictObject({ id: initiativeId, title: z.string().max(300), status: z.string().max(40).optional() })).max(500).optional(),
  })
  .superRefine((m, ctx) => {
    const seen = new Set<string>();
    for (const [i, f] of m.features.entries()) {
      if (seen.has(f.id)) ctx.addIssue({ code: 'custom', path: ['features', i, 'id'], message: 'is a feature id that appears more than once' });
      seen.add(f.id);
    }
    const globs = m.features.reduce((n, f) => n + (f.files?.length ?? 0), 0);
    if (globs > MAX_TOTAL_PATTERNS) ctx.addIssue({ code: 'custom', path: ['features'], message: `holds more than ${MAX_TOTAL_PATTERNS} file patterns in all` });
  });

export type FeaturesManifest = z.output<typeof FeaturesManifestSchema>;

/** A JSON value without its `x-` keys, at any depth (FORMATS.md 1: they are the project's own data). */
function withoutX(v: unknown, depth = 0): unknown {
  if (depth > 64) return v;
  if (Array.isArray(v)) return v.map((x) => withoutX(x, depth + 1));
  if (v !== null && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (!k.startsWith('x-')) out[k] = withoutX(x, depth + 1);
    return out;
  }
  return v;
}

/** A path segment is named in a problem line only when it looks like a key or an index, never as file text. */
const shownSegment = (s: PropertyKey): string => (typeof s === 'number' ? `[${s}]` : typeof s === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(s) ? `.${s}` : '.<key>');

/** The first schema problem as one line: where (shapes only) and what kind. */
export function manifestProblem(err: z.ZodError): string {
  const i = err.issues[0];
  if (!i) return 'the manifest is not a features manifest';
  const where = i.path.length === 0 ? 'the manifest' : i.path.map(shownSegment).join('').replace(/^\./, '');
  const what =
    i.code === 'unrecognized_keys'
      ? `has a key this format does not have${i.keys.length > 0 && i.keys.every((k) => /^[A-Za-z0-9_-]{1,40}$/.test(k)) ? ` (${i.keys.slice(0, 3).join(', ')})` : ''}`
      : i.code === 'invalid_type'
        ? `is not a${/^[aeiou]/.test(i.expected) ? 'n' : ''} ${i.expected}`
        : i.code === 'too_big'
          ? 'is too long or has too many entries'
          : i.code === 'too_small'
            ? 'is empty'
            : i.code === 'custom'
              ? clean(i.message, 120)
              : 'does not have the form this format asks for';
  return `${where} ${what}`;
}

export type ManifestRead =
  | { ok: true; manifest: FeaturesManifest; id: string }
  | { ok: false; problem: string; id: string | null; absent: boolean };

/** Parse a manifest's text: the JSON, the format number, then the schema. Never throws for what the file holds. */
export function parseManifest(text: string, id: string): ManifestRead {
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, problem: 'the manifest is not valid JSON', id, absent: false };
  }
  const format = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>)['format'] : undefined;
  if (!(FEATURES_FORMATS as readonly unknown[]).includes(format)) {
    const shown = typeof format === 'number' && Number.isInteger(format) && Math.abs(format) < 1e6 ? `format ${format}` : format === undefined ? 'no format' : 'a format that is not a number';
    return { ok: false, problem: `the manifest has ${shown}: this build reads features format ${FEATURES_FORMATS.join(', ')}`, id, absent: false };
  }
  const r = FeaturesManifestSchema.safeParse(withoutX(raw));
  if (!r.success) return { ok: false, problem: manifestProblem(r.error), id, absent: false };
  return { ok: true, manifest: r.data, id };
}

/** The manifest at `<sha>:<path>` of a repository: its size is checked before it is read, its blob id is its key. */
export async function readManifestAt(repo: GitRepo, sha: string, path: string): Promise<ManifestRead> {
  if (!isFullSha(sha) || pathProblem(path) !== null) return { ok: false, problem: 'the manifest path is not a plain repository path', id: null, absent: false };
  let listed: string | null;
  try {
    listed = await repo.tryRun(['ls-tree', '-l', '-z', sha, '--', path], { literalPathspecs: true });
  } catch (e) {
    if (e instanceof GitError) return { ok: false, problem: `git could not list the manifest: ${clean(e.message, 120)}`, id: null, absent: false };
    throw e;
  }
  const rec = (listed ?? '').split('\0').find((x) => x.endsWith(`\t${path}`));
  const m = rec ? /^\d+ blob ([0-9a-f]{40})\s+(\d+)\t/.exec(rec) : null;
  if (!m) return { ok: false, problem: `there is no ${path} at the reference commit`, id: null, absent: true };
  const id = m[1]!;
  if (Number(m[2]) > MAX_MANIFEST_BYTES) return { ok: false, problem: `the manifest is ${m[2]} bytes: larger than ${MAX_MANIFEST_BYTES / (1024 * 1024)} MB, not read`, id, absent: false };
  const text = (await repo.catBlobs([{ sha, path }], MAX_MANIFEST_BYTES)).get(`${sha}:${path}`);
  if (text === null || text === undefined) return { ok: false, problem: 'git could not read the manifest', id, absent: false };
  return parseManifest(text, id);
}

/** The manifest in a profile folder: a regular file (no link followed), its size checked before it is read, its SHA-256 its key. */
export function readManifestFile(file: string): ManifestRead {
  let size: number;
  try {
    const st = lstatSync(file);
    if (!st.isFile()) return { ok: false, problem: 'the manifest in the profile folder is not a regular file', id: null, absent: false };
    size = st.size;
  } catch {
    return { ok: false, problem: 'there is no manifest in the profile folder', id: null, absent: true };
  }
  if (size > MAX_MANIFEST_BYTES) return { ok: false, problem: `the manifest is ${size} bytes: larger than ${MAX_MANIFEST_BYTES / (1024 * 1024)} MB, not read`, id: null, absent: false };
  const buf = Buffer.alloc(size);
  const fd = openSync(file, 'r');
  try {
    let at = 0;
    while (at < size) {
      const n = readSync(fd, buf, at, size - at, at);
      if (n === 0) break;
      at += n;
    }
  } finally {
    closeSync(fd);
  }
  const id = `sha256:${createHash('sha256').update(buf).digest('hex')}`;
  return parseManifest(buf.toString('utf8'), id);
}

/** The features of a manifest in the shape the import works with (FORMATS.md 3.2 field by field). */
export function featuresOf(m: FeaturesManifest): RegFeature[] {
  return m.features.map((f) => ({
    id: f.id,
    area: clean(f.domain, 60),
    edition: f.attributes?.['edition'] ?? '',
    status: f.status,
    package: (f.packages ?? []).map((p) => clean(p, 200)).join(' + '),
    packages: (f.packages ?? []).map((p) => clean(p, 300)),
    description: clean(f.description, 600), // the page keeps the first 600 characters (the whole text is in the manifest)
    since: f.since === undefined || f.since.trim() === '' ? null : clean(f.since, 40),
    initiative: f.initiative?.id ?? null,
    slice: f.initiative?.slice === undefined || f.initiative.slice.trim() === '' ? null : clean(f.initiative.slice, 40),
    docs: f.help ?? null,
    coverage: f.coverage ?? null,
    exercisedBy: f.files ?? [],
    documents: (f.documents ?? []).map((d) => ({ path: d.path, type: d.type, note: d.note === undefined || d.note.trim() === '' ? null : clean(d.note, 200) })),
    agent: f.agent ? { state: f.agent.state, tool: f.agent.tool ?? null, reason: f.agent.reason === undefined ? null : clean(f.agent.reason, 300) } : null,
  }));
}
