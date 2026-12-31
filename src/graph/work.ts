// Work in flight: a slice, its stage (the property and the AT_STAGE edge, written together), checks, reviews, notes,
// bugs it found, hand back. These are the commands of `dragsilk` for agents; their wording is that of bin/dragsilk.ts.
import { agentNameFormatProblem, looksLikeOwner, OWNER_NAME_MESSAGE } from '../lib/names.ts';
import { mutate, oneOf, optText, reqText, type App, type Caller, type Ctx, type Done, type Outcome, type Skipped } from './core.ts';
import { Refusal, bad, notFound, refuse } from './errors.ts';
import { ensureBug } from './bugs.ts';
import { BUG_RE, ITEM_RE, SLUG_RE, resolve, resolveAs } from './ids.ts';
import { isRetired, releaseOfItem } from './groups.ts';
import { takeSummary, type SummaryArgs } from './summary.ts';
import { resolveReleaseId } from './release-names.ts';
import type { Row, Tx } from './tx.ts';
import { endLease, leaseOnClaim } from './claims.ts';

export const STAGES = ['brief', 'design', 'design-review', 'build', 'review', 'fix', 'merged', 'combined-check', 'proof', 'owner-word', 'released'] as const;
export const STATES = ['running', 'waiting', 'blocked', 'paused', 'queued', 'done', 'dropped'] as const;
export const WAITING_ON = ['owner', 'agent', 'machine'] as const;
export const CHECK_RESULTS = ['pass', 'fail', 'not-run'] as const;
export const REVIEW_KINDS = ['design', 'security', 'code', 'walkthrough'] as const;
export const NOTE_SECTIONS = ['brief', 'plan', 'next', 'deviation', 'report', 'log'] as const;
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

/** The work item of a command. An unknown slug is said the way the file store said it: `unknown work item "nope"`. */
async function work(tx: Tx, id: unknown) {
  try {
    return await resolveAs(tx, id, ['work'], 'id');
  } catch (e) {
    if (e instanceof Refusal && e.code === 'NOT_FOUND') return notFound(`unknown work item "${String(id).replace(/[\u0000-\u001f]/g, ' ').slice(0, 80)}"`);
    throw e;
  }
}

const touch = (tx: Tx, uid: string, now: string): Promise<void> => tx.exec(`MATCH (w:Work {id: $id}) SET w.updated = datetime($now)`, { id: uid.slice(5), now });

async function addNoteNode(tx: Tx, ctx: Ctx, workId: string, kind: 'report' | 'deviation' | 'log', text: string, suffix = ''): Promise<void> {
  await tx.exec(
    `MATCH (w:Work {id: $w}) CREATE (n:Note {id: $id, kind: $kind, text: $text, at: datetime($now), by: $by}) CREATE (n)-[:NOTE_ON]->(w)`,
    { w: workId, id: `NT-${ctx.n}${suffix}`, kind, text, now: ctx.now, by: ctx.by },
  );
}

export function newWork(app: App, a: { id: string; title: string; release?: string | null; item?: string | null; from?: string | null; caller: Caller } & SummaryArgs): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    const slug = typeof a.id === 'string' ? a.id : '';
    if (!SLUG_RE.test(slug)) return bad(`"${slug.slice(0, 80)}" is not a slug: lowercase letters, digits and dashes`);
    const title = reqText(a.title, 'title', 500);
    const line = takeSummary(ctx, a, title, 'work item');
    // H2: a work item that a commit made (a stub) is taken over by the person who now makes it: its commits stay, it gets this title and summary
    const existing = await tx.one(`MATCH (w:Work {id: $id}) RETURN w.fromCommit AS stub`, { id: slug });
    const adopt = existing !== null && existing['stub'] === true;
    if (existing !== null && !adopt) return refuse(`work item "${slug}" already exists`);
    if (await tx.one(`MATCH (r:Release {id: $id}) RETURN 1 AS x`, { id: slug })) return refuse(`"${slug}" is a release id: a work slug may not equal one (it would open the release in dragsilk show)`);
    const from = a.from ?? null;
    if (from !== null && !BUG_RE.test(from) && !ITEM_RE.test(from)) return bad(`--from "${from.slice(0, 80)}" is not a BUG- or I- id`);
    let item: string | null = null;
    if (a.item) {
      const it = await resolve(tx, a.item, 'item').catch(() => null);
      if (!it || it.kind !== 'item') return notFound(`--item "${String(a.item).slice(0, 80)}": unknown item`);
      item = it.id;
    } else if (from && ITEM_RE.test(from)) item = from;
    else if (from) {
      // review 10: a bug-fix starts from the item that COVERS the bug
      const c = await tx.one(`MATCH (i:Item)-[:COVERS]->(:Bug {id: $b}) RETURN i.id AS id ORDER BY i.id LIMIT 1`, { b: from });
      item = c ? str(c['id']) : null;
      if (!item && !a.release) return refuse(`${from} is covered by no item. Attach it first: dragsilk link I-… ${from}, or give --item`);
    }
    if (!item && !a.release) return refuse('work builds an item: give --item I-… (dragsilk list items), or --from BUG-… for a bug an item covers');
    if (!item && (await isRetired(tx))) return refuse('work builds an item: give --item I-… (a work item with no item no longer has a release of its own)');
    let release: string | null = null;
    let message: string | null = null;
    if (item) {
      release = await releaseOfItem(tx, item);
      if (a.release && a.release !== release) message = `--release ${a.release.slice(0, 64)} was ignored: the work follows its item ${item}, which is in ${release}`;
    } else {
      const rel = typeof a.release === 'string' ? await resolveReleaseId(tx, a.release) : null;
      if (!rel) return notFound(`unknown release "${String(a.release).slice(0, 64)}"`);
      release = rel;
      message = `warning: ${slug} builds no item, so its release ${release} is the stored one. Link it later: dragsilk link I-… ${slug}`;
    }
    const target = await tx.one(`MATCH (r:Release {id: $id}) RETURN r.status AS status`, { id: release });
    if (target?.['status'] === 'released') return refuse(`${release} is released and takes no new work.`);
    if (adopt) {
      await tx.exec(`MATCH (:Work {id: $id})-[e:FOR_RELEASE]->(:Release) DELETE e`, { id: slug });
      await tx.exec(
        `MATCH (w:Work {id: $id}) SET w.title = $title, w.state = 'running', w.updated = datetime($now), w.summary = $summary, w.summarySource = $source, w.context = $context
         REMOVE w.fromCommit, w.waitingNote, w.waitingOn`,
        { id: slug, title, now: ctx.now, summary: line.summary, source: line.source, context: line.context },
      );
      await tx.exec(`MATCH (m:Meta {id: 'meta'}) SET m.removedStubs = [x IN coalesce(m.removedStubs, []) WHERE x <> $id]`, { id: slug });
    } else {
      await tx.exec(
        `MATCH (s:Stage {id: 'brief'})
         CREATE (w:Work:Record {id: $id, uid: $uid, title: $title, stage: 'brief', state: 'running', updated: datetime($now)})
         SET w.summary = $summary, w.summarySource = $source, w.context = $context
         CREATE (w)-[:AT_STAGE {since: datetime($now)}]->(s)`,
        { id: slug, uid: `work:${slug}`, title, now: ctx.now, summary: line.summary, source: line.source, context: line.context },
      );
    }
    if (!(await isRetired(tx))) await tx.exec(`MATCH (w:Work {id: $id}), (r:Release {id: $rel}) CREATE (w)-[:FOR_RELEASE]->(r)`, { id: slug, rel: release });
    const touched = [`work:${slug}`, `release:${release}`];
    if (item) {
      await tx.exec(`MATCH (w:Work {id: $id}), (i:Item {id: $i}) CREATE (w)-[:BUILDS {validFrom: datetime($now), learnedAt: datetime($now)}]->(i)`, { id: slug, i: item, now: ctx.now });
      touched.push(`item:${item}`);
    }
    let queue = false;
    if (from) {
      const q = await tx.one(`MATCH (n:Record {id: $f})-[r:QUEUED]->(:Queue) WHERE n:Bug OR n:Item DELETE r RETURN n.uid AS uid`, { f: from });
      if (q) {
        queue = true;
        touched.push(str(q['uid']));
      }
    }
    return {
      action: 'work.new',
      summary: `new work ${slug}${from ? ` from ${from}` : ''}${item ? ` (builds ${item})` : ''}${adopt ? ' (took over the work item a commit had made; its commits stay)' : ''}`,
      from: from ?? null,
      to: slug,
      id: slug,
      touched,
      queue,
      ...(message ? { message } : {}),
    };
  });
}

export function claimWork(app: App, a: { id: string; agent: string; model?: string | null; branch?: string | null; worktree?: string | null; lease?: number | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    const w = await work(tx, a.id);
    const formatProblem = agentNameFormatProblem(a.agent);
    if (formatProblem !== null) return bad(`agent: ${formatProblem}`);
    const agent = a.agent;
    if (looksLikeOwner(agent)) return refuse(OWNER_NAME_MESSAGE);
    const model = optText(a.model, 'model', 200)?.trim();
    const branch = optText(a.branch, 'branch', 300)?.trim();
    const wt = optText(a.worktree, 'worktree', 300)?.trim();
    // I-121: refused while another holds a live lease; otherwise the lease is set, kept or ended (src/graph/claims.ts)
    const lease = await leaseOnClaim(tx, app, { work: w.id, agent, session: ctx.session ?? null, model: model ?? null, lease: a.lease ?? null, now: ctx.now });
    await tx.exec(
      `MATCH (w:Work {id: $id}) SET w.state = 'running', w.claimedAt = datetime($now), w.updated = datetime($now)
       REMOVE w.waitingOn, w.waitingNote
       SET w.model = coalesce($model, w.model)`,
      { id: w.id, now: ctx.now, model: model ?? null },
    );
    await tx.exec(
      `MATCH (w:Work {id: $id}) MERGE (a:Agent {id: $agent}) SET a.model = coalesce($model, a.model)
       MERGE (w)-[r:WORKED_BY]->(a) ON CREATE SET r.since = datetime($now)`,
      { id: w.id, agent, model: model ?? null, now: ctx.now },
    );
    if (branch) {
      await tx.exec(`MATCH (w:Work {id: $id}) OPTIONAL MATCH (w)-[o:ON_BRANCH]->() DELETE o WITH w MERGE (b:Branch {id: $b}) CREATE (w)-[:ON_BRANCH]->(b)`, { id: w.id, b: branch });
    }
    if (wt) {
      await tx.exec(
        `MATCH (w:Work {id: $id}) OPTIONAL MATCH (w)-[o:IN_WORKTREE]->() DELETE o WITH w
         MERGE (t:Worktree {id: $t}) ON CREATE SET t.reference = false CREATE (w)-[:IN_WORKTREE]->(t)`,
        { id: w.id, t: wt },
      );
    }
    await addNoteNode(tx, ctx, w.id, 'log', lease.note ? `claimed; ${lease.note}` : 'claimed');
    return { action: 'work.claim', summary: `${agent} claimed ${w.id}`, from: null, to: agent, touched: [w.uid], ...(lease.message ? { message: lease.message } : {}) };
  });
}

export function setStage(app: App, a: { id: string; stage: string; state?: string | null; on?: string | null; note?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    const w = await work(tx, a.id);
    const stage = oneOf(a.stage, STAGES, 'stage');
    const state = a.state != null ? oneOf(a.state, STATES, 'state') : undefined;
    const on = a.on != null ? oneOf(a.on, WAITING_ON, '--on') : undefined;
    const note = (optText(a.note, 'note', 5000) ?? '').trim();
    if (on !== undefined && state !== undefined && state !== 'waiting') return bad('--on only goes with --state waiting');
    const cur = (await tx.one(`MATCH (w:Work {id: $id}) RETURN w.stage AS stage, w.state AS state, w.waitingOn AS on`, { id: w.id })) as Row;
    const prev = str(cur['state']);
    const next = state ?? (on !== undefined ? 'waiting' : prev === 'waiting' ? 'running' : prev);
    if (next === 'waiting' && on === undefined && !str(cur['on'])) return bad('state waiting needs --on owner|agent|machine');
    const waitingOn = next === 'waiting' ? (on ?? str(cur['on'])) : '';
    await tx.exec(
      `MATCH (w:Work {id: $id}) SET w.stage = $stage, w.state = $state, w.updated = datetime($now)
       SET w.waitingOn = CASE WHEN $on = '' THEN null ELSE $on END, w.waitingNote = CASE WHEN $on = '' THEN null ELSE $note END`,
      { id: w.id, stage, state: next, on: waitingOn, note, now: ctx.now },
    );
    if (str(cur['stage']) !== stage) {
      await tx.exec(
        `MATCH (w:Work {id: $id}) OPTIONAL MATCH (w)-[o:AT_STAGE]->() DELETE o WITH w
         MATCH (s:Stage {id: $stage}) CREATE (w)-[:AT_STAGE {since: datetime($now)}]->(s)`,
        { id: w.id, stage, now: ctx.now },
      );
    } else {
      await tx.exec(`MATCH (w:Work {id: $id}) WHERE NOT (w)-[:AT_STAGE]->() MATCH (s:Stage {id: $stage}) CREATE (w)-[:AT_STAGE {since: datetime($now)}]->(s)`, { id: w.id, stage, now: ctx.now });
    }
    await addNoteNode(tx, ctx, w.id, 'log', `stage ${stage}, ${next}${next === 'waiting' ? ` on ${waitingOn}` : ''}${note ? `: ${note}` : ''}`);
    return {
      action: 'work.stage',
      summary: `${w.id} moved to ${stage}${state ? `, ${state}` : ''}${note ? `: ${note}` : ''}`,
      from: str(cur['stage']),
      to: stage,
      touched: [w.uid],
    };
  });
}

export function recordCheck(app: App, a: { id: string; name: string; result: string; note?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    const w = await work(tx, a.id);
    const name = reqText(a.name, 'name', 200);
    const result = oneOf(a.result, CHECK_RESULTS, 'result');
    const note = (optText(a.note, 'note', 5000) ?? '').trim();
    await tx.exec(
      `MATCH (w:Work {id: $w}) MERGE (c:Check {id: $id}) SET c.name = $name, c.result = $result, c.note = $note, c.at = datetime($now)
       MERGE (c)-[:RAN_FOR]->(w) SET w.updated = datetime($now)`,
      { w: w.id, id: `${w.id}#${name}`, name, result, note, now: ctx.now },
    );
    return { action: 'work.check', summary: `${w.id}: ${name} ${result}${note ? ` (${note})` : ''}`, from: null, to: result, touched: [w.uid] };
  });
}

export function recordReview(app: App, a: { id: string; kind: string; verdict: string; file?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    const w = await work(tx, a.id);
    const kind = oneOf(a.kind, REVIEW_KINDS, 'review kind');
    const verdict = reqText(a.verdict, 'verdict', 5000);
    const file = (optText(a.file, 'file', 1000) ?? '').trim();
    await tx.exec(
      `MATCH (w:Work {id: $w}) CREATE (r:Review {id: $id, kind: $kind, verdict: $verdict, file: $file, at: datetime($now)}) CREATE (r)-[:REVIEWED]->(w) SET w.updated = datetime($now)`,
      { w: w.id, id: `RV-${ctx.n}`, kind, verdict, file, now: ctx.now },
    );
    return { action: 'work.review', summary: `${w.id}: ${kind} review: ${verdict}`, from: null, to: verdict, touched: [w.uid] };
  });
}

export function addNote(app: App, a: { id: string; section: string; text: string; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    const w = await work(tx, a.id);
    const section = oneOf(a.section, NOTE_SECTIONS, 'note kind');
    const text = reqText(a.text, 'text', 1024 * 1024);
    if (section === 'brief' || section === 'plan' || section === 'next') {
      await tx.exec(`MATCH (w:Work {id: $id}) SET w.${section} = $text, w.updated = datetime($now)`, { id: w.id, text, now: ctx.now });
    } else {
      await addNoteNode(tx, ctx, w.id, section, text);
      await touch(tx, w.uid, ctx.now);
    }
    return { action: 'work.note', summary: `${w.id}: ${section} note (${text.length} characters)`, from: null, to: section, touched: [w.uid] };
  });
}

export function linkBug(app: App, a: { id: string; bug: string; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const w = await work(tx, a.id);
    if (typeof a.bug !== 'string' || !BUG_RE.test(a.bug)) return bad(`"${String(a.bug).slice(0, 80)}" is not a bug id (BUG-YYYYMMDD-words)`);
    // An agent logs a bug right after writing its file in its own worktree, before the sync has read it: a placeholder.
    const placeholder = await ensureBug(tx, a.bug);
    const had = await tx.one(`MATCH (:Bug {id: $b})-[:FOUND_BY]->(:Work {id: $w}) RETURN 1 AS x`, { b: a.bug, w: w.id });
    if (had) return { skipped: true, id: w.id, message: `${a.bug} is already linked to ${w.id}` };
    await tx.exec(`MATCH (b:Bug {id: $b}), (w:Work {id: $w}) CREATE (b)-[:FOUND_BY]->(w) SET w.updated = datetime($now)`, { b: a.bug, w: w.id, now: ctx.now });
    return {
      action: 'work.bug',
      summary: `${w.id}: logged ${a.bug}`,
      from: null,
      to: a.bug,
      touched: [w.uid, `bug:${a.bug}`],
      ...(placeholder ? { message: `${a.bug} is not read by the bug sync yet: kept as a placeholder the next sync completes` } : {}),
    };
  });
}

export function handBack(app: App, a: { id: string; summary: string; report?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    const w = await work(tx, a.id);
    const summary = reqText(a.summary, 'summary', 5000);
    const report = (optText(a.report, 'report', 2000) ?? '').trim();
    await tx.exec(
      `MATCH (w:Work {id: $id}) SET w.state = 'waiting', w.waitingOn = 'agent', w.waitingNote = $note, w.updated = datetime($now)`,
      { id: w.id, note: `handed back: ${summary}`, now: ctx.now },
    );
    await endLease(tx, w.id, ctx.now);
    await addNoteNode(tx, ctx, w.id, 'report', `${summary}${report ? `\n\nReport file: ${report}` : ''}`, '-r');
    await addNoteNode(tx, ctx, w.id, 'log', `handed back: ${summary}`, '-l');
    return { action: 'work.handback', summary: `${w.id} handed back: ${summary}`, from: null, to: summary, touched: [w.uid] };
  });
}
