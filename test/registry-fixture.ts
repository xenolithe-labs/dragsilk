// Test helper: a `features` format 1 manifest (FORMATS.md 3) from feature rows written the way the tests wrote registry entries
// before the registry reader left the core (`area`, `package` as `a + b`, `exercisedBy`, `edition`). Synthetic data only.

/** Where the features import reads the manifest by default (`location: "repo"`). */
export const MANIFEST_PATH = '.dragsilk/features.json';

/** One feature row: the manifest's own keys, or the older names (`area`, `package`, `exercisedBy`, `edition`, `initiative` and `slice` as text). */
export type Row = Record<string, unknown>;

export function manifestFeature(o: Row): Record<string, unknown> {
  const { area, package: pkg, exercisedBy, edition, initiative, slice, docs, ...rest } = o;
  const out: Record<string, unknown> = { status: 'shipped', description: 'd', ...rest };
  if (area !== undefined) out['domain'] = area;
  if (typeof pkg === 'string') out['packages'] = pkg.split(/\s\+\s|,/).map((p) => p.trim()).filter((p) => p !== '');
  if (exercisedBy !== undefined) out['files'] = exercisedBy;
  if (edition !== undefined) out['attributes'] = { ...((rest['attributes'] as Record<string, string> | undefined) ?? {}), edition };
  if (typeof initiative === 'string') out['initiative'] = { id: initiative, ...(typeof slice === 'string' ? { slice } : {}) };
  if (typeof docs === 'string') out['help'] = docs;
  return out;
}

/** The manifest's text: `format: 1`, the features, and any other top-level key (`packages`, `commands`, `tools`, `initiatives`). */
export function manifestOf(features: readonly Row[], rest: Record<string, unknown> = {}): string {
  return `${JSON.stringify({ format: 1, ...rest, features: features.map(manifestFeature) }, null, 1)}\n`;
}
