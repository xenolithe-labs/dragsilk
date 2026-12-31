// Calling mutations through the GraphQL schema (so the resolvers are covered too) and small fixtures.
import { expect } from 'vitest';
import type { BugFileInput } from '../../src/graph/sync.ts';
import type { Graph } from './helper.ts';

export function lit(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return `[${v.map(lit).join(', ')}]`;
  if (typeof v === 'object') return `{${Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).map(([k, x]) => `${k}: ${lit(x)}`).join(', ')}}`;
  return JSON.stringify(v);
}

export interface DoneOut {
  ok: boolean;
  id: string | null;
  message: string | null;
  change: { id: string; n: number; ownerN: number | null; summary: string } | null;
}

const SEL = 'ok id message change { id n ownerN summary }';

/** The arguments that are GraphQL enums (graphql/schema.graphql): written as bare words, as a client must. */
const ENUM_ARGS = new Set(['setBugSeverity.severity', 'editInitiative.status', 'setStage.state', 'setStage.on']);

/** Creating one of these takes a summary (W212 a): a test that does not care gets this one; `summary: null` or its own text says otherwise. */
const NEEDS_SUMMARY = new Set(['addItem', 'newWork', 'addRelease', 'newInitiative', 'ask']);
export const TEST_SUMMARY = 'A record made by a test, with a line that says what it is.';

export async function call(g: Graph, name: string, args0: Record<string, unknown>, by = 'owner', clientKey?: string, fromPage = true): Promise<{ done: DoneOut | null; errors: { message: string; code: string }[] }> {
  const caller = clientKey ? { by, clientKey } : { by };
  const args = NEEDS_SUMMARY.has(name) && !('summary' in args0) ? { ...args0, summary: TEST_SUMMARY } : args0;
  const argText = Object.entries({ ...args, caller }).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${ENUM_ARGS.has(`${name}.${k}`) && typeof v === 'string' ? v : lit(v)}`).join(', ');
  const r = await g.gql(`mutation { ${name}(${argText}) { ${SEL} } }`, undefined, fromPage);
  const errors = (r.errors ?? []).map((e) => ({ message: e.message, code: String(e.extensions?.['code'] ?? '') }));
  return { done: (r.data?.[name] as DoneOut | null | undefined) ?? null, errors };
}

/** The call must succeed. */
export async function must(g: Graph, name: string, args: Record<string, unknown>, by = 'owner', clientKey?: string): Promise<DoneOut> {
  const r = await call(g, name, args, by, clientKey);
  expect(r.errors, `${name} ${JSON.stringify(args)}`).toEqual([]);
  return r.done!;
}

/** The call must be refused with this message; nothing may have changed (the caller checks that). */
export async function refused(g: Graph, name: string, args: Record<string, unknown>, message: RegExp | string, by = 'owner'): Promise<string> {
  const r = await call(g, name, args, by);
  expect(r.errors.length, `${name} ${JSON.stringify(args)} should be refused`).toBe(1);
  if (typeof message === 'string') expect(r.errors[0]!.message).toBe(message);
  else expect(r.errors[0]!.message).toMatch(message);
  return r.errors[0]!.code;
}

export async function releases(g: Graph): Promise<void> {
  await g.cypher(
    `UNWIND [['0.7.1', 'in-progress', 1], ['0.8.0', 'in-progress', 2], ['backlog', 'planned', 3], ['later', 'planned', 4]] AS r
     CREATE (:Release:Record {id: r[0], uid: 'release:' + r[0], title: 'Release ' + r[0], status: r[1], position: toFloat(r[2])})`,
  );
}

export function bugFile(id: string, over: Partial<BugFileInput> = {}): BugFileInput {
  return {
    id,
    title: `Title of ${id}`,
    severity: 'major',
    status: 'open',
    kind: 'product',
    area: 'app',
    found: '2026-12-03',
    source: 'e2e',
    fixedIn: '',
    text: `## What happens\n${id}`,
    path: `/acme/docs/bugs/${id}.md`,
    seenIn: [{ worktree: 'integrate-071', severity: over.severity ?? 'major', status: over.status ?? 'open' }],
    ...over,
  };
}

/** Two reference checkouts that carry 0.7.1 and 0.8.0, plus main. */
export async function checkouts(g: Graph): Promise<void> {
  const r = await must(
    g,
    'syncWorktrees',
    {
      worktrees: [
        { id: 'integrate-071', path: '/acme/.claude/worktrees/integrate-071', reference: true, branch: 'integrate/0.7.1', release: '0.7.1' },
        { id: 'integrate-080', path: '/acme/.claude/worktrees/integrate-080', reference: true, branch: 'integrate/0.8.0', release: '0.8.0' },
        { id: 'main', path: '/acme', reference: true, branch: 'main' },
      ],
    },
    'bug sync',
  );
  expect(r.ok).toBe(true);
}

export async function syncBugs(g: Graph, bugs: BugFileInput[], run = 'r1', complete = true): Promise<DoneOut> {
  return must(g, 'syncBugs', { bugs, run, complete }, 'bug sync');
}

export async function changes(g: Graph): Promise<Record<string, unknown>[]> {
  return g.cypher(`MATCH (c:Change) RETURN c.n AS n, c.id AS id, c.kind AS kind, c.ownerN AS ownerN, c.action AS action, c.summary AS summary, c.by AS by, c.undone AS undone, c.pickedUpAt IS NOT NULL AS pickedUp ORDER BY c.n`);
}
