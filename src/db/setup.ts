// Constraints and the fixed nodes. Run by `pnpm db:up` and by the tests; idempotent.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Driver } from 'neo4j-driver';
import { repoRoot } from '../env.ts';
import { withWrite } from './access.ts';

/** The eleven stages in order, with the words the page shows (the stage design). */
export const STAGE_ROWS = [
  ['brief', 'Brief'],
  ['design', 'Design'],
  ['design-review', 'Design review'],
  ['build', 'Build'],
  ['review', 'Review'],
  ['fix', 'Fixes'],
  ['merged', 'Merged'],
  ['combined-check', 'Check of everything merged'],
  ['proof', 'Release checks'],
  ['owner-word', 'Your word'],
  ['released', 'Released'],
] as const;

export function constraintStatements(): string[] {
  const text = readFileSync(join(repoRoot, 'db', 'constraints.cypher'), 'utf8');
  const lines = text.split('\n').filter((l) => !l.trim().startsWith('//') && l.trim() !== '');
  return lines.join('\n').split(/;\s*(?:\n|$)/).map((s) => s.trim()).filter(Boolean);
}

export async function applyConstraints(driver: Driver): Promise<number> {
  const session = driver.session();
  try {
    const stmts = constraintStatements();
    for (const s of stmts) await session.run(s);
    return stmts.length;
  } finally {
    await session.close();
  }
}

export interface SeedInput {
  /** The first W number a new decision gets (from dragsilk.config.json). Used only when the counter is made. */
  nextW: number;
}

/** Meta.migration of a database whose data is in the round 5 shape (set by the seed on an empty database, or by the migration that made that shape). */
export const MIGRATION_DONE = 'round5-complete';

export async function seedFixedNodes(driver: Driver, input: SeedInput): Promise<void> {
  await withWrite(driver, async (tx) => {
    // H3: only a database that holds no records yet is marked "round 5 complete" by the seed. Seeding a database that holds old data
    // would mark unmigrated data as migrated.
    const records = Number((await tx.one(`MATCH (n:Record) RETURN count(n) AS c`))?.['c'] ?? 0);
    const marked = (await tx.one(`MATCH (m:Meta {id: 'meta'}) WHERE m.migration IS NOT NULL RETURN 1 AS x`)) !== null;
    await tx.exec(
      `UNWIND $stages AS s
       MERGE (n:Stage {id: s.id}) SET n.title = s.title, n.position = s.position`,
      { stages: STAGE_ROWS.map(([id, title], i) => ({ id, title, position: i + 1 })) },
    );
    await tx.exec(`MERGE (:Queue {id: 'queue'})`);
    await tx.exec(`MERGE (:Owner {id: 'owner'})`);
    await tx.exec(`MERGE (:Meta {id: 'meta'})`);
    await tx.exec(
      `UNWIND $counters AS c
       MERGE (n:Counter {id: c.id}) ON CREATE SET n.value = c.value, n.lock = 0`,
      {
        counters: [
          { id: 'change', value: 0 },
          { id: 'ownerChange', value: 0 },
          { id: 'item', value: 0 },
          { id: 'evidence', value: 0 },
          { id: 'initiative', value: 0 },
          { id: 'decision', value: input.nextW - 1 },
        ],
      },
    );
    if (records === 0 && !marked) await tx.exec(`MATCH (m:Meta {id: 'meta'}) SET m.migration = $m`, { m: MIGRATION_DONE });
  });
}
