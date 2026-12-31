// Removing the sample project's records from the graph: the project, its releases, items, work, decisions (and their options), bugs, and the
// commits and files read from the sample repository. Written straight to the graph, like the setup that made the project (src/install/project.ts).
import type { Driver } from 'neo4j-driver';
import { withWrite } from '../db/access.ts';
import { SAMPLE_PROJECT } from './sample.ts';

/** Delete everything of the project "sample". Returns how many nodes went. The decision counter is not turned back. */
export async function removeSampleProject(driver: Driver): Promise<number> {
  return withWrite(driver, async (tx) => {
    const id = SAMPLE_PROJECT;
    const before = Number((await tx.one(`MATCH (n) RETURN count(n) AS c`))?.['c'] ?? 0);
    // the records, found through the project, its releases, its items and the work that builds them
    await tx.exec(
      `MATCH (p:Project {id: $id})
       OPTIONAL MATCH (r:Release)-[:OF_PROJECT]->(p)
       OPTIONAL MATCH (i:Item)-[:IN_RELEASE]->(r)
       OPTIONAL MATCH (w:Work) WHERE (w)-[:BUILDS]->(i) OR (w)-[:FOR_RELEASE]->(r)
       OPTIONAL MATCH (d:Decision) WHERE (d)-[:OF_PROJECT]->(p) OR (d)-[:CONCERNS]->(r) OR (d)-[:ABOUT]->(w)
       OPTIONAL MATCH (o:Option)-[:OF]->(d)
       OPTIONAL MATCH (b:Bug)-[:OF_PROJECT]->(p)
       WITH p, collect(DISTINCT r) + collect(DISTINCT i) + collect(DISTINCT w) + collect(DISTINCT d) + collect(DISTINCT o) + collect(DISTINCT b) AS doomed
       FOREACH (n IN doomed | DETACH DELETE n)
       DETACH DELETE p`,
      { id },
    );
    await tx.exec(`MATCH (f:File)-[:IN_REPO]->(r:Repository {id: $id}) DETACH DELETE f`, { id });
    await tx.exec(`MATCH (c:Commit {repo: $id}) DETACH DELETE c`, { id });
    await tx.exec(`MATCH (r:Repository {id: $id}) DETACH DELETE r`, { id });
    const after = Number((await tx.one(`MATCH (n) RETURN count(n) AS c`))?.['c'] ?? 0);
    return before - after;
  });
}
