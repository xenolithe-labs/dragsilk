// Brief 3f, step 2: research is read for `sources.research` on its own. A profile with research and no `sources.features`
// imports the research topics and writes no Feature record; the features source does not run. Synthetic repository.
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runQuery } from '../src/cli/client.ts';
import { parseProfile } from '../src/profile/schema.ts';
import type { LoadedProfile } from '../src/profile/types.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { cleanup, startTestServer, tmp, type TestServer } from './helpers.ts';
import { scratchRepo } from './git-fixture.ts';

let g: Graph;
let S: TestServer | null = null;
beforeAll(() => {
  g = openGraph();
});
afterAll(async () => {
  await g.close();
  cleanup();
});
beforeEach(async () => {
  await reset(g.driver, 140);
});
afterEach(async () => {
  await S?.close();
  S = null;
});

/** A profile as the loader gives it (test servers take the profiles as they are; the settings are compiled by hand below). */
export function loadedProfile(json: Record<string, unknown>): LoadedProfile {
  const dir = tmp('tracker-profile-');
  return { id: String(json['id']), dir, file: join(dir, 'project.json'), sha256: '0'.repeat(64), profile: parseProfile(json, 'project.json') };
}

describe('research without features', () => {
  it('a profile with sources.research and no sources.features imports research and no Feature record', async () => {
    const r = scratchRepo({ 'README.md': 'scratch\n' }, 'chore: root');
    r.git('checkout', '-q', '-b', 'trunk');
    r.commit('docs: research', {
      'notes/research/layouts/README.md': '# Layouts\n\nDate: 2026-12-02\n\nA finding about layouts.\n',
      '.dragsilk/features.json': JSON.stringify({ format: 1, features: [{ id: 'a.one', domain: 'a', status: 'shipped', description: 'never read: no sources.features' }] }),
    });
    const profile = loadedProfile({ format: 1, id: 'acme-app', repos: [{ name: 'acme-app', path: r.dir, reference_branch: 'trunk' }], sources: { research: { repo: 'acme-app', path: 'notes/research' } } });
    S = await startTestServer({ config: { repo: undefined, repos: [{ name: 'acme-app', path: r.dir, research_folder: 'notes/research', reference_branch: 'trunk' }] }, extra: { profiles: [profile] } });
    const line = await S.srv.jobs.syncNow();
    expect(line).toMatch(/research import from acme-app trunk \w+: 1 research topics/);
    expect(line).not.toMatch(/registry import/);
    const rows = await g.cypher(`MATCH (r:Research) RETURN r.path AS path, r.title AS title, r.notShown AS n`);
    expect(rows).toEqual([{ path: 'notes/research/layouts', title: 'Layouts', n: null }]);
    expect((await g.cypher(`MATCH (f:Feature) RETURN count(f) AS c`))[0]!['c']).toEqual(0);
    // the Features view answers zeros, not null, on a graph with no feature list
    expect((await runQuery<{ featureList: { total: number; shown: number; domains: unknown[] } }>(S.url, `{ featureList { total shown domains { name } } }`, {})).featureList).toEqual({ total: 0, shown: 0, domains: [] });
    expect((await S.srv.jobs.syncNow())).toMatch(/research: unchanged/);
  }, 120_000);
});
