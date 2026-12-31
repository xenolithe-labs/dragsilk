// The reads of round 4's code check: `bugCode` (a bug's files and what changed since it was logged), `recordCode` (the
// files and commits of an initiative, an item, a work item or a bug), the card marker, `commentList` and `Comment.also`.
// Everything is computed on read from git and the graph; nothing here writes, and nothing changes a bug (R3).
import { ChangedSince, fixOnBranch, type CheckedCommit, type LinkCheck } from '../git/changed-since.ts';
import { commitType } from '../git/commits.ts';
import { GitRepo } from '../git/run.ts';
import { clean, isFullSha, pathProblem, shq } from '../git/safe.ts';
import { namedDocuments } from '../lib/bug-paths.ts';
import { repoSettings } from '../sync/git.ts';
import { comparisonRef, repoIfConfigured, repoOf } from './code-links.ts';
import { codeGeneration } from './code-gen.ts';
import { registerDoctorList } from './doctor.ts';
import { read, type App } from './core.ts';
import { notFound } from './errors.ts';
import { BUG_RE, INITIATIVE_RE, ITEM_RE, SLUG_RE } from './ids.ts';
import type { Row } from './tx.ts';

type Args = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const NO_LINKS = 'the tracker has no code links for this bug yet';
const checkers = new WeakMap<App, Map<string, ChangedSince>>();
const checkerFor = (app: App, repo: GitRepo): ChangedSince => {
  let m = checkers.get(app);
  if (!m) checkers.set(app, (m = new Map()));
  let c = m.get(repo.path);
  if (!c) m.set(repo.path, (c = new ChangedSince(repo)));
  return c;
};

interface Raw {
  repo: string;
  path: string;
  lines: string;
  symbol: string;
  confidence: string;
  source: string;
  observedAt: string | null;
  recheckedAt: string | null;
}

/** The links of a bug: the cache's suspected and confirmed ones, then the judgements applied (a removal, a confirmation, a hand link, a re-check). */
async function linksOf(app: App, id: string): Promise<{ raws: Raw[]; row: Row; held: string | null; fixes: { repo: string; sha: string }[]; bulkImport: boolean; fixedFiles: Set<string> }> {
  return read(app, async (tx) => {
    const row = await tx.one(`MATCH (b:Bug {id: $id}) RETURN b.id AS id, b.status AS status, b.firstSeenHead AS head, b.firstSeenAt AS at, b.text AS text`, { id });
    if (!row) return notFound(`unknown bug ${id.slice(0, 80)}`);
    const held = await tx.one(`MATCH (:Bug {id: $id})-[:HOLDS]->(r:Release) WHERE r.status <> 'released' RETURN r.id AS r LIMIT 1`, { id });
    const edges = await tx.all(`MATCH (:Bug {id: $id})-[a:ABOUT_FILE]->(f:File) RETURN f.repo AS repo, a.path AS path, a.lines AS lines, a.symbol AS symbol, a.confidence AS confidence, a.source AS source, a.observedAt AS observedAt`, { id });
    const js = await tx.all(`MATCH (j:Judgement) WHERE j.bug = $id RETURN properties(j) AS p ORDER BY j.at`, { id });
    const fixes = await tx.all(`MATCH (c:Commit)-[:FIXES]->(:Bug {id: $id}) RETURN c.repo AS repo, c.sha AS sha ORDER BY c.at DESC`, { id });
    const fixedFiles = await tx.all(`MATCH (c:Commit)-[:FIXES]->(:Bug {id: $id}) MATCH (c)-[:CHANGES]->(f:File) RETURN DISTINCT f.repo AS repo, f.path AS path`, { id });
    const bulk = await tx.one(`MATCH (:Bug {id: $id})-[o:OBSERVED_AT]->(:Commit) RETURN any(x IN collect(o.bulkImport) WHERE x = true) AS b`, { id });
    let raws: Raw[] = edges.map((e) => ({ repo: str(e['repo']), path: str(e['path']), lines: str(e['lines']), symbol: str(e['symbol']), confidence: str(e['confidence']), source: str(e['source']), observedAt: str(e['observedAt']) || null, recheckedAt: null }));
    const defaultRepo = repoSettings(app)[0]?.name ?? '';
    for (const jr of js) {
      const j = jr['p'] as Record<string, unknown>;
      const repo = str(j['repo']) || defaultRepo;
      // a judgement with scope 'link' names one link (path and range); one without it is the older path-wide form: every link of the path
      const one = j['scope'] === 'link';
      const same = (r: Raw): boolean => r.repo === repo && r.path === str(j['path']) && (!one || (r.lines === str(j['lines']) && r.symbol === str(j['symbol'])));
      if (j['kind'] === 'bug-file' && j['verdict'] === 'remove') raws = raws.filter((r) => !same(r));
      else if (j['kind'] === 'bug-file') {
        const hit = raws.find((r) => r.repo === repo && r.path === str(j['path']) && r.lines === str(j['lines']) && r.symbol === str(j['symbol']));
        if (hit) {
          if (j['confidence'] === 'confirmed') hit.confidence = 'confirmed';
        } else raws.push({ repo, path: str(j['path']), lines: str(j['lines']), symbol: str(j['symbol']), confidence: str(j['confidence']) || 'suspected', source: str(j['by']) === 'owner' ? 'owner' : 'agent', observedAt: str(j['sha']) || null, recheckedAt: null });
      } else if (j['kind'] === 'rechecked') for (const r of raws) if (same(r)) r.recheckedAt = str(j['sha']);
    }
    return { raws, row, held: held ? str(held['r']) : null, fixes: fixes.map((f) => ({ repo: str(f['repo']), sha: str(f['sha']) })), bulkImport: bulk?.['b'] === true, fixedFiles: new Set(fixedFiles.map((f) => `${str(f['repo'])}:${str(f['path'])}`)) };
  });
}

/** What a linked path is (design 10, review 28): a test, a document, or code. */
export function pathKind(path: string): 'code' | 'document' | 'test' {
  if (/^e2e(-real)?\//.test(path) || /(^|\/)(__tests__|tests?)\//.test(path) || /\.(test|spec)\.[A-Za-z0-9]+$/.test(path)) return 'test';
  if (/^(docs|website\/docs)\//.test(path) || /\.(md|mdx|markdown|txt)$/i.test(path)) return 'document';
  return 'code';
}

const iso = (s: number): string => new Date(Math.max(0, Math.min(s, 253402300799)) * 1000).toISOString();

export async function bugCode(app: App, a: { id: string }): Promise<Args> {
  const id = String(a.id);
  if (!BUG_RE.test(id)) return notFound(`unknown bug ${id.slice(0, 80)}`);
  const d = await linksOf(app, id);
  const status = str(d.row['status']);
  const fixed = status === 'fixed';
  const out: Args = {
    id,
    checking: false,
    comparison: null,
    note: null,
    firstSeenHead: d.row['head'] ?? null,
    firstSeenAt: d.row['at'] ?? null,
    bulkImport: d.bulkImport,
    linesChanged: 0,
    changedElsewhere: 0,
    links: [] as Args[],
    alsoNamed: [],
    fixOnBranch: null,
  };
  // a document or a test that the bug's TEXT names is "also named": listed, never checked, never counted. A link a person made or confirmed stays a link, with its kind.
  const alsoNamed: string[] = [];
  const kept = d.raws.filter((r) => {
    if (pathKind(r.path) !== 'code' && r.confidence !== 'confirmed' && r.source !== 'owner' && r.source !== 'agent') {
      if (!alsoNamed.includes(r.path)) alsoNamed.push(r.path);
      return false;
    }
    return true;
  });
  // a document the text names is never a suspected link (the extractor leaves it out), so it is read from the text itself
  for (const p of namedDocuments(str(d.row['text']))) if (!alsoNamed.includes(p) && !kept.some((r) => r.path === p)) alsoNamed.push(p);
  d.raws = kept;
  out['alsoNamed'] = alsoNamed;
  out['note'] = d.raws.length === 0 && alsoNamed.length === 0 ? NO_LINKS : null;
  const repos = repoSettings(app);
  if (repos.length === 0) return out;
  const tips = new Map<string, { name: string; tip: string | null }>();
  const tipOf = async (repo: GitRepo): Promise<{ name: string; tip: string | null }> => {
    let t = tips.get(repo.name);
    if (!t) tips.set(repo.name, (t = await comparisonRef(app, repo, d.held)));
    return t;
  };
  const first = repoIfConfigured(app, d.raws[0]?.repo ?? null) ?? repoOf(app, null);
  const ft = await tipOf(first);
  out['comparison'] = { repo: first.name, name: ft.name, tip: ft.tip };
  const links: Args[] = [];
  const pkgs = await packageRows(app);
  const pkgOf = (repoName: string, path: string): { package: string | null; packageFolder: string | null; packageFeatures: number | null } => {
    const hit = packageFor(pkgs.filter((p) => p.repo === repoName), path);
    return hit ? { package: hit.name, packageFolder: hit.folder, packageFeatures: hit.features } : { package: null, packageFolder: null, packageFeatures: null };
  };
  for (const raw of d.raws) {
    const repo = repoIfConfigured(app, raw.repo);
    if (repo === null) {
      // a judgement of a repository that is no longer configured: shown as unchecked, listed by the doctor, never a failure of the bug (I6)
      links.push({ repo: raw.repo, path: raw.path, kind: pathKind(raw.path), nowAt: null, ...pkgOf(raw.repo, raw.path), confidence: raw.confidence, source: raw.source, lines: raw.lines || null, symbol: raw.symbol || null, observedAt: raw.observedAt, state: 'unchecked', fixChangedIt: false, inConfirmed: false, recheckedAt: raw.recheckedAt, commits: [], fileCommits: [] });
      continue;
    }
    const { tip } = await tipOf(repo);
    const fixShas = d.fixes.filter((f) => f.repo === repo.name).map((f) => f.sha);
    let res: LinkCheck | null = null;
    if (tip && raw.observedAt && isFullSha(raw.observedAt) && pathProblem(raw.path) === null) {
      res = await checkerFor(app, repo).check({ path: raw.path, lines: raw.lines || null, symbol: raw.symbol || null, observedAt: raw.observedAt, recheckedAt: raw.recheckedAt }, { tip, fixed, fixShas }).catch(() => null);
    }
    const commits = res ? await enrich(app, repo.name, res.commits) : [];
    const fileCommits = res ? await enrich(app, repo.name, res.fileCommits) : [];
    if (res?.prompt) {
      if (res.state === 'lines-changed') out['linesChanged'] = Number(out['linesChanged']) + 1;
      else if (res.state === 'changed-elsewhere') out['changedElsewhere'] = Number(out['changedElsewhere']) + 1;
    }
    links.push({
      repo: repo.name,
      path: raw.path,
      kind: pathKind(raw.path),
      nowAt: res?.nowAt ?? null,
      // the package the file had when the bug was logged: the path as written (a moved file is grouped where it was, "moved to <path>" says where it is now)
      ...pkgOf(repo.name, raw.path),
      confidence: raw.confidence,
      source: raw.source,
      lines: raw.lines || res?.lines || null,
      symbol: raw.symbol || null,
      observedAt: raw.observedAt,
      state: res?.state ?? 'unchecked',
      fixChangedIt: d.fixedFiles.has(`${repo.name}:${raw.path}`),
      inConfirmed: false,
      recheckedAt: raw.recheckedAt,
      commits,
      fileCommits,
    });
  }
  // G1: a file the fix changed that the bug also names stays in BOTH lists: the suspected link (marked `fixChangedIt`) and the confirmed one the fix made.
  // `inConfirmed` says whether the file really is in the confirmed list; the page may say "listed under Confirmed too" only then.
  const confirmedKeys = new Set(links.filter((l) => l['confidence'] === 'confirmed').map((l) => `${l['repo']}:${l['path']}`));
  for (const l of links) l['inConfirmed'] = confirmedKeys.has(`${l['repo']}:${l['path']}`);
  out['links'] = links;
  // the fix on the branch
  for (const f of d.fixes) {
    const repo = repoIfConfigured(app, f.repo);
    if (repo === null) continue;
    const { name, tip } = await tipOf(repo);
    if (!tip || !isFullSha(f.sha)) continue;
    const r = await fixOnBranch(repo, f.sha, tip).catch(() => null);
    if (r?.onBranch) {
      const s = f.sha.slice(0, 7);
      out['fixOnBranch'] = `${r.via === 'cherry' ? `the same change as fix commit ${s} is already in ${name}` : `fix commit ${s} is in ${name}`}${fixed ? '' : `; the bug file still says ${status}`}`;
      break;
    }
  }
  return out;
}

async function enrich(app: App, repo: string, commits: CheckedCommit[]): Promise<Args[]> {
  if (commits.length === 0) return [];
  const known = await read(app, (tx) => tx.all(`MATCH (c:Commit {repo: $repo}) WHERE c.sha IN $shas RETURN c.sha AS sha, c.type AS type, c.workSlug AS work, c.bugIds AS bugs`, { repo, shas: commits.map((c) => c.sha) }));
  const by = new Map(known.map((k) => [str(k['sha']), k]));
  return commits.map((c) => {
    const k = by.get(c.sha);
    return { sha: c.sha, repo, at: iso(c.at), subject: c.subject, type: (k ? str(k['type']) : '') || commitType(c.subject), work: k && k['work'] ? str(k['work']) : null, bugs: Array.isArray(k?.['bugs']) ? (k['bugs'] as unknown[]).map(str) : [], row: c.row };
  });
}

/** The exact card marker of one bug: `changed` (lines changed, removed, file gone), `elsewhere` (the file changed), or null. */
async function exactMarker(app: App, id: string): Promise<string | null> {
  try {
    const c = (await bugCode(app, { id })) as { links: { state: string; commits: unknown[] }[]; linesChanged: number; changedElsewhere: number };
    const open = c.links.filter((l) => ['lines-changed', 'lines-removed', 'deleted'].includes(l.state)).length;
    if (c.linesChanged > 0 || (open > 0 && c.links.length > 0 && (await isOpen(app, id)))) return 'changed';
    return c.changedElsewhere > 0 ? 'elsewhere' : null;
  } catch {
    return null;
  }
}
const isOpen = async (app: App, id: string): Promise<boolean> => (await read(app, (tx) => tx.one(`MATCH (b:Bug {id: $id}) RETURN b.status AS s`, { id })))?.['s'] !== 'fixed';

// ───────────────────────── card markers: a background pass per tip move (build spec 3.3) ─────────────────────────
// A bug list used to run the whole check for every card on every read. Now a list read answers from a map and starts
// ONE pass when the map is missing or a branch tip moved; until the pass is done the field is `checking`. The pass reads
// the paths changed since the common ancestor of the observed commits with one `git log --name-only` per repository and
// comparison tip, and runs the exact check only for the bugs one of whose files is in that list.

export interface MarkerStats {
  passes: number;
  /** `git log --name-only` calls of the passes (one per repository and comparison tip). */
  batchedLogs: number;
  /** Bugs the passes had to check exactly (a file of theirs was in a batched log). */
  exactChecks: number;
}

interface MarkerState {
  ready: boolean;
  markers: Map<string, string | null>;
  key: string;
  gen: number;
  verifiedAt: number;
  running: Promise<void> | null;
  stats: MarkerStats;
}

/** How long a finished pass is trusted before the branch tips are looked at again. */
const VERIFY_MS = 2000;
const markerStates = new WeakMap<App, MarkerState>();
const stateOf = (app: App): MarkerState => {
  let st = markerStates.get(app);
  if (!st) markerStates.set(app, (st = { ready: false, markers: new Map(), key: '', gen: -1, verifiedAt: 0, running: null, stats: { passes: 0, batchedLogs: 0, exactChecks: 0 } }));
  return st;
};

export const markerStats = (app: App): MarkerStats => ({ ...stateOf(app).stats });
/** Resolves when no marker pass is running (for the test and for a caller that wants the answer, not the "checking"). */
export async function markersIdle(app: App): Promise<void> {
  for (let st = stateOf(app); st.running; st = stateOf(app)) await st.running;
}

/** The heads of every configured repository in one string: it changes when a branch moves. */
async function tipKey(app: App): Promise<string> {
  const parts: string[] = [];
  for (const s of repoSettings(app)) {
    const out = await new GitRepo(s.name, s.path).tryRun(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads']).catch(() => null);
    parts.push(`${s.name}\n${out ?? 'unreadable'}`);
  }
  return parts.join('\n--\n');
}

const MAX_OBS_FOR_BASE = 200;

async function runPass(app: App, stats: MarkerStats): Promise<Map<string, string | null>> {
  stats.passes++;
  const ids = await read(app, async (tx) => (await tx.all(`MATCH (b:Bug) WHERE coalesce(b.gone, false) = false AND b.status <> 'fixed' RETURN b.id AS id ORDER BY b.id`)).map((r) => str(r['id'])));
  interface Pending { bug: string; path: string; obs: string }
  const groups = new Map<string, { repo: GitRepo; tip: string; items: Pending[] }>();
  const refs = new Map<string, Promise<{ name: string; tip: string | null }>>(); // one lookup per repository and holding release, not per link
  for (const id of ids) {
    const d = await linksOf(app, id).catch(() => null);
    if (d === null) continue;
    for (const raw of d.raws) {
      const repo = repoIfConfigured(app, raw.repo);
      const obs = raw.recheckedAt ?? raw.observedAt;
      if (repo === null || !obs || !isFullSha(obs) || pathProblem(raw.path) !== null) continue;
      const refKey = `${repo.name}|${d.held ?? ''}`;
      let ref = refs.get(refKey);
      if (!ref) refs.set(refKey, (ref = comparisonRef(app, repo, d.held)));
      const { tip } = await ref;
      if (!tip) continue;
      const key = `${repo.name}|${tip}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { repo, tip, items: [] }));
      g.items.push({ bug: id, path: raw.path, obs });
    }
  }
  const candidates = new Set<string>();
  for (const g of groups.values()) {
    const obsList = [...new Set(g.items.map((i) => i.obs))];
    const have = await g.repo.existing(obsList).catch(() => new Set<string>());
    const live = obsList.filter((o) => have.has(o));
    let changed: Set<string> | null = null; // null = could not narrow it down: every bug of the group is checked exactly
    if (live.length > 0) {
      // the common ancestor of the observed commits, 200 at a time (a base of bases is still an ancestor of all of them)
      let base: string | null = live[0]!;
      let rest = live.slice(1);
      while (base !== null && rest.length > 0) {
        const part = rest.slice(0, MAX_OBS_FOR_BASE - 1);
        rest = rest.slice(part.length);
        const out: string | null = (await g.repo.tryRun(['merge-base', '--octopus', base, ...part]).catch(() => null))?.trim() ?? null;
        base = out !== null && isFullSha(out) ? out : null;
      }
      if (base !== null && isFullSha(base)) {
        stats.batchedLogs++;
        const out = await g.repo.run(['log', '--no-renames', '--name-only', '-z', '--format=', `${base}..${g.tip}`], { timeoutMs: 60_000 }).catch(() => null);
        if (out !== null) changed = new Set(out.split('\0').map((p) => p.replace(/^\n+/, '')).filter(Boolean));
      }
    }
    for (const i of g.items) if (live.includes(i.obs) && (changed === null || changed.has(i.path))) candidates.add(i.bug);
  }
  const markers = new Map<string, string | null>();
  for (const bug of candidates) {
    stats.exactChecks++;
    markers.set(bug, await exactMarker(app, bug));
  }
  return markers;
}

async function refreshMarkers(app: App, st: MarkerState): Promise<void> {
  const gen = codeGeneration(app);
  try {
    const key = await tipKey(app);
    if (st.ready && st.gen === gen && st.key === key) {
      st.verifiedAt = Date.now();
      return;
    }
    st.ready = false; // a tip moved or a link changed: the cards say "checking" until the pass is done
    const markers = await runPass(app, st.stats);
    st.markers = markers;
    st.key = key;
    // a link or a sync changed the inputs while the pass ran: the next read starts another pass
    st.gen = codeGeneration(app) === gen ? gen : -1;
    st.ready = st.gen === gen;
    st.verifiedAt = Date.now();
    app.onMarkers?.();
  } catch {
    st.markers = new Map();
    st.ready = true;
    st.gen = gen;
    st.key = '';
    st.verifiedAt = Date.now();
  }
}

/** The card marker: `changed`, `elsewhere`, `checking` while the pass runs, or null. Never starts git for each card. */
export async function codeMarker(app: App, id: string): Promise<string | null> {
  if (repoSettings(app).length === 0) return null;
  const st = stateOf(app);
  if (st.ready && st.gen !== codeGeneration(app)) st.ready = false; // a sync or a link changed what the answer rests on: say "checking" until the new pass is done
  const fresh = st.ready && st.gen === codeGeneration(app) && Date.now() - st.verifiedAt < VERIFY_MS;
  if (!st.running && !fresh) {
    st.running = refreshMarkers(app, st).finally(() => {
      st.running = null;
    });
  }
  return st.ready ? (st.markers.get(id) ?? null) : 'checking';
}

/** The package a path lies in: the deepest folder that holds it (a package at the repository root holds the files directly in it). `list` is sorted deepest first. */
export function packageFor<T extends { folder: string }>(list: readonly T[], path: string): T | null {
  return list.find((p) => (p.folder === '' ? !path.includes('/') : path.startsWith(`${p.folder.replace(/\/$/, '')}/`))) ?? null;
}

/** The packages of the registry import with how many features each owns (C3b: the same list groups a bug's files and an initiative's). */
async function packageRows(app: App): Promise<{ repo: string; name: string; folder: string; features: number; featureRefs: { id: string; description: string }[] }[]> {
  // Only discovered packages (a package.json or a Cargo crate) group files: a folder the registry names (`src/app`) is not a package of its own,
  // its files belong to the package that holds the folder, and its features count there.
  const rows = await read(app, (tx) =>
    tx.all(
      `MATCH (p:Package) WHERE p.folder IS NOT NULL AND coalesce(p.discovered, false) = true
       OPTIONAL MATCH (f:Feature)-[:OWNED_BY]->(q:Package)
         WHERE q = p OR (coalesce(q.discovered, false) = false AND q.repo = p.repo AND p.folder <> '' AND q.folder STARTS WITH p.folder + '/')
       RETURN p.repo AS repo, p.name AS name, p.folder AS folder, count(DISTINCT f) AS features, collect(DISTINCT {id: f.id, description: f.description}) AS refs`,
    ),
  );
  return rows
    .map((r) => ({
      repo: str(r['repo']),
      name: str(r['name']),
      folder: str(r['folder']),
      features: Number(r['features'] ?? 0),
      // D4: the features a package owns, so its row opens to name them (a null id is the OPTIONAL MATCH that found none)
      featureRefs: ((r['refs'] as { id: unknown; description: unknown }[] | null) ?? []).filter((x) => x.id != null).map((x) => ({ id: str(x.id), description: clean(x.description, 200) })).sort((a, b) => a.id.localeCompare(b.id)),
    }))
    .sort((a, b) => b.folder.length - a.folder.length);
}

/**
 * The files of a record by package: each file `<repo>:<path>` goes to the deepest package folder of its repository that holds it;
 * a file in none is "not in a package" (name and folder null). `commits` counts the commits that changed a file of the package.
 * `outsideExpected`: the packages (or folders) touched that no expected area names; empty when no area was set.
 */
export function groupByPackage(
  fileKeys: ReadonlySet<string>,
  commitFiles: ReadonlyMap<string, readonly string[]>,
  pkgs: readonly { repo: string; name: string; folder: string; features?: number; featureRefs?: { id: string; description: string }[] }[],
  areas: readonly { name: string; folder: boolean }[],
): { packages: Args[]; outsideExpected: string[] } {
  if (fileKeys.size === 0) return { packages: [], outsideExpected: [] };
  const byRepo = new Map<string, { name: string; folder: string; features?: number; featureRefs?: { id: string; description: string }[] }[]>();
  const refsOf = new Map<string, { id: string; description: string }[]>();
  for (const p of pkgs) refsOf.set(`${p.name}\0${p.folder}`, p.featureRefs ?? []);
  for (const p of pkgs) (byRepo.get(p.repo) ?? byRepo.set(p.repo, []).get(p.repo)!).push(p);
  for (const l of byRepo.values()) l.sort((a, b) => b.folder.length - a.folder.length);
  const groupOf = (key: string): string => {
    const colon = key.indexOf(':');
    const repo = key.slice(0, colon);
    const path = key.slice(colon + 1);
    const hit = packageFor(byRepo.get(repo) ?? [], path);
    return hit ? `${hit.name}\0${hit.folder}\0${hit.features ?? 0}` : '';
  };
  const groups = new Map<string, { files: Set<string>; commits: Set<string> }>();
  const at = (g: string): { files: Set<string>; commits: Set<string> } => groups.get(g) ?? groups.set(g, { files: new Set(), commits: new Set() }).get(g)!;
  for (const k of fileKeys) at(groupOf(k)).files.add(k);
  for (const [commit, files] of commitFiles) for (const f of files) at(groupOf(f)).commits.add(commit);
  // ONE rule decides "inside the expected area" for a package row, for the folder rows under "not in a package" and for the warning
  // (`outsideExpected` lists the rows that are not inside). A package is inside when an area names it, or names a folder that holds
  // it or lies inside it. Files in no package are inside only when a folder area holds them; the group is inside when every one is.
  const under = (path: string, folder: string): boolean => `${path}/`.startsWith(`${folder.replace(/\/$/, '')}/`);
  const folderAreas = areas.filter((a) => a.folder);
  const pathInside = (path: string): boolean => folderAreas.some((a) => under(path, a.name));
  const packageInside = (name: string, folder: string): boolean => areas.some((a) => (a.folder ? under(folder, a.name) || under(a.name, folder) : a.name === name));
  const packages = [...groups.entries()]
    .map(([g, v]) => {
      const [name, folder, features] = g === '' ? [null, null, '0'] : g.split('\0');
      const paths = [...v.files].map((k) => k.slice(k.indexOf(':') + 1));
      let folders: { folder: string; files: number; inside: boolean | null }[] = [];
      if (name == null) {
        // by top folder of the repository, so a row says what the files are (`visual`, `docs`), each judged by the same rule
        const by = new Map<string, string[]>();
        for (const pth of paths) {
          const top = pth.includes('/') ? pth.slice(0, pth.indexOf('/')) : '';
          by.set(top, [...(by.get(top) ?? []), pth]);
        }
        folders = [...by.entries()]
          .map(([f, ps]) => ({ folder: f === '' ? '(top of the repository)' : f, files: ps.length, inside: areas.length === 0 ? null : ps.every(pathInside) }))
          .sort((x, y) => y.files - x.files || x.folder.localeCompare(y.folder));
      }
      const inside = areas.length === 0 ? null : name == null ? paths.every(pathInside) : packageInside(name, folder ?? '');
      return { name: name ?? null, folder: folder ?? null, files: v.files.size, commits: v.commits.size, features: Number(features ?? 0), featureRefs: name == null ? [] : (refsOf.get(`${name}\0${folder}`) ?? []), inside, folders };
    })
    .sort((a, b) => b.files - a.files || String(a.name).localeCompare(String(b.name)));
  return { packages, outsideExpected: packages.filter((p) => p.inside === false).map((p) => p.name ?? 'not in a package') };
}

export async function recordCode(app: App, a: { id: string }): Promise<Args> {
  const id = String(a.id);
  const kind = INITIATIVE_RE.test(id) ? 'initiative' : ITEM_RE.test(id) ? 'item' : BUG_RE.test(id) ? 'bug' : SLUG_RE.test(id) ? 'work' : null;
  if (kind === null) return notFound(`"${id.slice(0, 80)}" is not an initiative, item, bug or work id`);
  const label = { initiative: 'Initiative', item: 'Item', bug: 'Bug', work: 'Work' }[kind];
  const base: Args = { id, kind, fromBranch: false, note: null, files: 0, commits: 0, packages: [], expectedArea: [], outsideExpected: [], merges: [] };
  const data = await read(app, async (tx) => {
    const hit = await tx.one(`MATCH (r:Record {uid: $uid}) RETURN r.id AS id`, { uid: `${kind}:${id}` });
    if (!hit) return notFound(`unknown ${label.toLowerCase()} ${id.slice(0, 80)}`);
    if (kind === 'bug') {
      const files = await tx.one(`MATCH (:Bug {id: $id})-[a:ABOUT_FILE]->(f:File) RETURN count(DISTINCT f) AS n`, { id });
      const fixes = await tx.one(`MATCH (c:Commit)-[:FIXES]->(:Bug {id: $id}) RETURN count(c) AS n`, { id });
      return { items: [] as string[], works: [] as Row[], bugFiles: Number(files?.['n'] ?? 0), bugFixes: Number(fixes?.['n'] ?? 0), areas: [] as Row[], fileKeys: new Set<string>(), commitShas: new Set<string>(), commitFiles: new Map<string, string[]>(), pkgs: [] as Row[] };
    }
    const items = kind === 'item' ? [id] : kind === 'initiative' ? (await tx.all(`MATCH (i:Item)-[:IN_INITIATIVE]->(:Initiative {id: $id}) RETURN i.id AS id`, { id })).map((r) => str(r['id'])) : (await tx.all(`MATCH (:Work {id: $id})-[:BUILDS]->(i:Item) RETURN i.id AS id`, { id })).map((r) => str(r['id']));
    const works = kind === 'work' ? [{ id }] : await tx.all(`MATCH (w:Work)-[:BUILDS]->(i:Item) WHERE i.id IN $items RETURN DISTINCT w.id AS id`, { items });
    const fileKeys = new Set<string>();
    const commitShas = new Set<string>();
    const commitFiles = new Map<string, string[]>();
    const noTrailer: string[] = [];
    for (const w of works) {
      const rows = await tx.all(`MATCH (c:Commit)-[:FOR_WORK]->(:Work {id: $w}) OPTIONAL MATCH (c)-[:CHANGES]->(f:File) RETURN c.repo AS repo, c.sha AS sha, collect(f.id) AS files`, { w: w['id'] });
      if (rows.length === 0) noTrailer.push(str(w['id']));
      for (const r of rows) {
        const ck = `${str(r['repo'])}:${str(r['sha'])}`;
        commitShas.add(ck);
        const fs = (r['files'] as unknown[]).filter((f) => f != null).map(str);
        commitFiles.set(ck, fs);
        for (const f of fs) fileKeys.add(f);
      }
    }
    // merges linked to the work by hand (`dragsilk link-merge`): read from the judgement, so they show before a restored cache is rebuilt
    const merges = await tx.all(
      `MATCH (j:Judgement {kind: 'merge-work', verdict: 'link'}) WHERE j.slug IN $slugs
       OPTIONAL MATCH (c:Commit {id: j.repo + ':' + j.sha})
       RETURN j.repo AS repo, j.sha AS sha, j.slug AS work, j.by AS by, j.at AS at, j.note AS reason, c.subject AS subject, coalesce(c.mergedInto, []) AS mergedInto ORDER BY j.at, j.sha`,
      { slugs: works.map((w) => str(w['id'])) },
    );
    for (const m of merges) commitShas.add(`${str(m['repo'])}:${str(m['sha'])}`);
    const branches = await tx.all(`MATCH (w:Work)-[:ON_BRANCH]->(b:Branch) WHERE w.id IN $ids RETURN w.id AS w, b.id AS branch`, { ids: noTrailer });
    const areas = await tx.all(`MATCH (j:Judgement {kind: 'expected-area'}) WHERE j.item IN $items RETURN j.area AS name, j.folder AS folder, j.by AS by, j.at AS at ORDER BY j.at`, { items });
    // the packages of the registry import (found at the reference tip, cached by the import key): the folders files are grouped by
    const pkgs: Row[] = [];
    return { items, works, branches, merges, areas, fileKeys, commitShas, commitFiles, pkgs, bugFiles: 0, bugFixes: 0 } as { items: string[]; works: Row[]; branches?: Row[]; merges?: Row[]; areas: Row[]; fileKeys: Set<string>; commitShas: Set<string>; commitFiles: Map<string, string[]>; pkgs: Row[]; bugFiles: number; bugFixes: number };
  });
  if (kind === 'bug') return { ...base, files: data.bugFiles, commits: data.bugFixes, note: data.bugFiles === 0 ? 'the tracker has no code links for this bug yet' : null };
  let fromBranch = false;
  let branchCommits = 0;
  const repos = repoSettings(app);
  if (repos.length > 0 && data.branches && data.branches.length > 0) {
    const repo = repoOf(app, null);
    const ref = await comparisonRef(app, repo, null);
    for (const b of data.branches) {
      const tip = await repo.resolveRef(str(b['branch'])).catch(() => null);
      if (!tip || !ref.tip) continue;
      const mb = (await repo.tryRun(['merge-base', ref.tip, tip]))?.trim() ?? '';
      if (!isFullSha(mb)) continue;
      const names = (await repo.tryRun(['diff', '--name-only', '-z', mb, tip], { timeoutMs: 30_000 })) ?? '';
      const n = Number((await repo.tryRun(['rev-list', '--count', `${mb}..${tip}`]))?.trim() ?? '0') || 0;
      if (n === 0) continue;
      fromBranch = true;
      for (const p of names.split('\0')) if (p && pathProblem(p) === null) data.fileKeys.add(`${repo.name}:${p}`);
      branchCommits += n; // counted, not listed: a branch may have millions of commits (L6)
    }
  }
  const files = data.fileKeys.size;
  const commits = data.commitShas.size + branchCommits;
  return {
    ...base,
    fromBranch,
    files,
    commits,
    note: files === 0 && commits === 0 ? 'no commit names this work yet' : fromBranch ? 'the files come from the work\'s branch (before the commit rule)' : null,
    ...groupByPackage(data.fileKeys, data.commitFiles, await packageRows(app), data.areas.map((r) => ({ name: str(r['name']), folder: r['folder'] === true }))),
    expectedArea: data.areas.map((r) => ({ name: str(r['name']), folder: r['folder'] === true, by: str(r['by']) || null, at: r['at'] ?? null })),
    merges: (data.merges ?? []).map((m) => ({ repo: str(m['repo']), sha: str(m['sha']), subject: m['subject'] == null ? null : clean(m['subject'], 200), mergedInto: ((m['mergedInto'] as unknown[]) ?? []).map(str), work: str(m['work']), by: str(m['by']), at: m['at'] ?? null, reason: clean(m['reason'], 500) })),
  };
}

// ───────────────────────── comments ─────────────────────────

const KIND_OF_LABEL: Record<string, string> = { Bug: 'bug', Item: 'item', Initiative: 'initiative', Work: 'work', Release: 'release', Decision: 'decision', Research: 'research' };
const kindOf = (labels: unknown): string => (Array.isArray(labels) ? labels.map(str).map((l) => KIND_OF_LABEL[l]).find(Boolean) : undefined) ?? 'work';

export async function alsoOf(app: App, commentId: string): Promise<Args[]> {
  const rows = await read(app, (tx) =>
    tx.all(`MATCH (:Comment {id: $id})-[r:ALSO_ABOUT]->(t:Record) WHERE coalesce(r.removed, false) = false RETURN t.id AS id, labels(t) AS labels, coalesce(t.title, t.id) AS title, r.source AS source, r.by AS by, r.at AS at ORDER BY r.at, t.id`, { id: commentId }),
  );
  return rows.map((r) => ({ id: str(r['id']), kind: kindOf(r['labels']), title: clean(r['title'], 200), source: str(r['source']) || 'person', by: r['by'] == null ? null : str(r['by']), at: r['at'] ?? null }));
}

export async function commentList(app: App, a: { limit?: number | null; before?: string | null; about?: string | null }): Promise<Args[]> {
  const limit = Math.max(1, Math.min(500, Number.isInteger(a.limit) ? (a.limit as number) : 100));
  const rows = await read(app, (tx) =>
    tx.all(
      `MATCH (c:Comment)-[:COMMENT_ON]->(o:Record)
       WHERE ($before IS NULL OR c.at < datetime($before))
         AND ($about IS NULL OR o.id = $about OR EXISTS { MATCH (c)-[r:ALSO_ABOUT]->(t:Record) WHERE t.id = $about AND coalesce(r.removed, false) = false })
       RETURN c.id AS id, c.text AS text, c.at AS at, c.by AS by, o.id AS origin, labels(o) AS labels, coalesce(o.title, o.id) AS title
       ORDER BY c.at DESC, c.id DESC LIMIT toInteger($limit)`,
      { before: a.before ?? null, about: a.about ?? null, limit },
    ),
  );
  const out: Args[] = [];
  for (const r of rows) out.push({ id: str(r['id']), text: str(r['text']), at: r['at'], by: str(r['by']), origin: str(r['origin']), originKind: kindOf(r['labels']), originTitle: clean(r['title'], 200), also: await alsoOf(app, str(r['id'])) });
  return out;
}

// ───────────────────────── doctor: a judgement whose target is gone ─────────────────────────

registerDoctorList(async ({ app, tx }) => {
  const names = repoSettings(app).map((r) => r.name);
  const orphan = await tx.all(`MATCH (j:Judgement) WHERE j.repo IS NOT NULL AND j.repo <> '' AND NOT j.repo IN $names RETURN j.kind AS kind, j.repo AS repo, j.bug AS bug, j.item AS item, j.path AS path, j.area AS area, j.sha AS sha ORDER BY j.kind, j.at`, { names });
  if (orphan.length === 0) return null;
  {
    const lines = orphan.map((r) => {
      const target = str(r['bug']) || str(r['item']) || str(r['sha']).slice(0, 8);
      return { id: target || null, text: `the ${str(r['kind'])} judgement of ${target} (${str(r['path']) || str(r['area']) || 'a merge'}) names repository ${clean(r['repo'], 60)}, which is no longer configured`, command: str(r['kind']) === 'expected-area' ? `dragsilk area ${shq(r['item'])} ${shq(r['area'])} --remove` : str(r['bug']) ? `dragsilk bug-file ${shq(r['bug'])} ${shq(r['path'])} --remove` : null };
    });
    return { key: 'judgement-repo-missing', title: 'Judgements of a repository that is no longer configured', information: false, beforeRule: false, lines, total: lines.length };
  }
});

registerDoctorList(async ({ tx }) => {
  const gone = await tx.all(
    `MATCH (j:Judgement)
     WHERE (j.kind IN ['bug-file', 'rechecked'] AND NOT EXISTS { MATCH (:Bug {id: j.bug}) })
        OR (j.kind = 'doc-confirmed' AND NOT EXISTS { MATCH (:Feature {id: j.feature}) })
        OR (j.kind = 'expected-area' AND NOT EXISTS { MATCH (:Item {id: j.item}) })
        OR (j.kind = 'initiative-slug' AND NOT EXISTS { MATCH (:Initiative {id: j.initiative}) })
        OR (j.kind = 'research-about' AND (NOT EXISTS { MATCH (:Research {id: j.research}) }
             OR (j.target STARTS WITH 'feature:' AND NOT EXISTS { MATCH (:Feature {id: substring(j.target, 8)}) })
             OR (j.target STARTS WITH 'domain:' AND NOT EXISTS { MATCH (:Domain {id: substring(j.target, 7)}) })
             OR (NOT j.target STARTS WITH 'feature:' AND NOT j.target STARTS WITH 'domain:' AND NOT EXISTS { MATCH (:Record {uid: j.target}) })))
     RETURN j.kind AS kind, j.bug AS bug, j.feature AS feature, j.item AS item, j.path AS path, j.area AS area, j.research AS research, j.target AS target, j.initiative AS initiative, j.slug AS slug ORDER BY j.kind, j.at`,
  );
  const lines = gone.map((r) => {
    const kind = str(r['kind']);
    if (kind === 'doc-confirmed') return { id: str(r['feature']), text: `the document judgement for feature ${str(r['feature'])} (${str(r['path'])}): no such feature after the rebuild`, command: `dragsilk feature-doc ${shq(r['feature'])} ${shq(r['path'])} --remove` };
    if (kind === 'research-about') return { id: str(r['research']), text: `the link of research ${str(r['research'])} to ${str(r['target'])}: the research or the subject is not there after the rebuild`, command: `dragsilk research ${shq(r['research'])} --remove ${shq(String(r['target']).replace(/^[a-z]+:(?=[^:]*$)/, ''))}` };
    if (kind === 'initiative-slug') return { id: str(r['initiative']), text: `the registry initiative ${str(r['slug'])} of ${str(r['initiative'])}: no such initiative`, command: `dragsilk initiative ${shq(r['initiative'])} --no-repo-slug` };
    if (kind === 'expected-area') return { id: str(r['item']), text: `the expected area ${str(r['area'])} of ${str(r['item'])}: no such item`, command: `dragsilk area ${shq(r['item'])} ${shq(r['area'])} --remove` };
    return { id: str(r['bug']), text: `the ${kind === 'rechecked' ? 're-check' : 'link'} of ${str(r['bug'])} to ${str(r['path'])}: no such bug`, command: `dragsilk bug-file ${shq(r['bug'])} ${shq(r['path'])} --remove` };
  });
  if (lines.length === 0) return null;
  return { key: 'judgement-target-missing', title: 'Judgements whose target the rebuild could not find', information: false, beforeRule: false, lines, total: lines.length };
});
