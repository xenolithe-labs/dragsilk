// Which sources are configured, from today's in-memory config (the profile replaces this in a later brief).
import type { App } from '../graph/core.ts';
import { sourceOf } from '../profile/compile.ts';
import { repoSettings } from '../sync/git.ts';
import { sampleRepos } from '../config.ts';
import type { SourceKey } from './types.ts';

export function sourceConfigured(app: App, key: SourceKey): boolean {
  switch (key) {
    case 'bugs':
      // no bug repository in any profile: the sample project's folder stands in while it is loaded (runBugFiles), so a new installation shows its bug
      return Boolean(app.config.repo) || sampleRepos().length > 0;
    case 'features':
    case 'research':
      // with profiles: the profile names the source (research is read whether or not features are, and the other way round)
      if (app.profiles && app.profiles.length > 0) return sourceOf(app.profiles, key) !== null;
      // a repository is configured. (Not `registryRepoOf(app) !== null`: a configured repository whose folder is away still needs the import's own "cannot run" pass, which clears what an earlier import stored.)
      return repoSettings(app).length > 0;
    case 'runs':
      return true;
  }
}
