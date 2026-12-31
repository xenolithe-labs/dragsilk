// The research import (SOURCES.md 1, `research`): the topics of `sources.research` (`<folder>/<topic>/README.md`), read from git at the
// reference tip of that repository through the read gate, whether or not the project has a feature manifest. Research records have
// stable ids and are exported (a person may hang links on them), so the import only refreshes their cache fields (title, summary, date,
// location) and its own `readme` / `text` links, never a person's.
//
// THE GUARANTEE (F1 of the second review, M1 of the third): see `sweepResearch`. In one sentence: a record's text (title, summary, front
// matter lines, date, links made from the text) stays in the graph only while there is PROOF that the current version of the read gate
// read its file in the last research import; every other record is blanked, whatever the import did (it visited the topic or not, it failed
// half way, the record is of a repository that is not configured now, the import could not run at all).
//
// The ids the front matter and the text may name (features, domains, the manifest's initiatives) come from the graph, written by the
// features import, which runs first in the sync. Their digest is part of the key: a features import rewrites the Feature and Domain nodes
// (and so drops the research links to them), and the next research pass must make them again.
import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import type { App } from '../graph/core.ts';
import { clean } from '../git/safe.ts';
import { GitRepo } from '../git/run.ts';
import { readCache, repoSettings, writeCache } from '../sync/git.ts';
import type { Tx } from '../graph/tx.ts';
import { createProps, mergeProps } from '../db/write.ts';
import { sourceRepoOf } from '../profile/compile.ts';
import { referenceBranchOf } from '../profile/lines.ts';
import { isCurrentProof, proofOf, readResearch, sourceKey, NOT_SHOWN, type ResearchOut } from './snapshot.ts';
import { referenceTipOrThrow, researchFolderOf, treeOf, type Tree } from './source.ts';
import { researchFolder, type TextRefs } from './research.ts';

/** The repository `sources.research` names, when its folder is there; null: the import cannot run (it never falls through to another repository). */
export function researchRepoOf(app: App): GitRepo | null {
  const named = sourceRepoOf(app, 'research');
  return named && named.path !== '' && existsSync(named.path) ? new GitRepo(named.name, realpathSync(named.path)) : null;
}

export interface ResearchSnapshot {
  repo: string;
  ref: string;
  sha: string;
  tree: Tree;
  research: ResearchOut[];
  key: string;
}

export interface ResearchReport {
  skipped: string | null;
  repo: string;
  ref: string;
  sha: string | null;
  research: number;
  ms: number;
  unchanged: boolean;
}

export const researchLine = (r: ResearchReport): string =>
  r.skipped
    ? `research import skipped (${r.skipped})`
    : r.unchanged
      ? `research: unchanged at ${r.ref} ${r.sha?.slice(0, 8)}`
      : `research import from ${r.repo} ${r.ref} ${r.sha?.slice(0, 8)}: ${r.research} research topics (${r.ms} ms)`;

/** What research checks its ids against: the Feature and Domain records and the initiatives the features import stored. */
async function knownIds(app: App): Promise<{ features: Set<string>; domains: Set<string>; initiatives: Set<string>; digest: string }> {
  const r = await readCache(app, async (tx) => ({
    f: (await tx.all(`MATCH (f:Feature) RETURN f.id AS id ORDER BY id`)).map((x) => String(x['id'])),
    d: (await tx.all(`MATCH (d:Domain) RETURN d.id AS id ORDER BY id`)).map((x) => String(x['id'])),
    i: await tx.all(`MATCH (r:Repository) WHERE r.registryInitiatives IS NOT NULL RETURN r.registryInitiatives AS i, r.registryKey AS k ORDER BY r.name LIMIT 1`),
  }));
  let inits: string[] = [];
  try {
    const p = JSON.parse(String(r.i[0]?.['i'] ?? '[]')) as unknown;
    if (Array.isArray(p)) inits = p.flatMap((x) => (x !== null && typeof x === 'object' && typeof (x as Record<string, unknown>)['slug'] === 'string' ? [String((x as Record<string, unknown>)['slug'])] : []));
  } catch {
    inits = [];
  }
  const digest = createHash('sha256').update(`${r.f.join('\n')}\0${r.d.join('\n')}\0${inits.join('\n')}\0${String(r.i[0]?.['k'] ?? '')}`).digest('hex').slice(0, 16);
  return { features: new Set(r.f), domains: new Set(r.d), initiatives: new Set(inits), digest };
}

/** The key of a research import: the research folder's git ids at the tip, the versions of the import and the gate, and the digest of the ids it checks against. */
export async function researchKey(repo: GitRepo, sha: string, folder: string, digest: string): Promise<string> {
  return `${await sourceKey(repo, sha, folder)}|f=${digest}`;
}

/** Everything the research import knows about one commit, from git and the ids of the graph; nothing is written. */
export async function buildResearch(app: App, repo: GitRepo, ref: string, sha: string, folder: string): Promise<ResearchSnapshot> {
  const known = await knownIds(app);
  const tree = await treeOf(repo, sha);
  const report = { tooLarge: [] as string[], failed: [] as string[] };
  // what is too large or could not be read is a `research-not-shown` line of its record (the reason is on the record)
  const research = await readResearch(repo, sha, tree, folder, known.features, known.domains, known.initiatives, report);
  return { repo: repo.name, ref, sha, tree, research, key: await researchKey(repo, sha, folder, known.digest) };
}

async function nextResearchId(tx: Tx): Promise<string> {
  await tx.exec(`MERGE (c:Counter {id: 'research'}) ON CREATE SET c.value = 0, c.lock = 0`);
  const r = await tx.one(`MATCH (c:Counter {id: 'research'}) SET c.value = c.value + 1 RETURN c.value AS v`);
  return `R-${String(r?.['v']).padStart(3, '0')}`;
}

interface Target {
  label: 'Record' | 'Feature' | 'Domain';
  key: string;
}

function refTargets(r: ResearchOut, refs: TextRefs): { linked: Target[]; suggested: Target[]; bad: string[] } {
  const linked: Target[] = [];
  const f = r.doc.front;
  if (f) {
    for (const a of f.about) linked.push({ label: 'Feature', key: a }, { label: 'Domain', key: a });
    for (const b of f.bugs) linked.push({ label: 'Record', key: `bug:${b}` });
  }
  const suggested: Target[] = [
    ...refs.features.map((id) => ({ label: 'Feature' as const, key: id })),
    ...refs.initiatives.map((id) => ({ label: 'Record' as const, key: `initiative:${id}` })),
    ...refs.items.map((id) => ({ label: 'Record' as const, key: `item:${id}` })),
    ...refs.bugs.map((id) => ({ label: 'Record' as const, key: `bug:${id}` })),
    ...refs.decisions.map((id) => ({ label: 'Record' as const, key: `decision:${id}` })),
  ];
  return { linked, suggested, bad: r.badAbout };
}

/**
 * THE INVARIANT OF THE CLEAN-UP. After any sync, every Research node an import ever wrote to (`origin = 'import'`, or the `readme`
 * property only an import sets) is in one of two states and in no third: (1) it carries `readKey`, equal to the `researchRead` proof of
 * the research repository, and that proof starts with THIS version of the import and of the gate (`GATE_PROOF_PREFIX`): the gate of this
 * version read its file in the last import, and the text on the node is made from what it passed; or (2) it is BLANK: the title is the
 * topic name, the summary, front matter lines and date are empty, the links the import made from the text are gone, `readKey` is
 * empty and `notShown` says why. There is no list of "records the import should have visited": the clean-up takes everything that
 * has no proof, whatever its repository name, path or the reason it was not visited (a deleted topic, a folder with no README, a
 * changed research folder, a repository removed from the settings or renamed, a failed or impossible import). The proof is written in
 * the SAME transaction as the research it stands for and as the key that says "this import is current" (`researchKey`): a failure
 * leaves the old key, so the next sync imports again. `sweepResearch` is the one place of the guarantee; it runs in that transaction,
 * on a sync that finds nothing changed (a cheap check), when the import cannot run, and after a failed import. A proof of another
 * version of the import or of the gate is no proof, so an update of the rules blanks everything until the import has read it again.
 * test/research-sweep.test.ts tests this invariant itself after every sync.
 */
async function sweepResearch(tx: Tx, o: { proof: string | null; repos: readonly string[]; why: string }): Promise<void> {
  // the statements repeat their match in full: the write guard takes no interpolated statement text
  const p = { proof: o.proof, repos: [...o.repos], why: o.why, gone: NOT_SHOWN.repositoryGone };
  await tx.exec(
    `MATCH (n:Research) WHERE (n.origin = 'import' OR n.readme IS NOT NULL) AND (n.readKey IS NULL OR $proof IS NULL OR n.readKey <> $proof) MATCH (n)-[a:ABOUT]->() WHERE a.source IN ['readme', 'text'] DELETE a`,
    p,
  );
  // the one fact a blanked record keeps from its text, the replacement named in the front matter, goes with the text (m-8 of the fourth review)
  await tx.exec(
    `MATCH (n:Research) WHERE (n.origin = 'import' OR n.readme IS NOT NULL) AND (n.readKey IS NULL OR $proof IS NULL OR n.readKey <> $proof) MATCH (n)-[e:SUPERSEDED_BY]->() WHERE e.source = 'readme' DELETE e`,
    p,
  );
  await tx.exec(
    `MATCH (n:Research) WHERE (n.origin = 'import' OR n.readme IS NOT NULL) AND (n.readKey IS NULL OR $proof IS NULL OR n.readKey <> $proof) AND n.state = 'superseded' AND n.stateBy <> 'person' AND NOT (n)-[:SUPERSEDED_BY]->() SET n.state = 'current'`,
    p,
  );
  await tx.exec(
    `MATCH (n:Research) WHERE (n.origin = 'import' OR n.readme IS NOT NULL) AND (n.readKey IS NULL OR $proof IS NULL OR n.readKey <> $proof)
     WITH n, CASE WHEN n.repo IN $repos THEN $why ELSE $gone END AS reason
     WHERE NOT (n.readKey IS NULL AND n.notShown = reason AND coalesce(n.summary, '') = '' AND n.date IS NULL AND size(coalesce(n.badAbout, [])) = 0 AND size(coalesce(n.frontIssues, [])) = 0 AND n.title = coalesce(last(split(n.path, '/')), n.id))
     SET n.title = coalesce(last(split(n.path, '/')), n.id), n.summary = '', n.badAbout = [], n.frontIssues = [], n.date = null, n.readKey = null, n.notShown = reason`,
    p,
  );
}

/** The configured repositories' names: a record of any other name belongs to a repository that was removed or renamed. */
const configuredNames = (app: App): string[] => repoSettings(app).map((r) => r.name);

/**
 * The import could not run, or failed: what an import stored is blanked unless the proof the repository holds is of this version.
 * `forgetKey` = the key that says "this import is current" is dropped too, so the next sync reads again even when the files did not change
 * (the blank text must come back when the repository does).
 */
async function sweepWithoutImport(app: App, o: { why: string; forgetKey: boolean }): Promise<void> {
  const repo = researchRepoOf(app);
  // the proof is read and the sweep is made in ONE transaction, and the repository's node is locked first (the import takes the same lock): an
  // import that commits in between would otherwise be swept with the proof it replaced (M-A 3 of the fourth review)
  await writeCache(app, async (tx) => {
    if (repo) await tx.exec(`MATCH (r:Repository {id: $repo}) SET r.name = r.name`, { repo: repo.name });
    const have = repo && !o.forgetKey ? await tx.one(`MATCH (r:Repository {id: $repo}) RETURN r.researchRead AS p`, { repo: repo.name }) : null;
    const proof = isCurrentProof(have?.['p']) ? (have!['p'] as string) : null;
    // a record that carries a proof of another import is about to be blanked: the key that stood for the state of the graph is dropped with it, so the
    // next sync reads again and the text comes back (it would stay blank behind an "unchanged" otherwise)
    const proven = await tx.one(`MATCH (n:Research) WHERE (n.origin = 'import' OR n.readme IS NOT NULL) AND n.readKey IS NOT NULL AND ($proof IS NULL OR n.readKey <> $proof) RETURN count(n) AS c`, { proof });
    // ... and so is the key when the sweep changes ANY record of a configured repository, proof or not (N-3 of the fifth review): a record of a topic that is at
    // the tip, with text and no proof, is blanked for a reason that is not true ("the import did not read this location") and must come back at the next sync
    const repos = configuredNames(app);
    const changing = await tx.one(
      `MATCH (n:Research) WHERE (n.origin = 'import' OR n.readme IS NOT NULL) AND n.repo IN $repos AND (n.readKey IS NULL OR $proof IS NULL OR n.readKey <> $proof)
       AND NOT (n.readKey IS NULL AND n.notShown = $why AND coalesce(n.summary, '') = '' AND n.date IS NULL AND size(coalesce(n.badAbout, [])) = 0 AND size(coalesce(n.frontIssues, [])) = 0 AND n.title = coalesce(last(split(n.path, '/')), n.id)) RETURN count(n) AS c`,
      { proof, repos, why: o.why },
    );
    await sweepResearch(tx, { proof, repos, why: o.why });
    if (o.forgetKey || Number(proven?.['c'] ?? 0) > 0 || Number(changing?.['c'] ?? 0) > 0) await tx.exec(`MATCH (r:Repository) WHERE r.researchKey IS NOT NULL OR r.researchRead IS NOT NULL SET r.researchKey = null, r.researchRead = null`);
  });
}

/**
 * Research records of the snapshot (each gets the proof), the sweep of the ones it does not hold, and, in the same transaction, the key.
 *
 * WHAT IS KEPT AND WHAT IS BLANKED. A record is never deleted: an owner or an agent may have linked it by hand, and its id is in the
 * export. A link made by hand is a `Judgement` node of kind `research-about` (src/graph/research.ts `researchAlso`), never an `ABOUT`
 * edge; the import's own links are `ABOUT` edges with `source` `readme` (front matter) or `text` (ids found in the text). So the two are
 * told apart by what they are, and the sweep touches only the edges. For every node an import wrote to that has no proof, the fields
 * made from file text are blanked: `title` becomes the last part of the path, `summary` empty, `badAbout` and `frontIssues` empty, `date`
 * removed (it came from a `Date:` line), `notShown` says why, and its `readme` / `text` ABOUT edges are deleted. `gone` is set as before
 * when the location is not at the reference commit. A `SUPERSEDED_BY` edge from front matter goes with the text (round 5: it is a fact
 * read from a text that has no proof), and `state` returns to `current` when nothing else supersedes the record. A record a person added (title and summary typed by a person, no `readme`) is not
 * touched.
 */
async function writeResearch(app: App, s: ResearchSnapshot): Promise<void> {
  const repo = s.repo;
  const proof = proofOf(repo, s.key);
  // git could not read a README (a failure, a time limit): its record says so, and no key is written, so the next sync reads again (M-A 1 of the fourth review)
  const readFailed = s.research.some((r) => r.notShown === NOT_SHOWN.readFailed);
  const key = readFailed ? null : s.key;
  const folder = researchFolderOf(app, repo);
  const present = new Set(s.research.map((r) => r.path));
  const project = sourceRepoOf(app, 'research')?.project ?? null;
  await writeCache(app, async (tx) => {
    // the repository's node first: a sweep that reads its proof takes the same lock, so it cannot read the proof of the import this one replaces (M-A 3)
    await tx.exec(`MERGE (r:Repository {id: $repo}) SET r.name = $repo`, { repo });
    for (const r of s.research) {
      const existing = await tx.one(`MATCH (n:Research {repo: $repo, path: $path}) RETURN n.id AS id`, { repo, path: r.path });
      const id = existing ? String(existing['id']) : await nextResearchId(tx);
      // a bug named in the front matter that the tracker does not know is a doctor line too (P14: never silently dropped)
      const bugs = r.doc.front?.bugs ?? [];
      const known = bugs.length === 0 ? [] : (await tx.all(`MATCH (b:Bug) WHERE b.id IN $ids RETURN b.id AS id`, { ids: bugs })).map((x) => String(x['id']));
      const badAbout = [...r.badAbout, ...bugs.filter((b) => !known.includes(b)).map((b) => `bugs: ${b}`)];
      // a README that is not shown keeps only the topic name: summary, badAbout and frontIssues are written EMPTY, not left out, so a record imported before this check loses what it kept
      const props = { title: r.doc.title, summary: r.doc.summary, date: r.doc.date ?? r.addedOn, gone: false, badAbout: r.notShown === null ? badAbout : [], frontIssues: r.notShown === null ? r.doc.frontIssues : [], readme: `${r.path}/README.md`, notShown: r.notShown, readKey: proof };
      if (existing) await mergeProps(tx, 'Research', 'id', id, props);
      else {
        await createProps(tx, 'Research', { id, uid: `research:${id}`, repo, path: r.path, origin: 'import', addedBy: 'import', state: 'current', stateBy: 'import', ...props });
        await tx.exec(`MATCH (n:Research {id: $id}) SET n.at = datetime()`, { id });
      }
      // a record the import makes is of the project of the profile that names the research source (the doctor lists a record with no project)
      if (project) await tx.exec(`MATCH (n:Research {id: $id}) WHERE NOT (n)-[:OF_PROJECT]->() MATCH (p:Project {id: $project}) MERGE (n)-[:OF_PROJECT]->(p)`, { id, project });
      // the import's own links are made again; a person's are judgements and are never here
      await tx.exec(`MATCH (:Research {id: $id})-[a:ABOUT]->() WHERE a.source IN ['readme', 'text'] DELETE a`, { id });
      const t = refTargets(r, r.doc.refs);
      const edge = async (targets: Target[], state: 'linked' | 'suggested', source: 'readme' | 'text'): Promise<void> => {
        for (const label of ['Record', 'Feature', 'Domain'] as const) {
          const keys = [...new Set(targets.filter((x) => x.label === label).map((x) => x.key))];
          if (keys.length === 0) continue;
          const match = label === 'Record' ? `MATCH (t:Record {uid: k})` : label === 'Feature' ? `MATCH (t:Feature {id: k})` : `MATCH (t:Domain {id: k})`;
          await tx.exec(`MATCH (r:Research {id: $id}) UNWIND $keys AS k ${match} MERGE (r)-[a:ABOUT {source: $source}]->(t) SET a.state = $state, a.at = datetime()`, { id, keys, state, source });
        }
      };
      await edge(t.linked, 'linked', 'readme');
      const linkedKeys = new Set(t.linked.map((x) => `${x.label}|${x.key}`));
      await edge(t.suggested.filter((x) => !linkedKeys.has(`${x.label}|${x.key}`)), 'suggested', 'text');
      const supRaw = r.doc.front?.supersededBy ? researchFolder(r.doc.front.supersededBy, folder) : null;
      // a README that names itself, or two READMEs that name each other, are not a replacement (L3 of SECURITY-S2)
      const back = supRaw ? s.research.find((o) => o.path === supRaw)?.doc.front?.supersededBy : null;
      const sup = supRaw !== null && supRaw !== r.path && (back == null || researchFolder(back, folder) !== r.path) ? supRaw : null;
      await tx.exec(`MATCH (r:Research {id: $id})-[e:SUPERSEDED_BY]->() WHERE e.source = 'readme' DELETE e`, { id });
      if (sup) await tx.exec(`MATCH (r:Research {id: $id}) MATCH (o:Research {repo: $repo, path: $sup}) WHERE r.stateBy <> 'person' MERGE (r)-[e:SUPERSEDED_BY {source: 'readme'}]->(o) SET r.state = 'superseded'`, { id, repo, sup });
      else await tx.exec(`MATCH (r:Research {id: $id}) WHERE r.stateBy = 'import' SET r.state = 'current'`, { id });
    }
    // a repository location that is not at the tip any more keeps its record and says so
    const here = await tx.all(`MATCH (n:Research {repo: $repo}) WHERE n.path IS NOT NULL RETURN n.id AS id, n.path AS path`, { repo });
    const files = s.tree.files;
    const exists = (p: string): boolean => s.tree.fileSet.has(p) || files.some((f) => f.startsWith(`${p}/`));
    const gone = here.filter((r) => !present.has(String(r['path'])) && !exists(String(r['path']))).map((r) => String(r['id']));
    await tx.exec(`MATCH (n:Research {repo: $repo}) WHERE n.id IN $gone SET n.gone = true`, { repo, gone });
    await tx.exec(`MATCH (n:Research {repo: $repo}) WHERE NOT n.id IN $gone AND n.path IS NOT NULL SET n.gone = false`, { repo, gone });
    // the sweep (see the comment above `sweepResearch`) and, last, the proof and the key: all in this one transaction
    await sweepResearch(tx, { proof, repos: configuredNames(app), why: NOT_SHOWN.notRead });
    await tx.exec(`MERGE (r:Repository {id: $repo}) SET r.name = $repo, r.researchRead = $proof, r.researchKey = $key`, { repo, proof, key });
    // no other repository keeps a key or a proof of an earlier research import (M-A 2): the records they stood for are blank or are about to be
    await tx.exec(`MATCH (r:Repository) WHERE r.id <> $repo AND (r.researchKey IS NOT NULL OR r.researchRead IS NOT NULL) SET r.researchKey = null, r.researchRead = null`, { repo });
  });
}

/** The whole research import gets this long (ms). */
export const RESEARCH_BUDGET_MS = 120_000;

const empty = (skipped: string, t0: number): ResearchReport => ({ skipped, repo: '', ref: '', sha: null, research: 0, ms: Date.now() - t0, unchanged: false });

/** Read the research repository at the reference tip and write the records (unless a dry run). `force` = even when nothing it reads has changed. */
export async function importResearch(app: App, o: { dryRun?: boolean; force?: boolean } = {}): Promise<ResearchReport> {
  const t0 = Date.now();
  const repo = researchRepoOf(app);
  // the import cannot run at all: nothing is read, so nothing an earlier import stored is kept (M1c of the third review)
  if (!repo) return notRun(app, o, 'no repository is configured, or its folder is not there', t0);
  const tip = await referenceTipOrThrow(app, repo);
  if (!tip) return notRun(app, o, `${repo.name} has no ${referenceBranchOf(app.config, repo.name)} or main branch`, t0);
  const folder = researchFolderOf(app, repo.name);
  if (o.dryRun !== true && o.force !== true) {
    const key = await researchKey(repo, tip.sha, folder, (await knownIds(app)).digest);
    const have = await readCache(app, (tx) => tx.one(`MATCH (r:Repository {id: $repo}) RETURN r.researchKey AS k, r.researchRead AS p`, { repo: repo.name }));
    if (have && have['k'] === key && have['p'] === proofOf(repo.name, key)) {
      // nothing it reads changed: no import, but the sweep is a cheap check that nothing is left without its proof (an import that failed half
      // way, a record planted by an older version)
      await sweepWithoutImport(app, { why: NOT_SHOWN.notRead, forgetKey: false });
      return { ...empty('', t0), skipped: null, repo: repo.name, ref: tip.ref, sha: tip.sha, unchanged: true };
    }
  }
  const snap = await buildResearch(app, repo, tip.ref, tip.sha, folder);
  if (o.dryRun !== true) await writeResearch(app, snap);
  return { skipped: null, repo: snap.repo, ref: snap.ref, sha: snap.sha, research: snap.research.length, ms: Date.now() - t0, unchanged: false };
}

async function notRun(app: App, o: { dryRun?: boolean }, why: string, t0: number): Promise<ResearchReport> {
  if (o.dryRun !== true) await sweepWithoutImport(app, { why: NOT_SHOWN.importNotRun, forgetKey: true });
  return empty(why, t0);
}

/**
 * Inside `dragsilk sync` and on the server's timer: import when what the import reads changed at the tip. It never throws and never runs past its
 * time budget: a failure is one line of the answer, whatever has no proof of this version is blanked, and the next sync tries again.
 */
export async function researchIfChanged(app: App, budgetMs = RESEARCH_BUDGET_MS): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const work = importResearch(app);
  work.catch(() => undefined); // a failure after the race was lost is not an unhandled rejection
  try {
    const r = await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`the research import passed its time budget of ${Math.round(budgetMs / 1000)} s`)), budgetMs + 30_000);
      }),
    ]);
    return researchLine(r);
  } catch (e) {
    const why = clean(e instanceof Error ? e.message : 'error', 200);
    try {
      await sweepWithoutImport(app, { why: NOT_SHOWN.notRead, forgetKey: false });
    } catch {
      /* a store that is down fails this too: the next sync does it */
    }
    return `research import failed: ${why}`;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
