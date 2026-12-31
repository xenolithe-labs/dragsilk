// Projects (round 5, W202). A record links to its project directly only when it is a Release, Initiative, Decision, Research
// or Bug (`OF_PROJECT`); every other record takes its project from one of those, by the rules of DESIGN-projects.md 2.2.
import { bad, notFound } from './errors.ts';
import type { Row, Tx } from './tx.ts';
import { resolve } from './ids.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

/** The ids of the projects, in the order of the project switch. */
export async function projectIds(tx: Tx): Promise<string[]> {
  return (await tx.all(`MATCH (p:Project) RETURN p.id AS id ORDER BY p.position, p.id`)).map((r: Row) => str(r['id']));
}

/**
 * The project of a record, or null. Direct for release, initiative, decision, research and bug; an item takes its release's;
 * work the release of the item it builds, else its stored release; check, review and note their work; an option its decision;
 * evidence the first record it shows; a comment the record it is on.
 */
export async function projectOfUid(tx: Tx, uid: string): Promise<string | null> {
  const q = async (cypher: string): Promise<string | null> => {
    const r = await tx.one(cypher, { uid });
    return r && r['p'] != null ? str(r['p']) : null;
  };
  const kind = uid.slice(0, uid.indexOf(':'));
  switch (kind) {
    case 'release':
    case 'initiative':
    case 'decision':
    case 'research':
    case 'bug':
      return q(`MATCH (n:Record {uid: $uid})-[:OF_PROJECT]->(p:Project) RETURN p.id AS p LIMIT 1`);
    case 'item':
      return q(`MATCH (n:Item {uid: $uid})-[:IN_RELEASE]->(:Release)-[:OF_PROJECT]->(p:Project) RETURN p.id AS p LIMIT 1`);
    case 'work':
      return (
        (await q(`MATCH (n:Work {uid: $uid})-[:BUILDS]->(:Item)-[:IN_RELEASE]->(:Release)-[:OF_PROJECT]->(p:Project) RETURN p.id AS p LIMIT 1`)) ??
        (await q(`MATCH (n:Work {uid: $uid})-[:FOR_RELEASE]->(:Release)-[:OF_PROJECT]->(p:Project) RETURN p.id AS p LIMIT 1`))
      );
    case 'option':
      return q(`MATCH (n:Option {uid: $uid})-[:OF]->(d:Decision)-[:OF_PROJECT]->(p:Project) RETURN p.id AS p LIMIT 1`);
    case 'evidence': {
      const shown = await tx.all(`MATCH (n:Evidence {uid: $uid})-[:SHOWS]->(t:Record) RETURN t.uid AS uid ORDER BY t.uid LIMIT 5`, { uid });
      for (const s of shown) {
        const p = await projectOfUid(tx, str(s['uid']));
        if (p) return p;
      }
      return null;
    }
    default:
      return null;
  }
}

/** `Query.projectOf`: any record id, or null when it has no project (or no project exists yet). */
export async function projectOfId(tx: Tx, raw: string): Promise<string | null> {
  const ref = await resolve(tx, raw);
  return projectOfUid(tx, ref.uid);
}

/**
 * The project a new record gets: the one named, else the project of the records it is about, else the only project there is.
 * Null when the database has no project yet (before the migration). Refuses when there are several and nothing says which.
 */
export async function inferProject(tx: Tx, explicit: string | null | undefined, subjectUids: string[]): Promise<string | null> {
  const known = await projectIds(tx);
  if (explicit) {
    if (!known.includes(explicit)) return notFound(`unknown project "${explicit.slice(0, 40)}" (${known.join(', ') || 'none yet'})`);
    // the record a command names decides: a --project that disagrees with it is refused
    for (const uid of subjectUids) {
      const p = await projectOfUid(tx, uid);
      if (p && p !== explicit) return bad(`--project ${explicit} disagrees with ${uid.slice(uid.indexOf(':') + 1)}, which is in ${p}`);
    }
    return explicit;
  }
  for (const uid of subjectUids) {
    const p = await projectOfUid(tx, uid);
    if (p) return p;
  }
  if (known.length === 0) return null;
  if (known.length === 1) return known[0]!;
  return bad(`say which project this is for: --project ${known.join(' | ')}`);
}

/** Link a record to its project (once). */
export async function linkProject(tx: Tx, uid: string, project: string | null): Promise<void> {
  if (!project) return;
  await tx.exec(`MATCH (n:Record {uid: $uid}), (p:Project {id: $p}) MERGE (n)-[:OF_PROJECT]->(p)`, { uid, p: project });
}
