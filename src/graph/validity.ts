// Validity on links (I-118, first step; docs/protocol.md). Three person-made link types carry when
// they became true (`validFrom`) and when the tracker learned them (`learnedAt`); absent = true since the record they start
// from was created. A stop replaces the live edge with a STOPPED_LINK edge (the type it had, its times, when it stopped,
// when the tracker learned that, who and why), so every existing read shows live links only. `validLinks` is the one read
// that sees both: the links true at a moment ("as of a day"), and with `stopped` the ones closed by then.
import { mutate, read, type App, type Caller, type Done, type Outcome, type Skipped } from './core.ts';
import { bad, refuse } from './errors.ts';
import { resolve, type Kind, type Ref } from './ids.ts';
import { localDate, oneLineText } from './research.ts';
import type { Row, Tx } from './tx.ts';

export type LinkType = 'BUILDS' | 'COVERS' | 'ABOUT';

interface Pair {
  type: LinkType;
  from: Kind;
  to: readonly Kind[];
  fromLabel: string;
}
/** The links that carry validity in step one, by the kinds of their two ends. A new link type is one row here (and its STOPPED_LINK labels in the model). */
export const VALID_PAIRS: readonly Pair[] = [
  { type: 'BUILDS', from: 'work', to: ['item'], fromLabel: 'Work' },
  { type: 'COVERS', from: 'item', to: ['bug'], fromLabel: 'Item' },
  { type: 'ABOUT', from: 'decision', to: ['work', 'item', 'bug'], fromLabel: 'Decision' },
];

/** The link type between two kinds of record, or null when none of the validity links joins them. */
export function linkTypeOf(from: Kind, to: Kind): LinkType | null {
  return VALID_PAIRS.find((p) => p.from === from && p.to.includes(to))?.type ?? null;
}

const REASON_MAX = 500;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** ISO text of a stored time (a Neo4j datetime comes back as text with up to nine digits of fraction), or null. */
export function isoOf(v: unknown): string | null {
  if (typeof v !== 'string' || v === '') return null;
  const t = Date.parse(v.replace(/(\.\d{3})\d+/, '$1'));
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** A day (YYYY-MM-DD, in the server's local time zone) or a time with its zone, as a Date; refuses anything else. */
function parseMoment(raw: string, what: string): { at: Date; day: boolean } {
  const s = raw.trim();
  const m = DAY_RE.exec(s);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const at = new Date(y, mo - 1, d);
    if (at.getFullYear() !== y || at.getMonth() !== mo - 1 || at.getDate() !== d) return bad(`"${what}" ${s.slice(0, 40)} is not a day`);
    return { at, day: true };
  }
  if (TIME_RE.test(s) && !Number.isNaN(Date.parse(s))) return { at: new Date(Date.parse(s)), day: false };
  return bad(`"${what}" must be a day (2026-12-30) or a time with its zone (2026-12-30T14:00:00Z)`);
}

/** The moment "as of" means: the last millisecond of a day in the server's local zone, an exact time, or now. */
export function asOfMoment(raw: string | null | undefined, now: Date = new Date()): Date {
  if (raw == null || raw.trim() === '') return now;
  const { at, day } = parseMoment(raw, 'asOf');
  return day ? new Date(new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1).getTime() - 1) : at;
}

/** When a link stopped: the start of a day in the server's local zone, an exact time, or the time of the call. `day` = it was given as a day. */
export function stopMoment(raw: string | null | undefined, now: Date): { at: Date; day: boolean } {
  if (raw == null || raw.trim() === '') return { at: now, day: false };
  return parseMoment(raw, 'at');
}

export interface ValidLink {
  type: LinkType;
  from: string;
  fromKind: string;
  to: string;
  toKind: string;
  /** `true` at the moment asked; `stopped` = it had stopped by then (only with `stopped`). */
  state: 'true' | 'stopped';
  validFrom: string | null;
  /** Where validFrom came from: stored on the link, the start record's `created`, its first change, or unknown (true since always). */
  validFromSource: 'stored' | 'created' | 'first-change' | 'unknown';
  learnedAt: string | null;
  stoppedAt: string | null;
  stopLearnedAt: string | null;
  stoppedBy: string | null;
  reason: string | null;
}
export interface ValidLinks {
  asOf: string;
  of: string | null;
  links: ValidLink[];
}

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const kindOfLabels = (labels: unknown): string => (Array.isArray(labels) ? str(labels.find((l) => l !== 'Record')) : '').toLowerCase();

/** The default "true since" of a link that has no validFrom: its start record's creation, else its first change. */
function validFromOf(r: Row): { at: string | null; source: ValidLink['validFromSource'] } {
  const stored = isoOf(r['validFrom']);
  if (stored) return { at: stored, source: 'stored' };
  const created = isoOf(r['created']);
  if (created) return { at: created, source: 'created' };
  const first = isoOf(r['firstChange']);
  if (first) return { at: first, source: 'first-change' };
  return { at: null, source: 'unknown' };
}

// the start record's creation and its first change, worked out inside the query that reads the link
const DEFAULTS = `a.created AS created, head(COLLECT { MATCH (c:Change)-[:CHANGED]->(a) RETURN c.at AS at ORDER BY c.n LIMIT 1 }) AS firstChange`;
const ENDS = `a.id AS fromId, labels(a) AS fromLabels, b.id AS toId, labels(b) AS toLabels`;
const SCOPE = `($uid IS NULL OR a.uid = $uid OR b.uid = $uid)`;

/** Every live link of the three types (optionally only those touching one record). */
async function liveLinks(tx: Tx, uid: string | null): Promise<Row[]> {
  const p = { uid };
  const rows: Row[] = [];
  for (const r of await tx.all(`MATCH (a:Work)-[r:BUILDS]->(b:Item) WHERE ${SCOPE} RETURN 'BUILDS' AS type, ${ENDS}, r.validFrom AS validFrom, r.learnedAt AS learnedAt, ${DEFAULTS}`, p)) rows.push(r);
  for (const r of await tx.all(`MATCH (a:Item)-[r:COVERS]->(b:Bug) WHERE ${SCOPE} RETURN 'COVERS' AS type, ${ENDS}, r.validFrom AS validFrom, r.learnedAt AS learnedAt, ${DEFAULTS}`, p)) rows.push(r);
  for (const r of await tx.all(`MATCH (a:Decision)-[r:ABOUT]->(b) WHERE (b:Work OR b:Item OR b:Bug) AND ${SCOPE} RETURN 'ABOUT' AS type, ${ENDS}, r.validFrom AS validFrom, r.learnedAt AS learnedAt, ${DEFAULTS}`, p)) rows.push(r);
  return rows;
}

async function stoppedLinks(tx: Tx, uid: string | null): Promise<Row[]> {
  return tx.all(
    `MATCH (a)-[r:STOPPED_LINK]->(b) WHERE ${SCOPE}
     RETURN r.type AS type, ${ENDS}, r.validFrom AS validFrom, r.learnedAt AS learnedAt, r.stoppedAt AS stoppedAt, r.stopLearnedAt AS stopLearnedAt, r.stoppedBy AS stoppedBy, r.reason AS reason, ${DEFAULTS}`,
    { uid },
  );
}

function toLink(r: Row): ValidLink {
  const vf = validFromOf(r);
  return {
    type: str(r['type']) as LinkType,
    from: str(r['fromId']),
    fromKind: kindOfLabels(r['fromLabels']),
    to: str(r['toId']),
    toKind: kindOfLabels(r['toLabels']),
    state: 'true',
    validFrom: vf.at,
    validFromSource: vf.source,
    learnedAt: isoOf(r['learnedAt']) ?? (vf.source === 'stored' ? null : vf.at),
    stoppedAt: isoOf(r['stoppedAt']),
    stopLearnedAt: isoOf(r['stopLearnedAt']),
    stoppedBy: r['stoppedBy'] == null ? null : str(r['stoppedBy']),
    reason: r['reason'] == null ? null : str(r['reason']),
  };
}

/** The pure rule of the as-of read: which links were true at `at`, and (with `withStopped`) which had stopped by then. */
export function linksAsOf(links: readonly ValidLink[], at: Date, withStopped: boolean): ValidLink[] {
  const t = at.getTime();
  const out: ValidLink[] = [];
  for (const l of links) {
    if (l.validFrom !== null && Date.parse(l.validFrom) > t) continue; // not true yet
    if (l.stoppedAt === null || Date.parse(l.stoppedAt) > t) out.push({ ...l, state: 'true' });
    else if (withStopped) out.push({ ...l, state: 'stopped' });
  }
  return out.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0) || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0) || (a.to < b.to ? -1 : a.to > b.to ? 1 : 0) || str(a.stoppedAt).localeCompare(str(b.stoppedAt)));
}

export async function validLinksIn(tx: Tx, a: { of?: string | null; asOf?: string | null; stopped?: boolean | null }): Promise<ValidLinks> {
  const at = asOfMoment(a.asOf ?? null);
  const ref = a.of == null || a.of.trim() === '' ? null : await resolve(tx, a.of, 'of');
  const rows = [...(await liveLinks(tx, ref?.uid ?? null)), ...(await stoppedLinks(tx, ref?.uid ?? null))];
  return { asOf: at.toISOString(), of: ref?.id ?? null, links: linksAsOf(rows.map(toLink), at, a.stopped === true) };
}

export const validLinks = (app: App, a: { of?: string | null; asOf?: string | null; stopped?: boolean | null }): Promise<ValidLinks> => read(app, (tx) => validLinksIn(tx, a));

/** The live edge of `type` from `a` to `b`, with what its default validFrom needs; null when there is none. */
async function liveEdge(tx: Tx, type: LinkType, a: Ref, b: Ref): Promise<Row | null> {
  const p = { a: a.uid, b: b.uid };
  const tail = `RETURN r.validFrom AS validFrom, r.learnedAt AS learnedAt, ${DEFAULTS}`;
  if (type === 'BUILDS') return tx.one(`MATCH (a:Work {uid: $a})-[r:BUILDS]->(b:Item {uid: $b}) ${tail}`, p);
  if (type === 'COVERS') return tx.one(`MATCH (a:Item {uid: $a})-[r:COVERS]->(b:Bug {uid: $b}) ${tail}`, p);
  return tx.one(`MATCH (a:Decision {uid: $a})-[r:ABOUT]->(b:Record {uid: $b}) ${tail}`, p);
}

async function dropLiveEdge(tx: Tx, type: LinkType, a: Ref, b: Ref): Promise<void> {
  const p = { a: a.uid, b: b.uid };
  if (type === 'BUILDS') await tx.exec(`MATCH (:Work {uid: $a})-[r:BUILDS]->(:Item {uid: $b}) DELETE r`, p);
  else if (type === 'COVERS') await tx.exec(`MATCH (:Item {uid: $a})-[r:COVERS]->(:Bug {uid: $b}) DELETE r`, p);
  else await tx.exec(`MATCH (:Decision {uid: $a})-[r:ABOUT]->(:Record {uid: $b}) DELETE r`, p);
}

/**
 * `dragsilk stop-link <from> <to> --reason "..." [--at <day or time>]`: the link from `from` to `to` stopped being true. The live edge is
 * replaced by a STOPPED_LINK edge in the same transaction; nothing else changes. `at` may be backdated, never in the future and
 * never before the link became true. No undo: `dragsilk link` makes the link true again (a new edge; the closed one stays).
 */
export function stopLink(app: App, a: { from: string; to: string; reason: string; at?: string | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const from = await resolve(tx, a.from, 'from');
    const to = await resolve(tx, a.to, 'to');
    const type = linkTypeOf(from.kind, to.kind);
    if (!type) return bad(`a ${from.kind} and a ${to.kind} have no link that can be stopped: the links are work → item (BUILDS), item → bug (COVERS) and decision → work, item or bug (ABOUT)`);
    const reason = oneLineText(a.reason, 'reason', REASON_MAX, true);
    const now = new Date(ctx.now);
    const given = stopMoment(a.at ?? null, now);
    let stopped = given.at;
    if (stopped.getTime() > now.getTime()) return bad(`"at" ${str(a.at).slice(0, 40)} is in the future: a link can only be stopped at a time that has passed`);
    const edge = await liveEdge(tx, type, from, to);
    if (!edge) {
      const closed = await tx.one(`MATCH (:Record {uid: $a})-[r:STOPPED_LINK {type: $type}]->(:Record {uid: $b}) RETURN r.stoppedAt AS at ORDER BY r.stoppedAt DESC LIMIT 1`, { a: from.uid, b: to.uid, type });
      if (closed) return { skipped: true, id: from.id, message: `${from.id} → ${to.id} (${type}) is already stopped (since ${localDate(str(isoOf(closed['at'])))})` };
      return refuse(`${from.id} is not linked to ${to.id} (${type}): there is nothing to stop`);
    }
    const vf = validFromOf(edge);
    // a day is its start; on the very day the link began, the link stops when it began (a link made and stopped the same day)
    if (vf.at !== null && given.day && stopped.getTime() < Date.parse(vf.at) && localDate(vf.at) === localDate(stopped.toISOString())) stopped = new Date(vf.at);
    if (vf.at !== null && stopped.getTime() < Date.parse(vf.at)) return bad(`"at" is before the link became true (${localDate(vf.at)}): a link cannot stop before it started`);
    const learned = isoOf(edge['learnedAt']) ?? (vf.source === 'stored' ? null : vf.at);
    await dropLiveEdge(tx, type, from, to);
    await tx.exec(
      `MATCH (a:Record {uid: $a}), (b:Record {uid: $b})
       CREATE (a)-[s:STOPPED_LINK {type: $type, stoppedAt: datetime($stoppedAt), stopLearnedAt: datetime($now), stoppedBy: $by, reason: $reason}]->(b)
       SET s.validFrom = CASE WHEN $validFrom IS NULL THEN null ELSE datetime($validFrom) END, s.learnedAt = CASE WHEN $learnedAt IS NULL THEN null ELSE datetime($learnedAt) END`,
      { a: from.uid, b: to.uid, type, stoppedAt: stopped.toISOString(), now: ctx.now, by: ctx.by, reason, validFrom: vf.at, learnedAt: learned },
    );
    return {
      action: 'link.stop',
      summary: `${ctx.by} stopped ${from.id} → ${to.id} (${type}) as of ${localDate(stopped.toISOString())}: ${reason}`,
      from: { type, validFrom: vf.at },
      to: { stoppedAt: stopped.toISOString(), reason },
      touched: [from.uid, to.uid],
      id: from.id,
    };
  });
}
