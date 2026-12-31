// The shapes the profile code hands to the rest of the server (docs/project-profile.md).
import type { Profile } from './schema.ts';

export type { Profile, ProfileCommit, ProfileRepo } from './schema.ts';

/** The four built-in readers a profile can point somewhere (SOURCES.md 1). */
export type ProfileSourceKey = 'bugs' | 'features' | 'runs' | 'research';
export const PROFILE_SOURCE_KEYS: readonly ProfileSourceKey[] = ['bugs', 'features', 'runs', 'research'];

/** One profile as the loader read it at start: its folder, its file, the hash of the file's bytes, and the parsed value. */
export interface LoadedProfile {
  readonly id: string;
  /** The profile folder, `<data home>/projects/<id>`. */
  readonly dir: string;
  /** `<dir>/project.json`. */
  readonly file: string;
  /** sha256 of the file's bytes, hex: `info.profiles` shows it so a start with an older file is visible. */
  readonly sha256: string;
  readonly profile: Profile;
}

/** What `loadProfiles` gives: the profiles, and lines about folders it ignored (a folder with no project.json). */
export interface ProfileLoad {
  readonly profiles: readonly LoadedProfile[];
  readonly warnings: readonly string[];
}
