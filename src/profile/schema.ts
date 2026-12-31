// The project profile, format 1: `<data home>/projects/<id>/project.json` (docs/project-profile.md).
// One zod schema is the source of truth; `scripts/gen-schemas.ts` writes schema/project.schema.json from it, and a test keeps the two equal.
// The rules JSON Schema cannot hold are checked by the loader (src/profile/load.ts) and listed in PROFILE_RULES below.
import { z } from 'zod';
import { tagPatternProblem } from '../git/release-tags.ts';
import { refProblem } from '../git/safe.ts';
import { OwedChecksSchema } from '../graph/owed-checks.ts';
import { DEFAULT_BUGS_PATH, DEFAULT_RESEARCH_FOLDER } from './defaults.ts';

/** The profile format this build reads. */
export const PROFILE_FORMAT = 1;

/** A project id and a repository name: `my-app` (PROJECT_RE in src/graph/ids.ts). */
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const name = (what: string): z.ZodString => z.string().regex(NAME, { error: `${what} must be lower case letters, digits and dashes, at most 40, starting with a letter or digit (my-app)` });

/** A plain relative path of a repository or of the profile folder: letters, digits, `. _ - /`; never absolute, never `..`. */
const REL_PATH = /^(?!\/)(?!.*(^|\/)\.\.(\/|$))[A-Za-z0-9._/-]+$/;
const relPath = z.string().min(1).max(200).regex(REL_PATH, { error: 'must be a plain relative path (letters, digits, . _ - /; no .., not absolute)' });

/** One branch pattern: `main`, `release/{version}`. `{version}` at most once; it stands for `[0-9][A-Za-z0-9._-]{0,60}`. */
const BRANCH_PATTERN = /^[A-Za-z0-9._/-]*(\{version\})?[A-Za-z0-9._/-]*$/;

/** The default `work_slug_pattern` and `issue_id_pattern` (git/patterns.ts today): a profile may narrow them, never widen them. */
export const DEFAULT_WORK_SLUG_PATTERN = '^[a-z0-9][a-z0-9-]{0,99}$';
export const DEFAULT_ISSUE_ID_PATTERN = '^BUG-[A-Za-z0-9-]{1,200}$';

/** Strings the default work slug pattern refuses. A profile's pattern must refuse every one of them too ("no wider than the default"). */
export const WORK_SLUG_REFUSED_SAMPLES: readonly string[] = ['', 'A', '-a', 'a b', 'a/b', 'a.b', 'a_b', 'a'.repeat(101), '../x', 'a\nb', 'é', 'a;rm'];
/** Strings the default issue id pattern refuses: a profile's pattern must refuse them too. */
export const ISSUE_ID_REFUSED_SAMPLES: readonly string[] = ['', 'BUG-', 'bug-1', 'BUG-a b', 'BUG-a/b', 'BUG-a.b', `BUG-${'a'.repeat(201)}`, 'W1', 'BUG-a\nb', 'BUG-é'];

/** null when `src` is a regular expression that refuses every sample; otherwise what is wrong. */
export function narrowerProblem(src: string, refused: readonly string[]): string | null {
  let re: RegExp;
  try {
    re = new RegExp(src);
  } catch (e) {
    return `is not a regular expression (${(e as Error).message})`;
  }
  const passes = refused.filter((s) => re.test(s));
  return passes.length === 0 ? null : `is wider than the default: it accepts ${passes.map((s) => JSON.stringify(s.length > 20 ? `${s.slice(0, 20)}…` : s)).join(', ')}`;
}

const trailer = (def: string): z.ZodDefault<z.ZodString> => z.string().regex(/^[A-Z][A-Za-z-]{0,30}$/, { error: 'must be a trailer name: a capital letter, then letters and dashes (Work, Bug), at most 31' }).default(def);

const RepoSchema = z.strictObject({
  name: name('name'),
  path: z.string().min(1).max(1000).describe('Folder of the main checkout, absolute (scripts/profile-split.ts resolves a relative one against the old settings file and says so)'),
  reference_branch: z
    .string()
    .min(1)
    .max(255)
    .refine((v) => refProblem(v) === null, { error: 'must be a branch name git accepts (no spaces, no .., not starting with -)' })
    .default('main'),
  release_branches: z
    .array(z.string().max(100).regex(BRANCH_PATTERN, { error: 'must be a branch pattern: letters, digits, . _ - / and {version} at most once (main, release/{version})' }))
    .min(1)
    .max(10)
    .default(['main']),
  tag_pattern: z
    .string()
    .min(3)
    .max(60)
    .refine((v) => tagPatternProblem(v) === null, { error: 'must hold {version} exactly once and only letters, digits, . _ - / around it (v{version})' })
    .default('v{version}'),
  checkouts: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(100).describe('The checkout as the graph names it (main, release/1.2): today reference_checkouts[].name'),
        path: z.string().min(1).max(300).describe('Relative to the repository path, as today ("." = the main checkout; .. allowed, resolved against path)'),
        release: z.string().max(64).describe('The release the checkout holds (0.8.0); empty: none, as the old settings allowed'),
      }),
    )
    .max(20)
    .default([]),
  worktrees_folder: relPath.optional().describe('The folder (relative to path) whose sub-folders are worktrees; absent: none are listed (discovery through git comes later)'),
});

const RuleStartSchema = z
  .union([z.literal('all'), z.strictObject({ marker_file: relPath }), z.strictObject({ commit: z.string().regex(/^[0-9a-f]{40}$/, { error: 'must be a full commit id (40 lower case hex)' }) })], {
    error: 'must be "all", {"marker_file": "<repo path>"} or {"commit": "<40 hex>"}',
  })
  .default('all');

const CommitSchema = z.strictObject({
  work_trailer: trailer('Work'),
  issue_trailer: trailer('Bug'),
  work_slug_pattern: z
    .string()
    .max(200)
    .superRefine((v, ctx) => {
      const p = narrowerProblem(v, WORK_SLUG_REFUSED_SAMPLES);
      if (p) ctx.addIssue({ code: 'custom', message: `${p} (allowed: a pattern no wider than ${DEFAULT_WORK_SLUG_PATTERN})` });
    })
    .default(DEFAULT_WORK_SLUG_PATTERN),
  issue_id_pattern: z
    .string()
    .max(200)
    .regex(/^\^BUG-/, { error: 'must start with ^BUG- (the id form of the Bug record)' })
    .superRefine((v, ctx) => {
      const p = narrowerProblem(v, ISSUE_ID_REFUSED_SAMPLES);
      if (p) ctx.addIssue({ code: 'custom', message: `${p} (allowed: a pattern no wider than ${DEFAULT_ISSUE_ID_PATTERN})` });
    })
    .default(DEFAULT_ISSUE_ID_PATTERN),
  rule_start: RuleStartSchema,
});

const TIER_LEVELS = ['slice', 'merge', 'batch', 'release', 'on-demand'] as const;

const SourcesSchema = z.strictObject({
  bugs: z
    .strictObject({
      repo: name('repo'),
      path: relPath.default(DEFAULT_BUGS_PATH),
      areas_without_picture: z.array(z.string().min(1).max(60)).max(100).default([]),
      require_pictures: z.boolean().default(false).describe('Turns on the no-picture doctor list (open blocker or major product bugs about something on screen with no picture)'),
    })
    .optional(),
  features: z
    .strictObject({
      repo: name('repo'),
      location: z.enum(['repo', 'profile'], { error: 'must be "repo" or "profile"' }).default('repo'),
      path: relPath.optional().describe('Default .dragsilk/features.json (repo) or features.json (profile)'),
      generated_documents: z.array(z.string().min(1).max(300)).max(500).default([]),
      shared_file_features: z.number().int().min(1).max(1000).default(8),
    })
    .optional(),
  runs: z
    .strictObject({
      repo: name('repo').optional(),
      tiers: z
        .array(
          z.strictObject({
            name: name('name'),
            level: z.enum(TIER_LEVELS, { error: `must be one of ${TIER_LEVELS.join(', ')}` }),
            test: z.boolean(),
            paths: z.array(z.string().min(1).max(200)).max(50).optional(),
          }),
        )
        .max(50)
        .default([]),
      path_classes: z
        .strictObject({
          test: z.array(z.string().min(1).max(200)).max(50).optional().describe('Globs of files that are tests but no tier counts (helpers, harness)'),
          baseline: z.array(z.string().min(1).max(200)).max(50).optional().describe('Globs of picture baselines'),
          other: z.array(z.string().min(1).max(200)).max(50).optional().describe('Globs of files that are neither tests nor product (notes, scratch)'),
        })
        .optional(),
    })
    .optional(),
  research: z
    .strictObject({
      repo: name('repo'),
      path: relPath.default(DEFAULT_RESEARCH_FOLDER),
    })
    .optional(),
});

/** The rules the loader checks because JSON Schema cannot hold them; also the schema's description. */
export const PROFILE_RULES: readonly string[] = [
  'id equals the folder name',
  'repository names are unique across all profiles',
  'every sources.*.repo names a repos[].name of this profile',
  'at most one of each source key per installation',
  'a repository path is absolute',
  'the profiles folder is not inside any configured repository',
];

export const ProjectSchema = z
  .strictObject({
    $schema: z.string().optional(),
    format: z.literal(PROFILE_FORMAT, { error: `must be ${PROFILE_FORMAT}: this version reads profile format ${PROFILE_FORMAT}` }),
    id: name('id'),
    repos: z.array(RepoSchema).max(10).default([]),
    commit: CommitSchema.prefault({}),
    sources: SourcesSchema.prefault({}),
    /** W323 a (D760): checks a project owes per stage, `{ <stage>: [check names] }`; none by default. The schema is src/graph/owed-checks.ts's. */
    owed_checks: OwedChecksSchema.optional(),
  })
  .describe(
    `projects/<id>/project.json in the data home. Also checked by the loader, not expressible here: ${PROFILE_RULES.join('; ')}. issue_id_pattern starts with ^BUG-, and work_slug_pattern and issue_id_pattern are no wider than the defaults (tested against fixed samples). LATER keys (stages, vocab, brief) are refused in format 1 with 'not supported yet'. No field names code to run.`,
  );

/** A profile after parsing: every default filled in. */
export type Profile = z.output<typeof ProjectSchema>;
export type ProfileRepo = Profile['repos'][number];
export type ProfileCommit = Profile['commit'];

/** Keys the format has room for and this version does not read yet: refused, never silently ignored. */
export const LATER_KEYS: readonly string[] = ['stages', 'vocab', 'brief'];

/** The one line for a profile that does not parse: the file, the path of the setting, and what is allowed. */
function issueLine(file: string, i: z.core.$ZodIssue): string {
  const path = i.path.map((p, n) => (typeof p === 'number' ? `[${p}]` : `${n === 0 ? '' : '.'}${String(p)}`)).join('');
  if (i.code === 'unrecognized_keys') return `${file}: ${path === '' ? '' : `${path}: `}unknown setting ${i.keys.map((k) => `"${k}"`).join(', ')} (see schema/project.schema.json for the settings of format ${PROFILE_FORMAT})`;
  return `${file}: ${path === '' ? '(top)' : path}: ${i.message}`;
}

/** Parse one profile's JSON value. Throws one Error naming the file, the setting and the allowed values. */
export function parseProfile(raw: unknown, file: string): Profile {
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    const later = LATER_KEYS.filter((k) => k in raw);
    if (later.length > 0) throw new Error(`${file}: "${later[0]}" is not supported yet in format ${PROFILE_FORMAT}${later.length > 1 ? ` (nor ${later.slice(1).map((k) => `"${k}"`).join(', ')})` : ''}: remove it`);
  }
  const r = ProjectSchema.safeParse(raw);
  if (!r.success) throw new Error(r.error.issues.slice(0, 5).map((i) => issueLine(file, i)).join('; '));
  return r.data;
}
