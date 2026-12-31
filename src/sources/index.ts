// `sourcesOf(app)`: the runners of the configured sources, in the order the sync calls them (bugs, features, research, runs).
// Research runs after features: the ids its front matter may name are the Feature and Domain records the features import wrote.
import type { App } from '../graph/core.ts';
import { importIfChanged } from '../registry/import.ts';
import { researchIfChanged } from '../registry/research-import.ts';
import { importRuns } from '../runs/import.ts';
import { runBugFiles } from '../sync/run.ts';
import { sourceConfigured } from './configured.ts';
import type { SourceRunner } from './types.ts';

const bugs: SourceRunner = {
  key: 'bugs',
  async sync(app, by) {
    const done = await runBugFiles(app, by); // reads the repository of `sourceRepoOf(app, 'bugs')` (see bugReadConfigOf)
    return { line: done.message ?? 'bug sync done', done };
  },
};

const features: SourceRunner = {
  key: 'features',
  async sync(app) {
    return { line: await importIfChanged(app) };
  },
};

const research: SourceRunner = {
  key: 'research',
  async sync(app) {
    return { line: await researchIfChanged(app) };
  },
};

const runs: SourceRunner = {
  key: 'runs',
  async sync(app) {
    // test knowledge: the run records of the inbox (a failure of this step never fails the sync)
    try {
      return { line: (await importRuns(app)).message };
    } catch (e) {
      return { line: `run import failed: ${e instanceof Error ? e.message.slice(0, 300) : String(e)}` };
    }
  },
};

export function sourcesOf(app: App): SourceRunner[] {
  return [bugs, features, research, runs].filter((s) => sourceConfigured(app, s.key));
}
