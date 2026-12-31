// The one place that says where the profiles live: `<data home>/projects` (PROFILE.md 1).
import { join } from 'node:path';
import type { Env } from '../env.ts';

/** The profiles folder: one sub-folder per project, named by the project id, holding `project.json`. */
export const profilesDir = (env: Pick<Env, 'homeDir'>): string => join(env.homeDir, 'projects');
