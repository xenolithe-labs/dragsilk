// importLegacy: the migration's door. One legacy record of the file store (as JSON, with its own dates and numbers)
// becomes nodes and edges. Idempotent: a second call with the same record changes nothing (nodes are created once, a
// later call only completes edges whose other end did not exist before; the owner's later edits are never overwritten).
//
// Accepted shapes are the file store's own (src/lib/types.ts): release, item, work, decision, bug-overlay, order,
// evidence, change, ack, activity. Order of use: release, item, work, decision, bug-overlay (after the bug sync), order,
// evidence, change, ack, activity; then item again, to complete links to decisions and bugs that did not exist yet.
import { isRetired } from './groups.ts';
import { z } from 'zod';
import { splitSections as splitBody } from '../lib/frontmatter.ts';
import { mutate, read, type App, type Caller, type Ctx, type Done, type Outcome, type Skipped } from './core.ts';
import { bad, refuse } from './errors.ts';
import { BUG_RE, DECISION_RE, EVIDENCE_RE, ITEM_RE, OPTION_KEY_RE, RELEASE_RE, SLUG_RE, resolve } from './ids.ts';
import { ensureBug, recomputeBugs, SEVERITIES } from './bugs.ts';
import { plainFileName, EVIDENCE_KINDS } from './evidence.ts';
import { CHECK_RESULTS, REVIEW_KINDS, STAGES, STATES, WAITING_ON } from './work.ts';
import type { Row, Tx } from './tx.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const MAX_JSON = 8 * 1024 * 1024;

/** An ISO time from what the file store wrote ("2026-12-24T18:55:00.000Z", "2026-12-24", "2026-12-24 18:55"), or null. */
export function isoOf(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  const s = v.trim();
  let d: Date;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) d = new Date(`${s}T00:00:00Z`);
  else if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(s)) d = new Date(`${s.replace(' ', 'T')}:00`);
  else d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const text = z.string().default('');
const flag = z.boolean().nullable().default(null);
const when = z.string().default('');

const ReleaseS = z.object({ id: z.string().regex(RELEASE_RE), title: text, status: z.enum(['planned', 'in-progress', 'released']), note: text, position: z.number().optional() });
const ItemS = z.object({
  id: z.string().regex(ITEM_RE),
  title: z.string().min(1),
  release: z.string().regex(RELEASE_RE),
  group: text,
  status: z.enum(['planned', 'in-progress', 'done', 'dropped']),
  created: when,
  bugs: z.array(z.string()).default([]),
  decisions: z.array(z.string()).default([]),
  archived_flag: flag,
  body: text,
  position: z.number().optional(),
});
const WorkS = z.object({
  id: z.string().regex(SLUG_RE),
  title: z.string().min(1),
  release: z.string().regex(RELEASE_RE),
  item: text,
  stage: z.enum(STAGES),
  state: z.enum(STATES),
  waiting_on: z.union([z.enum(WAITING_ON), z.literal('')]).default(''),
  waiting_note: text,
  branch: text,
  worktree: text,
  agent: text,
  model: text,
  updated: when,
  checks: z.array(z.object({ name: z.string().min(1), result: z.enum(CHECK_RESULTS), note: text, at: when })).default([]),
  reviews: z.array(z.object({ kind: z.enum(REVIEW_KINDS), verdict: z.string(), file: text, at: when })).default([]),
  bugs: z.array(z.string()).default([]),
  archived_flag: flag,
  body: text,
});
const DecisionS = z.object({
  id: z.string().regex(DECISION_RE),
  title: z.string().min(1),
  status: z.enum(['open', 'answered']),
  about: z.array(z.string()).default([]),
  release: text,
  options: z.array(z.object({ key: z.string().regex(OPTION_KEY_RE), text: z.string() })).default([]),
  recommendation: text,
  answer: text,
  answer_note: text,
  answered_at: when,
  d: text,
  archived_flag: flag,
  body: text,
});
const OverlayS = z.object({
  id: z.string().regex(BUG_RE),
  severity: z.enum(SEVERITIES).optional(),
  reason: text,
  at: when,
  comments: z.array(z.object({ at: when, by: text, text: z.string() })).default([]),
});
const OrderS = z.object({ queue: z.array(z.string()).default([]), backlog: z.array(z.string()).default([]), roadmap: z.record(z.string(), z.array(z.string())).default({}) });
const EvidenceS = z.object({
  id: z.string().regex(EVIDENCE_RE),
  file: z.string().refine(plainFileName, 'not a plain file name'),
  kind: z.enum(EVIDENCE_KINDS),
  title: text,
  links: z.array(z.string()).default([]),
  options: z.array(z.object({ decision: z.string(), option: z.string() })).default([]),
  added_by: text,
  at: when,
  bytes: z.number().int().nonnegative().optional(),
});
const ChangeS = z.object({ n: z.number().int().min(1), at: z.string().min(1), by: z.string().min(1), action: z.string().min(1), target: text, summary: z.string(), from: z.unknown().optional(), to: z.unknown().optional() });
const AckS = z.object({ n: z.number().int().min(1), at: when, by: text, note: text });
const ActivityS = z.object({ n: z.number().int().min(1), at: z.string().min(1), by: z.string().min(1), cmd: z.string().min(1), target: text, summary: z.string() });

const KINDS = ['release', 'item', 'work', 'decision', 'bug-overlay', 'order', 'evidence', 'change', 'ack', 'activity'] as const;
type ImportKind = (typeof KINDS)[number];

function parse<T extends z.ZodType>(schema: T, kind: string, json: string): z.infer<T> {
  if (json.length > MAX_JSON) return bad('"json" is larger than 8 MB');
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return bad('"json" is not valid JSON');
  }
  const r = schema.safeParse(raw);
  if (!r.success) return bad(`${kind}: ${r.error.issues.slice(0, 4).map((i) => `${i.path.join('.') || 'record'}: ${i.message}`).join('; ')}`);
  return r.data;
}

// ---- the sections of a legacy markdown body ----

/** The sections of a legacy body: the very rule that wrote them (fences of any length, `~~~`, closers without info string). */
export function splitSections(body: string): { head: string; sections: Map<string, string> } {
  const r = splitBody(body);
  return { head: r.head, sections: new Map(r.sections.map((x) => [x.name, x.text])) };
}

/** `- 2026-12-24 18:55 who: text` lines. */
export function stampedLines(s: string): { at: string | null; by: string; text: string }[] {
  const out: { at: string | null; by: string; text: string }[] = [];
  for (const l of s.split(/\r?\n/)) {
    const m = /^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) ([^:]+): (.*)$/.exec(l);
    if (m) out.push({ at: isoOf(m[1]), by: m[2]!, text: m[3]! });
    else if (l.trim() && out.length > 0) out[out.length - 1]!.text += ` ${l.trim()}`;
  }
  return out;
}

/** Report blocks: `*2026-12-24 18:55 builder-9*` then text, blocks separated by a blank line before the next `*stamp`. */
export function reportBlocks(s: string): { at: string | null; by: string; text: string }[] {
  if (!s.trim()) return [];
  return s
    .split(/\n\n(?=\*\d{4}-\d{2}-\d{2} \d{2}:\d{2} )/)
    .map((b) => {
      const m = /^\*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}) ([^*]*)\*\n\n?([\s\S]*)$/.exec(b.trim());
      return m ? { at: isoOf(m[1]), by: m[2]!.trim(), text: m[3]!.trim() } : { at: null, by: '', text: b.trim() };
    })
    .filter((b) => b.text);
}

// ---- helpers ----

async function exists(tx: Tx, label: string, id: string): Promise<boolean> {
  return (await tx.one(`MATCH (n:${label} {id: $id}) RETURN 1 AS x`, { id })) !== null;
}

async function raiseCounter(tx: Tx, counter: 'item' | 'decision' | 'evidence', n: number): Promise<void> {
  await tx.exec(`MATCH (c:Counter {id: $c}) SET c.value = CASE WHEN c.value < toInteger($n) THEN toInteger($n) ELSE c.value END`, { c: counter, n });
}

async function nextPosition(tx: Tx, release: string): Promise<number> {
  const r = await tx.one(`MATCH (:Item)-[r:IN_RELEASE]->(:Release {id: $id}) RETURN max(r.position) AS m`, { id: release });
  return (r?.['m'] == null ? 0 : Number(r['m'])) + 1;
}

const done = (kind: string, id: string, created: boolean, ctx: Ctx, uid: string, notes: string[]): Outcome | Skipped =>
  created
    ? { action: `import.${kind}`, summary: `${ctx.by} imported ${kind} ${id}`, from: null, to: id, id, touched: [uid], message: notes.join('; ') || undefined }
    : { skipped: true, id, message: notes.length ? notes.join('; ') : `${kind} ${id} is already there` };

// ---- one function per kind ----

async function impRelease(tx: Tx, ctx: Ctx, r: z.infer<typeof ReleaseS>): Promise<Outcome | Skipped> {
  const had = await exists(tx, 'Release', r.id);
  const pos = r.position ?? ((await tx.one(`MATCH (r:Release) RETURN max(r.position) AS m`))?.['m'] as number | null | undefined) ?? 0;
  await tx.exec(
    `MERGE (n:Release:Record {id: $id}) ON CREATE SET n.uid = 'release:' + $id, n.title = $title, n.status = $status, n.note = $note, n.position = toFloat($pos)`,
    { id: r.id, title: r.title, status: r.status, note: r.note, pos: r.position ?? Number(pos) + 1 },
  );
  return done('release', r.id, !had, ctx, `release:${r.id}`, []);
}

async function impItem(tx: Tx, ctx: Ctx, i: z.infer<typeof ItemS>): Promise<Outcome | Skipped> {
  const had = await exists(tx, 'Item', i.id);
  const rel = await exists(tx, 'Release', i.release);
  if (!rel) return bad(`item ${i.id}: unknown release "${i.release}" (import the releases first)`);
  await tx.exec(
    `MERGE (n:Item:Record {id: $id}) ON CREATE SET n.uid = 'item:' + $id, n.title = $title, n.description = $body, n.status = $status, n.group = $group,
       n.created = CASE WHEN $created IS NULL THEN null ELSE datetime($created) END, n.updated = CASE WHEN $created IS NULL THEN null ELSE datetime($created) END,
       n.archived = $archived`,
    { id: i.id, title: i.title.trim(), body: i.body.trim(), status: i.status, group: (await isRetired(tx)) ? null : i.group.trim(), created: isoOf(i.created), archived: i.archived_flag },
  );
  await raiseCounter(tx, 'item', Number(i.id.slice(2)));
  const pos = i.position ?? (await nextPosition(tx, i.release));
  await tx.exec(
    `MATCH (n:Item {id: $id}), (r:Release {id: $rel}) WHERE NOT (n)-[:IN_RELEASE]->() CREATE (n)-[:IN_RELEASE {position: toFloat($pos), since: CASE WHEN $at IS NULL THEN null ELSE datetime($at) END}]->(r)`,
    { id: i.id, rel: i.release, pos, at: isoOf(i.created) },
  );
  const notes: string[] = [];
  for (const b of i.bugs) {
    const ok = await tx.one(`MATCH (n:Item {id: $id}), (b:Bug {id: $b}) MERGE (n)-[:COVERS]->(b) RETURN 1 AS x`, { id: i.id, b });
    if (!ok) notes.push(`bug ${b} not in the graph yet`);
  }
  for (const d of i.decisions) {
    const ok = await tx.one(`MATCH (n:Item {id: $id}), (d:Decision {id: $d}) MERGE (d)-[:ABOUT]->(n) RETURN 1 AS x`, { id: i.id, d });
    if (!ok) notes.push(`decision ${d} not in the graph yet`);
  }
  return done('item', i.id, !had, ctx, `item:${i.id}`, notes);
}

async function impWork(tx: Tx, ctx: Ctx, w: z.infer<typeof WorkS>): Promise<Outcome | Skipped> {
  const had = await exists(tx, 'Work', w.id);
  if (!(await exists(tx, 'Release', w.release))) return bad(`work ${w.id}: unknown release "${w.release}" (import the releases first)`);
  const { head, sections } = splitSections(w.body);
  void head;
  const upd = isoOf(w.updated);
  await tx.exec(
    `MERGE (n:Work:Record {id: $id}) ON CREATE SET n.uid = 'work:' + $id, n.title = $title, n.stage = $stage, n.state = $state,
       n.waitingOn = CASE WHEN $on = '' THEN null ELSE $on END, n.waitingNote = CASE WHEN $note = '' THEN null ELSE $note END,
       n.model = CASE WHEN $model = '' THEN null ELSE $model END, n.brief = $brief, n.plan = $plan, n.next = $next,
       n.updated = CASE WHEN $upd IS NULL THEN null ELSE datetime($upd) END, n.archived = $archived`,
    {
      id: w.id, title: w.title.trim(), stage: w.stage, state: w.state, on: w.waiting_on, note: w.waiting_note, model: w.model,
      brief: sections.get('Brief') || null, plan: sections.get('Plan') || null, next: sections.get('Next step') || null, upd, archived: w.archived_flag,
    },
  );
  await tx.exec(
    `MATCH (n:Work {id: $id}), (s:Stage {id: $stage})
     OPTIONAL MATCH (n)-[a:AT_STAGE]->() WITH n, s, count(a) AS c WHERE c = 0
     CREATE (n)-[:AT_STAGE {since: CASE WHEN $upd IS NULL THEN null ELSE datetime($upd) END}]->(s)`,
    { id: w.id, stage: w.stage, upd },
  );
  // round 3 (an older migration retired it): the stored release is no longer written, the release is the item's
  if (!(await isRetired(tx))) await tx.exec(`MATCH (n:Work {id: $id}), (r:Release {id: $rel}) MERGE (n)-[:FOR_RELEASE]->(r)`, { id: w.id, rel: w.release });
  const notes: string[] = [];
  if (w.item) {
    const ok = await tx.one(`MATCH (n:Work {id: $id}), (i:Item {id: $i}) MERGE (n)-[:BUILDS]->(i) RETURN 1 AS x`, { id: w.id, i: w.item });
    if (!ok) notes.push(`item ${w.item} not in the graph yet`);
  }
  if (w.agent) {
    await tx.exec(`MATCH (n:Work {id: $id}) MERGE (a:Agent {id: $a}) SET a.model = coalesce(a.model, CASE WHEN $model = '' THEN null ELSE $model END) MERGE (n)-[r:WORKED_BY]->(a) ON CREATE SET r.since = CASE WHEN $upd IS NULL THEN null ELSE datetime($upd) END`, { id: w.id, a: w.agent, model: w.model, upd });
  }
  if (w.branch) await tx.exec(`MATCH (n:Work {id: $id}) MERGE (b:Branch {id: $b}) MERGE (n)-[:ON_BRANCH]->(b)`, { id: w.id, b: w.branch });
  if (w.worktree) await tx.exec(`MATCH (n:Work {id: $id}) MERGE (t:Worktree {id: $t}) ON CREATE SET t.reference = false MERGE (n)-[:IN_WORKTREE]->(t)`, { id: w.id, t: w.worktree });
  for (const c of w.checks) {
    await tx.exec(
      `MATCH (n:Work {id: $id}) MERGE (c:Check {id: $cid}) ON CREATE SET c.name = $name, c.result = $result, c.note = $note, c.at = CASE WHEN $at IS NULL THEN null ELSE datetime($at) END
       MERGE (c)-[:RAN_FOR]->(n)`,
      { id: w.id, cid: `${w.id}#${c.name}`, name: c.name, result: c.result, note: c.note, at: isoOf(c.at) },
    );
  }
  for (const [k, r] of w.reviews.entries()) {
    await tx.exec(
      `MATCH (n:Work {id: $id}) MERGE (r:Review {id: $rid}) ON CREATE SET r.kind = $kind, r.verdict = $verdict, r.file = $file, r.at = CASE WHEN $at IS NULL THEN null ELSE datetime($at) END
       MERGE (r)-[:REVIEWED]->(n)`,
      { id: w.id, rid: `RV-${w.id}-${k + 1}`, kind: r.kind, verdict: r.verdict, file: r.file, at: isoOf(r.at) },
    );
  }
  const notesToMake: { id: string; kind: string; at: string | null; by: string; text: string }[] = [];
  const dev = sections.get('Deviations for the owner');
  if (dev) notesToMake.push({ id: `NT-${w.id}-deviation`, kind: 'deviation', at: upd, by: w.agent, text: dev });
  for (const [k, b] of reportBlocks(sections.get('Reports') ?? '').entries()) notesToMake.push({ id: `NT-${w.id}-report-${k + 1}`, kind: 'report', at: b.at, by: b.by, text: b.text });
  for (const [k, l] of stampedLines(sections.get('Log') ?? '').entries()) notesToMake.push({ id: `NT-${w.id}-log-${k + 1}`, kind: 'log', at: l.at, by: l.by, text: l.text });
  for (const nn of notesToMake) {
    await tx.exec(
      `MATCH (n:Work {id: $id}) MERGE (x:Note {id: $nid}) ON CREATE SET x.kind = $kind, x.text = $text, x.by = $by, x.at = CASE WHEN $at IS NULL THEN null ELSE datetime($at) END
       MERGE (x)-[:NOTE_ON]->(n)`,
      { id: w.id, nid: nn.id, kind: nn.kind, text: nn.text, by: nn.by, at: nn.at },
    );
  }
  for (const [k, c] of stampedLines(sections.get('Comments') ?? '').entries()) {
    await tx.exec(
      `MATCH (n:Work {id: $id}) MERGE (x:Comment {id: $cid}) ON CREATE SET x:Record, x.uid = 'comment:' + $cid, x.text = $text, x.by = $by, x.at = datetime($at)
       MERGE (x)-[:COMMENT_ON]->(n)`,
      { id: w.id, cid: `CM-${w.id}-${k + 1}`, text: c.text, by: c.by, at: c.at ?? upd ?? ctx.now },
    );
  }
  for (const b of w.bugs) {
    const ok = await tx.one(`MATCH (n:Work {id: $id}), (b:Bug {id: $b}) MERGE (b)-[:FOUND_BY]->(n) RETURN 1 AS x`, { id: w.id, b });
    if (!ok) notes.push(`bug ${b} not in the graph yet`);
  }
  return done('work', w.id, !had, ctx, `work:${w.id}`, notes);
}

async function impDecision(tx: Tx, ctx: Ctx, d: z.infer<typeof DecisionS>): Promise<Outcome | Skipped> {
  const had = await exists(tx, 'Decision', d.id);
  const { head, sections } = splitSections(d.body);
  const at = isoOf(d.answered_at);
  await tx.exec(
    `MERGE (n:Decision:Record {id: $id}) ON CREATE SET n.uid = 'decision:' + $id, n.title = $title, n.status = $status, n.context = $context,
       n.answer = $answer, n.answerNote = $note, n.answeredAt = CASE WHEN $at IS NULL THEN null ELSE datetime($at) END,
       n.d = CASE WHEN $d = '' THEN null ELSE $d END, n.archived = $archived, n.history = $history`,
    { id: d.id, title: d.title.trim(), status: d.status, context: head, answer: d.answer, note: d.answer_note, at, d: d.d, archived: d.archived_flag, history: sections.get('History') || null },
  );
  const num = Number(d.id.slice(1));
  await raiseCounter(tx, 'decision', num);
  for (const [k, o] of d.options.entries()) {
    await tx.exec(
      `MATCH (n:Decision {id: $id}) MERGE (o:Option:Record {id: $oid}) ON CREATE SET o.uid = 'option:' + $oid, o.key = $key, o.text = $text, o.position = toInteger($pos)
       MERGE (o)-[:OF]->(n)`,
      { id: d.id, oid: `${d.id}/${o.key}`, key: o.key, text: o.text, pos: k + 1 },
    );
  }
  const notes: string[] = [];
  if (d.recommendation) {
    const ok = await tx.one(`MATCH (n:Decision {id: $id}), (o:Option {id: $oid}) MERGE (n)-[:RECOMMENDS]->(o) RETURN 1 AS x`, { id: d.id, oid: `${d.id}/${d.recommendation}` });
    if (!ok) notes.push(`recommendation ${d.recommendation} is not an option`);
  }
  if (d.status === 'answered' && d.answer) {
    const ok = await tx.one(
      `MATCH (n:Decision {id: $id}), (o:Option {id: $oid}) MERGE (n)-[r:ANSWERED_WITH]->(o) ON CREATE SET r.at = CASE WHEN $at IS NULL THEN null ELSE datetime($at) END RETURN 1 AS x`,
      { id: d.id, oid: `${d.id}/${d.answer}`, at },
    );
    if (!ok) notes.push(`answer ${d.answer} is not an option`);
  }
  for (const a of d.about) {
    const ref = await resolve(tx, a).catch(() => null);
    if (ref && (ref.kind === 'work' || ref.kind === 'item' || ref.kind === 'bug')) await tx.exec(`MATCH (n:Decision {id: $id}), (t:Record {uid: $uid}) MERGE (n)-[:ABOUT]->(t)`, { id: d.id, uid: ref.uid });
    else notes.push(`about ${a} not in the graph yet`);
  }
  if (d.release) await tx.exec(`MATCH (n:Decision {id: $id}), (r:Release {id: $r}) MERGE (n)-[:CONCERNS]->(r)`, { id: d.id, r: d.release });
  for (const [k, c] of stampedLines(sections.get('Comments') ?? '').entries()) {
    await tx.exec(
      `MATCH (n:Decision {id: $id}) MERGE (x:Comment {id: $cid}) ON CREATE SET x:Record, x.uid = 'comment:' + $cid, x.text = $text, x.by = $by, x.at = datetime($at) MERGE (x)-[:COMMENT_ON]->(n)`,
      { id: d.id, cid: `CM-${d.id}-${k + 1}`, text: c.text, by: c.by, at: c.at ?? at ?? ctx.now },
    );
  }
  return done('decision', d.id, !had, ctx, `decision:${d.id}`, notes);
}

async function impOverlay(tx: Tx, ctx: Ctx, o: z.infer<typeof OverlayS>): Promise<Outcome | Skipped> {
  const had = await exists(tx, 'Bug', o.id);
  const at = isoOf(o.at);
  // A bug the sync has not read yet gets a placeholder that the sync completes (it carries `stub: true` until then).
  await ensureBug(tx, o.id);
  let created = !had;
  if (o.severity) {
    const r = await tx.one(
      `MATCH (b:Bug {id: $id}) WHERE b.ownerSeverity IS NULL
       SET b.ownerSeverity = $s, b.ownerReason = $reason, b.ownerSeverityAt = CASE WHEN $at IS NULL THEN null ELSE datetime($at) END RETURN 1 AS x`,
      { id: o.id, s: o.severity, reason: o.reason, at },
    );
    if (r) created = true;
  }
  for (const [k, c] of o.comments.entries()) {
    const r = await tx.one(
      `MATCH (b:Bug {id: $id}) MERGE (x:Comment {id: $cid}) ON CREATE SET x:Record, x.uid = 'comment:' + $cid, x.text = $text, x.by = $by, x.at = datetime($at)
       MERGE (x)-[:COMMENT_ON]->(b) RETURN 1 AS x`,
      { id: o.id, cid: `CM-${o.id}-${k + 1}`, text: c.text, by: c.by || 'owner', at: isoOf(c.at) ?? at ?? ctx.now },
    );
    void r;
  }
  await recomputeBugs(tx, [o.id]);
  return done('bug-overlay', o.id, created, ctx, `bug:${o.id}`, []);
}

async function impOrder(tx: Tx, ctx: Ctx, o: z.infer<typeof OrderS>): Promise<Outcome | Skipped> {
  // The orders are copied once. A second import must not put back an order the owner has changed since.
  if (await tx.one(`MATCH (c:Change {action: 'import.order'}) RETURN 1 AS x`)) return { skipped: true, id: 'order', message: 'the owner\'s orders were imported before; not set again' };
  let n = 0;
  const done1 = async (cy: string, p: Row): Promise<void> => {
    if (await tx.one(cy, p)) n++;
  };
  for (const [i, id] of o.queue.entries()) {
    await done1(
      `MATCH (x:Record {id: $id}), (q:Queue {id: 'queue'}) WHERE x:Bug OR x:Item MERGE (x)-[r:QUEUED]->(q) ON CREATE SET r.at = datetime($now) SET r.position = toFloat($pos) RETURN 1 AS x`,
      { id, pos: i + 1, now: ctx.now },
    );
  }
  for (const [i, id] of o.backlog.entries()) {
    await done1(`MATCH (x:Record {id: $id}) WHERE x:Bug OR x:Item SET x.myOrder = toFloat($pos) RETURN 1 AS x`, { id, pos: i + 1 });
  }
  for (const [rel, ids] of Object.entries(o.roadmap)) {
    for (const [i, id] of ids.entries()) {
      await done1(`MATCH (:Item {id: $id})-[r:IN_RELEASE]->(:Release {id: $rel}) SET r.position = toFloat($pos) RETURN 1 AS x`, { id, rel, pos: i + 1 });
    }
  }
  // the orders are set, not created: they are recorded once, as the one import change
  return { action: 'import.order', summary: `${ctx.by} imported the owner's orders (${n} entries)`, from: null, to: n, id: 'order', touched: [], queue: true, message: `${n} order entries set` };
}

async function impEvidence(tx: Tx, ctx: Ctx, e: z.infer<typeof EvidenceS>): Promise<Outcome | Skipped> {
  const had = await exists(tx, 'Evidence', e.id);
  const at = isoOf(e.at);
  await tx.exec(
    `MERGE (n:Evidence:Record {id: $id}) ON CREATE SET n.uid = 'evidence:' + $id, n.file = $file, n.kind = $kind, n.title = $title, n.addedBy = $by,
       n.at = CASE WHEN $at IS NULL THEN null ELSE datetime($at) END, n.bytes = CASE WHEN $bytes IS NULL THEN null ELSE toInteger($bytes) END`,
    { id: e.id, file: e.file, kind: e.kind, title: e.title || e.file, by: e.added_by, at, bytes: e.bytes ?? null },
  );
  await raiseCounter(tx, 'evidence', Number(e.id.slice(2)));
  const notes: string[] = [];
  const targets = new Set<string>(e.links);
  for (const o of e.options) targets.add(`${o.decision}/${o.option}`);
  for (const t of targets) {
    const ref = await resolve(tx, t).catch(() => null);
    if (ref && ref.kind !== 'evidence') await tx.exec(`MATCH (n:Evidence {id: $id}), (t:Record {uid: $uid}) MERGE (n)-[:SHOWS]->(t)`, { id: e.id, uid: ref.uid });
    else notes.push(`${t} not in the graph yet`);
  }
  return done('evidence', e.id, !had, ctx, `evidence:${e.id}`, notes);
}

// ---- the three kinds that are events, not records ----

export const ACTION_OF_CMD: Record<string, string> = {
  claim: 'work.claim', stage: 'work.stage', check: 'work.check', review: 'work.review', note: 'work.note', evidence: 'evidence.add', bug: 'work.bug',
  ask: 'decision.ask', handback: 'work.handback', 'new work': 'work.new', 'new item': 'item.add', item: 'item.status', decision: 'decision.log',
};

async function touchedOf(tx: Tx, target: string): Promise<string[]> {
  if (!target) return [];
  const ref = await resolve(tx, target).catch(() => null);
  return ref ? [ref.uid] : [];
}

function importChange(app: App, caller: Caller, c: z.infer<typeof ChangeS>): Promise<Done> {
  const at = isoOf(c.at);
  if (!at) return Promise.reject(bad(`change ${c.n}: "at" is not a time`));
  return mutate(
    app,
    { by: caller.by, clientKey: `legacy:change:${c.n}` },
    async (tx): Promise<Outcome | Skipped> => {
      let undoes: string | undefined;
      if (c.action === 'undo' && typeof c.from === 'number') {
        const orig = await tx.one(`MATCH (o:Change {kind: 'owner', ownerN: toInteger($n)}) SET o.undone = true, o.pickedUpAt = coalesce(o.pickedUpAt, datetime($at)), o.pickedUpBy = coalesce(o.pickedUpBy, $by), o.pickedUpNote = coalesce(o.pickedUpNote, $note) RETURN o.id AS id`, { n: c.from, at, by: c.by, note: `undone by change ${c.n}` });
        if (orig) undoes = str(orig['id']);
      }
      return {
        action: c.action,
        summary: c.summary,
        from: c.from,
        to: c.to,
        touched: await touchedOf(tx, c.target),
        id: `owner-change-${c.n}`,
        ...(undoes ? { undoes, pickedUp: { by: c.by, note: `undo of change ${undoes}` } } : {}),
      };
    },
    { kind: 'owner', by: c.by, at, ownerN: c.n },
  );
}

function importActivity(app: App, caller: Caller, a: z.infer<typeof ActivityS>): Promise<Done> {
  const at = isoOf(a.at);
  if (!at) return Promise.reject(bad(`activity ${a.n}: "at" is not a time`));
  return mutate(
    app,
    { by: caller.by, clientKey: `legacy:activity:${a.n}` },
    async (tx): Promise<Outcome | Skipped> => ({
      action: ACTION_OF_CMD[a.cmd] ?? `activity.${a.cmd}`,
      summary: a.summary,
      from: null,
      to: null,
      touched: await touchedOf(tx, a.target),
      id: `activity-${a.n}`,
    }),
    { kind: 'agent', by: a.by, at },
  );
}

function importAck(app: App, caller: Caller, k: z.infer<typeof AckS>): Promise<Done> {
  return mutate(app, caller, async (tx, ctx): Promise<Outcome | Skipped> => {
    const r = await tx.one(
      `MATCH (c:Change {kind: 'owner', ownerN: toInteger($n)}) WHERE c.pickedUpAt IS NULL
       SET c.pickedUpAt = datetime($at), c.pickedUpBy = $by, c.pickedUpNote = $note RETURN c.id AS id`,
      { n: k.n, at: isoOf(k.at) ?? ctx.now, by: k.by || 'orchestrator', note: k.note },
    );
    return { skipped: true, id: `ack-${k.n}`, message: r ? `change ${k.n} is now picked up` : `change ${k.n}: nothing to do (not imported yet, or already picked up)` };
  });
}

/** Only `dragsilk migrate` and `dragsilk import-seed` send this `by`. It stops an agent's slip, not a hostile local process. */
export const MIGRATE_BY = 'migrate';

/**
 * Review I5: `dragsilk migrate` and `dragsilk import-seed` come in over HTTP like any script (transport `other`), so the name
 * alone does not tell the migration from a script. The kinds that write HISTORY (an owner change, an activity line, each with an
 * author and date of its own; `ack` only does what `acknowledge` lets an agent do, and is re-sent on every run) are therefore refused from there once the database holds a
 * change that was made live (an owner or agent change with no `legacy:` key). A re-run of the migration on a database the
 * owner already works in still sends the records themselves (they are idempotent); its history lines are already in the
 * graph (their `legacy:` keys), so nothing it needs is refused. Code inside the server (transport unset) is trusted.
 */
export const LIVE_DATA_MESSAGE = 'importLegacy of history (change, activity) is for a database that holds only imported records, and this one already holds changes that were made live. Nothing was imported.';
const HISTORY_KINDS: readonly string[] = ['change', 'activity'];

async function refuseOnLiveData(app: App, caller: Caller, kind: string): Promise<void> {
  if (caller.transport !== 'other' || !HISTORY_KINDS.includes(kind)) return;
  const live = await read(app, (tx) => tx.one(`MATCH (c:Change) WHERE c.kind IN ['owner', 'agent'] AND NOT coalesce(c.clientKey, '') STARTS WITH 'legacy:' RETURN count(c) AS n`));
  if (Number(live?.['n'] ?? 0) > 0) refuse(LIVE_DATA_MESSAGE);
}

export async function importLegacy(app: App, a: { kind: string; json: string; caller: Caller }): Promise<Done> {
  if (a.caller?.by?.trim() !== MIGRATE_BY) return Promise.reject(refuse('importLegacy writes old records with their own authors and dates (including the owner\'s). Only the owner\'s own migration may call it.'));
  await refuseOnLiveData(app, a.caller, a.kind);
  const kind = a.kind as ImportKind;
  if (!(KINDS as readonly string[]).includes(kind)) return Promise.reject(bad(`kind "${str(a.kind).slice(0, 30)}" is not one of: ${KINDS.join(', ')}`));
  const json = str(a.json);
  const run = <S extends z.ZodType>(schema: S, fn: (tx: Tx, ctx: Ctx, v: z.infer<S>) => Promise<Outcome | Skipped>): Promise<Done> => {
    const v = parse(schema, kind, json);
    return mutate(app, a.caller, (tx, ctx) => fn(tx, ctx, v), { kind: 'import' });
  };
  switch (kind) {
    case 'release': return run(ReleaseS, impRelease);
    case 'item': return run(ItemS, impItem);
    case 'work': return run(WorkS, impWork);
    case 'decision': return run(DecisionS, impDecision);
    case 'bug-overlay': return run(OverlayS, impOverlay);
    case 'order': return run(OrderS, impOrder);
    case 'evidence': return run(EvidenceS, impEvidence);
    case 'change': return importChange(app, a.caller, parse(ChangeS, kind, json));
    case 'ack': return importAck(app, a.caller, parse(AckS, kind, json));
    case 'activity': return importActivity(app, a.caller, parse(ActivityS, kind, json));
  }
}
