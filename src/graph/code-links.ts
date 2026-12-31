// What a person or an agent decides about code (design note 10.1): a bug-to-file link by hand, a confirmed or removed
// suspected link, "I re-checked this file", a confirmed document, an expected area, and "also about" links of comments.
// All of them are `Judgement` records (or `ALSO_ABOUT` edges) keyed by stable values, never by a cache node, so a
// rebuild of the cache loses none of them. Each write is one Change (History, the agent's feed).
import { createHash } from 'node:crypto';
import { LINES_RE, SYMBOL_RE, parseRange } from '../git/changed-since.ts';
import { SHA_RE } from '../git/patterns.ts';
import { isRegularFileMode } from '../lib/read-gate.ts';
import { referenceBranchOf, releaseBranchesFor, repoSettingNamed } from '../profile/lines.ts';
import { GitRepo } from '../git/run.ts';
import { clean, pathProblem, SHELL_META } from '../git/safe.ts';
import { repoSettings } from '../sync/git.ts';
import { isOwnerBy, mutate, type App, type Caller, type Done, type Outcome, type Skipped } from './core.ts';
import { bumpCodeGeneration } from './code-gen.ts';
import { MERGE_HAS_WORK, MERGE_WORK_IDS } from './merge-work.ts';
import { bad, notFound, refuse } from './errors.ts';
import { resolve, resolveAs, type Ref } from './ids.ts';
import { versionOf } from './release-names.ts';
import type { Tx } from './tx.ts';
import { createEdgeProps, createProps, mergeProps } from '../db/write.ts';

export const jid = (...parts: string[]): string => `J-${createHash('sha1').update(JSON.stringify(parts)).digest('hex').slice(0, 16)}`;
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

/** The configured repository of that name (or the first one), as a git handle. */
export function repoOf(app: App, name?: string | null): GitRepo {
  const all = repoSettings(app);
  const hit = name ? all.find((r) => r.name === name) : all[0];
  if (!hit) return bad(name ? `"${clean(name, 40)}" is not a repository the tracker reads` : 'the tracker has no repository to read (settings: repos)');
  return new GitRepo(hit.name, hit.path);
}

/** The configured repository of that name, or null when it is not (any more) configured. */
export function repoIfConfigured(app: App, name?: string | null): GitRepo | null {
  const hit = name ? repoSettings(app).find((r) => r.name === name) : repoSettings(app)[0];
  return hit ? new GitRepo(hit.name, hit.path) : null;
}

/** The branch a bug is compared with: the holding release's branch (from the repository's `release_branches`) when it exists, else the reference branch, else main. */
export async function comparisonRef(app: App, repo: GitRepo, holds: string | null): Promise<{ name: string; tip: string | null }> {
  const holdsVersion = holds ? versionOf(holds) : null;
  const setting = repoSettingNamed(app.config, repo.name);
  const candidates = [...(holdsVersion ? releaseBranchesFor(setting, holdsVersion) : []), referenceBranchOf(app.config, setting), 'main'];
  for (const name of candidates) {
    const tip = await repo.resolveRef(name).catch(() => null);
    if (tip) return { name, tip };
  }
  return { name: candidates[candidates.length - 1]!, tip: null };
}

/** L4: an owner's judgement wins. An agent may not overwrite or remove a judgement whose `by` is the owner; the owner may change an agent's. */
function ownerWins(ctx: { isOwner: boolean }, by: unknown): void {
  if (!ctx.isOwner && isOwnerBy(str(by))) refuse("only the owner can change the owner's judgement; ask the owner: dragsilk ask …");
}

async function judgementBy(tx: Tx, id: string): Promise<unknown> {
  return (await tx.one(`MATCH (j:Judgement {id: $id}) RETURN j.by AS by`, { id }))?.['by'];
}

async function setJudgement(tx: Tx, id: string, props: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const prev = await tx.one(`MATCH (j:Judgement {id: $id}) RETURN properties(j) AS p`, { id });
  await mergeProps(tx, 'Judgement', 'id', id, props);
  return (prev?.['p'] as Record<string, unknown> | undefined) ?? null;
}

/** What `undo` restores of a judgement: the old properties, or its absence. */
export async function undoJudgement(tx: Tx, u: { id: string; prev: Record<string, unknown> | null; extra?: { id: string; prev: Record<string, unknown> }[] }): Promise<string[]> {
  await tx.exec(`MATCH (j:Judgement {id: $id}) DETACH DELETE j`, { id: u.id });
  if (u.prev) await createProps(tx, 'Judgement', u.prev);
  for (const e of u.extra ?? []) await createProps(tx, 'Judgement', e.prev);
  return [];
}

function checkedPath(path: unknown): string {
  const bad1 = pathProblem(path);
  if (bad1 !== null) return bad(`path "${clean(path, 80)}" ${bad1}`);
  if ((path as string).startsWith('-')) return bad('a path may not start with a dash');
  return path as string;
}

function checkedRange(lines: unknown, symbol: unknown): { lines: string; symbol: string } {
  const l = lines == null || lines === '' ? '' : str(lines);
  const s = symbol == null || symbol === '' ? '' : str(symbol);
  if (l && s) return bad('give lines or a symbol, not both');
  if (l) {
    if (!LINES_RE.test(l)) return bad(`"lines" must look like 120-140`);
    try {
      parseRange(l);
    } catch {
      return bad(`"lines" must look like 120-140, first line first`);
    }
  }
  if (s && !SYMBOL_RE.test(s)) return bad('"symbol" must be a function name (letters, digits, _ $ .)');
  return { lines: l, symbol: s };
}

/** The links a bug has to one file: the cache's (text) links and the hand links, minus the removed ones; each as its range. */
async function linksToPath(tx: Tx, bug: string, repo: string, path: string): Promise<{ lines: string; symbol: string }[]> {
  const edges = await tx.all(`MATCH (:Bug {id: $b})-[a:ABOUT_FILE]->(f:File {repo: $r}) WHERE a.path = $p RETURN a.lines AS lines, a.symbol AS symbol`, { b: bug, r: repo, p: path });
  const js = await tx.all(`MATCH (j:Judgement {kind: 'bug-file', bug: $b, repo: $r, path: $p}) RETURN properties(j) AS p`, { b: bug, r: repo, p: path });
  let out = edges.map((e) => ({ lines: str(e['lines']), symbol: str(e['symbol']) }));
  for (const jr of js) {
    const j = jr['p'] as Record<string, unknown>;
    const at = { lines: str(j['lines']), symbol: str(j['symbol']) };
    if (j['verdict'] === 'link') out.push(at);
    else if (j['scope'] === 'link') out = out.filter((o) => !(o.lines === at.lines && o.symbol === at.symbol));
    else out = []; // a removal of the whole path (before links were keyed by range)
  }
  const seen = new Set<string>();
  return out.filter((o) => (seen.has(`${o.lines}|${o.symbol}`) ? false : (seen.add(`${o.lines}|${o.symbol}`), true)));
}

const firstLine = (r: { lines: string }): number => (r.lines ? Number(r.lines.split('-')[0]) : 0);
const byRange = (a: { lines: string; symbol: string }, b: { lines: string; symbol: string }): number => firstLine(a) - firstLine(b) || a.symbol.localeCompare(b.symbol);
const rangeWords = (r: { lines: string; symbol: string }): string => (r.lines ? `lines ${r.lines}` : r.symbol ? `symbol ${r.symbol}` : 'the whole file');

/**
 * Which link an act on a path means: the range given, else the only link the bug has to that path, else (no link at all) the path
 * as before. Two or more links and no range is refused in plain words. `keyed` false = the old path-wide form.
 */
async function whichLink(tx: Tx, bug: string, repo: string, path: string, lines: unknown, symbol: unknown): Promise<{ lines: string; symbol: string; keyed: boolean }> {
  const given = checkedRange(lines, symbol);
  if (given.lines || given.symbol) return { ...given, keyed: true };
  const all = await linksToPath(tx, bug, repo, path);
  if (all.length === 0) return { lines: '', symbol: '', keyed: false };
  if (all.length === 1) return { ...all[0]!, keyed: true };
  return refuse(`${bug} has ${all.length} links to ${path} (${[...all].sort(byRange).map(rangeWords).join('; ')}): say which one with the lines or the symbol`);
}

function linkBugFileRaw(app: App, a: { id: string; repo?: string | null; path: string; lines?: string | null; symbol?: string | null; at?: string | null; confirmed?: boolean | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const bug = await resolveAs(tx, a.id, ['bug'], 'id');
    const path = checkedPath(a.path);
    const range = checkedRange(a.lines, a.symbol);
    const repo = repoOf(app, a.repo);
    let sha: string | null;
    if (a.at != null && a.at !== '') {
      if (!SHA_RE.test(a.at)) return bad('"at" must be a commit id (7 to 40 lower case hex digits)');
      sha = await repo.verifyCommit(a.at);
      if (!sha) return bad(`${repo.name} has no commit ${clean(a.at, 12)}`);
    } else {
      const held = await tx.one(`MATCH (:Bug {id: $id})-[:HOLDS]->(r:Release) RETURN r.id AS r LIMIT 1`, { id: bug.id });
      sha = (await comparisonRef(app, repo, held ? str(held['r']) : null)).tip;
      if (!sha) return refuse(`${repo.name} has no comparison branch yet (settings: code_reference)`);
    }
    const entry = await repo.treeEntry(sha, path);
    if (entry === null) return bad(`${path} is not in ${repo.name} at ${sha.slice(0, 8)}`);
    // A folder, a link or a submodule can be linked whole (a bug "in ops/"), but not at a line or a symbol: those name a place in a file, and a
    // symbol lookup in a folder would search every file below it, denied ones included (m1 of the third review).
    if ((range.lines !== '' || range.symbol !== '') && (entry.type !== 'blob' || !isRegularFileMode(entry.mode))) return bad(`${path} is a folder, a link or a submodule, not a file: link it whole, or link a file in it with the lines or the symbol`);
    const confirmed = a.confirmed === true;
    const id = jid('bug-file', bug.id, repo.name, path, range.lines, range.symbol);
    const props = { id, kind: 'bug-file', bug: bug.id, repo: repo.name, path, lines: range.lines, symbol: range.symbol, verdict: 'link', confidence: confirmed ? 'confirmed' : 'suspected', sha, by: ctx.by, at: ctx.now };
    // a removal marker for this path is lifted by a new link of the same range (or the older path-wide marker). A path with no range
    // also answers to the owner's removal of one range of it: an agent cannot link the path back after the owner took a link off it.
    const markers = (await tx.all(`MATCH (j:Judgement {kind: 'bug-file', bug: $b, repo: $r, path: $p, verdict: 'remove'}) RETURN properties(j) AS p`, { b: bug.id, r: repo.name, p: path })).map((m) => m['p'] as Record<string, unknown>);
    const lifts = markers.filter((m) => m['scope'] !== 'link' || (str(m['lines']) === range.lines && str(m['symbol']) === range.symbol));
    const guards = range.lines === '' && range.symbol === '' ? markers : lifts;
    ownerWins(ctx, await judgementBy(tx, id));
    for (const m of guards) ownerWins(ctx, m['by']);
    for (const m of lifts) await tx.exec(`MATCH (j:Judgement {id: $id}) DETACH DELETE j`, { id: str(m['id']) });
    const prev = await setJudgement(tx, id, props);
    return {
      action: 'bug.file',
      summary: `${ctx.by} ${confirmed ? 'confirmed' : 'linked'} ${bug.id} to ${path}${range.lines ? `:${range.lines}` : range.symbol ? `::${range.symbol}` : ''}`,
      from: prev === null ? null : { confidence: prev['confidence'] },
      to: { confidence: props.confidence },
      touched: [bug.uid],
      undo: ctx.isOwner ? { t: 'judgement', id, prev, extra: lifts.map((m) => ({ id: str(m['id']), prev: m })) } : undefined,
    };
  });
}

function unlinkBugFileRaw(app: App, a: { id: string; repo?: string | null; path: string; lines?: string | null; symbol?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const bug = await resolveAs(tx, a.id, ['bug'], 'id');
    const path = checkedPath(a.path);
    const repo = repoOf(app, a.repo);
    const which = await whichLink(tx, bug.id, repo.name, path, a.lines, a.symbol);
    const all = await tx.all(`MATCH (j:Judgement {kind: 'bug-file', bug: $b, repo: $r, path: $p, verdict: 'link'}) RETURN properties(j) AS p`, { b: bug.id, r: repo.name, p: path });
    const olds = which.keyed ? all.filter((o) => str((o['p'] as Record<string, unknown>)['lines']) === which.lines && str((o['p'] as Record<string, unknown>)['symbol']) === which.symbol) : all;
    for (const o of olds) ownerWins(ctx, (o['p'] as Record<string, unknown>)['by']);
    // a removal of one link is keyed by the link; the old path-wide key stays readable and is used when the path has no link at all
    const id = which.keyed ? jid('bug-file-removed', bug.id, repo.name, path, which.lines, which.symbol) : jid('bug-file-removed', bug.id, repo.name, path);
    ownerWins(ctx, await judgementBy(tx, id));
    if (which.keyed) ownerWins(ctx, await judgementBy(tx, jid('bug-file-removed', bug.id, repo.name, path))); // the owner's older path-wide removal still holds
    for (const o of olds) await tx.exec(`MATCH (j:Judgement {id: $id}) DETACH DELETE j`, { id: str((o['p'] as Record<string, unknown>)['id']) });
    const prev = await setJudgement(tx, id, { id, kind: 'bug-file', bug: bug.id, repo: repo.name, path, lines: which.lines, symbol: which.symbol, verdict: 'remove', confidence: '', sha: '', by: ctx.by, at: ctx.now, ...(which.keyed ? { scope: 'link' } : {}) });
    if (prev !== null && olds.length === 0) return { skipped: true, id: bug.id, message: `${bug.id} already has no link to ${path}` };
    return {
      action: 'bug.file.remove',
      summary: `${ctx.by} removed the link of ${bug.id} to ${path}${which.keyed && (which.lines || which.symbol) ? ` (${rangeWords(which)})` : ''}`,
      from: null,
      to: null,
      touched: [bug.uid],
      undo: ctx.isOwner ? { t: 'judgement', id, prev, extra: olds.map((o) => ({ id: str((o['p'] as Record<string, unknown>)['id']), prev: o['p'] as Record<string, unknown> })) } : undefined,
    };
  });
}

function recheckBugFileRaw(app: App, a: { id: string; repo?: string | null; path: string; lines?: string | null; symbol?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const bug = await resolveAs(tx, a.id, ['bug'], 'id');
    const path = checkedPath(a.path);
    const repo = repoOf(app, a.repo);
    const held = await tx.one(`MATCH (:Bug {id: $id})-[:HOLDS]->(r:Release) RETURN r.id AS r LIMIT 1`, { id: bug.id });
    const tip = (await comparisonRef(app, repo, held ? str(held['r']) : null)).tip;
    if (!tip) return refuse(`${repo.name} has no comparison branch yet (settings: code_reference)`);
    const which = await whichLink(tx, bug.id, repo.name, path, a.lines, a.symbol);
    const id = which.keyed ? jid('rechecked', bug.id, repo.name, path, which.lines, which.symbol) : jid('rechecked', bug.id, repo.name, path);
    ownerWins(ctx, await judgementBy(tx, id));
    if (which.keyed) ownerWins(ctx, await judgementBy(tx, jid('rechecked', bug.id, repo.name, path))); // the owner's older path-wide re-check still holds
    const prev = await setJudgement(tx, id, { id, kind: 'rechecked', bug: bug.id, repo: repo.name, path, sha: tip, by: ctx.by, at: ctx.now, ...(which.keyed ? { lines: which.lines, symbol: which.symbol, scope: 'link' } : {}) });
    return {
      action: 'bug.file.recheck',
      summary: `${ctx.by} re-checked ${path} for ${bug.id} at ${tip.slice(0, 8)}`,
      from: prev === null ? null : prev['sha'],
      to: tip,
      touched: [bug.uid],
      undo: ctx.isOwner ? { t: 'judgement', id, prev } : undefined,
    };
  });
}

const PACKAGE_RE = /^[@A-Za-z0-9][A-Za-z0-9@._/-]{0,100}$/;

export function areaOf(area: unknown): { area: string; folder: boolean } {
  const s = str(area).trim();
  if (s.endsWith('/')) {
    const p = pathProblem(s, true) ?? (SHELL_META.test(s) ? 'has a character a shell reads as more than a name' : null);
    return p === null ? { area: s, folder: true } : bad(`folder "${clean(s, 80)}" ${p}`);
  }
  if (!PACKAGE_RE.test(s) || s.includes('..')) return bad('"area" must be a package name or a folder path ending in /');
  return { area: s, folder: false };
}

export function setExpectedArea(app: App, a: { id: string; area: string; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const item = await resolveAs(tx, a.id, ['item'], 'id');
    const st = await tx.one(`MATCH (i:Item {id: $id}) RETURN i.status AS s`, { id: item.id });
    if (['done', 'dropped'].includes(str(st?.['s']))) return refuse(`${item.id} is ${str(st?.['s'])}: the expected area is for planned or running items`);
    const ar = areaOf(a.area);
    const repo = repoOf(app, null).name;
    const id = jid('expected-area', item.id, repo, ar.area);
    ownerWins(ctx, await judgementBy(tx, id));
    const prev = await setJudgement(tx, id, { id, kind: 'expected-area', item: item.id, repo, area: ar.area, folder: ar.folder, intention: true, by: ctx.by, at: ctx.now });
    if (prev !== null) return { skipped: true, id: item.id, message: `${item.id} already expects ${ar.area}` };
    return { action: 'item.area', summary: `${ctx.by} set the expected area of ${item.id}: ${ar.area}`, from: null, to: ar.area, touched: [item.uid], undo: ctx.isOwner ? { t: 'judgement', id, prev: null } : undefined };
  });
}

export function removeExpectedArea(app: App, a: { id: string; area: string; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const item = await resolveAs(tx, a.id, ['item'], 'id');
    const ar = areaOf(a.area);
    const olds = await tx.all(`MATCH (j:Judgement {kind: 'expected-area', item: $i, area: $a}) RETURN properties(j) AS p`, { i: item.id, a: ar.area });
    if (olds.length === 0) return { skipped: true, id: item.id, message: `${item.id} has no expected area ${ar.area}` };
    for (const o of olds) ownerWins(ctx, (o['p'] as Record<string, unknown>)['by']);
    for (const o of olds) await tx.exec(`MATCH (j:Judgement {id: $id}) DETACH DELETE j`, { id: str((o['p'] as Record<string, unknown>)['id']) });
    const first = olds[0]!['p'] as Record<string, unknown>;
    return { action: 'item.area.remove', summary: `${ctx.by} removed the expected area ${ar.area} of ${item.id}`, from: ar.area, to: null, touched: [item.uid], undo: ctx.isOwner ? { t: 'judgement', id: str(first['id']), prev: first } : undefined };
  });
}

/** A suggested document of a feature, confirmed or dismissed (slice 2 makes the features; the judgement is stored here). */
export interface DocJudgement {
  kind: 'doc-confirmed';
  feature: string;
  repo: string;
  path: string;
  verdict: 'confirmed' | 'dismissed';
}
const FEATURE_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

export function recordDocJudgement(app: App, caller: Caller, j: DocJudgement): Promise<Done> {
  return mutate(app, caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    if (typeof j.feature !== 'string' || !FEATURE_RE.test(j.feature) || j.feature.length > 120) return bad('"feature" is not a feature id (like visualization.select)');
    if (!['confirmed', 'dismissed'].includes(j.verdict)) return bad('"verdict" is confirmed or dismissed');
    const path = checkedPath(j.path);
    const repo = repoOf(app, j.repo).name;
    const id = jid('doc-confirmed', j.feature, repo, path);
    const prev = await setJudgement(tx, id, { id, kind: 'doc-confirmed', feature: j.feature, repo, path, verdict: j.verdict, by: ctx.by, at: ctx.now });
    return { action: 'feature.doc', summary: `${ctx.by} ${j.verdict} the document ${path} for ${j.feature}`, from: prev === null ? null : prev['verdict'], to: j.verdict, touched: [], undo: ctx.isOwner ? { t: 'judgement', id, prev } : undefined };
  });
}

// ───────────────────────── a merge with a work item, by hand ─────────────────────────

const MERGE_REASON_MAX = 500;

/**
 * "This merge belongs to this work item" (or, with `none`, "this merge has no work item, on purpose"), for a merge whose commits
 * carry no `Work:` line and cannot be rewritten (I-081). One `Judgement` keyed by the repository and the full commit id: it is in the
 * export, survives a rebuild of the cache and is never written by the sync, so a later sync neither drops nor duplicates it. Nothing is
 * written to the cache: `dragsilk doctor` leaves the merge out, `dragsilk code` and `dragsilk show` read the judgement.
 */
function linkMergeRaw(app: App, a: { commit: string; repo?: string | null; work?: string | null; none?: boolean | null; reason: string; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const none = a.none === true;
    const given = a.work == null ? '' : str(a.work).trim();
    if (none && given !== '') return bad('give a work item or --none, not both');
    if (!none && given === '') return bad('give the work item the merge belongs to, or --none (the merge has no work item, on purpose)');
    const reason = clean(a.reason, MERGE_REASON_MAX + 1).trim();
    if (reason === '') return bad('a reason is needed: say why this merge belongs to that work item (or has none)');
    if (reason.length > MERGE_REASON_MAX) return bad(`the reason is at most ${MERGE_REASON_MAX} characters`);
    const prefix = str(a.commit).trim().toLowerCase();
    if (!SHA_RE.test(prefix)) return bad('"commit" must be a commit id (7 to 40 lower case hex digits)');
    const repo = repoOf(app, a.repo).name;
    const hits = await tx.all(
      `MATCH (c:Commit {repo: $repo}) WHERE c.sha STARTS WITH $p
       RETURN c.sha AS sha, c.merge AS merge, c.subject AS subject, ${MERGE_HAS_WORK} AS hasWork, ${MERGE_WORK_IDS} AS workIds LIMIT 3`,
      { repo, p: prefix },
    );
    if (hits.length === 0) return refuse(`${repo} has no commit ${prefix.slice(0, 12)} that the tracker knows (it keeps merges into main and the release branches, and commits with a Work: or Bug: line; run dragsilk sync if it is new)`);
    if (hits.length > 1) return refuse(`${prefix.slice(0, 12)} matches more than one commit of ${repo}: give more of the id`);
    const c = hits[0]!;
    const sha = str(c['sha']);
    const at8 = sha.slice(0, 8);
    if (c['merge'] !== true) return refuse(`${at8} is not a merge commit: this command is for merges only`);
    const old = await tx.one(`MATCH (j:Judgement {kind: 'merge-work', repo: $repo, sha: $sha}) RETURN properties(j) AS p`, { repo, sha });
    if (old) {
      const o = old['p'] as Record<string, unknown>;
      return refuse(o['verdict'] === 'none' ? `${at8} is already marked as having no work item, on purpose (${str(o['by'])}: ${clean(o['note'], 120)})` : `${at8} is already linked to work ${str(o['slug'])} by hand (${str(o['by'])})`);
    }
    if (c['hasWork'] === true) {
      const works = [...new Set(((c['workIds'] as unknown[]) ?? []).map(str))].sort();
      return refuse(`${at8} already has a work item${works.length ? ` (${works.join(', ')})` : ''}: nothing to link`);
    }
    let slug = '';
    let touched: string[] = [];
    if (!none) {
      const w = await tx.one(`MATCH (w:Work {id: $id}) RETURN w.id AS id, w.uid AS uid`, { id: given });
      if (!w) return notFound(`unknown work item "${clean(given, 80)}": the merge can only be linked to a work item the tracker has (dragsilk list work)`);
      slug = str(w['id']);
      touched = [str(w['uid'])];
    }
    const id = jid('merge-work', repo, sha);
    await setJudgement(tx, id, { id, kind: 'merge-work', repo, sha, verdict: none ? 'none' : 'link', slug, note: reason, by: ctx.by, at: ctx.now });
    return {
      action: 'merge.link',
      summary: none ? `${ctx.by} marked the merge ${at8} (${clean(c['subject'], 80)}) as having no work item, on purpose: ${clean(reason, 120)}` : `${ctx.by} linked the merge ${at8} (${clean(c['subject'], 80)}) to ${slug}: ${clean(reason, 120)}`,
      from: null,
      to: none ? 'none' : slug,
      touched,
      undo: ctx.isOwner ? { t: 'judgement', id, prev: null } : undefined,
    };
  });
}

// ───────────────────────── also about ─────────────────────────

const COMMENT_RE = /^CM-[A-Za-z0-9-]{1,100}$/;

async function commentOf(tx: Tx, id: unknown): Promise<{ id: string; origin: Ref }> {
  if (typeof id !== 'string' || !COMMENT_RE.test(id)) return bad('"id" must be a comment id (CM-…)');
  const row = await tx.one(`MATCH (c:Comment {id: $id})-[:COMMENT_ON]->(o:Record) RETURN o.uid AS uid`, { id });
  if (!row) return bad(`unknown comment ${id}`);
  return { id, origin: await resolve(tx, str(row['uid']), 'id') };
}

export async function alsoEdgeUndo(tx: Tx, u: { id: string; target: string; prev: Record<string, unknown> | null }): Promise<string[]> {
  await tx.exec(`MATCH (:Comment {id: $id})-[r:ALSO_ABOUT]->(t:Record {uid: $t}) DELETE r`, { id: u.id, t: u.target });
  if (u.prev) await createEdgeProps(tx, { type: 'ALSO_ABOUT', fromLabel: 'Comment', fromKey: 'id', from: u.id, toLabel: 'Record', toKey: 'uid', to: u.target, props: u.prev, datetimeKeys: ['at'] }); // `at` comes back from the stored JSON as text: make it a datetime again (I8)
  return [u.target];
}

export function commentAlso(app: App, a: { id: string; target: string; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const c = await commentOf(tx, a.id);
    const t = await resolve(tx, a.target, 'target');
    if (t.uid === c.origin.uid) return bad(`${c.id} is already written on ${t.id}`);
    const cur = await tx.one(`MATCH (:Comment {id: $id})-[r:ALSO_ABOUT]->(:Record {uid: $t}) RETURN properties(r) AS p`, { id: c.id, t: t.uid });
    const prev = (cur?.['p'] as Record<string, unknown> | undefined) ?? null;
    if (prev !== null && prev['removed'] !== true) return { skipped: true, id: c.id, message: `${c.id} is already also about ${t.id}` };
    if (prev !== null) ownerWins(ctx, prev['by']); // an owner's removal is not lifted by an agent
    await tx.exec(`MATCH (:Comment {id: $id})-[r:ALSO_ABOUT]->(:Record {uid: $t}) DELETE r`, { id: c.id, t: t.uid });
    await tx.exec(`MATCH (c:Comment {id: $id}), (t:Record {uid: $t}) CREATE (c)-[:ALSO_ABOUT {source: 'person', by: $by, at: datetime($now)}]->(t)`, { id: c.id, t: t.uid, by: ctx.by, now: ctx.now });
    return { action: 'comment.also', summary: `${ctx.by} made ${c.id} also about ${t.id}`, from: null, to: t.id, touched: [c.origin.uid, t.uid], undo: ctx.isOwner ? { t: 'also', id: c.id, target: t.uid, prev } : undefined };
  });
}

export function commentAlsoRemove(app: App, a: { id: string; target: string; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const c = await commentOf(tx, a.id);
    const t = await resolve(tx, a.target, 'target');
    const cur = await tx.one(`MATCH (:Comment {id: $id})-[r:ALSO_ABOUT]->(:Record {uid: $t}) RETURN properties(r) AS p`, { id: c.id, t: t.uid });
    const prev = (cur?.['p'] as Record<string, unknown> | undefined) ?? null;
    if (prev === null || prev['removed'] === true) return { skipped: true, id: c.id, message: `${c.id} is not also about ${t.id}` };
    ownerWins(ctx, prev['by']);
    if (prev['source'] === 'text') await tx.exec(`MATCH (:Comment {id: $id})-[r:ALSO_ABOUT]->(:Record {uid: $t}) SET r.removed = true, r.by = $by, r.at = datetime($now)`, { id: c.id, t: t.uid, by: ctx.by, now: ctx.now });
    else await tx.exec(`MATCH (:Comment {id: $id})-[r:ALSO_ABOUT]->(:Record {uid: $t}) DELETE r`, { id: c.id, t: t.uid });
    return { action: 'comment.also.remove', summary: `${ctx.by} took ${t.id} off ${c.id} (also about)`, from: t.id, to: null, touched: [c.origin.uid, t.uid], undo: ctx.isOwner ? { t: 'also', id: c.id, target: t.uid, prev } : undefined };
  });
}


/** A link, an unlink and a re-check change what the card markers are computed from (code-check.ts reads the counter). */
const bumped = <T>(app: App, p: Promise<T>): Promise<T> => p.finally(() => bumpCodeGeneration(app));
export const linkBugFile = (app: App, a: Parameters<typeof linkBugFileRaw>[1]): Promise<Done> => bumped(app, linkBugFileRaw(app, a));
export const unlinkBugFile = (app: App, a: Parameters<typeof unlinkBugFileRaw>[1]): Promise<Done> => bumped(app, unlinkBugFileRaw(app, a));
export const linkMerge = (app: App, a: Parameters<typeof linkMergeRaw>[1]): Promise<Done> => bumped(app, linkMergeRaw(app, a));
export const recheckBugFile = (app: App, a: Parameters<typeof recheckBugFileRaw>[1]): Promise<Done> => bumped(app, recheckBugFileRaw(app, a));
