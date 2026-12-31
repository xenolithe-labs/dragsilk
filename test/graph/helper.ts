// Helpers for the tests that need the throwaway database. They refuse any bolt port that is not a test port (the per-worktree
// range of scripts/testenv.ts, one of this worktree's own ports, or the old fixed 7692-7695), so a test can never reach the
// tracker's real database (7690) or the owner's dev database (7687).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { graphql, type ExecutionResult, type GraphQLSchema } from 'graphql';
import type { Driver } from 'neo4j-driver';
import { inject } from 'vitest';
import type { TrackerConfig } from '../../src/config.ts';
import { makeDriver } from '../../src/db/driver.ts';
import { applyConstraints, seedFixedNodes } from '../../src/db/setup.ts';
import type { App } from '../../src/graph/core.ts';
import { BOLT_BASE, SLOTS, TEST_ENV } from '../../scripts/testenv.ts';
import { buildSchema } from '../../src/graph/schema.ts';

export function assertTestBolt(uri: string): void {
  const m = /:(\d+)$/.exec(uri);
  const port = m ? Number(m[1]) : 0;
  const own = [TEST_ENV.unit.bolt, TEST_ENV.restore.bolt, TEST_ENV.e2e.bolt];
  const ok = own.includes(port) || (port >= BOLT_BASE && port < BOLT_BASE + SLOTS * 3) || (port >= 7692 && port <= 7695);
  if (!ok) throw new Error(`refusing to run a test against bolt port ${port || uri}: tests may only use ${BOLT_BASE} to ${BOLT_BASE + SLOTS * 3 - 1} (or 7692 to 7695)`);
}

export const TEST_CONFIG: TrackerConfig = Object.freeze({
  repo: '/nonexistent/acme-app',
  reference_checkouts: [],
  next_w: 140,
  port: 4601,
  // no repository is read by the sync unless a test names one (the default would read this very repository)
  repos: [],
  // the settings of the installation these tests were written on: what the code no longer assumes
  default_project: 'acme-app',
  runs_repo: 'acme-app',
  // two machines, as the tests were written (the code's own default is the one machine of this computer)
  machines: [{ name: 'main', os: 'macos' as const }, { name: 'lane', os: 'linux' as const }],
  bugs_path: 'docs/bugs',
  backup_dir: '/nonexistent/backup',
  // never the user's own run inbox (its default is inside the data home)
  runs_inbox: mkdtempSync(join(tmpdir(), 'tracker-runs-inbox-')),
  not_on_screen_areas: ['e2e-real', 'test', 'testing', 'proof', 'release', 'scripts', 'stories', 'agent-access', 'agents', 'mcp'],
});

export function testNeo(): { uri: string; user: string; password: string } {
  const neo = inject('neo');
  assertTestBolt(neo.uri);
  return neo;
}

export function testDriver(): Driver {
  const neo = testNeo();
  return makeDriver(neo.uri, { user: neo.user, password: neo.password });
}

/**
 * R3-2: the server's real entry starts only on a database marked for its data home (db:up marks the one it sets up). A test that runs
 * the entry against the throwaway database marks it for the test's data home first.
 */
export async function markTestDatabase(home: string): Promise<void> {
  const { writeHomeMarker } = await import('../../src/db/home-marker.ts');
  const d = testDriver();
  try {
    await writeHomeMarker(d, home);
  } finally {
    await d.close();
  }
}

/** Empty the database (the constraints stay) and put the fixed nodes back. */
export async function reset(driver: Driver, nextW = TEST_CONFIG.next_w): Promise<void> {
  const s = driver.session();
  try {
    await s.run('MATCH (n) DETACH DELETE n');
  } finally {
    await s.close();
  }
  await applyConstraints(driver);
  await seedFixedNodes(driver, { nextW });
}

export interface Graph {
  driver: Driver;
  app: App;
  events: { count: number };
  schema: () => Promise<GraphQLSchema>;
  /** `fromPage` = the call comes from the owner's page (the default: most tests are the owner). */
  gql: (query: string, variables?: Record<string, unknown>, fromPage?: boolean) => Promise<ExecutionResult>;
  /** Run a Cypher read and give back plain rows. */
  cypher: (query: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>[]>;
  close: () => Promise<void>;
}

export function openGraph(evidenceDir: string | null = null): Graph {
  const driver = testDriver();
  const events = { count: 0 };
  const app: App = { driver, config: TEST_CONFIG, evidenceDir, onCommit: () => void events.count++ };
  let schema: GraphQLSchema | null = null;
  const getSchema = async (): Promise<GraphQLSchema> => (schema ??= await buildSchema(app));
  return {
    driver,
    app,
    events,
    schema: getSchema,
    gql: async (query, variables, fromPage = true) => graphql({ schema: await getSchema(), source: query, variableValues: variables, contextValue: { fromPage } }),
    cypher: async (query, params = {}) => {
      const s = driver.session();
      try {
        const r = await s.run(query, params);
        const { plain } = await import('../../src/graph/tx.ts');
        return r.records.map((rec) => Object.fromEntries(rec.keys.map((k) => [String(k), plain(rec.get(k))])));
      } finally {
        await s.close();
      }
    },
    close: () => driver.close(),
  };
}
