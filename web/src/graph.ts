// The page's door to the GraphQL API, and the one place that turns the query documents' answers into the shapes the views
// read (StateResponse, the record bodies). Pure functions after the fetch, so `dragsilk snapshot` can run the same code.
import type {
  ArchiveRow,
  BugCopy,
  BugOverlay,
  BugRef,
  BugStateRow,
  Change,
  Check,
  DecisionRow,
  EditAction,
  Evidence,
  HealthInfo,
  ItemRow,
  OrderView,
  ReleaseRow,
  Review,
  StateResponse,
  WorkRow,
} from '../../src/lib/types.ts';
import type { ReleaseTagFact, WorkFacts } from '../../src/lib/work-facts.ts';
import type { TurnRowOut } from '../../src/lib/turns.ts';
import { parseRecChanges } from '../../src/lib/decision-rec.ts';
import archiveQ from '../../graphql/queries/archive.graphql?raw';
import bugsMyOrderQ from '../../graphql/queries/bugs-my-order.graphql?raw';
import bugsOpenQ from '../../graphql/queries/bugs-open.graphql?raw';
import bugsOwnerCommentsQ from '../../graphql/queries/bugs-owner-comments.graphql?raw';
import bugsQueueQ from '../../graphql/queries/bugs-queue.graphql?raw';
import checkoutsQ from '../../graphql/queries/checkouts.graphql?raw';
import decisionsQ from '../../graphql/queries/decisions.graphql?raw';
import evidenceQ from '../../graphql/queries/evidence.graphql?raw';
import healthQ from '../../graphql/queries/health.graphql?raw';
import ownerChangesQ from '../../graphql/queries/owner-changes-pending.graphql?raw';
import recordQ from '../../graphql/queries/record.graphql?raw';
import roadmapQ from '../../graphql/queries/roadmap.graphql?raw';
import workQ from '../../graphql/queries/work-in-flight.graphql?raw';
import workFactsQ from '../../graphql/queries/work-facts.graphql?raw';
import turnsQ from '../../graphql/queries/turns.graphql?raw';
import { isBacklog } from './relname.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code = '') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** An answer 401 NOT_PAIRED (this phone was forgotten, or its cookie is gone): the server's own pairing page takes over. */
export function leaveIfNotPaired(status: number, body: unknown): void {
  const code = (body as { errors?: { extensions?: { code?: unknown } }[] } | null)?.errors?.[0]?.extensions?.code;
  if (status === 401 && code === 'NOT_PAIRED' && typeof location !== 'undefined') {
    location.replace('/pair');
    throw new ApiError('This device is not paired.', 401, 'NOT_PAIRED');
  }
}

/** The database is not reachable (a 503 DB_DOWN) or the server itself is gone (the fetch failed). */
export const isOutage = (e: unknown): boolean => e instanceof ApiError && (e.code === 'DB_DOWN' || e.code === 'SERVER_GONE' || e.code === 'DB_AUTH');

export type Doc = { query: string };

/**
 * The server gives the page a new owner cookie at every start (on `/` and on the event stream). A page left open across a restart holds the old
 * one until the stream reconnects (about 2 s), so a change made straight after is refused as "only for the owner's page". Ask for the cookie
 * (the headers of the event stream are enough; the body is not read) and send the change once more. Once: a second refusal is the answer.
 * (A speed bump, not a lock: the cookie is not proof against a program that can run curl as you. Known limit L2.)
 */
async function renewOwnerCookie(): Promise<void> {
  const stop = new AbortController();
  try {
    await fetch('/api/events', { cache: 'no-store', signal: stop.signal });
  } catch {
    // the server is not reachable: the retry says so
  } finally {
    stop.abort();
  }
}

export async function gql<T = J>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  try {
    return await gqlOnce<T>(query, variables);
  } catch (e) {
    if (!(e instanceof ApiError) || !/only for the owner's page/.test(e.message)) throw e;
    await renewOwnerCookie();
    return gqlOnce<T>(query, variables);
  }
}

async function gqlOnce<T = J>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch('/graphql', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', 'x-dragsilk': '1' },
      body: JSON.stringify({ query, variables }),
    });
  } catch {
    throw new ApiError('The tracker server cannot be reached.', 0, 'SERVER_GONE');
  }
  let body: J = null;
  try {
    body = JSON.parse(await res.text());
  } catch {
    body = null;
  }
  leaveIfNotPaired(res.status, body);
  const err = body?.errors?.[0];
  if (err) {
    const code = String(err.extensions?.code ?? '');
    throw new ApiError(String(err.message ?? 'The server refused this request.'), res.status === 200 ? (Number(err.extensions?.status) || 400) : res.status, code);
  }
  if (!res.ok || !body) {
    const gone = res.status === 502 || res.status === 504;
    throw new ApiError(res.status === 403 ? 'The server refused this request.' : `The server answered ${res.status}.`, res.status, gone ? 'SERVER_GONE' : '');
  }
  return body.data as T;
}

const s = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const arr = (v: unknown): J[] => (Array.isArray(v) ? v : []);

/** Change.from / to arrive as text: objects and lists were written as JSON, everything else is plain text. */
function loose(v: unknown): unknown {
  if (typeof v !== 'string') return v ?? null;
  const t = v.trim();
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
    try {
      return JSON.parse(t);
    } catch {
      return v;
    }
  }
  return v;
}

/* ───────────────────────── the archive rule (API.md, "The archive rule") ───────────────────────── */

const doneLike = (st: string): boolean => st === 'done' || st === 'dropped';
export const itemArchived = (i: { archived?: boolean | null; status: string }): boolean => (typeof i.archived === 'boolean' ? i.archived : doneLike(i.status));
export const workArchived = (w: { archived?: boolean | null; state: string }): boolean => (typeof w.archived === 'boolean' ? w.archived : doneLike(w.state));
/** An answer is picked up when none of the decision's owner changes (answer or accept) is waiting and not undone. */
export const unpicked = (d: { changes?: J[] }): boolean => arr(d.changes).some((c) => (c.action === 'decision.answer' || c.action === 'decision.accept') && !c.pickedUpAt && !c.undone);
export const decisionArchived = (d: { archived?: boolean | null; status: string; changes?: J[] }): boolean =>
  typeof d.archived === 'boolean' ? d.archived : d.status === 'answered' && !unpicked(d);

/* ───────────────────────── pending owner changes ───────────────────────── */

/** Actions the owner cannot undo (API.md: a comment, evidence changes, an edit of a decision). */
const NOT_UNDOABLE = new Set(['comment', 'evidence.add', 'evidence.link', 'evidence.unlink', 'decision.edit', 'undo']);

function targetOf(c: J): string {
  const ch = arr(c.changed);
  const pick = (t: string) => ch.find((x) => x.__typename === t)?.id as string | undefined;
  switch (c.action) {
    case 'roadmap.move':
    case 'item.add':
    case 'item.edit':
    case 'item.status':
      return pick('Item') ?? ch[0]?.id ?? '';
    case 'evidence.add':
    case 'evidence.edit':
    case 'evidence.link':
    case 'evidence.unlink':
      return pick('Evidence') ?? ch[0]?.id ?? '';
    case 'decision.answer':
    case 'decision.accept':
      return pick('Decision') ?? ch[0]?.id ?? '';
    default: {
      const real = ch.find((x) => x.__typename !== 'Queue' && x.__typename !== 'Option' && x.__typename !== 'Release');
      return (real ?? ch[0])?.id ?? '';
    }
  }
}

function toPending(rows: J[]): Change[] {
  return rows
    .filter((c) => !c.undone)
    .map((c) => ({
      n: Number(c.ownerN ?? c.n),
      at: s(c.at),
      by: s(c.by),
      action: s(c.action),
      target: targetOf(c),
      summary: s(c.summary),
      from: loose(c.from),
      to: c.action === 'comment' ? (c.to ?? '') : loose(c.to),
      ...(NOT_UNDOABLE.has(c.action) ? {} : { undo: {} }),
      ...(c.device ? { device: s(c.device) } : {}),
    }))
    .sort((a, b) => a.n - b.n);
}

/* ───────────────────────── the state ───────────────────────── */

const SEV_RANK: Record<string, number> = { blocker: 0, unknown: 1, major: 2, minor: 3 };

export interface Raw {
  roadmap: J;
  work: J;
  /** Work state from facts (item I-087); an older snapshot has none. */
  workFacts?: J;
  /** Whose turn it is (comment turns); an older snapshot has none. */
  turns?: J;
  bugs: J;
  owned: J;
  queue: J;
  myOrder: J;
  decisions: J;
  evidence: J;
  archive: J;
  health: J;
  pending: J;
  checkouts: J;
}

export const DOCS = { roadmapQ, workQ, workFactsQ, turnsQ, bugsOpenQ, bugsOwnerCommentsQ, bugsQueueQ, bugsMyOrderQ, decisionsQ, evidenceQ, archiveQ, healthQ, ownerChangesQ, checkoutsQ, recordQ };

export async function fetchRaw(run: (q: string) => Promise<J> = (q) => gql(q)): Promise<Raw> {
  const [roadmap, work, workFacts, turns, bugs, owned, queue, myOrder, decisions, evidence, archive, health, pending, checkouts] = await Promise.all([
    run(roadmapQ),
    run(workQ),
    run(workFactsQ),
    run(turnsQ),
    run(bugsOpenQ),
    run(bugsOwnerCommentsQ),
    run(bugsQueueQ),
    run(bugsMyOrderQ),
    run(decisionsQ),
    run(evidenceQ),
    run(archiveQ),
    run(healthQ),
    run(ownerChangesQ),
    run(checkoutsQ),
  ]);
  return { roadmap, work, workFacts, turns, bugs, owned, queue, myOrder, decisions, evidence, archive, health, pending, checkouts };
}

const iso = (v: unknown): string => s(v);
const plain = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

export function assemble(raw: Raw, now = new Date().toISOString()): StateResponse {
  // ── checkouts: the reference ones decide a bug's state; the name is the branch (integrate/0.7.1, main)
  const wts: J[] = arr(raw.checkouts.worktrees);
  const branchOf = new Map<string, string>(wts.map((w) => [s(w.id), s(w.branch?.[0]?.id) || s(w.id)]));
  const refs = wts.filter((w) => w.reference);
  const nameOf = (w: J): string => branchOf.get(s(w.id)) ?? s(w.id);
  const reference_checkouts = refs.map((w) => ({ name: nameOf(w), path: s(w.path), release: s(w.carries?.[0]?.id) }));

  // ── releases and items
  const releases: ReleaseRow[] = [];
  const items: ItemRow[] = [];
  const roadmapOrder: Record<string, string[]> = {};
  const released = new Map<string, { items: number; done: number; dropped: number }>();
  for (const r of arr(raw.roadmap.releases)) {
    const edges = arr(r.items?.edges);
    const ids: string[] = [];
    let done = 0;
    let dropped = 0;
    for (const e of edges) {
      const n = e.node;
      ids.push(s(n.id));
      if (n.status === 'done') done++;
      if (n.status === 'dropped') dropped++;
      items.push({
        id: s(n.id),
        title: s(n.title),
        release: s(r.id),
        group: s(n.group),
        status: n.status,
        created: n.created ?? undefined,
        bugs: arr(n.bugs).map((b) => s(b.id)),
        decisions: arr(n.decisions).map((d) => s(d.id)),
        archived_flag: typeof n.archived === 'boolean' ? n.archived : null,
        body: s(n.description),
        archived: itemArchived(n),
      });
    }
    roadmapOrder[s(r.id)] = ids;
    releases.push({ id: s(r.id), title: s(r.title), status: r.status, note: s(r.note) });
    released.set(s(r.id), { items: edges.length, done, dropped });
  }
  const archReleases = new Map<string, J>(arr(raw.archive.releases).map((r) => [s(r.id), r]));
  for (const r of releases) {
    if (r.status !== 'released') continue;
    const c = released.get(r.id) ?? { items: 0, done: 0, dropped: 0 };
    const a = archReleases.get(r.id);
    r.counts = { items: a?.itemsConnection?.totalCount ?? c.items, done: c.done, dropped: c.dropped, work: a?.workConnection?.totalCount ?? 0, decisions: a?.decisionsConnection?.totalCount ?? 0, bugs: 0 };
  }

  const relPos = new Map(releases.map((r, i) => [r.id, i]));
  // ── work
  const turnOf = new Map<string, TurnRowOut>(arr(raw.turns?.turns?.rows).map((t) => [s(t.id), { id: s(t.id), kind: t.kind, who: t.who, cause: t.cause, since: t.since ?? null, commentId: t.commentId ?? null, by: t.by ?? null, typedWaitingOn: t.typedWaitingOn ?? null, answeredIds: arr(t.answeredIds).map(s) } as TurnRowOut]));
  const factsOf = new Map<string, WorkFacts>(arr(raw.workFacts?.workFacts?.works).map((f) => [s(f.id), f as WorkFacts]));
  const work: WorkRow[] = arr(raw.work.works).map((w) => {
    const notes = arr(w.notes);
    const text = (kind: string) =>
      notes
        .filter((n) => n.kind === kind)
        .map((n) => `- ${fmtStamp(n.at)}${n.by ? ` ${n.by}` : ''}: ${s(n.text).replace(/\n+/g, ' ')}`)
        .join('\n');
    const sections = [
      ['Brief', s(w.brief)],
      ['Plan', s(w.plan)],
      ['Next step', s(w.next)],
      ['Deviations for the owner', text('deviation')],
      ['Reports', text('report')],
      ['Log', text('log')],
    ]
      .filter(([, t]) => t)
      .map(([n]) => n!);
    const checks: Check[] = arr(w.checks).map((c) => ({ name: s(c.name), result: c.result, note: s(c.note), at: iso(c.at), proof: s(c.run) && iso(c.runAt) === iso(c.at) ? { run: s(c.run), commit: s(c.runCommit) } : null }));
    const reviews: Review[] = arr(w.reviews).map((c) => ({ kind: s(c.kind), verdict: s(c.verdict), file: s(c.file), at: iso(c.at) }));
    return {
      id: s(w.id),
      title: s(w.title),
      release: s(w.release?.[0]?.id),
      item: s(w.builds?.[0]?.id),
      stage: w.stage,
      state: w.state,
      waiting_on: (w.waitingOn ?? '') as WorkRow['waiting_on'],
      waiting_note: s(w.waitingNote),
      branch: s(w.branches?.[0]?.id),
      worktree: s(w.worktrees?.[0]?.id),
      agent: s(w.workedBy?.[0]?.id),
      model: s(w.model) || s(w.workedBy?.[0]?.model),
      updated: iso(w.updated),
      checks,
      reviews,
      bugs: arr(w.bugs).map((b) => s(b.id)),
      archived_flag: typeof w.archived === 'boolean' ? w.archived : null,
      sections,
      next: s(w.next).slice(0, 300),
      archived: workArchived(w),
      facts: factsOf.get(s(w.id)),
      ...(turnOf.has(s(w.id)) ? { turn: turnOf.get(s(w.id)), waiting_on_effective: turnOf.get(s(w.id))!.who } : {}),
    };
  });

  // ── decisions
  const decisions: DecisionRow[] = arr(raw.decisions.decisions).map((d) => ({
    id: s(d.id),
    title: s(d.title),
    status: d.status,
    about: arr(d.about).map((a) => s(a.id)),
    release: s(d.concerns?.[0]?.id),
    options: arr(d.options).map((o) => ({ key: s(o.key), text: s(o.text) })),
    recommendation: s(d.recommends?.[0]?.key),
    answer: s(d.answer),
    answer_note: s(d.answerNote),
    answered_at: iso(d.answeredAt),
    d: s(d.d),
    archived_flag: typeof d.archived === 'boolean' ? d.archived : null,
    sections: [s(d.history) ? 'History' : ''].filter(Boolean),
    has_context: !!s(d.context),
    context: s(d.context),
    history: s(d.history),
    rec_changes: parseRecChanges(d.recChanges),
    archived: decisionArchived(d),
    ...(turnOf.has(s(d.id)) ? { turn: turnOf.get(s(d.id)) } : {}),
  }));

  // ── evidence: links = every record shown, plus the decision of an option picture; options = the option pictures
  const evidence: Evidence[] = arr(raw.evidence.evidences).map((e) => {
    const links: string[] = [];
    const options: { decision: string; option: string }[] = [];
    for (const t of arr(e.shows)) {
      if (t.__typename === 'Option') {
        const dec = s(t.decision?.[0]?.id) || s(t.id).split('/')[0]!;
        options.push({ decision: dec, option: s(t.key) });
        if (!links.includes(dec)) links.push(dec);
      } else if (!links.includes(s(t.id))) links.push(s(t.id));
    }
    return { id: s(e.id), file: s(e.file), kind: e.kind, title: s(e.title) || s(e.file), links, ...(options.length ? { options } : {}), added_by: s(e.addedBy), at: iso(e.at), bytes: Number(e.bytes ?? 0) };
  });
  const evCount = new Map<string, number>();
  for (const e of evidence) for (const l of e.links) evCount.set(l, (evCount.get(l) ?? 0) + 1);
  for (const i of items) i.evidence_count = evCount.get(i.id) ?? 0;
  for (const w of work) w.evidence_count = evCount.get(w.id) ?? 0;
  for (const d of decisions) d.evidence_count = evCount.get(d.id) ?? 0;

  // ── bugs
  const ownerComments = new Map<string, number>(arr(raw.owned.bugs).map((b) => [s(b.id), Number(b.commentsConnection?.totalCount ?? 0)]));
  const bugs: BugStateRow[] = arr(raw.bugs.bugs).map((b) => {
    const rmap: Record<string, BugRef | null> = Object.fromEntries(reference_checkouts.map((c) => [c.name, null]));
    const only_in: string[] = [];
    const only_in_branch: Record<string, string> = {};
    let from_checkout = '';
    for (const e of arr(b.seenInConnection?.edges)) {
      const wt = e.node;
      const props = e.properties;
      if (wt.reference) {
        const name = branchOf.get(s(wt.id)) ?? s(wt.id);
        rmap[name] = { severity: s(props.severity), status: s(props.status) };
        from_checkout ||= name;
      } else {
        only_in.push(s(wt.id));
        only_in_branch[s(wt.id)] = branchOf.get(s(wt.id)) ?? s(wt.id);
        from_checkout ||= s(wt.id);
      }
    }
    const oc = ownerComments.get(s(b.id)) ?? 0;
    return {
      id: s(b.id),
      title: s(b.title),
      severity: s(b.severity),
      status: s(b.status),
      kind: s(b.kind),
      area: s(b.area),
      found: s(b.found),
      source: s(b.source),
      fixed_in: s(b.fixedIn),
      refs: rmap,
      only_in,
      only_in_branch,
      path: s(b.path),
      from_checkout,
      owner: b.ownerSeverity ? { severity: b.ownerSeverity, reason: s(b.ownerReason), at: iso(b.ownerSeverityAt) } : null,
      severity_pending: !!b.severityPending,
      owner_comments: oc,
      owner_commented_no_severity: oc > 0 && !b.ownerSeverity,
      holds_releases: arr(b.holds).map((r) => s(r.id)).sort((x, y) => relPos.get(x)! - relPos.get(y)!),
      evidence_count: evCount.get(s(b.id)) ?? 0,
      comment_count: arr(b.comments).length,
      archived: false,
      thumbnail: b.thumbnail ? { id: s(b.thumbnail.id), file: s(b.thumbnail.file), title: s(b.thumbnail.title) } : null,
      code_marker: b.codeMarker ? s(b.codeMarker) : null,
    };
  });
  // the repository's order for the list: severity (the owner's word counts), then newest found first
  const sevOf = (b: BugStateRow) => SEV_RANK[b.owner?.severity ?? b.severity] ?? 9;
  const ranked = [...bugs].sort((a, b) => sevOf(a) - sevOf(b) || b.found.localeCompare(a.found) || a.id.localeCompare(b.id));
  const bugIndex = new Map(bugs.map((b) => [b.id, b]));
  const itemIndex = new Map(items.map((i) => [i.id, i]));

  // ── order: the queue, "my order" (what the owner placed, then the default list), the roadmap
  const q0 = arr(raw.queue.queues)[0];
  const qEdges = arr(q0?.entriesConnection?.edges);
  const queue = qEdges.map((e) => s(e.node.id));
  const queue_entries = qEdges.map((e) => ({ id: s(e.node.id), kind: (e.node.__typename === 'Bug' ? 'bug' : 'item') as 'bug' | 'item', title: s(e.node.title), missing: false }));
  const placed = [...arr(raw.myOrder.bugs), ...arr(raw.myOrder.items)].sort((a, b) => Number(a.myOrder) - Number(b.myOrder)).map((x) => s(x.id));
  const dflt = [...ranked.filter((b) => b.status === 'open').map((b) => b.id), ...items.filter((i) => isBacklog(i.release) && !doneLike(i.status)).map((i) => i.id).sort()];
  const backlog = [...new Set([...placed.filter((id) => bugIndex.has(id) || itemIndex.has(id) || /^BUG-/.test(id)), ...dflt])];
  const order: OrderView = { queue, queue_entries, backlog, roadmap: roadmapOrder, raw: { queue, backlog: placed, roadmap: roadmapOrder } };

  // ── health
  const h = raw.health.health;
  const health: HealthInfo = {
    database: !!h.database,
    version: h.version ?? null,
    lastChangeAt: h.lastChangeAt ?? null,
    lastExportAt: h.lastExportAt ?? null,
    exportProblem: h.exportProblem ?? null,
    lastBackupAt: h.lastBackupAt ?? null,
    backupMounted: h.backupMounted ?? null,
    backupProblem: h.backupProblem ?? null,
    bugSyncAt: h.bugSyncAt ?? null,
    bugSyncProblems: arr(h.bugSyncProblems).map(s),
    outboxPending: Number(h.outboxPending ?? 0),
    outboxRefused: Number(h.outboxRefused ?? 0),
  };

  // ── archive rows (rule applied)
  const archive: ArchiveRow[] = [];
  /** The date of the record's own archive change (the history has it), else the date the record gives. */
  const archivedAt = (r: J, fallback: unknown): string => {
    const ats = arr(r.archiveChanges).filter((c: J) => !c.undone).map((c: J) => s(c.at)).sort();
    return iso(ats[ats.length - 1] ?? fallback);
  };
  const answerWords = (d: J): string => {
    const opt = s(d.answer);
    return opt ? `Answered ${opt}, picked up` : 'Answered in your own words, picked up';
  };
  for (const i of arr(raw.archive.items)) {
    if (!itemArchived(i)) continue;
    const by = i.archived === true && !doneLike(i.status);
    archive.push({ kind: 'item', id: s(i.id), title: s(i.title), why: by ? 'Archived by hand' : i.status === 'dropped' ? 'Status Dropped' : i.archived === true ? 'Archived by hand, status Done' : 'Status Done', at: archivedAt(i, i.updated), meta: `release ${s(i.release?.[0]?.id)}${i.group ? ` · ${i.group}` : ''}`, restorable: true });
  }
  for (const w of arr(raw.archive.works)) {
    if (!workArchived(w)) continue;
    archive.push({ kind: 'work', id: s(w.id), title: s(w.title), why: w.archived === true && !doneLike(w.state) ? 'Archived by hand' : w.state === 'dropped' ? 'Dropped' : 'Done', at: archivedAt(w, w.updated), meta: `release ${s(w.release?.[0]?.id)} · stage ${s(w.stage)}`, restorable: true });
  }
  for (const d of arr(raw.archive.decisions)) {
    if (!decisionArchived(d)) continue;
    archive.push({ kind: 'decision', id: s(d.id), title: s(d.title), why: d.archived === true && d.status !== 'answered' ? 'Archived by hand' : answerWords(d), at: archivedAt(d, d.answeredAt), meta: '', restorable: true });
  }
  for (const b of arr(raw.archive.bugs)) {
    archive.push({ kind: 'bug', id: s(b.id), title: s(b.title), why: b.status === 'fixed' ? `Fixed${b.fixedIn ? ` in ${b.fixedIn}` : ''}` : 'Will not fix', at: '', meta: `severity ${s(b.severity)}`, restorable: false });
  }
  for (const r of arr(raw.archive.releases)) {
    archive.push({
      kind: 'release',
      id: s(r.id),
      title: s(r.title),
      why: 'Released',
      at: '',
      meta: `${r.doneItems?.totalCount ?? 0} done of ${plain(r.itemsConnection?.totalCount ?? 0, 'item')} · ${plain(r.workConnection?.totalCount ?? 0, 'work item')} · ${plain(r.decisionsConnection?.totalCount ?? 0, 'decision')}`,
      restorable: false,
      counts: { items: r.itemsConnection?.totalCount ?? 0, work: r.workConnection?.totalCount ?? 0, decisions: r.decisionsConnection?.totalCount ?? 0 },
    });
  }

  return {
    now,
    config: { repo: '', reference_checkouts, next_w: 0, port: 0 },
    releases,
    items,
    work,
    decisions,
    bugs,
    order,
    evidence,
    pending: toPending(arr(raw.pending.ownerChanges)),
    activity: [],
    scan: null,
    scanning: false,
    problems: health.bugSyncProblems.map((p) => ({ file: p, error: p, in: [], path: '' })),
    record_problems: [],
    health,
    archive,
    release_tags: arr(raw.workFacts?.workFacts?.releaseTags) as ReleaseTagFact[],
    idle_hours: Number(raw.workFacts?.workFacts?.idleHours ?? 3),
  };
}

function fmtStamp(v: unknown): string {
  const d = new Date(s(v));
  if (Number.isNaN(d.getTime())) return s(v);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export const loadState = async (): Promise<StateResponse> => assemble(await fetchRaw());

/* ───────────────────────── one record ───────────────────────── */

/** A record a comment is also about (`source`: text = made from an id in its text, person = added by hand). */
export interface AlsoAbout {
  id: string;
  kind: string;
  title: string | null;
  source: 'text' | 'person' | string;
}
export interface Comment {
  id: string;
  text: string;
  at: string;
  by: string;
  also?: AlsoAbout[];
}
export interface HistoryLine {
  id: string;
  n: number;
  ownerN: number | null;
  kind: string;
  at: string;
  action: string;
  summary: string;
  from: string | null;
  to: string | null;
  by: string;
  /** The paired device the change was made on (null: the computer, an agent or the sync). */
  device?: string | null;
  pickedUpAt: string | null;
  undone: boolean | null;
}
/** The raw detail of one record (record.graphql), with the stable link and the history. */
export interface RecordDetail {
  id: string;
  kind: 'item' | 'work' | 'bug' | 'decision' | 'evidence' | 'release';
  link: string;
  history: HistoryLine[];
  data: J;
}
export const KIND_LISTS = [
  ['items', 'item'],
  ['works', 'work'],
  ['bugs', 'bug'],
  ['decisions', 'decision'],
  ['evidences', 'evidence'],
  ['releases', 'release'],
] as const;

/** One answer of record.graphql as the page's detail of that record. */
export function parseRecord(id: string, d: J): RecordDetail {
  for (const [list, kind] of KIND_LISTS) {
    const one = arr(d[list])[0];
    if (one) return { id, kind, link: s(d.link), history: arr(d.history), data: one };
  }
  throw new ApiError(`No record named ${id} is known.`, 404, 'NOT_FOUND');
}

export async function loadRecord(id: string): Promise<RecordDetail> {
  return parseRecord(id, await gql<J>(recordQ, { id }));
}

/** Stable address of a record by its id's shape (the `link` query answers the same; this needs no round trip). */
export function kindOfId(id: string, workIds?: ReadonlySet<string>): 'initiative' | 'item' | 'bug' | 'decision' | 'evidence' | 'option' | 'work' | 'release' | null {
  if (/^I-\d{3,}$/.test(id)) return 'item';
  if (/^P-\d{3,}$/.test(id)) return 'initiative';
  if (/^BUG-/.test(id)) return 'bug';
  if (/^W\d+\/[a-z0-9]+$/i.test(id)) return 'option';
  if (/^W\d+$/.test(id)) return 'decision';
  if (/^E-\d{4,}$/.test(id)) return 'evidence';
  if (/^\d+\.\d+\.\d+$|^backlog$|^later$/.test(id)) return 'release';
  if (!workIds || workIds.has(id)) return /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(id) ? 'work' : null;
  return null;
}

/* ───────────────────────── writes ───────────────────────── */

export const newKey = (): string => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `k${Date.now()}${Math.random().toString(36).slice(2)}`);
const caller = (): string => `{by: "owner", clientKey: ${JSON.stringify(newKey())}}`;
const lit = (v: unknown): string => JSON.stringify(v ?? null);

/** One owner action as one mutation document; the answer says what changed. */
/** A GraphQL enum value written into a document: only one of the allowed words, never free text. */
function enumWord(v: unknown, allowed: readonly string[]): string {
  if (typeof v !== 'string' || !allowed.includes(v)) throw new Error(`"${String(v).slice(0, 30)}" is not one of: ${allowed.join(', ')}`);
  return v;
}

function mutationFor(a: EditAction, ev: ReadonlyMap<string, Evidence>): string {
  const c = caller();
  switch (a.action) {
    case 'bug.severity':
      return `setBugSeverity(id: ${lit(a.id)}, severity: ${enumWord(a.severity, ['blocker', 'major', 'minor', 'unknown'])}, reason: ${lit(a.reason)}, caller: ${c})`;
    case 'queue.add':
      return `queueAdd(id: ${lit(a.id)}, position: ${lit(a.position)}, caller: ${c})`;
    case 'queue.remove':
      return `queueRemove(id: ${lit(a.id)}, caller: ${c})`;
    case 'queue.move':
      return `queueMove(id: ${lit(a.id)}, before: ${lit(a.before)}, caller: ${c})`;
    case 'backlog.move':
      return `myOrderMove(id: ${lit(a.id)}, before: ${lit(a.before)}, visible: ${lit(a.visible ?? null)}, caller: ${c})`;
    case 'roadmap.move':
      return `roadmapMove(id: ${lit(a.id)}, release: ${lit(a.release)}, before: ${lit(a.before)}, caller: ${c})`;
    case 'item.add':
      return `addItem(title: ${lit(a.title)}, release: ${lit(a.release)}, group: ${lit(a.group || null)}, description: ${lit(a.body || null)}, summary: ${lit(a.summary || null)}, caller: ${c})`;
    case 'item.edit':
      return `editItem(id: ${lit(a.id)}, title: ${lit(a.title ?? null)}, description: ${lit(a.body ?? null)}, status: ${lit(a.status ?? null)}, group: ${lit(a.group ?? null)}, release: ${lit(a.release ?? null)}, caller: ${c})`;
    case 'decision.answer':
      return `answerDecision(id: ${lit(a.id)}, answer: ${lit(a.answer)}, note: ${lit(a.note || null)}, caller: ${c})`;
    case 'decision.accept':
      return `acceptRecommendation(id: ${lit(a.id)}, note: ${lit(a.note || null)}, caller: ${c})`;
    case 'comment':
      return `comment(id: ${lit(a.id)}, text: ${lit(a.text)}${a.also && a.also.length ? `, also: ${lit(a.also)}` : ''}, caller: ${c})`;
    case 'evidence.edit': {
      const cur = ev.get(a.id);
      let links: string[] | null = null;
      if (a.links || a.options) {
        const base = a.links ?? cur?.links ?? [];
        const opts = a.options ?? cur?.options ?? [];
        links = [...new Set([...base, ...opts.map((o) => `${o.decision}/${o.option}`)])];
      }
      return `editEvidence(id: ${lit(a.id)}, title: ${lit(a.title ?? null)}, links: ${lit(links)}, caller: ${c})`;
    }
    case 'archive':
      return `archive(id: ${lit(a.id)}, caller: ${c})`;
    case 'restore':
      return `restore(id: ${lit(a.id)}, caller: ${c})`;
    case 'item.link':
      return `linkItem(id: ${lit(a.id)}, target: ${lit(a.target)}, caller: ${c})`;
    case 'item.unlink':
      return `unlinkItem(id: ${lit(a.id)}, target: ${lit(a.target)}, caller: ${c})`;
    case 'undo':
      return `undo(ownerN: ${lit(a.n)}, caller: ${c})`;
  }
}

export interface Done {
  ok: boolean;
  id: string | null;
  message: string | null;
  change: { id: string; n: number; ownerN: number | null; summary: string } | null;
}

export async function mutate(a: EditAction, ev: ReadonlyMap<string, Evidence>): Promise<Done> {
  const d = await gql<{ m: Done }>(`mutation { m: ${mutationFor(a, ev)} { ok id message change { id n ownerN summary } } }`);
  return d.m;
}

/** Link and unlink several records to one evidence file in one go (the file's "Change where this belongs"). */
export async function mutateAll(actions: EditAction[], ev: ReadonlyMap<string, Evidence>): Promise<Done[]> {
  const out: Done[] = [];
  for (const a of actions) out.push(await mutate(a, ev));
  return out;
}

/** The run of the bug files, now (the old rescan button). */
export async function syncNow(): Promise<Done> {
  const d = await gql<{ m: Done }>(`mutation { m: syncNow(caller: {by: "owner"}) { ok id message change { id n ownerN summary } } }`);
  return d.m;
}

export async function uploadFile(file: Blob, name: string, links: string[], title: string, option = '', role = ''): Promise<{ id: string; file: string; kind: string; title: string; bytes: number; ownerN: number | null }> {
  const q = new URLSearchParams({ name, links: links.join(',') });
  if (title) q.set('title', title);
  if (option) q.set('option', option);
  if (role) q.set('role', role);
  let res: Response;
  try {
    res = await fetch(`/api/evidence?${q.toString()}`, { method: 'POST', headers: { 'x-dragsilk': '1' }, body: file });
  } catch {
    throw new ApiError('The tracker server cannot be reached.', 0, 'SERVER_GONE');
  }
  let body: J = null;
  try {
    body = JSON.parse(await res.text());
  } catch {
    body = null;
  }
  leaveIfNotPaired(res.status, body);
  if (!res.ok || !body?.ok) {
    const code = String(body?.errors?.[0]?.extensions?.code ?? '');
    throw new ApiError(String(body?.error ?? body?.errors?.[0]?.message ?? `The server answered ${res.status}.`), res.status, code);
  }
  return { ...body.evidence, ownerN: body.change?.ownerN ?? null };
}

/* ───────────────────────── record bodies in the shapes the round-one views read ───────────────────────── */

export const bugOverlayOf = (d: J): BugOverlay => ({
  id: s(d.id),
  ...(d.ownerSeverity ? { severity: d.ownerSeverity, reason: s(d.ownerReason), at: iso(d.ownerSeverityAt) } : {}),
  comments: arr(d.comments).map((c) => ({ at: iso(c.at), by: s(c.by), text: s(c.text) })),
});

export const noCopies: BugCopy[] = [];
