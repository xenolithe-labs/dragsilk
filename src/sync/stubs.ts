// W189 (b): a commit that names work the tracker does not know creates a stub work item, marked "from a commit". Strict: the slug
// must have the shape of a work slug (lowercase letters, digits, dashes, at most 100), must not be the name of a release or a shelf,
// and the commit's repository must have a project with a backlog shelf to put the stub on. A slug that fails is not created: the
// health check lists it (commits-not-seen / work-slug-invalid). Only commits under the commit rule are read (an older history has
// trailers nobody wrote for the tracker).
import { mutate, type App, type Caller, type Done, type Outcome, type Skipped } from '../graph/core.ts';
import { notFound, refuse } from '../graph/errors.ts';
import { resolve } from '../graph/ids.ts';
import type { Tx } from '../graph/tx.ts';
import { SLUG_RE } from '../graph/ids.ts';
import { SHELF_VERSIONS, splitRelease } from '../graph/release-names.ts';
import { reposOf } from '../config.ts';
import { contractOf } from '../profile/contract.ts';
import { repoRoot } from '../env.ts';
import { read } from '../graph/core.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
export const STUB_BY = 'sync';
/** The one sentence a stub's summary is (M2): made by a rule, never from commit text, so a commit cannot put words into a field agents read as memory. */
export const STUB_SUMMARY = 'Created from a commit that names this work; not yet described.';
/** How many stubs may be open at once, and be made in one sync, when `stub_cap` is not set. */
export const DEFAULT_STUB_CAP = 20;
export const stubCap = (app: App): number => app.config.stub_cap ?? DEFAULT_STUB_CAP;

/** The edges a stub has without a person: its stage, its shelf, the change rows that say it was made, and the commit cache. Any other edge was made by a person or an agent. */
const OWN_EDGES = ['AT_STAGE', 'FOR_RELEASE', 'CHANGED', 'FOR_WORK', 'MERGED_BY'];

/** Why a work slug named in a commit may not become a work item, or null. `pattern` is the project's `work_slug_pattern` (the framework default when absent). */
export function slugProblem(slug: string, pattern: RegExp = SLUG_RE): string | null {
  if (!SLUG_RE.test(slug) || !pattern.test(slug)) return `"${slug.slice(0, 60)}" is not a work slug (lowercase letters, digits and dashes, at most 100)`;
  if (SHELF_VERSIONS.includes(slug)) return `"${slug}" is the name of a shelf`;
  if (/^(owner|orchestrator)(-|$)/.test(slug)) return `"${slug}" starts with a name the tracker keeps for the owner`;
  return null;
}

export interface StubReport {
  created: string[];
  invalid: { slug: string; why: string }[];
  noShelf: string[];
  /** Slugs that would have been made but the cap of open stubs was reached. */
  overCap: string[];
}

/** The slugs a person removed as stubs: they are not made again (undo takes the name out). */
async function removedSlugs(tx: Tx): Promise<Set<string>> {
  const r = await tx.one(`MATCH (m:Meta {id: 'meta'}) RETURN m.removedStubs AS l`);
  return new Set(Array.isArray(r?.['l']) ? (r['l'] as unknown[]).map(str) : []);
}

export async function makeStubs(app: App): Promise<StubReport> {
  const out: StubReport = { created: [], invalid: [], noShelf: [], overCap: [] };
  const projectOfRepo = new Map(reposOf(app.config).map((r) => [r.name, r.project ?? null]));
  const { rows, removed, releaseNames, open } = await read(app, async (tx) => ({
    rows: await tx.all(
      `MATCH (c:Commit) WHERE c.underRule = true AND c.workSlug IS NOT NULL AND NOT EXISTS { MATCH (:Work {id: c.workSlug}) }
       WITH c ORDER BY c.at ASC
       RETURN c.workSlug AS slug, collect({sha: c.sha, repo: c.repo, subject: c.subject})[0] AS first`,
    ),
    removed: await removedSlugs(tx),
    // checked here, before any transaction: a slug that is a release name must not take the counter lock on every sync (M3)
    releaseNames: new Set((await tx.all(`MATCH (r:Release) RETURN r.id AS id, r.version AS version`)).flatMap((r) => [str(r['id']), str(r['version'])])),
    open: Number((await tx.one(`MATCH (w:Work {fromCommit: true}) RETURN count(w) AS c`))?.['c'] ?? 0),
  }));
  const cap = stubCap(app);
  for (const r of rows) {
    const slug = str(r['slug']);
    const first = r['first'] as { sha: string; repo: string; subject: string };
    const problem = slugProblem(slug, contractOf(app, first.repo).workSlug);
    if (problem) {
      out.invalid.push({ slug, why: problem });
      continue;
    }
    if (removed.has(slug)) continue;
    if (releaseNames.has(slug)) {
      out.invalid.push({ slug, why: `"${slug}" is the name of a release` });
      continue;
    }
    const project = projectOfRepo.get(first.repo) ?? null;
    if (!project) {
      out.noShelf.push(slug);
      continue;
    }
    if (out.created.length >= cap || open + out.created.length >= cap) {
      out.overCap.push(slug);
      continue;
    }
    const shelf = `${project}@backlog`;
    const made = await mutate(app, { by: STUB_BY, clientKey: `stub:${slug}` }, async (tx, ctx) => {
      if (await tx.one(`MATCH (w:Work {id: $id}) RETURN 1 AS x`, { id: slug })) return { skipped: true as const, id: slug };
      if (!(await tx.one(`MATCH (r:Release {id: $id}) RETURN 1 AS x`, { id: shelf }))) return { skipped: true as const, id: slug, message: `no shelf ${shelf}` };
      const title = slug.replace(/-+/g, ' ');
      const sha8 = first.sha.slice(0, 8);
      await tx.exec(
        `MATCH (s:Stage {id: 'brief'}), (r:Release {id: $shelf})
         CREATE (w:Work:Record {id: $id, uid: $uid, title: $title, stage: 'brief', state: 'queued', waitingNote: 'made from a commit: nobody has claimed it yet', updated: datetime($now)})
         SET w.fromCommit = true, w.summary = $summary, w.summarySource = 'rule'
         CREATE (w)-[:AT_STAGE {since: datetime($now)}]->(s)
         CREATE (w)-[:FOR_RELEASE]->(r)`,
        { id: slug, uid: `work:${slug}`, title, shelf, summary: STUB_SUMMARY, now: ctx.now },
      );
      return {
        action: 'work.stub',
        summary: `a commit (${sha8} in ${first.repo}) names work "${slug}", which the tracker did not know: a stub work item was made on ${shelf}, marked from a commit`,
        from: null,
        to: slug,
        id: slug,
        touched: [`work:${slug}`, `release:${shelf}`],
      };
    }, { kind: 'sync' });
    if (made.change) out.created.push(slug);
    else out.noShelf.push(slug);
  }
  return out;
}

/**
 * `dragsilk work <slug> --remove-stub`: removes a work item that a commit made and nobody has touched since (no link another record
 * made, no change by anyone but the sync). The slug is remembered, so the next sync does not make it again; the owner undoes it with
 * `undoAgentChange`, which also takes the slug out of the memory.
 */
export function removeStub(app: App, a: { id: string; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const ref = await resolve(tx, a.id);
    if (ref.kind !== 'work') return notFound(`${ref.id} is not a work item (--remove-stub is for a work item a commit made)`);
    const w = (await tx.one(`MATCH (w:Work {id: $id}) RETURN properties(w) AS p`, { id: ref.id }))!['p'] as Record<string, unknown>;
    if (w['fromCommit'] !== true) return refuse(`${ref.id} is not a stub: it was not made from a commit, or somebody has taken it on since. Archive it instead (dragsilk archive ${ref.id})`);
    const links = await tx.all(`MATCH (w:Work {id: $id})-[r]-(x) WHERE NOT type(r) IN $own RETURN type(r) AS t, labels(x)[0] AS l, x.id AS id ORDER BY t, id LIMIT 6`, { id: ref.id, own: OWN_EDGES });
    if (links.length > 0) return refuse(`${ref.id} has links a person made (${links.map((l) => `${str(l['t'])} ${str(l['l'])} ${str(l['id'])}`).join('; ')}): it is not removed as a stub. Archive it instead (dragsilk archive ${ref.id})`);
    const others = await tx.one(`MATCH (c:Change)-[:CHANGED]->(:Work {id: $id}) WHERE c.by <> $sync RETURN count(c) AS n, collect(c.by)[0] AS by`, { id: ref.id, sync: STUB_BY });
    if (Number(others?.['n']) > 0) return refuse(`${ref.id} was changed by ${str(others?.['by'])} after the sync made it: it is not removed as a stub. Archive it instead (dragsilk archive ${ref.id})`);
    const release = str((await tx.one(`MATCH (:Work {id: $id})-[:FOR_RELEASE]->(r:Release) RETURN r.id AS id`, { id: ref.id }))?.['id']);
    await tx.exec(`MATCH (w:Work {id: $id}) DETACH DELETE w`, { id: ref.id });
    await tx.exec(`MATCH (m:Meta {id: 'meta'}) SET m.removedStubs = [x IN coalesce(m.removedStubs, []) WHERE x <> $id] + [$id]`, { id: ref.id });
    return {
      action: 'work.removeStub',
      summary: `${ctx.by} removed the stub work item ${ref.id} (made from a commit, no person-made links); the slug is not made again`,
      from: ref.id,
      to: null,
      id: ref.id,
      touched: [`work:${ref.id}`],
      undo: { t: 'stub.remove', slug: ref.id, props: w, release },
    };
  });
}

/** Puts a removed stub back (its node, stage and shelf) and takes the slug out of the memory. The commits link to it again at the next sync. */
export async function undoStubRemoval(tx: Tx, u: { slug: string; props: Record<string, unknown>; release: string }): Promise<string[]> {
  if (await tx.one(`MATCH (w:Work {id: $id}) RETURN 1 AS x`, { id: u.slug })) return refuse(`${u.slug} exists again: nothing was put back`);
  const rel = await tx.one(`MATCH (r:Release {id: $id}) RETURN 1 AS x`, { id: u.release });
  if (!rel) return notFound(`the release ${u.release} is gone: nothing was put back`);
  await restoreStubNode(tx, u);
  await tx.exec(`MATCH (m:Meta {id: 'meta'}) SET m.removedStubs = [x IN coalesce(m.removedStubs, []) WHERE x <> $id]`, { id: u.slug });
  return [`work:${u.slug}`, `release:${u.release}`];
}

async function restoreStubNode(tx: Tx, u: { slug: string; props: Record<string, unknown>; release: string }): Promise<void> {
  const p = u.props;
  await tx.exec(
    `MATCH (s:Stage {id: 'brief'}), (r:Release {id: $rel})
     CREATE (w:Work:Record {id: $id, uid: $uid, title: $title, stage: 'brief', state: 'queued', waitingNote: $note, updated: datetime()})
     SET w.fromCommit = true, w.summary = $summary, w.summarySource = $source
     CREATE (w)-[:AT_STAGE {since: datetime()}]->(s)
     CREATE (w)-[:FOR_RELEASE]->(r)`,
    { rel: u.release, id: u.slug, uid: `work:${u.slug}`, title: str(p['title']) || u.slug, note: str(p['waitingNote']), summary: str(p['summary']) || STUB_SUMMARY, source: str(p['summarySource']) || 'rule' },
  );
}
