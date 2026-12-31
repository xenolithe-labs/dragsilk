// Profiles for tests that need a project's commit contract (test servers skip the compile step, so a contract reaches them as `profiles`).
import { parseProfile } from '../src/profile/schema.ts';
import type { LoadedProfile } from '../src/profile/types.ts';

/** A marker file a profile may name; a test that wants the old "rule starts at the commit that adds the file" behaviour uses it. */
export const MARKER_FILE = 'scripts/commit-structure/start.json';

/** One loaded profile for the repository `repoName` at `path`, with the given `commit` block. */
export function profileFor(repoName: string, path: string, commit: Record<string, unknown> = {}, more: Record<string, unknown> = {}): LoadedProfile {
  const id = 'acme-app';
  return { id, dir: `/h/projects/${id}`, file: `/h/projects/${id}/project.json`, sha256: '0'.repeat(64), profile: parseProfile({ format: 1, id, repos: [{ name: repoName, path }], commit, ...more }, 'project.json') };
}

/** `ServerOptions.profiles` for a test server whose repository starts its rule at the marker file (the pre-profile behaviour). */
export const markerProfiles = (repoName: string, path: string, more: Record<string, unknown> = {}): LoadedProfile[] => [profileFor(repoName, path, { rule_start: { marker_file: MARKER_FILE }, issue_id_pattern: '^BUG-\\d{8}-[a-z0-9]+(?:-[a-z0-9]+)*$' }, more)];
