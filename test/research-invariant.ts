// THE INVARIANT OF THE RESEARCH CLEAN-UP, as a test helper (see `sweepResearch` in src/registry/research-import.ts). After any sync, every Research node an
// import ever wrote to (`origin = 'import'`, or a `readme`) is one of two things and nothing in between:
//   1. PROVEN: it carries `readKey`, equal to the research repository's `researchRead`, and that value starts with the prefix of THIS version of the
//      import and of the gate (`GATE_PROOF_PREFIX`): the current gate read its file in the last import;
//   2. BLANK: the title is the topic name, no summary, no front matter lines, no date, no link the import made from the text, no proof, and a reason
//      in `notShown`.
import { expect } from 'vitest';
import { GATE_PROOF_PREFIX, NOT_SHOWN } from '../src/registry/snapshot.ts';
import type { Graph } from './graph/helper.ts';

/** What is true of the repositories at the moment of the check, so that a blank record's reason can be tested (see `invariant`). */
export interface BlankContext {
  /** The names of the repositories in the settings. */
  configured: string[];
  /** The research repository's folder and reference branch are there: an import can run. */
  runnable: boolean;
  /** The paths of the topics that have a README at the tip of the research repository. */
  topics: string[];
}

/**
 * Round 5 (M-A of the fourth review), the second half of the invariant: a record is blank only for a REASON THAT IS STILL TRUE, or the stored key
 * is absent on every repository, so the next sync imports again and the text comes back. `repositoryGone`: its repository is not in the settings;
 * `importNotRun`: the import cannot run; `notRead`: its path has no README at the tip.
 */
export async function invariant(g: Graph, where: string, ctx?: BlankContext): Promise<void> {
  const keys = await g.cypher(`MATCH (r:Repository) WHERE r.researchKey IS NOT NULL RETURN count(r) AS c`);
  const keyStored = Number(keys[0]?.['c'] ?? 0) > 0;
  const proof = ((await g.cypher(`MATCH (r:Repository) WHERE r.researchRead IS NOT NULL RETURN r.researchRead AS p`))[0]?.['p'] ?? null) as string | null;
  const rows = await g.cypher(
    `MATCH (n:Research) WHERE n.origin = 'import' OR n.readme IS NOT NULL OPTIONAL MATCH (n)-[a:ABOUT]->() WHERE a.source IN ['readme', 'text'] RETURN n.id AS id, n.path AS path, n.readKey AS key, n.notShown AS notShown, n.title AS title, n.summary AS summary, n.badAbout AS bad, n.frontIssues AS issues, n.date AS date, count(a) AS links`,
  );
  for (const r of rows) {
    const id = String(r['id']);
    const reason = r['notShown'] as string | null;
    // proven: the record's proof is the repository's, of this version; or no key is stored (the sweep dropped it with the proof: the next sync imports again) and the record's own proof is of this version
    const proven = r['key'] !== null && ((proof !== null && r['key'] === proof && proof.startsWith(GATE_PROOF_PREFIX)) || (!keyStored && String(r['key']).startsWith(GATE_PROOF_PREFIX)));
    if (proven) continue;
    const sup = Number((await g.cypher(`MATCH (n:Research {id: $id})-[e:SUPERSEDED_BY]->() WHERE e.source = 'readme' RETURN count(e) AS c`, { id }))[0]?.['c'] ?? 0);
    const blank =
      sup === 0 &&
      r['key'] === null && r['notShown'] !== null && r['summary'] === '' && (r['bad'] as unknown[]).length === 0 && (r['issues'] as unknown[]).length === 0 && r['date'] === null && Number(r['links']) === 0 && r['title'] === String(r['path']).split('/').pop();
    if (blank && ctx && keyStored) {
      const repo = (await g.cypher(`MATCH (n:Research {id: $id}) RETURN n.repo AS repo`, { id }))[0]?.['repo'] as string;
      const holds = reason === NOT_SHOWN.repositoryGone ? !ctx.configured.includes(repo) : reason === NOT_SHOWN.importNotRun ? !ctx.runnable : reason === NOT_SHOWN.notRead ? !ctx.topics.includes(String(r['path'])) : false;
      expect(holds, `${where}: ${id} (${String(r['path'])}) is blank for "${reason}", which is no longer true, and a key is stored: it would stay blank behind "unchanged"`).toBe(true);
    }
    expect(blank, `${where}: ${id} (${String(r['path'])}) has neither the proof of this gate version nor a blank text: ${JSON.stringify({ ...r, summary: String(r['summary']).slice(0, 20) })}`).toBe(true);
  }
}
