// The reads of slice 2: the Features view, one feature's page, and the features of a bug, work item, item or initiative
// (design note 9.3, 9.5 and 10, the three reaches of O20). Features, domains, packages and documents are the registry
// cache written by `src/registry/import.ts`; what a person decided (a confirmed or dismissed document, the mapping of a
// registry initiative to a tracker initiative) is a Judgement joined here on read. File -> feature is computed from the
// patterns and the owner package folders over the file list of the registry commit, cached by that commit's tree.
import { DEFAULT_SHARED_FILE_FEATURES } from '../config.ts';
import { clean } from '../git/safe.ts';
import { compileGlob } from '../registry/glob.ts';
import { buildMatcher, documentTypeOf, helpRootOf, type FeatureMatcher } from '../registry/model.ts';
import { registryRepoOf, treeOf, type Tree } from '../registry/source.ts';
import type { RegFeature } from '../registry/feature.ts';
import { read, type App } from './core.ts';
import { notFound } from './errors.ts';
import { BUG_RE, INITIATIVE_RE, ITEM_RE, SLUG_RE } from './ids.ts';
import type { Row, Tx } from './tx.ts';

type Args = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0));
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(str) : []);

export interface FeatureData {
  id: string;
  area: string;
  edition: string;
  status: string;
  description: string;
  since: string | null;
  slice: string | null;
  initiativeSlug: string | null;
  coverage: string | null;
  docs: string | null;
  package: string;
  patterns: string[];
  oddPackages: string[];
  notedPackages: string[];
  docsMissing: boolean;
  patternFiles: number;
  agentState: string | null;
  agentTool: string | null;
  agentReason: string | null;
  folders: string[];
}

export interface Index {
  key: string;
  ref: string;
  sha: string;
  source: string;
  repo: string;
  sharedN: number;
  tree: Tree;
  matcher: FeatureMatcher;
  features: Map<string, FeatureData>;
}

const cache = new WeakMap<App, Index>();

/** The registry cache of the graph with the file matcher over the files of the commit it was read at; null before the first import. */
export async function featureIndex(app: App): Promise<Index | null> {
  const meta = await read(app, (tx) => tx.one(`MATCH (r:Repository) WHERE r.registrySha IS NOT NULL RETURN r.name AS repo, r.registryKey AS key, r.registryRef AS ref, r.registrySha AS sha, r.registrySource AS source ORDER BY r.name LIMIT 1`));
  if (!meta) return null;
  const sharedN = app.config.shared_file_features ?? DEFAULT_SHARED_FILE_FEATURES;
  // the commit is in the key: the key itself is written last by an import (and dropped by one that read no registry), the commit and the features first
  const key = `${str(meta['key'])}|${str(meta['sha'])}|${sharedN}`;
  const hit = cache.get(app);
  if (hit && hit.key === key) return hit;
  const repo = registryRepoOf(app);
  if (!repo || repo.name !== str(meta['repo'])) return null;
  const rows = await read(app, (tx) =>
    tx.all(
      `MATCH (f:Feature) OPTIONAL MATCH (f)-[:OWNED_BY]->(p:Package)
       RETURN f.id AS id, f.area AS area, f.edition AS edition, f.status AS status, f.description AS description, f.since AS since, f.slice AS slice, f.initiativeSlug AS initiativeSlug,
              f.coverage AS coverage, f.docs AS docs, f.package AS package, f.patterns AS patterns, f.oddPackages AS odd, f.notedPackages AS noted, f.docsMissing AS docsMissing, f.patternFiles AS patternFiles,
              f.agentState AS agentState, f.agentTool AS agentTool, f.agentReason AS agentReason, collect(p.folder) AS folders ORDER BY f.id`,
    ),
  );
  const features = new Map<string, FeatureData>();
  for (const r of rows) {
    features.set(str(r['id']), {
      id: str(r['id']), area: str(r['area']), edition: str(r['edition']), status: str(r['status']), description: str(r['description']), since: r['since'] == null ? null : str(r['since']), slice: r['slice'] == null ? null : str(r['slice']),
      initiativeSlug: r['initiativeSlug'] == null ? null : str(r['initiativeSlug']), coverage: r['coverage'] == null ? null : str(r['coverage']), docs: r['docs'] == null ? null : str(r['docs']), package: str(r['package']), patterns: list(r['patterns']),
      oddPackages: list(r['odd']), notedPackages: list(r['noted']), docsMissing: r['docsMissing'] === true, patternFiles: num(r['patternFiles']), agentState: r['agentState'] == null ? null : str(r['agentState']),
      agentTool: r['agentTool'] == null ? null : str(r['agentTool']), agentReason: r['agentReason'] == null ? null : str(r['agentReason']), folders: list(r['folders']).filter((f) => f !== ''),
    });
  }
  const tree = await treeOf(repo, str(meta['sha']));
  const owners = new Map([...features.values()].map((f) => [f.id, f.folders] as const));
  const matcher = buildMatcher([...features.values()].map((f) => ({ id: f.id, exercisedBy: f.patterns }) as RegFeature), owners, tree.files, sharedN);
  const idx: Index = { key, ref: str(meta['ref']), sha: str(meta['sha']), source: str(meta['source']), repo: repo.name, sharedN, tree, matcher, features };
  cache.set(app, idx);
  return idx;
}

// ───────────────────────── documents with the judgements applied ─────────────────────────

export interface DocRow {
  path: string;
  type: string;
  source: string;
  state: 'linked' | 'suggested';
  anchor: string | null;
  note: string | null;
  by: string | null;
}

/** Each feature's documents: the cache's links, then what a person confirmed or dismissed (a judgement wins over a text guess; the registry's own links stay). */
async function documentsOf(tx: Tx, only: string | null, tree: Tree | null): Promise<Map<string, DocRow[]>> {
  const rows = await tx.all(
    `MATCH (f:Feature)-[e:DOCUMENTED_BY]->(d:Document) WHERE $only IS NULL OR f.id = $only
     RETURN f.id AS f, d.path AS path, d.type AS type, e.source AS source, e.state AS state, e.anchor AS anchor, e.note AS note ORDER BY f.id, e.state DESC, d.path`,
    { only },
  );
  const js = await tx.all(`MATCH (j:Judgement {kind: 'doc-confirmed'}) WHERE $only IS NULL OR j.feature = $only RETURN j.feature AS f, j.path AS path, j.verdict AS verdict, j.by AS by`, { only });
  const helpRoot = helpRootOf((await tx.all(`MATCH (f:Feature) WHERE f.docs IS NOT NULL RETURN f.docs AS d`)).map((r) => str(r['d'])));
  const out = new Map<string, DocRow[]>();
  for (const r of rows) {
    const f = str(r['f']);
    (out.get(f) ?? out.set(f, []).get(f)!).push({ path: str(r['path']), type: str(r['type']), source: str(r['source']), state: r['state'] === 'linked' ? 'linked' : 'suggested', anchor: r['anchor'] == null ? null : str(r['anchor']), note: r['note'] == null ? null : str(r['note']), by: null });
  }
  for (const j of js) {
    const f = str(j['f']);
    const path = str(j['path']);
    const docs = out.get(f) ?? out.set(f, []).get(f)!;
    const at = docs.findIndex((d) => d.path === path);
    if (j['verdict'] === 'dismissed') {
      if (at >= 0 && docs[at]!.source === 'text') docs.splice(at, 1);
    } else if (at >= 0) {
      if (docs[at]!.state === 'suggested') docs[at] = { ...docs[at]!, state: 'linked', by: str(j['by']) };
    } else if (tree === null || tree.fileSet.has(path)) docs.push({ path, type: documentTypeOf(path, helpRoot), source: 'person', state: 'linked', anchor: null, note: null, by: str(j['by']) });
  }
  return out;
}

// ───────────────────────── the initiative mapping (O19 a) ─────────────────────────

export interface InitiativeMap {
  /** Registry slug to the tracker initiative. */
  bySlug: Map<string, { id: string; title: string; state: 'confirmed' | 'suggested' }>;
  registry: { slug: string; title: string; status: string }[];
}

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export async function initiativeMap(tx: Tx): Promise<InitiativeMap> {
  const meta = await tx.one(`MATCH (r:Repository) WHERE r.registryInitiatives IS NOT NULL RETURN r.registryInitiatives AS i ORDER BY r.name LIMIT 1`);
  let registry: InitiativeMap['registry'] = [];
  try {
    const parsed = JSON.parse(str(meta?.['i']) || '[]') as unknown;
    if (Array.isArray(parsed)) registry = parsed.filter((x): x is InitiativeMap['registry'][number] => x !== null && typeof x === 'object' && typeof (x as Record<string, unknown>)['slug'] === 'string');
  } catch {
    registry = [];
  }
  const tracker = await tx.all(`MATCH (i:Initiative) RETURN i.id AS id, i.title AS title`);
  const confirmed = await tx.all(`MATCH (j:Judgement {kind: 'initiative-slug'}) RETURN j.initiative AS id, j.slug AS slug`);
  const bySlug: InitiativeMap['bySlug'] = new Map();
  for (const c of confirmed) {
    const t = tracker.find((x) => str(x['id']) === str(c['id']));
    if (t) bySlug.set(str(c['slug']), { id: str(t['id']), title: str(t['title']), state: 'confirmed' });
  }
  for (const r of registry) {
    if (bySlug.has(r.slug)) continue;
    const taken = new Set([...bySlug.values()].map((v) => v.id));
    const hits = tracker.filter((t) => norm(str(t['title'])) === norm(r.title) && !taken.has(str(t['id'])));
    if (hits.length === 1) bySlug.set(r.slug, { id: str(hits[0]!['id']), title: str(hits[0]!['title']), state: 'suggested' });
  }
  return { bySlug, registry };
}

// ───────────────────────── what touches which feature ─────────────────────────

/** How many bugs or work items reach a feature, by reach (design 9.3 and O20): direct (a pattern matches), owner package, shared (a file that more than N features match). */
export interface ReachCounts {
  direct: number;
  ownerPackage: number;
  shared: number;
}

interface Touch {
  /** feature id -> bug id (or work slug) -> the best reach it has to that feature. */
  bugs: Map<string, Map<string, Reach>>;
  work: Map<string, Map<string, Reach>>;
}

type Reach = 'pattern' | 'package' | 'shared';
const RANK: Record<Reach, number> = { pattern: 0, package: 1, shared: 2 };

export const countsOf = (m: Map<string, Reach> | undefined): ReachCounts => {
  const c: ReachCounts = { direct: 0, ownerPackage: 0, shared: 0 };
  for (const r of m?.values() ?? []) if (r === 'pattern') c.direct++;
  else if (r === 'package') c.ownerPackage++;
  else c.shared++;
  return c;
};

/**
 * The paths each bug reaches, read at the level of the link (path, lines, symbol), as `bugCode` reads them: the cache's edges, then the
 * judgements in order (a hand link adds a link; a removal with scope 'link' takes off that one link; an older removal without a scope
 * takes off every link of the path). A bug reaches a path while at least one of its links to it remains. `repo` null = every repository.
 */
export async function bugLinkPaths(tx: Tx, f: { repo: string | null; bug?: string | null }): Promise<Map<string, Set<string>>> {
  const one = f.bug ?? null;
  const edges = await tx.all(
    `MATCH (b:Bug)-[a:ABOUT_FILE]->(x:File) WHERE ($repo IS NULL OR x.repo = $repo) AND ($bug IS NULL OR b.id = $bug) RETURN b.id AS bug, x.path AS path, a.lines AS lines, a.symbol AS symbol`,
    { repo: f.repo, bug: one },
  );
  const js = await tx.all(
    `MATCH (j:Judgement {kind: 'bug-file'}) WHERE ($repo IS NULL OR coalesce(j.repo, $repo) = $repo) AND ($bug IS NULL OR j.bug = $bug)
     RETURN j.bug AS bug, j.path AS path, j.lines AS lines, j.symbol AS symbol, j.verdict AS verdict, j.scope AS scope ORDER BY j.at`,
    { repo: f.repo, bug: one },
  );
  const links = new Map<string, Map<string, Set<string>>>();
  const of = (bug: string, path: string): Set<string> => {
    const per = links.get(bug) ?? links.set(bug, new Map()).get(bug)!;
    return per.get(path) ?? per.set(path, new Set()).get(path)!;
  };
  const key = (r: Args): string => `${str(r['lines'])}|${str(r['symbol'])}`;
  for (const e of edges) of(str(e['bug']), str(e['path'])).add(key(e));
  for (const j of js) {
    const bug = str(j['bug']);
    const path = str(j['path']);
    if (j['verdict'] !== 'remove') of(bug, path).add(key(j));
    else if (j['scope'] === 'link') links.get(bug)?.get(path)?.delete(key(j));
    else links.get(bug)?.delete(path);
  }
  const out = new Map<string, Set<string>>();
  for (const [bug, per] of links) out.set(bug, new Set([...per].filter(([, ks]) => ks.size > 0).map(([p]) => p)));
  return out;
}

/** The file paths of open bugs (cache links and hand links, minus removals) and of the work in flight (commit files). */
async function touchedPaths(tx: Tx, repo: string): Promise<{ bugPaths: Map<string, Set<string>>; workPaths: Map<string, Set<string>> }> {
  const open = new Set((await tx.all(`MATCH (b:Bug) WHERE b.status = 'open' AND coalesce(b.gone, false) = false RETURN b.id AS id`)).map((r) => str(r['id'])));
  const bugPaths = new Map<string, Set<string>>();
  for (const [bug, paths] of await bugLinkPaths(tx, { repo })) if (open.has(bug) && paths.size > 0) bugPaths.set(bug, paths);
  const workRows = await tx.all(
    `MATCH (w:Work) WHERE w.stage <> 'released' AND coalesce(w.archived, false) = false
     MATCH (c:Commit {repo: $repo})-[:FOR_WORK]->(w) MATCH (c)-[:CHANGES]->(f:File)
     RETURN w.id AS id, collect(DISTINCT f.path) AS paths`,
    { repo },
  );
  const workPaths = new Map<string, Set<string>>();
  for (const r of workRows) workPaths.set(str(r['id']), new Set(list(r['paths'])));
  return { bugPaths, workPaths };
}

function touchOf(idx: Index, bugPaths: Map<string, Set<string>>, workPaths: Map<string, Set<string>>): Touch {
  const memo = new Map<string, { id: string; reach: Reach }[]>();
  const hitsOf = (p: string): { id: string; reach: Reach }[] => memo.get(p) ?? (memo.set(p, idx.matcher.reaches(p).hits), memo.get(p)!);
  const t: Touch = { bugs: new Map(), work: new Map() };
  const add = (m: Map<string, Map<string, Reach>>, owner: string, paths: Set<string>): void => {
    for (const p of paths) for (const h of hitsOf(p)) {
      const per = m.get(h.id) ?? m.set(h.id, new Map()).get(h.id)!;
      const have = per.get(owner);
      if (have === undefined || RANK[h.reach] < RANK[have]) per.set(owner, h.reach); // the best reach counts, so one bug is one count
    }
  };
  for (const [b, ps] of bugPaths) add(t.bugs, b, ps);
  for (const [w, ps] of workPaths) add(t.work, w, ps);
  return t;
}

// the registry keeps a description to 600 characters; the list row cuts it by the box and offers "more" (D4), it is not cut here
const oneLine = (s: string): string => clean(s, 600);

// ───────────────────────── the Features view ─────────────────────────

export interface FeatureFilter {
  domain?: string | null;
  status?: string | null;
  edition?: string | null;
  hasOpenBugs?: boolean | null;
  hasWork?: boolean | null;
  noHelpPage?: boolean | null;
  search?: string | null;
}

export async function featureList(app: App, f: FeatureFilter = {}): Promise<Args> {
  const idx = await featureIndex(app);
  if (!idx) return { ref: null, sha: null, source: 'none', total: 0, shown: 0, openBugs: 0, work: 0, domains: [], note: 'This project has no feature list yet.' };
  const { docs, imap, bugPaths, workPaths } = await read(app, async (tx) => {
    const t = await touchedPaths(tx, idx.repo);
    return { docs: await documentsOf(tx, null, idx.tree), imap: await initiativeMap(tx), ...t };
  });
  const touch = touchOf(idx, bugPaths, workPaths);
  const rows: Args[] = [];
  const directBugs = new Map<string, Set<string>>();
  const directWork = new Map<string, Set<string>>();
  const directIds = (m: Map<string, Reach> | undefined): Set<string> => new Set([...(m ?? [])].filter(([, r]) => r === 'pattern').map(([id]) => id));
  const q = (f.search ?? '').trim().toLowerCase();
  for (const d of idx.features.values()) {
    const linked = (docs.get(d.id) ?? []).filter((x) => x.state === 'linked');
    const bugReach = countsOf(touch.bugs.get(d.id));
    const workReach = countsOf(touch.work.get(d.id));
    // C3: a feature's number is the bugs and work that reach it DIRECTLY (a file its patterns own). Reach through the owner package or through shared
    // code is its own number (`bugReach`, `workReach`), never added to this one.
    const openBugs = bugReach.direct;
    const work = workReach.direct;
    const noHelpPage = !linked.some((x) => x.type === 'help');
    if (f.domain && d.area !== f.domain) continue;
    if (f.status && d.status !== f.status) continue;
    if (f.edition && d.edition !== f.edition) continue;
    if (f.hasOpenBugs === true && openBugs === 0) continue;
    if (f.hasWork === true && work === 0) continue;
    if (f.noHelpPage === true && !noHelpPage) continue;
    if (q && !d.id.toLowerCase().includes(q) && !d.description.toLowerCase().includes(q)) continue;
    const m = d.initiativeSlug ? imap.bySlug.get(d.initiativeSlug) : undefined;
    rows.push({
      id: d.id, domain: d.area, description: oneLine(d.description), status: d.status, edition: d.edition, since: d.since, slice: d.slice, initiative: d.initiativeSlug,
      initiativeRecord: m?.id ?? null, initiativeState: d.initiativeSlug ? (m?.state ?? 'unmapped') : 'none', package: d.package, openBugs, work, bugReach, workReach, documents: linked.length, noHelpPage,
      patternNoFiles: d.patterns.length > 0 && d.patternFiles === 0, agent: d.agentState,
    });
    directBugs.set(d.id, directIds(touch.bugs.get(d.id)));
    directWork.set(d.id, directIds(touch.work.get(d.id)));
  }
  const union = (ids: string[], m: Map<string, Set<string>>): number => new Set(ids.flatMap((i) => [...(m.get(i) ?? [])])).size;
  const by = new Map<string, Args[]>();
  for (const r of rows) (by.get(str(r['domain'])) ?? by.set(str(r['domain']), []).get(str(r['domain']))!).push(r);
  const domains = [...by.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, rs]) => ({
    name, features: rs.length, shipped: rs.filter((r) => r['status'] === 'shipped').length, inProgress: rs.filter((r) => r['status'] === 'in-progress').length, planned: rs.filter((r) => r['status'] === 'planned').length,
    // C3: DISTINCT bugs and work of the rows, never a sum of the rows (one bug that reaches ten features of a domain is one)
    openBugs: union(rs.map((r) => str(r['id'])), directBugs), work: union(rs.map((r) => str(r['id'])), directWork), rows: rs,
  }));
  const all = rows.map((r) => str(r['id']));
  return { ref: idx.ref, sha: idx.sha, source: idx.source, total: idx.features.size, shown: rows.length, openBugs: union(all, directBugs), work: union(all, directWork), domains, note: `open bugs and work count the files a feature's own patterns reach (a file matched by more than ${idx.sharedN} features is shared code); the owner package and shared code are counted apart in bugReach and workReach` };
}

// ───────────────────────── one feature ─────────────────────────

const ID_RE = /^[a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+$/;

export async function featurePage(app: App, a: { id: string }): Promise<Args> {
  const id = String(a.id);
  if (!ID_RE.test(id) || id.length > 120) return notFound(`unknown feature ${clean(id, 60)}`);
  const idx = await featureIndex(app);
  const d = idx?.features.get(id);
  if (!idx || !d) return notFound(`unknown feature ${clean(id, 60)}`);
  const files = idx.matcher.filesOf(id, idx.tree.files);
  const fileKey = (p: string): string => `${idx.repo}:${p}`;
  const data = await read(app, async (tx) => {
    const docs = (await documentsOf(tx, id, idx.tree)).get(id) ?? [];
    const imap = await initiativeMap(tx);
    const pk = await tx.all(`MATCH (:Feature {id: $id})-[o:OWNED_BY]->(p:Package) RETURN p.name AS name, p.folder AS folder, o.note AS note ORDER BY p.name`, { id });
    const cmds = await tx.all(`MATCH (c:Command)-[i:IMPLEMENTS]->(:Feature {id: $id}) RETURN c.name AS name, i.shared AS shared ORDER BY c.name`, { id });
    const own = files.pattern.slice(0, 20000).map(fileKey); // C3: the feature's own files; the owner package and shared code are not its bugs
    const ownPaths = new Set(files.pattern.slice(0, 20000));
    const reaching = [...(await touchedPaths(tx, idx.repo)).bugPaths].filter(([, ps]) => [...ps].some((p) => ownPaths.has(p))).map(([b]) => b); // the same links the feature rows count
    const bugs = await tx.all(
      `MATCH (b:Bug) WHERE b.id IN $bugs RETURN b.id AS id, b.title AS title, b.effectiveSeverity AS severity ORDER BY b.effectiveSeverity, b.id LIMIT 200`,
      { bugs: reaching },
    );
    const work = await tx.all(
      `MATCH (c:Commit)-[:CHANGES]->(f:File) WHERE f.id IN $ids MATCH (c)-[:FOR_WORK]->(w:Work) WHERE coalesce(w.archived, false) = false
       RETURN w.id AS id, w.title AS title, w.stage AS stage, count(DISTINCT c) AS commits ORDER BY w.id LIMIT 200`,
      { ids: own },
    );
    const commits = await tx.one(`MATCH (c:Commit)-[:CHANGES]->(f:File) WHERE f.id IN $ids RETURN count(DISTINCT c) AS n`, { ids: own });
    return { docs, imap, pk, cmds, bugs, work, commits: num(commits?.['n']) };
  });
  const m = d.initiativeSlug ? data.imap.bySlug.get(d.initiativeSlug) : undefined;
  const reg = data.imap.registry.find((r) => r.slug === d.initiativeSlug);
  const research = await import('./research.ts').then((r) => r.researchAbout(app, `feature:${id}`));
  const odd = new Set(d.oddPackages);
  const sample = [...files.pattern, ...files.package, ...files.shared];
  return {
    id, ref: idx.ref, sha: idx.sha, domain: d.area, description: d.description, status: d.status, edition: d.edition, since: d.since, slice: d.slice, coverage: d.coverage, package: d.package,
    packages: [...data.pk.map((p) => ({ name: str(p['name']), folder: str(p['folder']), note: p['note'] == null ? null : str(p['note']), odd: false })), ...[...odd].map((raw) => ({ name: raw, folder: null, note: null, odd: true }))],
    patterns: d.patterns.map((g) => {
      const test = compileGlob(g);
      return { glob: g, files: idx.tree.files.reduce((n, p) => n + (test(p) ? 1 : 0), 0) };
    }),
    files: { pattern: files.pattern.length, package: files.package.length, shared: files.shared.length, sharedLimit: idx.sharedN, sample: sample.slice(0, 200), sharedBy: files.shared.length > 0 ? idx.matcher.reaches(files.shared[0]!).sharedBy : 0 },
    documents: data.docs.map((x) => ({ ...x })),
    commands: data.cmds.map((c) => ({ name: str(c['name']), shared: c['shared'] === true })),
    agent: { state: d.agentState, tool: d.agentTool, reason: d.agentReason },
    initiative: { slug: d.initiativeSlug, title: reg ? clean(reg.title, 200) : null, record: m?.id ?? null, state: d.initiativeSlug ? (m?.state ?? 'unmapped') : 'none' },
    bugs: data.bugs.map((b) => ({ id: str(b['id']), title: clean(b['title'], 200), detail: str(b['severity']), reach: 'files' })),
    work: data.work.map((w) => ({ id: str(w['id']), title: clean(w['title'], 200), detail: str(w['stage']), reach: 'files' })),
    commits: data.commits,
    research,
    noHelpPage: !data.docs.some((x) => x.state === 'linked' && x.type === 'help'),
    notes: [...(d.notedPackages.length ? [`package value ${d.notedPackages.join(', ')} is read as a folder with a note`] : [])],
  };
}

// ───────────────────────── the features of a record ─────────────────────────

/** `recordFeatures`: the features a bug, a work item, an item or an initiative touches: direct (a pattern matches), then the owner package, then the shared count. */
export async function recordFeatures(app: App, a: { id: string }): Promise<Args> {
  const id = String(a.id);
  const kind = INITIATIVE_RE.test(id) ? 'initiative' : ITEM_RE.test(id) ? 'item' : BUG_RE.test(id) ? 'bug' : SLUG_RE.test(id) ? 'work' : null;
  if (kind === null) return notFound(`"${clean(id, 80)}" is not an initiative, item, bug or work id`);
  const idx = await featureIndex(app);
  const base: Args = { id, kind, direct: [], package: [], shared: 0, sharedLimit: idx?.sharedN ?? DEFAULT_SHARED_FILE_FEATURES, note: null };
  const paths = await read(app, async (tx) => {
    if (!(await tx.one(`MATCH (r:Record {uid: $uid}) RETURN 1 AS x`, { uid: `${kind}:${id}` }))) return notFound(`unknown ${kind} ${clean(id, 80)}`);
    const out = new Set<string>();
    const repo = idx?.repo ?? '';
    if (kind === 'bug') {
      for (const p of (await bugLinkPaths(tx, { repo: null, bug: id })).get(id) ?? []) out.add(p);
      for (const r of await tx.all(`MATCH (c:Commit)-[:FIXES]->(:Bug {id: $id}) MATCH (c)-[:CHANGES]->(f:File) RETURN DISTINCT f.path AS p`, { id })) out.add(str(r['p']));
      return out;
    }
    const works: string[] = kind === 'work' ? [id] : (await tx.all(kind === 'item' ? `MATCH (w:Work)-[:BUILDS]->(:Item {id: $id}) RETURN w.id AS id` : `MATCH (w:Work)-[:BUILDS]->(i:Item)-[:IN_INITIATIVE]->(:Initiative {id: $id}) RETURN DISTINCT w.id AS id`, { id })).map((r) => str(r['id']));
    for (const r of await tx.all(`MATCH (c:Commit {repo: $repo})-[:FOR_WORK]->(w:Work) WHERE w.id IN $works MATCH (c)-[:CHANGES]->(f:File) RETURN DISTINCT f.path AS p`, { repo, works })) out.add(str(r['p']));
    return out;
  });
  if (!idx) return { ...base, note: 'No registry has been imported yet.' };
  if (paths.size === 0) return { ...base, note: kind === 'bug' ? 'the tracker has no code links for this bug yet' : 'no commit names this work yet' };
  const bestReach = new Map<string, { reach: string; files: Set<string> }>();
  const rank: Record<string, number> = { pattern: 0, package: 1, shared: 2 };
  for (const p of paths) {
    for (const h of idx.matcher.reaches(p).hits) {
      const cur = bestReach.get(h.id);
      if (!cur) bestReach.set(h.id, { reach: h.reach, files: new Set([p]) });
      else {
        if (rank[h.reach]! < rank[cur.reach]!) cur.reach = h.reach;
        cur.files.add(p);
      }
    }
  }
  const row = (fid: string, files: number): Args => {
    const d = idx.features.get(fid)!;
    return { id: fid, description: oneLine(d.description), status: d.status, domain: d.area, files };
  };
  const mk = (reach: string): Args[] => [...bestReach.entries()].filter(([, v]) => v.reach === reach).sort(([a, x], [b, y]) => y.files.size - x.files.size || (a < b ? -1 : 1)).map(([fid, v]) => row(fid, v.files.size));
  return { ...base, direct: mk('pattern'), package: mk('package'), shared: mk('shared').length, note: null };
}

/** Is this feature id known (for the mutations)? */
export async function featureExists(tx: Tx, id: string): Promise<boolean> {
  return (await tx.one(`MATCH (:Feature {id: $id}) RETURN 1 AS x`, { id })) !== null;
}

export type { Row };

/** The registry's initiatives and the tracker initiative each is mapped to. */
export async function initiativeRows(app: App): Promise<Args[]> {
  return read(app, async (tx) => {
    const m = await initiativeMap(tx);
    return m.registry.map((r) => {
      const hit = m.bySlug.get(r.slug);
      return { slug: r.slug, title: clean(r.title, 200), status: clean(r.status, 30), record: hit?.id ?? null, recordTitle: hit ? clean(hit.title, 200) : null, state: hit?.state ?? 'unmapped' };
    });
  });
}
