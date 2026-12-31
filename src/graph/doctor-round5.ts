// The doctor lists of round 5: what the database holds that the declared model does not know (W176 C), records with no project
// or whose project does not agree with the rules of DESIGN-projects.md 2.2 (W202), records with no summary or a summary that
// breaks the rules (W210 a, W212 a), and a context that does not have its two parts. Registered with the doctor like the others.
import { clean } from '../git/safe.ts';
import { registerDoctorList } from './doctor.ts';
import { modelFindings } from './model-check.ts';
import { contextProblem, summaryProblem } from '../lib/summary.ts';
import { slugProblem, stubCap } from '../sync/stubs.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const MAX = 200;

registerDoctorList(async ({ tx }) => {
  const f = await modelFindings(tx);
  return { key: 'model-unknown', title: 'Things in the database that the declared model does not know', information: false, beforeRule: false, lines: f.slice(0, MAX).map((x) => ({ id: null, text: x.text, command: x.what === 'constraint' ? 'add the constraint to db/constraints.cypher' : 'add it to src/model/model.ts, or remove it from the database' })), total: f.length };
});

registerDoctorList(async ({ tx }) => {
  // a database before the projects migration has no project: nothing to check against
  if (!(await tx.one(`MATCH (p:Project) RETURN 1 AS x LIMIT 1`))) return null;
  const lines: { id: string | null; text: string; command: string | null }[] = [];
  const direct = await tx.all(
    `MATCH (n:Record) WHERE (n:Release OR n:Initiative OR n:Decision OR n:Research OR n:Bug) AND NOT (n)-[:OF_PROJECT]->(:Project) RETURN n.id AS id, labels(n)[0] AS label ORDER BY label, id LIMIT 500`,
  );
  // a research record and a bug take the project of their repository when dragsilk sync reads them; the others are made with --project
  for (const r of direct) lines.push({ id: str(r['id']), text: `${str(r['label']).toLowerCase()} ${str(r['id'])} has no project`, command: r['label'] === 'Research' || r['label'] === 'Bug' ? 'dragsilk sync (the record takes the project of its repository)' : null });
  const items = await tx.all(`MATCH (i:Item) WHERE NOT (i)-[:IN_RELEASE]->(:Release)-[:OF_PROJECT]->(:Project) RETURN i.id AS id ORDER BY id LIMIT 200`);
  for (const r of items) lines.push({ id: str(r['id']), text: `item ${str(r['id'])} reaches no project (its release has none)`, command: null });
  const works = await tx.all(`MATCH (w:Work) WHERE NOT (w)-[:BUILDS]->(:Item)-[:IN_RELEASE]->(:Release)-[:OF_PROJECT]->(:Project) AND NOT (w)-[:FOR_RELEASE]->(:Release)-[:OF_PROJECT]->(:Project) RETURN w.id AS id ORDER BY id LIMIT 200`);
  for (const r of works) lines.push({ id: str(r['id']), text: `work ${str(r['id'])} reaches no project (no item and no stored release)`, command: 'dragsilk link I-… <slug>' });
  const r1 = await tx.all(`MATCH (p:Initiative)-[:OF_PROJECT]->(a:Project) MATCH (i:Item)-[:IN_INITIATIVE]->(p) MATCH (i)-[:IN_RELEASE]->(:Release)-[:OF_PROJECT]->(b:Project) WHERE a <> b RETURN i.id AS id, p.id AS p ORDER BY id`);
  for (const r of r1) lines.push({ id: str(r['id']), text: `rule 1: ${str(r['id'])} is in initiative ${str(r['p'])} of another project than its release`, command: `dragsilk item ${str(r['id'])} --initiative none` });
  const r2 = await tx.all(`MATCH (w:Work)-[:BUILDS]->(:Item)-[:IN_RELEASE]->(:Release)-[:OF_PROJECT]->(a:Project) MATCH (w)-[:FOR_RELEASE]->(:Release)-[:OF_PROJECT]->(b:Project) WHERE a <> b RETURN w.id AS id ORDER BY id`);
  for (const r of r2) lines.push({ id: str(r['id']), text: `rule 2: work ${str(r['id'])} builds an item of one project and is stored in a release of another`, command: null });
  const r3 = await tx.all(
    `MATCH (b:Bug)-[:OF_PROJECT]->(a:Project) MATCH (b)-[:HOLDS]->(:Release)-[:OF_PROJECT]->(c:Project) WHERE a <> c RETURN b.id AS id
     UNION ALL MATCH (d:Decision)-[:OF_PROJECT]->(a:Project) MATCH (d)-[:CONCERNS]->(:Release)-[:OF_PROJECT]->(c:Project) WHERE a <> c RETURN d.id AS id`,
  );
  for (const r of r3) lines.push({ id: str(r['id']), text: `rule 3: ${str(r['id'])} holds or concerns a release of another project`, command: null });
  const r4 = await tx.all(`MATCH (a:Work)-[:BUILDS]->(i:Item)-[:IN_RELEASE]->(:Release)-[:OF_PROJECT]->(p:Project) MATCH (i)<-[:COVERS]-(x:Item)-[:IN_RELEASE]->(:Release)-[:OF_PROJECT]->(q:Project) WHERE p <> q RETURN i.id AS id LIMIT 50`);
  for (const r of r4) lines.push({ id: str(r['id']), text: `rule 4: ${str(r['id'])} is covered across projects`, command: null });
  const dupPrefix = await tx.all(`MATCH (p:Project) OPTIONAL MATCH (r:Release {kind: 'shelf'})-[:OF_PROJECT]->(p) WITH p, count(r) AS c WHERE c < 2 RETURN p.id AS id`);
  for (const r of dupPrefix) lines.push({ id: str(r['id']), text: `project ${str(r['id'])} has fewer than the two shelves (backlog, later)`, command: null });
  return { key: 'project-rules', title: 'Records with no project, or against the rules of projects', information: false, beforeRule: false, lines: lines.slice(0, MAX), total: lines.length };
});

const KINDS: [string, string][] = [['Item', 'item'], ['Work', 'work'], ['Release', 'release'], ['Initiative', 'initiative'], ['Decision', 'decision']];

registerDoctorList(async ({ tx }) => {
  const lines: { id: string | null; text: string; command: string | null }[] = [];
  let total = 0;
  for (const [label, kind] of KINDS) {
    const rows = await tx.all(`MATCH (n:${label}:Record) WHERE (n.summary IS NULL OR trim(n.summary) = '') AND coalesce(n.archived, false) = false RETURN n.id AS id, n.title AS title ORDER BY id`);
    total += rows.length;
    for (const r of rows) if (lines.length < MAX) lines.push({ id: str(r['id']), text: `${kind} ${str(r['id'])} has no summary: ${clean(r['title'], 80)}`, command: `dragsilk set ${str(r['id'])} --summary "<what it is, in a line>"` });
  }
  return { key: 'no-summary', title: 'Records with no summary (the line their neighbours show)', information: true, beforeRule: false, lines, total };
});

registerDoctorList(async ({ tx }) => {
  const lines: { id: string | null; text: string; command: string | null }[] = [];
  for (const [label, kind] of KINDS) {
    const rows = await tx.all(`MATCH (n:${label}:Record) WHERE n.summary IS NOT NULL OR n.context IS NOT NULL RETURN n.id AS id, n.title AS title, n.summary AS summary, n.context AS context, n.summarySource AS source ORDER BY id`);
    for (const r of rows) {
      const title = str(r['title']);
      if (r['summary'] != null) {
        const p = summaryProblem(str(r['summary']), title);
        if (p) lines.push({ id: str(r['id']), text: `${kind} ${str(r['id'])}: ${p}`, command: `dragsilk set ${str(r['id'])} --summary "<what it is, in a line>"` });
        if (!['person', 'agent', 'rule'].includes(str(r['source']))) lines.push({ id: str(r['id']), text: `${kind} ${str(r['id'])} has a summary with no source (person, agent or rule)`, command: null });
      }
      // a decision's context is the rationale written before the two parts existed: it is only for information (below)
      if (r['context'] != null && label !== 'Decision') {
        const p = contextProblem(str(r['context']));
        if (p) lines.push({ id: str(r['id']), text: `${kind} ${str(r['id'])}: ${p}`, command: `dragsilk set ${str(r['id'])} --context "Where it comes from: … Why it matters: …"` });
      }
    }
  }
  return { key: 'summary-rules', title: 'Summaries and contexts that break the rules (240 characters, one line, not the title; two-part context of at most 900)', information: false, beforeRule: false, lines: lines.slice(0, MAX), total: lines.length };
});

registerDoctorList(async ({ tx }) => {
  const rows = await tx.all(`MATCH (d:Decision:Record) WHERE d.context IS NOT NULL ORDER BY d.id RETURN d.id AS id, d.context AS context`);
  const lines = rows.filter((r) => contextProblem(str(r['context'])) !== null).map((r) => ({ id: str(r['id']), text: `decision ${str(r['id'])} has a context that is not in two parts ("Where it comes from: … Why it matters: …") or is over 900 characters`, command: null }));
  return { key: 'decision-context-parts', title: 'Decisions whose context is not in two parts', information: true, beforeRule: false, lines: lines.slice(0, MAX), total: lines.length };
});

registerDoctorList(async ({ tx }) => {
  const rows = await tx.all(`MATCH (c:Commit) WHERE c.underRule = true AND c.workSlug IS NOT NULL AND NOT EXISTS { MATCH (:Work {id: c.workSlug}) } RETURN DISTINCT c.workSlug AS slug, c.repo AS repo, collect(c.sha)[0] AS sha ORDER BY slug`);
  const lines = rows.flatMap((r) => {
    const why = slugProblem(str(r['slug']));
    return why ? [{ id: str(r['sha']).slice(0, 8), text: `${str(r['repo'])} ${str(r['sha']).slice(0, 8)} names work ${why}: no work item was made from it`, command: 'fix the Work: trailer of the next commit, or make the work item by hand: dragsilk new work <slug> --title "…" --summary "…" --item I-…' }] : [];
  });
  return { key: 'work-slug-invalid', title: 'Commits whose Work: names a slug that cannot be a work item', information: false, beforeRule: false, lines: lines.slice(0, MAX), total: lines.length };
});

registerDoctorList(async ({ tx }) => {
  const rows = await tx.all(`MATCH (w:Work {fromCommit: true}) RETURN w.id AS id, w.stage AS stage, w.title AS title ORDER BY w.id`);
  return { key: 'work-from-commit', title: 'Work items made from a commit (stubs nobody has claimed or linked to an item)', information: true, beforeRule: false, lines: rows.slice(0, MAX).map((r) => ({ id: str(r['id']), text: `work ${str(r['id'])} was made from a commit and is at stage ${str(r['stage'])}`, command: `dragsilk link I-… ${str(r['id'])}   (or dragsilk claim ${str(r['id'])} --agent …; a typo: dragsilk work ${str(r['id'])} --remove-stub)` })), total: rows.length };
});

registerDoctorList(async ({ app, tx }) => {
  // the slugs a commit names that were not made because the cap of open stubs was reached (M3): valid, not removed, not a release name, and a project to put them in
  const cap = stubCap(app);
  const open = Number((await tx.one(`MATCH (w:Work {fromCommit: true}) RETURN count(w) AS c`))?.['c'] ?? 0);
  if (open < cap) return { key: 'stubs-over-cap', title: 'Commits that name work not made as a stub because the cap of open stubs was reached', information: true, beforeRule: false, lines: [], total: 0 };
  const removed = new Set(((await tx.one(`MATCH (m:Meta {id: 'meta'}) RETURN m.removedStubs AS l`))?.['l'] as unknown[] | undefined ?? []).map(str));
  const rows = await tx.all(`MATCH (c:Commit) WHERE c.underRule = true AND c.workSlug IS NOT NULL AND NOT EXISTS { MATCH (:Work {id: c.workSlug}) } AND NOT EXISTS { MATCH (r:Release) WHERE r.id = c.workSlug OR r.version = c.workSlug } RETURN c.workSlug AS slug, c.repo AS repo, collect(c.sha)[0] AS sha ORDER BY slug`);
  const lines = rows.filter((r) => slugProblem(str(r['slug'])) === null && !removed.has(str(r['slug']))).map((r) => ({ id: str(r['slug']), text: `${str(r['repo'])} ${str(r['sha']).slice(0, 8)} names work ${str(r['slug'])}: no stub was made, ${open} are open (the cap is ${cap})`, command: `claim or link one of the open stubs, remove a typo (dragsilk work <slug> --remove-stub), or make it: dragsilk new work ${str(r['slug'])} --title "…" --summary "…" --item I-…` }));
  return { key: 'stubs-over-cap', title: 'Commits that name work not made as a stub because the cap of open stubs was reached', information: true, beforeRule: false, lines: lines.slice(0, MAX), total: lines.length };
});

registerDoctorList(async ({ tx }) => {
  const rows = await tx.all(`MATCH (c:Change {action: 'summary.replace'}) WHERE coalesce(c.undone, false) = false OPTIONAL MATCH (c)-[:CHANGED]->(t:Record) RETURN c.n AS n, c.by AS by, c.summary AS summary, collect(t.id)[0] AS id ORDER BY c.n`);
  return {
    key: 'summary-replaced',
    title: 'Summaries a person wrote that an agent or a rule replaced on purpose (undo them if the person did not want it)',
    information: false,
    beforeRule: false,
    lines: rows.slice(0, MAX).map((r) => ({ id: str(r['id']), text: `change ${str(r['n'])}: ${str(r['by'])} replaced the summary of ${str(r['id'])}`, command: `ask the owner to undo it (undoAgentChange n: ${str(r['n'])})` })),
    total: rows.length,
  };
});
