// The tier table and the path rules, from the project profile (`sources.runs.tiers` and `sources.runs.path_classes`, PROFILE.md 4.4).
// Nothing here names a project's tools or folders: with no tier table the report shows runs and says so. A path is classed by the
// project's globs (registry/glob.ts, no regular expression is built from them) plus the file-name conventions every JavaScript project shares.
import { compileGlob } from '../registry/glob.ts';
import type { App } from '../graph/core.ts';

export interface TierSpec {
  name: string;
  /** The earliest level that runs it. */
  level: 'slice' | 'merge' | 'batch' | 'release' | 'on-demand';
  /** Is it a test tier (the others cost time and fail but are not tests). */
  test: boolean;
  /** Globs that class a test file into this tier; the first tier (in profile order) whose glob matches wins. */
  paths?: readonly string[] | undefined;
}
export interface PathClasses {
  test?: readonly string[] | undefined;
  baseline?: readonly string[] | undefined;
  other?: readonly string[] | undefined;
}
/** What the report needs of the profile's `runs` source. */
export interface RunsProfile {
  tiers: readonly TierSpec[];
  pathClasses: PathClasses;
}
export const NO_RUNS_PROFILE: RunsProfile = { tiers: [], pathClasses: {} };

export const NO_TIER_TABLE = 'no tier table in the profile (sources.runs.tiers)';

/** The `runs` source of the profiles, or the empty one (no tiers, no path classes). */
export function runsProfileOf(app: Pick<App, 'profiles'>): RunsProfile {
  // a profile built by hand (a test) may have no `sources` at all
  for (const p of app.profiles ?? []) {
    const s = p.profile.sources?.runs;
    if (s) return { tiers: s.tiers ?? [], pathClasses: s.path_classes ?? {} };
  }
  return NO_RUNS_PROFILE;
}

const matcher = (globs: readonly string[] | undefined): ((p: string) => boolean) => {
  const ms = (globs ?? []).map(compileGlob);
  return (p) => ms.some((m) => m(p));
};

/** The tier of a TEST file by its path (null: no test tier of the profile claims it). */
export function tierOfTestFile(path: string, tiers: readonly TierSpec[]): string | null {
  for (const t of tiers) if (t.test && t.paths && matcher(t.paths)(path)) return t.name;
  return null;
}

/** The tiers that have a path rule (their files can be counted). */
export const tiersWithPathRule = (tiers: readonly TierSpec[]): string[] => tiers.filter((t) => t.test && t.paths && t.paths.length > 0).map((t) => t.name);

/** What a repository path is, for the git lines of the report: a test, a picture baseline, the product, or other. */
export type PathClass = 'test' | 'baseline' | 'product' | 'other';

// conventions that hold for any JavaScript or Rust project
const BASELINE = /(?:^|\/)__image_snapshots__\/.+\.png$|-snapshots\/.+\.png$/;
const TEST_FILE = /\.(?:test|spec|stories)\.[cm]?[jt]sx?$/;
const OTHER = /^(?:docs|website|coverage|\.github)\/|\.(?:md|mdx|txt|json|toml|ya?ml|lock)$|^(?:LICENSE|\.gitignore|\.gitattributes)/;

export function classOfPath(path: string, p: RunsProfile): PathClass {
  if (BASELINE.test(path) || matcher(p.pathClasses.baseline)(path)) return 'baseline';
  if (TEST_FILE.test(path) || /^tests?\//.test(path) || /(?:^|\/)tests\/[^/]+\.rs$/.test(path) || matcher(p.pathClasses.test)(path) || tierOfTestFile(path, p.tiers) !== null) return 'test';
  if (OTHER.test(path) || matcher(p.pathClasses.other)(path)) return 'other';
  return 'product';
}
