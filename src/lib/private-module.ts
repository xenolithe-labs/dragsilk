// The one boundary to code that exists only in the owner's own checkout: the migrations of the owner's history, and the seed import. The code lives in `private/index.ts` at the repository root, which the public cut does not copy (it is not
// on public-allow.txt). Everything public reaches it through `loadPrivate()`; when the file is absent, or DRAGSILK_PUBLIC_BUILD=1
// says to behave as if it were (used to print the public help and to test this path), the callers say "not in this build".
//
// The types here are the whole contract: `private/index.ts` is typed against `PrivateModule`, and nothing public imports a
// file under src/migrate/ (the cut drops that folder).
import { existsSync } from 'node:fs';
import type { Driver } from 'neo4j-driver';
import type { TrackerConfig } from '../config.ts';
import type { Env } from '../env.ts';
import type { Tracker } from '../cli/tracker.ts';

/** What one migration round gets from the command (the owner's rounds 3, 4 and 5 share it; `out` and `file` are round 5 and round 3 only). */
export interface RoundRun {
  env: Env;
  config: TrackerConfig;
  step: string;
  file?: string;
  out?: string;
  dryRun: boolean;
  liveTrackerYes: boolean;
  outboxCount: number;
  say: (s: string) => void;
}

export interface Round {
  steps: readonly string[];
  run(o: RoundRun): Promise<number>;
}

export interface PrivateModule {
  importSeed(t: Tracker, path: string): Promise<{ items: number; work: number; decisions: number; releases: number; skipped: number }>;
  migrate(o: { tracker: Tracker; from: string; say: (s: string) => void }): Promise<boolean>;
  keepLegacy(from: string, home: string, say: (s: string) => void): string;
  round3: Round;
  round4: Round;
  round5: Round;
  /** Why the server must not start on this database, or null. */
  migrationProblem(driver: Driver): Promise<string | null>;
}

const ENTRY = new URL('../../private/index.ts', import.meta.url);

/** True when this build has the private module (the file is there and the public-build switch is off). */
export function hasPrivate(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['DRAGSILK_PUBLIC_BUILD'] !== '1' && existsSync(ENTRY);
}

/** The module, or null when this build does not have it. A module that is there but fails to load is an error, not "absent". */
export async function loadPrivate(env: NodeJS.ProcessEnv = process.env): Promise<PrivateModule | null> {
  if (!hasPrivate(env)) return null;
  const m = (await import(ENTRY.href)) as { priv: PrivateModule };
  return m.priv;
}

/** The text a command says when it needs the module and this build has none. */
export const notInThisBuild = (command: string): string => `${command}: not in this build (it exists only in the owner's own checkout)`;
