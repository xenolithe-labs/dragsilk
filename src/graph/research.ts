// Research (design note 10.4, contract P14): a `Research` record (R-001) stores where research on a subject lives (a repository
// file or folder, a web address, a path under a named vault root) and what it says in one paragraph, never a copy. It is ABOUT
// any record, feature or domain. The records of `docs/research/` are imported (src/registry/import.ts); a person adds the
// others. Every link a PERSON made or decided (adding, confirming or dismissing a suggestion) is a `Judgement` of kind
// `research-about` keyed by the research id and the subject's key text, never an edge to a cache node, so a rebuild of the cache
// loses none of them. The reads join the import's own edges and the judgements.
import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { readGatedText, readGatedTexts, type GatedVerdict } from '../git/gated-read.ts';
import { GitRepo } from '../git/run.ts';
import { BIDI, clean, isFullSha, pathProblem } from '../git/safe.ts';
import { DENIED_SENTENCE, NOT_PLAIN_SENTENCE, WITHHELD_SENTENCE, pathVerdict, readPolicy } from '../lib/read-gate.ts';
import { referenceTip, researchFolderOf } from '../registry/source.ts';
import { researchRepoOf } from '../registry/research-import.ts';
import { sourceRepoOf } from '../profile/compile.ts';
import { repoSettings } from '../sync/git.ts';
import { isOwnerBy, mutate, read, type App, type Caller, type Done, type Outcome, type Skipped } from './core.ts';
import { DEFAULT_RESEARCH_CHECK_MAX_FILES, DEFAULT_RESEARCH_CHECK_MAX_MB } from '../config.ts';
import { Refusal, bad, notFound, refuse } from './errors.ts';
import { RESEARCH_RE, kindByShape, resolve } from './ids.ts';
import type { Tx } from './tx.ts';
import { mergeProps } from '../db/write.ts';
import { inferProject, linkProject } from './projects.ts';

type Args = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const FEATURE_RE = /^[a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+$/;
/** G12: the calendar day of an instant in the server's own time zone (the owner's): research added on the evening of 26 Dec is dated 26 Dec, not the UTC day after. */
export function localDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const jid = (...parts: string[]): string => `J-${createHash('sha1').update(JSON.stringify(parts)).digest('hex').slice(0, 16)}`;
export const README_CAP = 256 * 1024;

// ───────────────────────── locations ─────────────────────────

export interface Location {
  repo: string | null;
  path: string | null;
  url: string | null;
  vault: string | null;
  vaultPath: string | null;
}

/** Zero-width characters hide text inside a name or a link. */
const ZERO_WIDTH = /[\u200b-\u200d\u2060-\u2064\ufeff]/;

/** A web address: http or https, no credentials, no control characters or spaces, at most 500 characters. */
export function urlProblem(u: string): string | null {
  if (u.length > 500) return 'is longer than 500 characters';
  if (/[\u0000- \u007f-\u009f]/.test(u)) return 'has a space or a control character';
  if (BIDI.test(u) || ZERO_WIDTH.test(u)) return 'has a text direction or zero-width character';
  let p: URL;
  try {
    p = new URL(u);
  } catch {
    return 'is not a web address';
  }
  if (p.protocol !== 'https:' && p.protocol !== 'http:') return 'must start with https:// or http://';
  if (p.username !== '' || p.password !== '') return 'must not hold a user name or password';
  if (p.hostname === '') return 'has no host';
  return null;
}

/** `https://…`, `vault:<root>/<path>`, or `<repo>:<path>` / `<path>` (the registry repository). */
export function parseLocation(app: App, raw: unknown): Location {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (text === '' || text.length > 600) return bad('"location" is a repository path, a web address or vault:<root>/<path>');
  const none: Location = { repo: null, path: null, url: null, vault: null, vaultPath: null };
  if (/^https?:\/\//i.test(text)) {
    const p = urlProblem(text);
    return p === null ? { ...none, url: new URL(text).href } : bad(`the web address ${p}`);
  }
  if (text.startsWith('vault:')) {
    const rest = text.slice('vault:'.length);
    const slash = rest.indexOf('/');
    const root = slash < 0 ? rest : rest.slice(0, slash);
    const path = slash < 0 ? '' : rest.slice(slash + 1);
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(root)) return bad('a vault location is vault:<root>/<path> with a root name from the settings (vault_roots)');
    if (!Object.prototype.hasOwnProperty.call(app.config.vault_roots ?? {}, root)) return bad(`the vault root "${root}" is not in the settings (vault_roots); the tracker never stores an absolute path`);
    const bp = pathProblem(path);
    if (bp !== null) return bad(`the vault path ${bp}`);
    return { ...none, vault: root, vaultPath: path };
  }
  const colon = text.indexOf(':');
  let repoName: string | null = null;
  let path = text;
  if (colon > 0 && /^[a-z0-9][a-z0-9-]{0,39}$/.test(text.slice(0, colon))) {
    repoName = text.slice(0, colon);
    path = text.slice(colon + 1);
  }
  const repo = repoName ?? sourceRepoOf(app, 'research')?.name ?? null;
  if (repo === null) return bad('the tracker has no repository configured for a repository path');
  if (!repoSettings(app).some((r) => r.name === repo)) return bad(`"${clean(repo, 40)}" is not a repository the tracker reads (settings: repos)`);
  const bp = pathProblem(path.replace(/\/$/, '')) ?? (path.startsWith('-') ? 'may not start with a dash' : null);
  if (bp !== null) return bad(`the repository path ${bp}`);
  const clean_ = path.replace(/\/$/, '');
  // a repository location is readable only inside the research folder (the read gate, src/lib/read-gate.ts): refuse the rest here, with the folder named
  const folder = researchFolderOf(app, repo);
  const out = pathVerdict(clean_, readPolicy(folder, README_CAP));
  if (!out.ok) {
    if (folder === '') return bad(`the repository path ${out.text}: "${repo}" has no research folder (its setting research_folder is empty), so no repository location is readable (use a web address or a vault path)`);
    return bad(`the repository path ${out.text}: a repository location must be a file or folder inside ${folder}/ (use a web address or a vault path for anything else)`);
  }
  return { ...none, repo, path: clean_ };
}

const locationOut = (r: Args): Args => {
  const url = r['url'] == null ? null : str(r['url']);
  const vault = r['vault'] == null ? null : str(r['vault']);
  const repo = r['repo'] == null ? null : str(r['repo']);
  return {
    kind: url ? 'web' : vault ? 'vault' : 'repo',
    repo,
    path: r['path'] == null ? null : str(r['path']),
    url,
    vault,
    vaultPath: r['vaultPath'] == null ? null : str(r['vaultPath']),
    text: url ?? (vault ? `vault:${vault}/${str(r['vaultPath'])}` : `${repo}:${str(r['path'])}`),
    gone: r['gone'] === true,
  };
};

// ───────────────────────── subjects ─────────────────────────

/** The key text a subject has in a judgement: a record uid, `feature:<id>`, `domain:<name>`. */
export async function subjectKey(tx: Tx, raw: unknown, what = 'about'): Promise<{ key: string; label: string; recordUid: string | null }> {
  if (typeof raw !== 'string' || raw.trim() === '' || raw.length > 200) return bad(`"${what}" must be a record id, a feature id or domain:<name>`);
  const id = raw.trim();
  if (id.startsWith('domain:')) {
    const name = id.slice('domain:'.length);
    if (!(await tx.one(`MATCH (:Domain {id: $n}) RETURN 1 AS x`, { n: name }))) return notFound(`unknown domain "${clean(name, 60)}"`);
    return { key: `domain:${name}`, label: name, recordUid: null };
  }
  const featureId = id.startsWith('feature:') ? id.slice('feature:'.length) : id;
  // a feature id has a dot, and so does a release id (0.8.0): the registry decides
  if (!kindByShape(featureId) && FEATURE_RE.test(featureId) && featureId.length <= 120 && (await tx.one(`MATCH (:Feature {id: $id}) RETURN 1 AS x`, { id: featureId }))) return { key: `feature:${featureId}`, label: featureId, recordUid: null };
  const r = await resolve(tx, id, what);
  return { key: r.uid, label: r.id, recordUid: r.uid };
}

const KIND_OF_KEY = (key: string): string => key.slice(0, key.indexOf(':'));

// ───────────────────────── reads ─────────────────────────

interface Raw {
  r: Args;
  link: 'linked' | 'suggested';
  source: string;
  by: string | null;
}

const ROW = `r.id AS id, r.title AS title, r.summary AS summary, r.date AS date, r.state AS state, r.addedBy AS addedBy, r.origin AS origin, r.at AS at, r.gone AS gone,
  r.repo AS repo, r.path AS path, r.url AS url, r.vault AS vault, r.vaultPath AS vaultPath, r.notShown AS notShown`;

function rowOut(raw: Raw, supersededBy: string | null): Args {
  const r = raw.r;
  return {
    id: str(r['id']), title: clean(r['title'], 200), summary: clean(r['summary'], 1000), date: r['date'] == null ? null : str(r['date']), state: str(r['state']) || 'current', location: locationOut(r),
    addedBy: str(r['addedBy']), origin: str(r['origin']) || 'person', at: r['at'] ?? null, notShown: r['notShown'] == null ? null : str(r['notShown']), link: raw.link, source: raw.source, by: raw.by, supersededBy,
  };
}

const newest = (a: Args, b: Args): number => str(b['date'] ?? b['at']).localeCompare(str(a['date'] ?? a['at'])) || str(b['id']).localeCompare(str(a['id']));

async function aboutOf(tx: Tx, ids: string[]): Promise<Map<string, Args[]>> {
  const out = new Map<string, Args[]>();
  if (ids.length === 0) return out;
  const edges = await tx.all(
    `MATCH (r:Research)-[a:ABOUT]->(t) WHERE r.id IN $ids
     RETURN r.id AS id, CASE WHEN t:Feature THEN 'feature:' + t.id WHEN t:Domain THEN 'domain:' + t.id ELSE t.uid END AS key, coalesce(t.title, t.description, t.id) AS title, a.state AS state, a.source AS source`,
    { ids },
  );
  const js = await tx.all(`MATCH (j:Judgement {kind: 'research-about'}) WHERE j.research IN $ids RETURN j.research AS id, j.target AS key, j.verdict AS verdict, j.by AS by`, { ids });
  const titles = new Map<string, string>();
  for (const e of edges) titles.set(str(e['key']), clean(e['title'], 200));
  const dismissed = new Set(js.filter((j) => j['verdict'] === 'dismissed').map((j) => `${str(j['id'])}\0${str(j['key'])}`));
  const need = js.filter((j) => j['verdict'] === 'linked' && !titles.has(str(j['key']))).map((j) => str(j['key']));
  if (need.length > 0) {
    for (const t of await tx.all(`MATCH (t:Record) WHERE t.uid IN $keys RETURN t.uid AS key, coalesce(t.title, t.id) AS title`, { keys: need })) titles.set(str(t['key']), clean(t['title'], 200));
    for (const t of await tx.all(`MATCH (t:Feature) WHERE 'feature:' + t.id IN $keys RETURN 'feature:' + t.id AS key, t.description AS title`, { keys: need })) titles.set(str(t['key']), clean(t['title'], 200));
  }
  const push = (id: string, a: Args): void => void (out.get(id) ?? out.set(id, []).get(id)!).push(a);
  const seen = new Set<string>();
  for (const j of js) {
    if (j['verdict'] !== 'linked') continue;
    const k = `${str(j['id'])}\0${str(j['key'])}`;
    seen.add(k);
    push(str(j['id']), { id: str(j['key']).slice(str(j['key']).indexOf(':') + 1), key: str(j['key']), kind: KIND_OF_KEY(str(j['key'])), title: titles.get(str(j['key'])) ?? '', state: 'linked', source: 'person', by: str(j['by']) });
  }
  for (const e of edges) {
    const k = `${str(e['id'])}\0${str(e['key'])}`;
    if (dismissed.has(k) || seen.has(k)) continue;
    push(str(e['id']), { id: str(e['key']).slice(str(e['key']).indexOf(':') + 1), key: str(e['key']), kind: KIND_OF_KEY(str(e['key'])), title: clean(e['title'], 200), state: str(e['state']) || 'suggested', source: str(e['source']) || 'text', by: null });
  }
  return out;
}

/** The research about one subject (a record id, a feature id, `domain:<name>`), newest first. A key that exists nowhere answers empty. */
export async function researchAbout(app: App, subject: string): Promise<Args[]> {
  return read(app, async (tx) => {
    let key: string;
    try {
      key = (await subjectKey(tx, subject)).key;
    } catch {
      return [];
    }
    const edges = await tx.all(
      `MATCH (r:Research)-[a:ABOUT]->(t) WHERE (t:Record AND t.uid = $key) OR (t:Feature AND 'feature:' + t.id = $key) OR (t:Domain AND 'domain:' + t.id = $key)
       OPTIONAL MATCH (r)-[:SUPERSEDED_BY]->(s:Research)
       RETURN ${ROW}, a.state AS link, a.source AS source, s.id AS sup`,
      { key },
    );
    const js = await tx.all(
      `MATCH (j:Judgement {kind: 'research-about', target: $key}) MATCH (r:Research {id: j.research}) OPTIONAL MATCH (r)-[:SUPERSEDED_BY]->(s:Research)
       RETURN ${ROW}, j.verdict AS verdict, j.by AS by, s.id AS sup`,
      { key },
    );
    const out = new Map<string, Args>();
    const dismissed = new Set(js.filter((j) => j['verdict'] === 'dismissed').map((j) => str(j['id'])));
    for (const e of edges) if (!dismissed.has(str(e['id']))) out.set(str(e['id']), rowOut({ r: e, link: e['link'] === 'linked' ? 'linked' : 'suggested', source: str(e['source']) || 'text', by: null }, e['sup'] == null ? null : str(e['sup'])));
    for (const j of js) if (j['verdict'] === 'linked') out.set(str(j['id']), rowOut({ r: j, link: 'linked', source: 'person', by: str(j['by']) }, j['sup'] == null ? null : str(j['sup'])));
    return [...out.values()].sort(newest);
  });
}

export async function researchList(app: App, a: { about?: string | null; state?: string | null; kind?: string | null; search?: string | null; limit?: number | null }): Promise<Args[]> {
  const limit = Math.max(1, Math.min(1000, Number.isInteger(a.limit) ? (a.limit as number) : 500));
  let rows: Args[];
  if (a.about) rows = await researchAbout(app, a.about);
  else {
    rows = await read(app, async (tx) => {
      const all = await tx.all(`MATCH (r:Research) OPTIONAL MATCH (r)-[:SUPERSEDED_BY]->(s:Research) RETURN ${ROW}, s.id AS sup ORDER BY coalesce(r.date, '') DESC, r.id DESC LIMIT toInteger($limit)`, { limit });
      return all.map((r) => rowOut({ r, link: 'linked', source: str(r['origin']), by: null }, r['sup'] == null ? null : str(r['sup'])));
    });
  }
  const q = (a.search ?? '').trim().toLowerCase();
  rows = rows.filter((r) => (!a.state || r['state'] === a.state) && (!a.kind || (r['location'] as Args)['kind'] === a.kind) && (!q || str(r['title']).toLowerCase().includes(q) || str(r['summary']).toLowerCase().includes(q)));
  const ids = rows.slice(0, limit).map((r) => str(r['id']));
  const about = await read(app, (tx) => aboutOf(tx, ids));
  return rows.slice(0, limit).map((r) => ({ ...r, about: about.get(str(r['id'])) ?? [] }));
}

export async function researchPage(app: App, a: { id: string }): Promise<Args> {
  const id = String(a.id);
  if (!RESEARCH_RE.test(id)) return notFound(`unknown research ${clean(id, 40)}`);
  const row = await read(app, async (tx) => {
    const r = await tx.one(`MATCH (r:Research {id: $id}) OPTIONAL MATCH (r)-[:SUPERSEDED_BY]->(s:Research) RETURN ${ROW}, s.id AS sup, r.badAbout AS bad, r.readme AS readme`, { id });
    if (!r) return notFound(`unknown research ${id}`);
    return { r, about: (await aboutOf(tx, [id])).get(id) ?? [] };
  });
  const out = rowOut({ r: row.r, link: 'linked', source: str(row.r['origin']), by: null }, row.r['sup'] == null ? null : str(row.r['sup']));
  const rd = await readmeOf(app, row.r);
  return { ...out, about: row.about, readme: rd.text, readmeNote: rd.note, badAbout: Array.isArray(row.r['bad']) ? (row.r['bad'] as unknown[]).map(str) : [] };
}

/** A topic folder of the research folder or its README (the import makes the record of a topic). Case-insensitive, as it always was. */
function isTopicPath(path: string, folder: string): boolean {
  if (folder === '') return false;
  const p = path.toLowerCase();
  const f = folder.toLowerCase();
  if (!p.startsWith(`${f}/`)) return false;
  return /^[^/]+\/?(?:readme\.md)?$/.test(p.slice(f.length + 1));
}

/** The sentence for a location that is outside the research folder, not a plain file, or not a valid name. */
export const notReadableNote = (folder: string): string => (folder === '' ? 'This location is not readable: this repository has no research folder' : `This location is not readable: it is outside the research folder (${folder}/) or not a plain text file`);

/**
 * The README of a repository location, read from git at the registry commit (never a working tree), as plain markdown text; `text` is
 * null for the other kinds and when nothing is served, and `note` then says why in one plain sentence (or is null when there is
 * nothing to say). Everything the gate does is in `readGatedText` (src/git/gated-read.ts): the path rules and deny list, a regular file at
 * that commit, the size cap, the read by the object id the tree entry returned, no NUL byte, and the secret net (a hit withholds the
 * whole text). The matched value is never logged or returned.
 */
async function readmeOf(app: App, r: Args): Promise<{ text: string | null; note: string | null }> {
  const none = { text: null, note: null };
  if (r['url'] != null || r['vault'] != null || r['path'] == null) return none;
  const repo = researchRepoOf(app);
  if (!repo || repo.name !== str(r['repo'])) return none;
  const folder = researchFolderOf(app, repo.name);
  const path = str(r['path']);
  const policy = readPolicy(folder, README_CAP);
  const notReadable = { text: null, note: notReadableNote(folder) };
  if (pathProblem(path) !== null) return notReadable;
  const first = pathVerdict(path, policy);
  if (!first.ok) return { text: null, note: first.kind === 'denied' ? DENIED_SENTENCE : notReadable.note };
  const sha = (await referenceTip(app, repo))?.sha ?? null;
  if (!sha || !isFullSha(sha)) return none;
  const candidate = /\.(md|markdown|txt)$/i.test(path) ? path : `${path}/README.md`;
  const g = await readGatedText(repo, sha, candidate, policy);
  switch (g.verdict) {
    case 'shown': return { text: (g.text ?? '').replace(/\r\n/g, '\n'), note: null };
    case 'withheld': return { text: null, note: WITHHELD_SENTENCE };
    case 'denied': return { text: null, note: DENIED_SENTENCE };
    case 'binary': return notReadable;
    case 'not-regular': return notReadable;
    case 'outside': case 'invalid': return notReadable;
    case 'too-large': return { text: null, note: NOT_PLAIN_SENTENCE };
    case 'missing': case 'error': return none;
  }
}

// ───────────────────────── the dry run ─────────────────────────

/** One file of a research folder and what the read gate says about it. Path, verdict, rule name and line number: never any text of the file. */
export interface ResearchCheckRow {
  repo: string;
  path: string;
  /** shown | withheld | denied | not a regular file | unreadable | not checked */
  verdict: string;
  /** The rule of the net, or `deny-list`, `path`, `binary`, `too-large`, `git`, `limit` (not checked: over the limit of one call); null for shown and for not a regular file. */
  rule: string | null;
  line: number | null;
}

const CHECK_VERDICT: Record<GatedVerdict, string> = {
  shown: 'shown', withheld: 'withheld', binary: 'withheld', 'too-large': 'withheld', denied: 'denied', outside: 'denied', invalid: 'denied', 'not-regular': 'not a regular file', missing: 'unreadable', error: 'unreadable',
};
/** Names listed per repository (the listing is one `ls-tree`; what costs is the reading, and that has its own limits). */
const MAX_CHECK_NAMES = 5000;
export const MAC_ONLY_CHECK = 'The research check works only on the computer the tracker runs on: run dragsilk research check there.';

/**
 * `dragsilk research check`: for every file under the research folder of every configured repository, at that repository's reference commit,
 * what the read gate would do (the same `readGatedTexts` the page and the import use, reading git and never a working tree). READ ONLY: it
 * writes nothing. The answer holds the path, the verdict, the rule and the line, never any text of a file.
 *
 * Two bounds (F4 of the second review). It answers THIS COMPUTER ONLY (`mac` = the request came over the loopback connection, as for
 * /api/network, /api/pairing and /api/devices): a paired device gets a plain refusal, because the answer says which file holds what
 * looks like a secret and on which line, and because one call reads many files on the server's one thread. And one call hands at most
 * `research_check_max_files` files (default 500) and `research_check_max_mb` of file text (default 32 MB) to the gate, over all
 * repositories, in path order; every file after that is listed as `not checked` with the rule `limit`.
 */
export async function researchCheck(app: App, o: { mac: boolean }): Promise<ResearchCheckRow[]> {
  if (!o.mac) throw new Refusal(MAC_ONLY_CHECK, 403, 'MAC_ONLY');
  const rows: ResearchCheckRow[] = [];
  let filesLeft = app.config.research_check_max_files ?? DEFAULT_RESEARCH_CHECK_MAX_FILES;
  let bytesLeft = (app.config.research_check_max_mb ?? DEFAULT_RESEARCH_CHECK_MAX_MB) * 1024 * 1024;
  let full = false;
  for (const setting of repoSettings(app)) {
    const folder = researchFolderOf(app, setting.name);
    if (folder === '' || !existsSync(setting.path)) continue;
    const repo = new GitRepo(setting.name, realpathSync(setting.path));
    const tip = await referenceTip(app, repo);
    if (tip === null) continue;
    // `-l`: the size of every file, so the limit is known before anything is read
    const listed = await repo.tryRun(['ls-tree', '-r', '-z', '-l', '--end-of-options', tip.sha, '--', folder], { literalPathspecs: true, timeoutMs: 30_000 });
    const sizes = new Map<string, number>();
    for (const raw of (listed ?? '').split('\0')) {
      const m = /^\d{6} \w+ [0-9a-f]{40} +(-|\d+|BAD)\t([\s\S]+)$/.exec(raw);
      if (m && sizes.size < MAX_CHECK_NAMES) sizes.set(m[2]!, /^\d+$/.test(m[1]!) ? Number(m[1]) : 0);
    }
    const names = [...sizes.keys()].sort();
    const policy = readPolicy(folder, README_CAP);
    const readable: string[] = [];
    const unchecked = new Set<string>();
    for (const n of names) {
      if (pathProblem(n) !== null) continue;
      // a file over the page's size is refused from its tree entry and never read: it costs no bytes
      const bytes = sizes.get(n)! <= README_CAP ? sizes.get(n)! : 0;
      if (full || filesLeft <= 0 || bytes > bytesLeft) {
        full = true; // in path order: once the limit is reached nothing after it is read, so the answer does not depend on file sizes further down
        unchecked.add(n);
        continue;
      }
      filesLeft--;
      bytesLeft -= bytes;
      readable.push(n);
    }
    const got = new Map<string, Awaited<ReturnType<typeof readGatedText>>>();
    for (let i = 0; i < readable.length; i += 200) for (const [k, v] of await readGatedTexts(repo, tip.sha, readable.slice(i, i + 200), policy)) got.set(k, v);
    for (const n of names) {
      if (unchecked.has(n)) {
        rows.push({ repo: setting.name, path: clean(n, 200), verdict: 'not checked', rule: 'limit', line: null });
        continue;
      }
      const g = got.get(n);
      if (g === undefined) {
        rows.push({ repo: setting.name, path: clean(n, 200), verdict: 'denied', rule: 'path', line: null });
        continue;
      }
      const rule = g.verdict === 'withheld' || g.verdict === 'binary' ? g.rule : g.verdict === 'denied' ? 'deny-list' : g.verdict === 'outside' || g.verdict === 'invalid' ? 'path' : g.verdict === 'too-large' ? 'too-large' : g.verdict === 'missing' || g.verdict === 'error' ? 'git' : null;
      rows.push({ repo: setting.name, path: clean(n, 200), verdict: CHECK_VERDICT[g.verdict], rule, line: g.line });
    }
  }
  return rows;
}

// ───────────────────────── writes ─────────────────────────

async function setJ(tx: Tx, id: string, props: Record<string, unknown> | null): Promise<Record<string, unknown> | null> {
  const prev = await tx.one(`MATCH (j:Judgement {id: $id}) RETURN properties(j) AS p`, { id });
  if (props === null) await tx.exec(`MATCH (j:Judgement {id: $id}) DETACH DELETE j`, { id });
  else await mergeProps(tx, 'Judgement', 'id', id, props);
  return (prev?.['p'] as Record<string, unknown> | undefined) ?? null;
}

const researchOf = async (tx: Tx, id: unknown): Promise<{ id: string; uid: string; title: string }> => {
  if (typeof id !== 'string' || !RESEARCH_RE.test(id)) return bad('"id" must be a research id (R-001)');
  const r = await tx.one(`MATCH (r:Research {id: $id}) RETURN r.title AS title`, { id });
  if (!r) return notFound(`unknown research ${id}`);
  return { id, uid: `research:${id}`, title: str(r['title']) };
};

async function nextId(tx: Tx): Promise<string> {
  await tx.exec(`MERGE (c:Counter {id: 'research'}) ON CREATE SET c.value = 0, c.lock = 0`);
  const r = await tx.one(`MATCH (c:Counter {id: 'research'}) SET c.value = c.value + 1 RETURN c.value AS v`);
  return `R-${String(r?.['v']).padStart(3, '0')}`;
}

export const oneLineText = (v: unknown, what: string, max: number, required: boolean): string => {
  const t = typeof v === 'string' ? v.replace(/\s*\n\s*/g, ' ').trim() : '';
  if (required && t === '') return bad(`"${what}" is required`);
  if (/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(t)) return bad(`"${what}" has a control character`);
  if (BIDI.test(t) || ZERO_WIDTH.test(t)) return bad(`"${what}" has a text direction or zero-width character`);
  if (t.length > max) return bad(`"${what}" is longer than ${max} characters`);
  return t;
};

export function addResearch(app: App, a: { title: string; location: string; summary?: string | null; about?: string[] | null; project?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const title = oneLineText(a.title, 'title', 200, true);
    const summary = oneLineText(a.summary ?? '', 'summary', 1000, false);
    const loc = parseLocation(app, a.location);
    // a topic folder of the registry repository is made by the import from its README; a person's record there would hold its place first (L4)
    if (loc.repo !== null && loc.path !== null && loc.repo === sourceRepoOf(app, 'research')?.name && isTopicPath(loc.path, researchFolderOf(app, loc.repo))) return refuse('the import creates the record of a research topic from its README: there is nothing to add; it appears with the next `dragsilk sync` (make the README first)');
    const abouts = a.about ?? [];
    if (abouts.length > 50) return bad('"about" holds too many ids (at most 50)');
    const subjects = [];
    for (const raw of abouts) subjects.push(await subjectKey(tx, raw, 'about'));
    if (loc.repo !== null && loc.path !== null) {
      const dup = await tx.one(`MATCH (r:Research {repo: $repo, path: $path}) RETURN r.id AS id`, { repo: loc.repo, path: loc.path });
      if (dup) return refuse(`${str(dup['id'])} already holds ${loc.repo}:${loc.path}: add the subjects to it with dragsilk research ${str(dup['id'])} --also <id>`);
    }
    if (loc.url !== null) {
      const dup = await tx.one(`MATCH (r:Research {url: $url}) RETURN r.id AS id`, { url: loc.url });
      if (dup) return refuse(`${str(dup['id'])} already holds this address: add the subjects to it with dragsilk research ${str(dup['id'])} --also <id>`);
    }
    const id = await nextId(tx);
    await tx.exec(
      `CREATE (r:Research:Record {id: $id, uid: $uid, title: $title, summary: $summary, date: $date, state: 'current', stateBy: 'person', origin: 'person', addedBy: $by, at: datetime($now), gone: false})
       SET r.repo = $repo, r.path = $path, r.url = $url, r.vault = $vault, r.vaultPath = $vaultPath`,
      { id, uid: `research:${id}`, title, summary, date: localDate(ctx.now), by: ctx.by, now: ctx.now, repo: loc.repo, path: loc.path, url: loc.url, vault: loc.vault, vaultPath: loc.vaultPath },
    );
    await linkProject(tx, `research:${id}`, await inferProject(tx, a.project, subjects.flatMap((s) => (s.recordUid ? [s.recordUid] : []))));
    for (const s of subjects) await setJ(tx, jid('research-about', id, s.key), { id: jid('research-about', id, s.key), kind: 'research-about', research: id, target: s.key, verdict: 'linked', by: ctx.by, at: ctx.now });
    return { action: 'research.add', summary: `${ctx.by} added research ${id} "${title}"${subjects.length ? ` about ${subjects.map((s) => s.label).join(', ')}` : ''}`, from: null, to: { location: loc.url ?? loc.vault ?? loc.path }, id, touched: [`research:${id}`, ...subjects.flatMap((s) => (s.recordUid ? [s.recordUid] : []))] };
  });
}

export function researchAlso(app: App, a: { id: string; target: string; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const r = await researchOf(tx, a.id);
    const s = await subjectKey(tx, a.target, 'target');
    const jId = jid('research-about', r.id, s.key);
    const cur = await tx.one(`MATCH (j:Judgement {id: $id}) RETURN properties(j) AS p`, { id: jId });
    const edge = await tx.one(`MATCH (:Research {id: $id})-[a:ABOUT]->(t) WHERE (t:Record AND t.uid = $key) OR (t:Feature AND 'feature:' + t.id = $key) OR (t:Domain AND 'domain:' + t.id = $key) RETURN a.state AS state`, { id: r.id, key: s.key });
    const p = (cur?.['p'] as Record<string, unknown> | undefined) ?? null;
    if (p?.['verdict'] === 'linked') return { skipped: true, id: r.id, message: `${r.id} is already about ${s.label}` };
    if (!p && edge?.['state'] === 'linked') return { skipped: true, id: r.id, message: `${r.id} is already about ${s.label} (its README says so)` };
    if (p && isOwnerBy(str(p['by'])) && !ctx.isOwner) return refuse("only the owner can change the owner's judgement; ask the owner: dragsilk ask …");
    const prev = await setJ(tx, jId, { id: jId, kind: 'research-about', research: r.id, target: s.key, verdict: 'linked', by: ctx.by, at: ctx.now });
    return { action: 'research.also', summary: `${ctx.by} made ${r.id} about ${s.label}${edge ? ' (confirmed a suggestion)' : ''}`, from: null, to: s.label, touched: [r.uid, ...(s.recordUid ? [s.recordUid] : [])], undo: ctx.isOwner ? { t: 'judgement', id: jId, prev } : undefined };
  });
}

export function researchRemove(app: App, a: { id: string; target: string; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const r = await researchOf(tx, a.id);
    const s = await subjectKey(tx, a.target, 'target');
    const jId = jid('research-about', r.id, s.key);
    const cur = await tx.one(`MATCH (j:Judgement {id: $id}) RETURN properties(j) AS p`, { id: jId });
    const edge = await tx.one(`MATCH (:Research {id: $id})-[a:ABOUT]->(t) WHERE (t:Record AND t.uid = $key) OR (t:Feature AND 'feature:' + t.id = $key) OR (t:Domain AND 'domain:' + t.id = $key) RETURN a.state AS state`, { id: r.id, key: s.key });
    const p = (cur?.['p'] as Record<string, unknown> | undefined) ?? null;
    if (p?.['verdict'] === 'dismissed' || (!p && !edge)) return { skipped: true, id: r.id, message: `${r.id} is not about ${s.label}` };
    if (p && isOwnerBy(str(p['by'])) && !ctx.isOwner) return refuse("only the owner can change the owner's judgement; ask the owner: dragsilk ask …");
    // an import's link is dismissed (a judgement says so, so a rebuild keeps it off); a link only a person made is deleted
    const prev = await setJ(tx, jId, edge ? { id: jId, kind: 'research-about', research: r.id, target: s.key, verdict: 'dismissed', by: ctx.by, at: ctx.now } : null);
    return { action: 'research.remove', summary: `${ctx.by} took ${s.label} off ${r.id}`, from: s.label, to: null, touched: [r.uid, ...(s.recordUid ? [s.recordUid] : [])], undo: ctx.isOwner ? { t: 'judgement', id: jId, prev } : undefined };
  });
}

/** What `undo` of a supersede restores: the state, who decided it, and the replacing topic. */
export async function undoResearchState(tx: Tx, u: { id: string; prev: { state: string; stateBy: string; stateWho: string | null; by: string | null } }): Promise<string[]> {
  await tx.exec(`MATCH (:Research {id: $id})-[e:SUPERSEDED_BY]->() DELETE e`, { id: u.id });
  await tx.exec(`MATCH (r:Research {id: $id}) SET r.state = $state, r.stateBy = $stateBy, r.stateWho = $who`, { id: u.id, state: u.prev.state, stateBy: u.prev.stateBy, who: u.prev.stateWho });
  if (u.prev.by) await tx.exec(`MATCH (r:Research {id: $id}) MATCH (o:Research {id: $by}) MERGE (r)-[:SUPERSEDED_BY {source: 'person', by: $who}]->(o)`, { id: u.id, by: u.prev.by, who: u.prev.stateWho ?? 'owner' });
  return [`research:${u.id}`];
}

/** `by` = another research id the subject is replaced by; null = current again. A decision of the owner stands against an agent. */
export function researchSupersede(app: App, a: { id: string; by?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const r = await researchOf(tx, a.id);
    const by = a.by ? await researchOf(tx, a.by) : null;
    if (by && by.id === r.id) return bad('research cannot replace itself');
    const cur = await tx.one(`MATCH (r:Research {id: $id}) OPTIONAL MATCH (r)-[:SUPERSEDED_BY]->(o:Research) RETURN r.state AS state, r.stateBy AS stateBy, r.stateWho AS who, o.id AS by`, { id: r.id });
    const who = cur?.['who'] == null ? null : str(cur['who']);
    if (cur && str(cur['stateBy']) === 'person' && who !== null && isOwnerBy(who) && !ctx.isOwner) return refuse("only the owner can change the owner's judgement; ask the owner: dragsilk ask …");
    await tx.exec(`MATCH (:Research {id: $id})-[e:SUPERSEDED_BY]->() DELETE e`, { id: r.id });
    if (by) await tx.exec(`MATCH (r:Research {id: $id}) MATCH (o:Research {id: $by}) MERGE (r)-[:SUPERSEDED_BY {source: 'person', by: $who}]->(o) SET r.state = 'superseded', r.stateBy = 'person', r.stateWho = $who`, { id: r.id, by: by.id, who: ctx.by });
    else await tx.exec(`MATCH (r:Research {id: $id}) SET r.state = 'current', r.stateBy = 'person', r.stateWho = $who`, { id: r.id, who: ctx.by });
    const prev = { state: str(cur?.['state']), stateBy: str(cur?.['stateBy']), stateWho: who, by: cur?.['by'] == null ? null : str(cur['by']) };
    return { action: 'research.supersede', summary: by ? `${ctx.by} marked ${r.id} as replaced by ${by.id}` : `${ctx.by} marked ${r.id} as current`, from: null, to: by?.id ?? 'current', touched: [r.uid, ...(by ? [by.uid] : [])], undo: ctx.isOwner ? { t: 'research.state', id: r.id, prev } : undefined };
  });
}

