// What a person decides about features (design note 10.1): confirm or dismiss a document that was only found by text,
// and say which tracker initiative a registry initiative slug is (O19 a). Both are `Judgement` records: in the export, in
// History, undoable by the owner, and they survive a rebuild of the registry cache.
import { pathProblem, clean } from '../git/safe.ts';
import { isOwnerBy, mutate, type App, type Caller, type Done, type Outcome, type Skipped } from './core.ts';
import { jid, repoOf } from './code-links.ts';
import { bad, notFound, refuse } from './errors.ts';
import { resolveAs } from './ids.ts';
import type { Tx } from './tx.ts';
import { mergeProps } from '../db/write.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const FEATURE_RE = /^[a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+$/;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

async function put(tx: Tx, id: string, props: Record<string, unknown> | null): Promise<Record<string, unknown> | null> {
  const prev = await tx.one(`MATCH (j:Judgement {id: $id}) RETURN properties(j) AS p`, { id });
  if (props === null) await tx.exec(`MATCH (j:Judgement {id: $id}) DETACH DELETE j`, { id });
  else await mergeProps(tx, 'Judgement', 'id', id, props);
  return (prev?.['p'] as Record<string, unknown> | undefined) ?? null;
}

/** `confirmed` / `dismissed` a document of a feature, or `clear` the decision (the text guess comes back). */
export function setFeatureDocument(app: App, a: { feature: string; repo?: string | null; path: string; verdict: string; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    if (typeof a.feature !== 'string' || !FEATURE_RE.test(a.feature) || a.feature.length > 120) return bad('"feature" is not a feature id (like visualization.select)');
    if (!(await tx.one(`MATCH (:Feature {id: $id}) RETURN 1 AS x`, { id: a.feature }))) return notFound(`unknown feature ${clean(a.feature, 60)} (the registry has not been imported, or it is not in it)`);
    if (!['confirmed', 'dismissed', 'clear'].includes(a.verdict)) return bad('"verdict" is confirmed, dismissed or clear');
    const problem = pathProblem(a.path);
    if (problem !== null || a.path.startsWith('-')) return bad(`path "${clean(a.path, 80)}" ${problem ?? 'may not start with a dash'}`);
    const repo = repoOf(app, a.repo).name;
    const id = jid('doc-confirmed', a.feature, repo, a.path);
    const cur = await tx.one(`MATCH (j:Judgement {id: $id}) RETURN properties(j) AS p`, { id });
    const p = (cur?.['p'] as Record<string, unknown> | undefined) ?? null;
    if (p && isOwnerBy(str(p['by'])) && !ctx.isOwner) return refuse("only the owner can change the owner's judgement; ask the owner: dragsilk ask …");
    if (a.verdict === 'clear') {
      if (!p) return { skipped: true, id: a.feature, message: `${a.feature} has no decision about ${a.path}` };
      await put(tx, id, null);
      return { action: 'feature.doc', summary: `${ctx.by} cleared the decision about ${a.path} for ${a.feature}`, from: p['verdict'], to: null, touched: [], undo: ctx.isOwner ? { t: 'judgement', id, prev: p } : undefined };
    }
    if (p?.['verdict'] === a.verdict) return { skipped: true, id: a.feature, message: `${a.path} is already ${a.verdict} for ${a.feature}` };
    const prev = await put(tx, id, { id, kind: 'doc-confirmed', feature: a.feature, repo, path: a.path, verdict: a.verdict, by: ctx.by, at: ctx.now });
    return { action: 'feature.doc', summary: `${ctx.by} ${a.verdict} the document ${a.path} for ${a.feature}`, from: prev === null ? null : prev['verdict'], to: a.verdict, touched: [], undo: ctx.isOwner ? { t: 'judgement', id, prev } : undefined };
  });
}

/** Map a registry initiative slug to a tracker initiative (once per initiative; `slug` null removes the mapping). */
export function setInitiativeRepoSlug(app: App, a: { id: string; slug?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const init = await resolveAs(tx, a.id, ['initiative'], 'id');
    const id = jid('initiative-slug', init.id);
    const cur = await tx.one(`MATCH (j:Judgement {id: $id}) RETURN properties(j) AS p`, { id });
    const p = (cur?.['p'] as Record<string, unknown> | undefined) ?? null;
    if (p && isOwnerBy(str(p['by'])) && !ctx.isOwner) return refuse("only the owner can change the owner's judgement; ask the owner: dragsilk ask …");
    if (a.slug == null || a.slug === '') {
      if (!p) return { skipped: true, id: init.id, message: `${init.id} has no registry initiative` };
      await put(tx, id, null);
      return { action: 'initiative.repoSlug', summary: `${ctx.by} removed the registry initiative ${str(p['slug'])} from ${init.id}`, from: p['slug'], to: null, touched: [init.uid], undo: ctx.isOwner ? { t: 'judgement', id, prev: p } : undefined };
    }
    if (!SLUG.test(a.slug)) return bad('"slug" is an initiative id of the features manifest (its initiatives list)');
    const other = await tx.one(`MATCH (j:Judgement {kind: 'initiative-slug', slug: $slug}) WHERE j.initiative <> $init RETURN j.initiative AS i`, { slug: a.slug, init: init.id });
    if (other) return refuse(`${str(other['i'])} already holds the registry initiative ${a.slug}: one tracker initiative per registry initiative`);
    if (p?.['slug'] === a.slug) return { skipped: true, id: init.id, message: `${init.id} is already ${a.slug}` };
    const prev = await put(tx, id, { id, kind: 'initiative-slug', initiative: init.id, slug: a.slug, by: ctx.by, at: ctx.now });
    return { action: 'initiative.repoSlug', summary: `${ctx.by} set ${init.id} to the registry initiative ${a.slug}`, from: prev === null ? null : prev['slug'], to: a.slug, touched: [init.uid], undo: ctx.isOwner ? { t: 'judgement', id, prev } : undefined };
  });
}
