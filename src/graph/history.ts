// History: undo, acknowledging owner changes, and the reads that are not generated (health, owner changes, one
// record's history, the stable link). Undo works on an owner change that is not picked up yet, as it did with the files.
import { join } from 'node:path';
import { Outbox } from '../cli/outbox.ts';
import { isMounted } from '../ops/mount.ts';
import { DEFAULT_FEED_MAX } from '../client/shapes.ts';
import { agentOnly, mutate, ownerOnly, read, type App, type Caller, type Done, type Skipped, type Outcome } from './core.ts';
import { bad, notFound, refuse } from './errors.ts';
import { resolve } from './ids.ts';
import { undoItemAdd, undoItemFields, undoItemLink, undoArchive, undoMyOrder, undoQueue, undoRoadmap } from './plan.ts';
import { undoOverlay } from './bugs.ts';
import { bumpCodeGeneration } from './code-gen.ts';
import { alsoEdgeUndo, undoJudgement } from './code-links.ts';
import { undoResearchState } from './research.ts';
import { undoDecision } from './decisions.ts';
import { undoInitiativeEdit, undoInitiativeNew, undoInitiativeOrder, undoItemInitiative, undoStep } from './initiatives.ts';
import { undoItemsMove, undoReleaseAdd, undoReleaseClose, undoReleaseEdit, undoReleaseGroup, undoReleaseOrder, type UndoResult } from './releases.ts';
import { undoEvidence } from './evidence.ts';
import { undoSummary } from './summary.ts';
import { undoStubRemoval } from '../sync/stubs.ts';
import { undoWorkOwed } from './work-owed.ts';
import { tagsHolding, undoAutoRelease, type AutoReleasePlan } from '../sync/auto-release.ts';
import type { Row, Tx } from './tx.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

const NOT_UNDOABLE: Record<string, string> = {
  comment: 'A comment cannot be undone from the page. Add another comment to say it was a mistake.',
  'evidence.add': 'Added evidence cannot be undone from the page.',
  'evidence.link': 'A change to evidence cannot be undone from the page. Edit it again.',
  'evidence.unlink': 'A change to evidence cannot be undone from the page. Edit it again.',
};

const RELEASE_LEVEL = new Set(['release.add', 'release.edit', 'release.order', 'release.group', 'release.close']);

/** The records a change is about, for the rule "undo the later change first": a release-level change is about its releases (a close also about the items it shipped or moved), every other about what it touched except releases. */
const coreOf = (action: string, uids: string[]): Set<string> =>
  new Set(uids.filter((u) => (action === 'release.close' ? u.startsWith('release:') || u.startsWith('item:') : RELEASE_LEVEL.has(action) ? u.startsWith('release:') : !u.startsWith('release:') && !u.startsWith('queue'))));

export interface OpenChange {
  id: string;
  n: number;
  ownerN: number;
  action: string;
  uids: string[];
}

/** Every owner change that is not acknowledged and not undone, with the records it touched: ONE query for the whole history read. */
export async function openOwnerChanges(tx: Tx): Promise<OpenChange[]> {
  const rows = await tx.all(
    `MATCH (l:Change {kind: 'owner'}) WHERE coalesce(l.undone, false) = false AND l.pickedUpAt IS NULL AND l.action <> 'undo'
     OPTIONAL MATCH (l)-[:CHANGED]->(t:Record) WITH l, collect(t.uid) AS uids RETURN l.id AS id, l.n AS n, l.ownerN AS ownerN, l.action AS action, uids ORDER BY l.n`,
  );
  return rows.map((r) => ({ id: str(r['id']), n: Number(r['n']), ownerN: Number(r['ownerN']), action: str(r['action']), uids: r['uids'] as string[] }));
}

/** The later changes in `open` about the same records as `me` (pure: the same rule for undo and for the History list). */
export function blockersIn(open: OpenChange[], me: { n: number; action: string; uids: string[] }): { id: string; ownerN: number }[] {
  const mine = coreOf(me.action, me.uids);
  if (mine.size === 0) return [];
  return open.filter((l) => l.n > me.n && [...coreOf(l.action, l.uids)].some((u) => mine.has(u))).map((l) => ({ id: l.id, ownerN: l.ownerN }));
}

/** Later owner changes that are not acknowledged, not undone, and about the same records (undo them first). */
export async function undoBlockers(tx: Tx, changeId: string): Promise<{ id: string; ownerN: number }[]> {
  const me = await tx.one(`MATCH (c:Change {id: $id}) OPTIONAL MATCH (c)-[:CHANGED]->(t:Record) RETURN c.n AS n, c.action AS action, collect(t.uid) AS uids`, { id: changeId });
  if (!me) return [];
  return blockersIn(await openOwnerChanges(tx), { n: Number(me['n']), action: str(me['action']), uids: me['uids'] as string[] });
}

export function undo(app: App, a: { ownerN: number; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    ownerOnly(ctx, 'undo a change');
    const n = a.ownerN;
    if (!Number.isInteger(n) || n < 1) return bad('"ownerN" must be the number of a change');
    const ch = await tx.one(
      `MATCH (c:Change {kind: 'owner', ownerN: toInteger($n)}) RETURN c.id AS id, c.action AS action, c.summary AS summary, c.undo AS undo, c.pickedUpAt AS pickedUpAt, coalesce(c.undone, false) AS undone`,
      { n },
    );
    if (!ch) return notFound(`there is no change number ${n}`);
    if (ch['undone'] === true || ch['pickedUpAt'] != null) return refuse(`change ${n} has already been picked up (or undone), so it cannot be undone here. Make the change again instead.`);
    const action = str(ch['action']);
    if (action === 'undo') return refuse('an undo cannot be undone. Make the change again instead.');
    if (ch['undo'] == null) return refuse(NOT_UNDOABLE[action] ?? `change ${n} (${action}) cannot be undone from the page`);
    const blockers = await undoBlockers(tx, str(ch['id']));
    if (blockers.length > 0) return refuse(`change ${n} cannot be undone while a later change that is not acknowledged touches the same records: undo ${blockers.map((b) => `change ${b.ownerN} (${b.id})`).join(', ')} first`);
    const plan = JSON.parse(str(ch['undo'])) as { t: string } & Record<string, never>;
    let res: UndoResult = { touched: [] };
    switch (plan.t) {
      case 'judgement':
        res.touched = await undoJudgement(tx, plan as never);
        bumpCodeGeneration(app);
        break;
      case 'work.owed':
        res.touched = await undoWorkOwed(tx, plan as never);
        break;
      case 'research.state':
        res.touched = await undoResearchState(tx, plan as never);
        break;
      case 'also':
        res.touched = await alsoEdgeUndo(tx, plan as never);
        break;
      case 'overlay':
        res.touched = await undoOverlay(tx, plan as never);
        break;
      case 'queue':
        res.touched = await undoQueue(tx, ctx, plan as never);
        break;
      case 'backlog':
        res.touched = await undoMyOrder(tx, plan as never);
        break;
      case 'summary':
        res.touched = await undoSummary(tx, plan as never);
        break;
      case 'roadmap':
        res.touched = await undoRoadmap(tx, ctx, plan as never);
        break;
      case 'item.add':
        res.touched = await undoItemAdd(tx, ctx, plan as never);
        break;
      case 'item.edit':
        res.touched = await undoItemFields(tx, ctx, plan as never);
        break;
      case 'item.link':
        res.touched = await undoItemLink(tx, plan as never);
        break;
      case 'decision':
        res.touched = await undoDecision(tx, ctx, plan as never);
        break;
      case 'evidence':
        res.touched = await undoEvidence(tx, plan as never);
        break;
      case 'archive':
        res.touched = await undoArchive(tx, plan as never);
        break;
      case 'items.move':
        res = await undoItemsMove(tx, ctx, plan as never);
        break;
      case 'release.close':
        res = await undoReleaseClose(tx, ctx, plan as never);
        break;
      case 'release.add':
        res.touched = await undoReleaseAdd(tx, plan as never);
        break;
      case 'release.edit':
        res.touched = await undoReleaseEdit(tx, plan as never);
        break;
      case 'release.order':
        res.touched = await undoReleaseOrder(tx, plan as never);
        break;
      case 'release.group':
        res.touched = await undoReleaseGroup(tx, plan as never);
        break;
      case 'initiative.new':
        res.touched = await undoInitiativeNew(tx, ctx, plan as never);
        break;
      case 'initiative.edit':
        res.touched = await undoInitiativeEdit(tx, plan as never);
        break;
      case 'initiative.step':
        res.touched = await undoStep(tx, plan as never);
        break;
      case 'initiative.order':
        res.touched = await undoInitiativeOrder(tx, plan as never);
        break;
      case 'item.initiative':
        res.touched = await undoItemInitiative(tx, ctx, plan as never);
        break;
      default:
        return refuse(`change ${n} (${action}) cannot be undone from the page`);
    }
    // The undone change is NOT picked up: the agent still sees it in `dragsilk feed`, now marked undone, and the undo beside it.
    await tx.exec(`MATCH (c:Change {id: $id}) SET c.undone = true`, { id: ch['id'] });
    const out: Outcome = {
      action: 'undo',
      summary: `${ctx.by} undid change ${n}: ${str(ch['summary'])}`,
      from: n,
      to: null,
      touched: res.touched,
      ...(res.moves ? { moves: res.moves } : {}),
      ...(res.message ? { message: res.message } : {}),
      queue: plan.t === 'queue',
      undoes: str(ch['id']),
    };
    return out;
  });
}

/** The actions of an agent or a rule that carry an undo plan the owner may apply (M7, M3): nothing else is undone this way. */
const AGENT_UNDOABLE: Readonly<Record<string, string>> = { 'summary.replace': 'summary', 'work.removeStub': 'stub.remove', 'work.autoRelease': 'work.autoRelease' };

/** The owner undoes a change an agent made on purpose over a person's words or over a stub (the change number `n`, as `dragsilk doctor` lists it). */
export function undoAgentChange(app: App, a: { n: number; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    ownerOnly(ctx, 'undo a change an agent made');
    if (!Number.isInteger(a.n) || a.n < 1) return bad('"n" must be the number of a change');
    const ch = await tx.one(`MATCH (c:Change {n: toInteger($n)}) RETURN c.id AS id, c.action AS action, c.summary AS summary, c.undo AS undo, c.kind AS kind, coalesce(c.undone, false) AS undone`, { n: a.n });
    if (!ch) return notFound(`there is no change number ${a.n}`);
    const action = str(ch['action']);
    if (!(action in AGENT_UNDOABLE)) return refuse(`change ${a.n} (${action}) is not one this undoes: ${Object.keys(AGENT_UNDOABLE).join(', ')}`);
    if (ch['undone'] === true) return refuse(`change ${a.n} is already undone`);
    if (ch['undo'] == null) return refuse(`change ${a.n} has no undo plan`);
    const plan = JSON.parse(str(ch['undo'])) as { t: string } & Record<string, never>;
    if (plan.t !== AGENT_UNDOABLE[action]) return refuse(`change ${a.n} has a plan this does not know`);
    let touched: string[];
    if (plan.t === 'summary') touched = await undoSummary(tx, plan as never);
    else if (plan.t === 'work.autoRelease') {
      try {
        const p = plan as unknown as AutoReleasePlan;
        // the undo remembers the tags that hold the work NOW, not the list frozen when the sync acted: a tag that already exists does not undo the undo
        const held = await tagsHolding(app, tx, p.slug);
        touched = await undoAutoRelease(tx, p);
        await tx.exec(`MATCH (c:Change {id: $id}) SET c.undo = $undo`, { id: ch['id'], undo: JSON.stringify({ ...p, tags: [...new Set([...(p.tags ?? []), ...held])] }) });
      } catch (e) {
        return refuse(e instanceof Error ? e.message : String(e));
      }
    } else touched = await undoStubRemoval(tx, plan as never);
    await tx.exec(`MATCH (c:Change {id: $id}) SET c.undone = true`, { id: ch['id'] });
    const out: Outcome = { action: 'undo.agent', summary: `${ctx.by} undid change ${a.n}: ${str(ch['summary'])}`, from: a.n, to: null, touched, undoes: str(ch['id']) };
    return out;
  });
}

/** `dragsilk ack`: the orchestrator has picked up these owner changes (all of them with `all`). */
export function acknowledge(app: App, a: { ownerNs?: number[] | null; all?: boolean | null; note?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    agentOnly(ctx, 'acknowledging owner changes');
    const note = (a.note ?? '').trim();
    let ns: number[];
    if (a.all === true) {
      ns = (await tx.all(`MATCH (c:Change {kind: 'owner'}) WHERE c.pickedUpAt IS NULL RETURN c.ownerN AS n ORDER BY c.ownerN`)).map((r) => Number(r['n']));
    } else {
      if (!a.ownerNs || a.ownerNs.length === 0) return bad('give change numbers or all');
      // the numbers are sequential and can be guessed: one call acknowledges at most one page of the feed (the setting mcp_feed_max)
      const cap = app.config.mcp_feed_max ?? DEFAULT_FEED_MAX;
      if (a.ownerNs.length > cap) return refuse(`acknowledge at most ${cap} changes in one call (the setting mcp_feed_max): the numbers you read in one page of feed. Read the next page, then acknowledge those.`);
      ns = a.ownerNs;
      for (const n of ns) {
        const hit = await tx.one(`MATCH (c:Change {kind: 'owner', ownerN: toInteger($n)}) RETURN 1 AS x`, { n });
        if (!hit) return notFound(`no change numbered "${n}"`);
      }
    }
    const done = await tx.all(
      `UNWIND $ns AS n MATCH (c:Change {kind: 'owner', ownerN: toInteger(n)}) WHERE c.pickedUpAt IS NULL
       SET c.pickedUpAt = datetime($now), c.pickedUpBy = $by, c.pickedUpNote = $note RETURN c.ownerN AS n`,
      { ns, now: ctx.now, by: ctx.by, note },
    );
    let msg = `acknowledged ${done.length} change${done.length === 1 ? '' : 's'}`;
    if (done.length === 0) return { skipped: true, message: msg };
    // review 1: an agent that acts on a change the owner then undid must hear it
    const undone = await tx.all(
      `UNWIND $ns AS n MATCH (c:Change {kind: 'owner', ownerN: toInteger(n)}) WHERE coalesce(c.undone, false) = true
       OPTIONAL MATCH (u:Change)-[:UNDOES]->(c) RETURN c.ownerN AS n, u.at AS at ORDER BY c.ownerN`,
      { ns: done.map((r) => Number(r['n'])) },
    );
    for (const u of undone) {
      const d = u['at'] ? new Date(str(u['at'])) : null;
      const hhmm = d && !Number.isNaN(d.getTime()) ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : '??:??';
      msg += `\n#${Number(u['n'])} was undone by the owner at ${hhmm}: revert what you did for it`;
    }
    return { action: 'ack', summary: `${ctx.by} ${msg.split('\n')[0]}`, from: null, to: done.map((r) => Number(r['n'])), touched: [], message: msg };
  });
}

// ───────────────────────── reads ─────────────────────────

const CHANGE_PROPS = `c.id AS id, c.n AS n, c.kind AS kind, c.ownerN AS ownerN, c.at AS at, c.action AS action, c.summary AS summary, c.from AS from, c.to AS to,
  c.by AS by, c.pickedUpAt AS pickedUpAt, c.pickedUpBy AS pickedUpBy, c.pickedUpNote AS pickedUpNote, coalesce(c.undone, false) AS undone, c.clientKey AS clientKey, c.device AS device`;

export function ownerChanges(app: App, a: { all?: boolean | null }): Promise<Row[]> {
  return read(app, (tx) =>
    tx.all(`MATCH (c:Change {kind: 'owner'}) ${a.all === true ? '' : 'WHERE c.pickedUpAt IS NULL'} RETURN ${CHANGE_PROPS} ORDER BY c.ownerN ASC`),
  );
}

export function history(app: App, a: { id: string; limit?: number | null }): Promise<Row[]> {
  const limit = a.limit ?? 200;
  if (!Number.isInteger(limit) || limit < 1 || limit > 5000) return Promise.reject(bad('"limit" must be between 1 and 5000'));
  return read(app, async (tx) => {
    const ref = await resolve(tx, a.id);
    return tx.all(`MATCH (c:Change)-[:CHANGED]->(:Record {uid: $uid}) RETURN ${CHANGE_PROPS} ORDER BY c.n DESC LIMIT toInteger($limit)`, { uid: ref.uid, limit });
  });
}

export function link(app: App, a: { id: string }): Promise<string> {
  return read(app, async (tx) => {
    const ref = await resolve(tx, a.id);
    if (ref.kind === 'option') return `#/decision/${ref.id.slice(0, ref.id.indexOf('/'))}`;
    return `#/${ref.kind}/${ref.id}`;
  });
}

/** One loader for the relationship fields of Change that a hand-written Query returns (see resolvers.ts). */
export async function changeRelation(app: App, id: string, rel: 'changed' | 'madeBy' | 'next' | 'previous' | 'undoes'): Promise<Row[]> {
  const q: Record<typeof rel, string> = {
    changed: `MATCH (:Change {id: $id})-[:CHANGED]->(t) RETURN labels(t) AS labels, properties(t) AS p`,
    madeBy: `MATCH (:Change {id: $id})-[:MADE_BY]->(t) RETURN labels(t) AS labels, properties(t) AS p`,
    next: `MATCH (:Change {id: $id})-[:NEXT]->(t:Change) RETURN labels(t) AS labels, properties(t) AS p`,
    previous: `MATCH (t:Change)-[:NEXT]->(:Change {id: $id}) RETURN labels(t) AS labels, properties(t) AS p`,
    undoes: `MATCH (:Change {id: $id})-[:UNDOES]->(t:Change) RETURN labels(t) AS labels, properties(t) AS p`,
  };
  return read(app, async (tx) => {
    const rows = await tx.all(q[rel], { id });
    return rows.map((r) => {
      const labels = r['labels'] as string[];
      const typename = labels.find((l) => l !== 'Record') ?? labels[0]!;
      // the library's unions are resolved by `__resolveType`, plain graphql-js ones by `__typename`: give both
      return { __typename: typename, __resolveType: typename, ...(r['p'] as Row) };
    });
  });
}

export function health(app: App): Promise<Row> {
  return read(app, async (tx) => {
    const v = await tx.one(`CALL dbms.components() YIELD name, versions WHERE name = 'Neo4j Kernel' RETURN versions[0] AS version`);
    const c = await tx.one(`MATCH (n) RETURN count(n) AS nodeCount`);
    const last = await tx.one(`MATCH (c:Change) RETURN c.at AS at ORDER BY c.n DESC LIMIT 1`);
    const meta = await tx.one(
      `MATCH (m:Meta {id: 'meta'}) RETURN m.lastExportAt AS lastExportAt, m.lastBackupAt AS lastBackupAt, m.bugSyncAt AS bugSyncAt, m.bugSyncProblems AS problems, m.exportProblem AS exportProblem, m.backupProblem AS backupProblem`,
    );
    const dir = app.config.backup_dir;
    const box = app.homeDir ? new Outbox(join(app.homeDir, 'outbox')) : null;
    return {
      database: true,
      version: v?.['version'] ?? null,
      nodeCount: c?.['nodeCount'] ?? null,
      lastChangeAt: last?.['at'] ?? null,
      lastExportAt: meta?.['lastExportAt'] ?? null,
      lastBackupAt: meta?.['lastBackupAt'] ?? null,
      backupMounted: dir === undefined ? null : isMounted(dir),
      bugSyncAt: meta?.['bugSyncAt'] ?? null,
      bugSyncProblems: (meta?.['problems'] as string[] | null) ?? [],
      exportProblem: meta?.['exportProblem'] ?? null,
      backupProblem: meta?.['backupProblem'] ?? null,
      outboxPending: box ? box.count() : 0,
      outboxRefused: box ? box.refusedLines().length : 0,
      vaultRoots: Object.keys(app.config.vault_roots ?? {}).sort(),
    };
  });
}
export type { Tx };
