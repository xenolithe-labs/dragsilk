// The features import (design note 9, 10; build spec section 5): features, domains, packages, file patterns, commands, agent
// tools and documents of the features repository, at its reference tip, written as the CACHE (Feature, Domain, FilePattern,
// Document, Tool, Command, Package: not in the export, no Change rows). Research is its own import (research-import.ts) and
// runs after this one in the sync. It runs inside `dragsilk sync` when what it reads changed.
import type { App } from '../graph/core.ts';
import { bumpCodeGeneration } from '../graph/code-gen.ts';
import { clean } from '../git/safe.ts';
import { chunk, readCache, writeCache } from '../sync/git.ts';
import { createNodes } from '../db/write.ts';
import { buildSnapshot, featuresKey, type Snapshot } from './snapshot.ts';
import { bugsFolderOf, featuresSourceOf, referenceTipOrThrow, registryRepoOf, researchFolderOf } from './source.ts';
import { readManifestAt, readManifestFile } from './manifest.ts';
import { DEFAULT_SHARED_FILE_FEATURES } from '../config.ts';
import { referenceBranchOf } from '../profile/lines.ts';
import { importResearch } from './research-import.ts';

export interface ImportReport {
  skipped: string | null;
  repo: string;
  ref: string;
  sha: string | null;
  source: string;
  features: number;
  domains: number;
  packages: number;
  patterns: number;
  documents: { linked: number; suggested: number };
  commands: number;
  tools: number;
  research: number;
  issues: number;
  ms: number;
  unchanged: boolean;
}

const empty = (skipped: string, t0: number): ImportReport => ({ skipped, repo: '', ref: '', sha: null, source: 'none', features: 0, domains: 0, packages: 0, patterns: 0, documents: { linked: 0, suggested: 0 }, commands: 0, tools: 0, research: 0, issues: 0, ms: Date.now() - t0, unchanged: false });

export const importLine = (r: ImportReport): string =>
  r.skipped
    ? `registry import skipped (${r.skipped})`
    : r.unchanged
      ? `registry: unchanged at ${r.ref} ${r.sha?.slice(0, 8)}`
      : `registry import from ${r.repo} ${r.ref} ${r.sha?.slice(0, 8)} (${r.source}): ${r.features} features, ${r.domains} domains, ${r.packages} packages, ${r.patterns} patterns, ${r.documents.linked} linked and ${r.documents.suggested} suggested documents, ${r.commands} commands, ${r.tools} agent tools, ${r.research} research topics, ${r.issues} doctor lines (${r.ms} ms)`;

/** Counts of a snapshot (what a dry run says it would write). */
export function reportOf(s: Snapshot, t0: number): ImportReport {
  const docs = s.features.flatMap((f) => f.documents);
  return {
    skipped: null,
    repo: s.repo,
    ref: s.ref,
    sha: s.sha,
    source: s.source.location,
    features: s.features.length,
    domains: s.domains.length,
    packages: new Set(s.features.flatMap((f) => f.parts.flatMap((p) => (p.pkg ? [p.pkg.name] : [])))).size + s.packages.length,
    patterns: new Set(s.features.flatMap((f) => f.reg.exercisedBy)).size,
    documents: { linked: docs.filter((d) => d.state === 'linked').length, suggested: docs.filter((d) => d.state === 'suggested').length },
    commands: s.commands.length,
    tools: s.tools.length,
    research: 0,
    issues: s.notes.length,
    ms: Date.now() - t0,
    unchanged: false,
  };
}

const CACHE_OF_IMPORT = ['Feature', 'Domain', 'FilePattern', 'Document', 'Tool', 'Command'];

async function writeSnapshot(app: App, s: Snapshot): Promise<void> {
  const repo = s.repo;
  // 1. the cache of the registry, replaced whole: nothing a person decided hangs on a cache node (judgements are keyed by text)
  for (;;) {
    const n = await writeCache(app, async (tx) => (await tx.one(`MATCH (n) WHERE any(l IN labels(n) WHERE l IN $labels) WITH n LIMIT 5000 DETACH DELETE n RETURN count(*) AS n`, { labels: CACHE_OF_IMPORT }))?.['n']);
    if (!n) break;
  }
  const featureRows = s.features.map((f) => ({
    id: f.reg.id, uid: `feature:${f.reg.id}`, area: f.reg.area, edition: f.reg.edition, status: f.reg.status, package: f.reg.package, description: f.reg.description,
    since: f.reg.since, initiativeSlug: f.reg.initiative, slice: f.reg.slice, docs: f.reg.docs, coverage: f.reg.coverage, patterns: f.reg.exercisedBy,
    oddPackages: f.odd, notedPackages: [], docsMissing: f.docsMissing, patternFiles: f.patternFiles, agentState: f.agent.state, agentTool: f.agent.tool, agentReason: f.agent.reason,
    repo, ref: s.ref, sha: s.sha,
  }));
  await writeCache(app, async (tx) => {
    await tx.exec(`UNWIND $rows AS d MERGE (n:Domain {id: d.name}) SET n.name = d.name, n.uid = 'domain:' + d.name`, { rows: s.domains.map((name) => ({ name })) });
    for (const part of chunk(featureRows, 300)) {
      await createNodes(tx, ['Feature'], part);
      await tx.exec(`UNWIND $rows AS r MATCH (f:Feature {id: r.id}), (d:Domain {id: r.area}) MERGE (f)-[:IN_DOMAIN]->(d)`, { rows: part.map((r) => ({ id: r.id, area: r.area })) });
    }
    // packages: every one the manifest lists, and the folders its features name
    const pk = new Map<string, { id: string; repo: string; name: string; folder: string; discovered: boolean }>();
    for (const p of s.packages) pk.set(p.name, { id: `${repo}:${p.name}`, repo, name: p.name, folder: p.folder, discovered: true });
    for (const f of s.features) for (const p of f.parts) if (p.pkg && !pk.has(p.pkg.name)) pk.set(p.pkg.name, { id: `${repo}:${p.pkg.name}`, repo, name: p.pkg.name, folder: p.pkg.folder, discovered: false });
    await tx.exec(`UNWIND $rows AS p MERGE (n:Package {id: p.id}) SET n.repo = p.repo, n.name = p.name, n.folder = p.folder, n.discovered = p.discovered`, { rows: [...pk.values()] });
    const owned = s.features.flatMap((f) => f.parts.flatMap((p) => (p.pkg ? [{ f: f.reg.id, p: `${repo}:${p.pkg.name}`, note: p.note }] : [])));
    for (const part of chunk(owned, 500)) await tx.exec(`UNWIND $rows AS r MATCH (f:Feature {id: r.f}) MATCH (p:Package {id: r.p}) MERGE (f)-[o:OWNED_BY]->(p) SET o.note = r.note`, { rows: part });
    // patterns
    const patterns = s.features.flatMap((f) => f.reg.exercisedBy.map((g) => ({ f: f.reg.id, id: `${repo}:${g}`, glob: g })));
    for (const part of chunk(patterns, 500)) await tx.exec(`UNWIND $rows AS r MATCH (f:Feature {id: r.f}) MERGE (p:FilePattern {id: r.id}) SET p.repo = $repo, p.glob = r.glob MERGE (f)-[:EXERCISED_BY]->(p)`, { rows: part, repo });
    // documents
    const docs = s.features.flatMap((f) => f.documents.map((d) => ({ f: f.reg.id, id: `${repo}:${d.path}`, path: d.path, type: d.type, source: d.source, state: d.state, anchor: d.anchor, note: d.note })));
    for (const part of chunk(docs, 500)) await tx.exec(`UNWIND $rows AS r MATCH (f:Feature {id: r.f}) MERGE (d:Document {id: r.id}) SET d.repo = $repo, d.path = r.path, d.type = r.type MERGE (f)-[e:DOCUMENTED_BY {source: r.source}]->(d) SET e.state = r.state, e.anchor = r.anchor, e.note = r.note`, { rows: part, repo });
    // commands and tools
    const cmds = s.commands.flatMap((c) => c.features.map((f) => ({ name: c.name, f, shared: c.shared })));
    await tx.exec(`UNWIND $rows AS c MERGE (n:Command {id: c.name}) SET n.name = c.name`, { rows: s.commands.map((c) => ({ name: c.name })) });
    for (const part of chunk(cmds, 500)) await tx.exec(`UNWIND $rows AS r MATCH (c:Command {id: r.name}) MATCH (f:Feature {id: r.f}) MERGE (c)-[i:IMPLEMENTS]->(f) SET i.shared = r.shared`, { rows: part });
    await tx.exec(`UNWIND $rows AS t MERGE (n:Tool {id: t.name}) SET n.name = t.name, n.state = t.state, n.command = t.command, n.title = t.title`, { rows: s.tools });
    await tx.exec(`MATCH (f:Feature) WHERE f.agentTool IS NOT NULL MATCH (t:Tool {id: f.agentTool}) MERGE (f)-[a:AGENT_TOOL]->(t) SET a.state = f.agentState`);
    // what the doctor reads: issues of the import, the manifest's initiatives and where it came from
    await tx.exec(
      `MERGE (r:Repository {id: $repo}) SET r.name = $repo, r.registryRef = $ref, r.registrySha = $sha, r.registrySource = $source, r.registryIssues = $issues, r.registryInitiatives = $inits, r.registryGenerated = $gen, r.registryAt = datetime()`,
      { repo, ref: s.ref, sha: s.sha, source: s.source.location, issues: JSON.stringify(s.notes.slice(0, 500)), inits: JSON.stringify(s.initiatives), gen: JSON.stringify({ path: s.source.path, ...s.source.generated }) },
    );
    // last: the key that says "this import is current" stands for everything above; no other repository keeps one
    await tx.exec(`MATCH (r:Repository) WHERE r.id <> $repo AND r.registryKey IS NOT NULL SET r.registryKey = null`, { repo });
    await tx.exec(`MATCH (r:Repository {id: $repo}) SET r.registryKey = $key`, { repo, key: s.key });
  });
}

/** The import: read the registry repository at the reference tip, write the cache (unless a dry run). `force` = even when nothing it reads has changed. */
/** The whole import, from the first git call to the last write, gets this long (ms); the matcher stops at it. */
export const IMPORT_BUDGET_MS = 120_000;

/** The features import, then the research import: one report with both counts. */
export async function importRegistry(app: App, o: { dryRun?: boolean; force?: boolean; budgetMs?: number } = {}): Promise<ImportReport> {
  const f = await importFeatures(app, o);
  const r = await importResearch(app, o);
  return { ...f, research: r.research };
}

/** The features import alone: read the registry repository at the reference tip, write the cache (unless a dry run). */
export async function importFeatures(app: App, o: { dryRun?: boolean; force?: boolean; budgetMs?: number } = {}): Promise<ImportReport> {
  const t0 = Date.now();
  const repo = registryRepoOf(app);
  // the import cannot run at all: nothing is read, and the cache is left as it was
  if (!repo) return empty('no repository is configured, or its folder is not there', t0);
  const tip = await referenceTipOrThrow(app, repo);
  if (!tip) return empty(`${repo.name} has no ${referenceBranchOf(app.config, repo.name)} or main branch`, t0);
  const folder = researchFolderOf(app, repo.name);
  const where = featuresSourceOf(app);
  const read = where.file === null ? await readManifestAt(repo, tip.sha, where.path) : readManifestFile(where.file);
  if (!read.ok) {
    // no manifest says nothing; a manifest that cannot be read is one doctor line, never its text, and the cache is left as it was
    if (o.dryRun !== true && !read.absent) {
      const issue = [{ file: where.path, where: 'manifest', kind: 'invalid', why: read.problem, line: null, needed: true }];
      await writeCache(app, (tx) => tx.exec(`MERGE (r:Repository {id: $repo}) SET r.name = $repo, r.registryIssues = $issues`, { repo: repo.name, issues: JSON.stringify(issue) }));
    }
    return { ...empty(clean(read.problem, 200), t0), repo: repo.name, ref: tip.ref, sha: tip.sha };
  }
  if (o.dryRun !== true && o.force !== true) {
    const key = featuresKey(read.id);
    const have = await readCache(app, (tx) => tx.one(`MATCH (r:Repository {id: $repo}) RETURN r.registryKey AS k`, { repo: repo.name }));
    if (have && have['k'] === key) return { ...empty('', t0), skipped: null, repo: repo.name, ref: tip.ref, sha: tip.sha, source: 'unchanged', unchanged: true };
  }
  const snap = await buildSnapshot(repo, tip.ref, tip.sha, read.manifest, { location: where.location, path: where.path, id: read.id }, {
    sharedN: app.config.shared_file_features ?? DEFAULT_SHARED_FILE_FEATURES,
    generated: app.config.generated_documents ?? [],
    deadline: t0 + (o.budgetMs ?? IMPORT_BUDGET_MS),
    researchFolder: folder,
    bugsFolder: bugsFolderOf(app),
  });
  if (o.dryRun !== true) {
    await writeSnapshot(app, snap);
    bumpCodeGeneration(app);
  }
  return reportOf(snap, t0);
}

/**
 * Inside `dragsilk sync` and on the server's timer: import when what the import reads changed at the tip. It never throws and never
 * runs past its time budget: a failure (a bad registry, git failing, the budget) is one doctor line on the repository and one
 * line of the answer, and the next sync tries again.
 */
export async function importIfChanged(app: App, budgetMs = IMPORT_BUDGET_MS): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const work = importFeatures(app, { budgetMs });
  work.catch(() => undefined); // a failure after the race was lost is not an unhandled rejection
  try {
    const r = await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`the import passed its time budget of ${Math.round(budgetMs / 1000)} s`)), budgetMs + 30_000);
      }),
    ]);
    return importLine(r);
  } catch (e) {
    const why = clean(e instanceof Error ? e.message : 'error', 200);
    try {
      const repo = registryRepoOf(app);
      if (repo) {
        const issue = [{ file: featuresSourceOf(app).path, where: 'import', kind: 'failed', why: `the registry import failed: ${why}`, line: null, needed: true }];
        await writeCache(app, (tx) => tx.exec(`MERGE (r:Repository {id: $repo}) SET r.name = $repo, r.registryIssues = $issues`, { repo: repo.name, issues: JSON.stringify(issue) }));
      }
    } catch {
      /* the doctor line is a courtesy: the answer below still says it */
    }
    return `registry import failed: ${why}`;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
