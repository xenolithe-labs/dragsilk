// The doctor lists of the `features` source (SOURCES.md 6): a manifest that could not be read, a manifest generated from another commit
// than the reference tip, features whose help file is not in the repository or that have no help page, patterns that match no file,
// domains of one feature. The lines about the shape of a project's own registry files belong to that project's converter.
import { clean } from '../git/safe.ts';
import { referenceTip, registryRepoOf } from '../registry/source.ts';
import { documentTypeOf, helpRootOf } from '../registry/model.ts';
import { registerDoctorList } from './doctor.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(str) : []);

interface Stored {
  file: string;
  where: string;
  kind: string;
  why: string;
  needed: boolean;
}

const storedIssues = (raw: unknown): Stored[] => {
  try {
    const p = JSON.parse(str(raw) || '[]') as unknown;
    return Array.isArray(p) ? p.filter((x): x is Stored => x !== null && typeof x === 'object' && typeof (x as Stored).why === 'string') : [];
  } catch {
    return [];
  }
};

// the manifest could not be read (not JSON, an unknown format, a schema problem, over the size cap) or the import failed: one line, never the file's text
registerDoctorList(async ({ tx }) => {
  const repo = await tx.one(`MATCH (r:Repository) WHERE r.registryIssues IS NOT NULL RETURN r.registryIssues AS issues ORDER BY r.name LIMIT 1`);
  if (!repo) return null;
  const lines = storedIssues(repo['issues'])
    .filter((i) => i.needed && (i.kind === 'invalid' || i.kind === 'failed'))
    .map((i) => ({ id: null, text: `${clean(i.file, 120)}: ${clean(i.why, 240)}`, command: null }));
  if (lines.length === 0) return null;
  return { key: 'features-manifest-invalid', title: 'Feature manifest that could not be read (the last import is kept)', information: false, beforeRule: false, lines: lines.slice(0, 1), total: 1 };
});

// the manifest was generated from another commit than the reference tip: the features may be out of date
registerDoctorList(async ({ app, tx }) => {
  const row = await tx.one(`MATCH (r:Repository) WHERE r.registryGenerated IS NOT NULL RETURN r.name AS name, r.registryGenerated AS g ORDER BY r.name LIMIT 1`);
  if (!row) return null;
  let gen: { path?: unknown; commit?: unknown; at?: unknown } = {};
  try {
    gen = JSON.parse(str(row['g'])) as typeof gen;
  } catch {
    return null;
  }
  const commit = typeof gen.commit === 'string' && /^[0-9a-f]{40}$/.test(gen.commit) ? gen.commit : null;
  if (commit === null) return null;
  const repo = registryRepoOf(app);
  if (!repo || repo.name !== str(row['name'])) return null;
  const tip = await referenceTip(app, repo);
  if (!tip || tip.sha === commit) return null;
  const at = typeof gen.at === 'string' ? ` at ${clean(gen.at, 40)}` : '';
  const lines = [{ id: null, text: `${clean(gen.path, 160)} was generated from ${commit.slice(0, 8)}${at}; ${clean(tip.ref, 80)} is at ${tip.sha.slice(0, 8)}`, command: null }];
  return { key: 'features-manifest-stale', title: 'Feature manifest generated from another commit than the reference tip', information: true, beforeRule: false, lines, total: 1 };
});

registerDoctorList(async ({ tx }) => {
  const rows = await tx.all(`MATCH (f:Feature) WHERE f.docsMissing = true ORDER BY f.id RETURN f.id AS id, f.docs AS docs, f.status AS status`);
  const ref = await tx.one(`MATCH (r:Repository) WHERE r.registryRef IS NOT NULL RETURN r.registryRef AS ref ORDER BY r.name LIMIT 1`);
  const shipped = rows.filter((r) => r['status'] === 'shipped');
  if (shipped.length === 0) return null;
  const lines = shipped.map((r) => ({ id: str(r['id']), text: `${str(r['id'])} is shipped and its help file ${clean(r['docs'], 160)} is not in the repository at ${clean(ref?.['ref'], 80)}`, command: null }));
  return { key: 'feature-docs-unmapped', title: 'Shipped features whose help file is not in the repository', information: false, beforeRule: false, lines: lines.slice(0, 200), total: lines.length };
});

registerDoctorList(async ({ tx }) => {
  const helpRoot = helpRootOf((await tx.all(`MATCH (f:Feature) WHERE f.docs IS NOT NULL RETURN f.docs AS d`)).map((r) => str(r['d'])));
  const all = await tx.all(
    `MATCH (f:Feature) WHERE NOT EXISTS { MATCH (f)-[e:DOCUMENTED_BY {state: 'linked'}]->(d:Document {type: 'help'}) }
     OPTIONAL MATCH (j:Judgement {kind: 'doc-confirmed', feature: f.id, verdict: 'confirmed'})
     RETURN f.id AS id, f.status AS status, f.docs AS docs, collect(j.path) AS confirmed ORDER BY f.id`,
  );
  // a page a person confirmed counts when it is a help page: in the project's help folder (the manifest's help files), or a help file itself
  const helpFiles = new Set((await tx.all(`MATCH (d:Document {type: 'help'}) RETURN d.path AS p`)).map((r) => str(r['p'])));
  const rows = all.filter((r) => !strs(r['confirmed']).some((p) => helpFiles.has(p) || documentTypeOf(p, helpRoot) === 'help'));
  if (rows.length === 0) return null;
  const lines = rows.map((r) => ({ id: str(r['id']), text: `${str(r['id'])} (${str(r['status'])}) has no help page${r['docs'] ? ` (its help file ${clean(r['docs'], 120)} is not in the repository)` : ''}`, command: null }));
  return { key: 'feature-no-help-page', title: 'Features with no help page', information: true, beforeRule: false, lines: lines.slice(0, 200), total: lines.length };
});

registerDoctorList(async ({ tx }) => {
  const rows = await tx.all(`MATCH (f:Feature) WHERE size(f.patterns) > 0 AND f.patternFiles = 0 RETURN f.id AS id, f.patterns AS patterns ORDER BY f.id`);
  if (rows.length === 0) return null;
  const lines = rows.map((r) => ({ id: str(r['id']), text: `${str(r['id'])}: files ${strs(r['patterns']).map((g) => `"${clean(g, 80)}"`).join(', ')} matches no file at the reference`, command: null }));
  return { key: 'feature-pattern-no-file', title: 'Features whose files patterns match no file', information: false, beforeRule: false, lines: lines.slice(0, 200), total: lines.length };
});

registerDoctorList(async ({ tx }) => {
  const rows = await tx.all(`MATCH (d:Domain)<-[:IN_DOMAIN]-(f:Feature) WITH d, collect(f.id) AS ids WHERE size(ids) = 1 RETURN d.name AS name, ids[0] AS id ORDER BY d.name`);
  if (rows.length === 0) return null;
  const lines = rows.map((r) => ({ id: str(r['name']), text: `domain ${str(r['name'])} has one feature (${str(r['id'])})`, command: null }));
  return { key: 'domain-one-feature', title: 'Domains with one feature', information: true, beforeRule: false, lines, total: lines.length };
});
