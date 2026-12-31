// The read of `Query.workFacts`: the facts of every work item and the release tags that wait for the owner, from one read transaction.
import { read, type App } from './core.ts';
import { loadFacts } from './work-facts.ts';
import type { WorkFactsOut } from '../lib/work-facts.ts';

export function workFactsOut(app: App): Promise<WorkFactsOut> {
  return read(app, async (tx) => {
    const l = await loadFacts(app, tx);
    return { asOf: l.asOf, idleHours: l.idleHours, works: [...l.facts.values()].sort((a, b) => a.id.localeCompare(b.id)), releaseTags: l.releaseTags };
  });
}
