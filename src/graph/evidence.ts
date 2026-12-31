// Evidence (a picture, a recording or a report on disk) and comments. The FILE is put in data/evidence/files by the
// upload endpoint or by `dragsilk`; these functions record it and what it shows.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { mutate, oneOf, optText, reqText, type App, type Caller, type Done, type Outcome, type Skipped } from './core.ts';
import { bad, refuse } from './errors.ts';
import { BUG_RE, EVIDENCE_RE, OPTION_KEY_RE, resolve, resolveAs, type Ref } from './ids.ts';
import { ensureBug } from './bugs.ts';
import type { Tx } from './tx.ts';

export const EVIDENCE_KINDS = ['picture', 'video', 'report', 'other'] as const;
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/;
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

/** A stored file name: one plain segment, no dots in a row, no slash. */
export function plainFileName(file: string): boolean {
  return FILE_RE.test(file) && !file.includes('..');
}

/**
 * The records an evidence record shows. An option id (W140/a) also shows its decision; `option` (a key) names an
 * option of the one decision among the links.
 */
async function targetsOf(tx: Tx, links: string[], option: string | null | undefined): Promise<Ref[]> {
  if (links.length > 2000) return bad('"links" holds too many ids (at most 2000)');
  const out = new Map<string, Ref>();
  const add = (r: Ref): void => void out.set(r.uid, r);
  for (const l of links) {
    // An agent attaches a picture to a bug it has just written to a file in its own worktree: the sync has not read the
    // file yet, so the bug gets a placeholder that the next sync completes (as `dragsilk bug` does).
    if (typeof l === 'string' && BUG_RE.test(l.trim())) await ensureBug(tx, l.trim());
    const r = await resolve(tx, l, 'links');
    if (r.kind === 'evidence') return bad(`"${r.id}" is evidence: evidence links to records, not to other evidence`);
    add(r);
    if (r.kind === 'option') add(await resolve(tx, r.id.slice(0, r.id.indexOf('/')), 'links'));
  }
  if (option != null && option !== '') {
    if (!OPTION_KEY_RE.test(option)) return bad(`"option" "${option.slice(0, 40)}" is not an option key`);
    const decisions = [...out.values()].filter((r) => r.kind === 'decision');
    if (decisions.length !== 1) return bad('an option picture needs exactly one decision among "links" (the one the option belongs to)');
    const opt = await tx.one(`MATCH (o:Option {id: $id}) RETURN o.id AS id`, { id: `${decisions[0]!.id}/${option}` });
    if (!opt) {
      const keys = await tx.all(`MATCH (o:Option)-[:OF]->(:Decision {id: $id}) RETURN o.key AS k ORDER BY o.position`, { id: decisions[0]!.id });
      return bad(`${decisions[0]!.id} has no option "${option}" (options: ${keys.map((k) => str(k['k'])).join(', ') || 'none'})`);
    }
    add({ kind: 'option', id: `${decisions[0]!.id}/${option}`, uid: `option:${decisions[0]!.id}/${option}` });
  }
  return [...out.values()];
}

const showLabel = (r: Ref): string => r.id;

async function nextEvidenceId(tx: Tx): Promise<string> {
  const r = await tx.one(`MATCH (c:Counter {id: 'evidence'}) SET c.value = c.value + 1 RETURN c.value AS v`);
  return `E-${String(r?.['v']).padStart(4, '0')}`;
}

export const PICTURE_ROLES = ['before', 'after'] as const;

/** A picture's role (before | after) on the bugs it shows; null/undefined = none. */
function roleOf(v: unknown): 'before' | 'after' | null {
  if (v == null || v === '') return null;
  return oneOf(v, PICTURE_ROLES, 'role');
}

async function showEdges(tx: Tx, evidenceId: string, uids: string[], role: string | null = null): Promise<void> {
  if (uids.length === 0) return;
  await tx.exec(`MATCH (e:Evidence {id: $id}) UNWIND $uids AS u MATCH (t:Record {uid: u}) MERGE (e)-[s:SHOWS]->(t) FOREACH (_ IN CASE WHEN $role IS NOT NULL AND t:Bug THEN [1] ELSE [] END | SET s.role = $role)`, { id: evidenceId, uids, role });
}

export function addEvidence(
  app: App,
  a: { id?: string | null; file: string; kind: string; title?: string | null; bytes?: number | null; links: string[]; option?: string | null; role?: string | null; caller: Caller },
): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    const role = roleOf(a.role);
    const file = typeof a.file === 'string' ? a.file : '';
    if (!plainFileName(file)) return bad(`"file" "${file.slice(0, 80)}" is not a plain file name (letters, digits, dot, dash, underscore; no slash)`);
    const kind = oneOf(a.kind, EVIDENCE_KINDS, 'kind');
    if (app.evidenceDir && !existsSync(join(app.evidenceDir, file))) return bad(`the file "${file}" is not in the evidence folder`);
    const targets = await targetsOf(tx, a.links ?? [], a.option);
    const title = (optText(a.title, 'title', 500) ?? '').trim() || file;
    if (a.bytes != null && (!Number.isInteger(a.bytes) || a.bytes < 0)) return bad('"bytes" must be a whole number');
    let id: string;
    if (a.id) {
      if (!EVIDENCE_RE.test(a.id)) return bad(`"id" "${String(a.id).slice(0, 40)}" is not an evidence id (E-0001)`);
      if (await tx.one(`MATCH (e:Evidence {id: $id}) RETURN 1 AS x`, { id: a.id })) return refuse(`evidence ${a.id} already exists`);
      id = a.id;
      await tx.exec(`MATCH (c:Counter {id: 'evidence'}) SET c.value = CASE WHEN c.value < toInteger($n) THEN toInteger($n) ELSE c.value END`, { n: Number(id.slice(2)) });
    } else id = await nextEvidenceId(tx);
    await tx.exec(
      `CREATE (e:Evidence:Record {id: $id, uid: $uid, file: $file, kind: $kind, title: $title, at: datetime($now), addedBy: $by})
       SET e.bytes = CASE WHEN $bytes IS NULL THEN null ELSE toInteger($bytes) END`,
      { id, uid: `evidence:${id}`, file, kind, title, bytes: a.bytes ?? null, now: ctx.now, by: ctx.by },
    );
    if (role !== null && !targets.some((t) => t.kind === 'bug')) return bad('a picture role (before or after) goes with a picture of a bug');
    await showEdges(tx, id, targets.map((t) => t.uid), role);
    return {
      action: 'evidence.add',
      summary: `${ctx.by} added evidence ${id} "${title}"${targets.length ? ` to ${targets.map(showLabel).join(', ')}` : ''}`,
      from: null,
      to: { links: targets.map(showLabel), file },
      id,
      touched: [`evidence:${id}`, ...targets.map((t) => t.uid)],
    };
  });
}

async function shownNow(tx: Tx, id: string): Promise<Ref[]> {
  const rows = await tx.all(`MATCH (:Evidence {id: $id})-[:SHOWS]->(t:Record) RETURN t.uid AS uid, t.id AS id`, { id });
  return rows.map((r) => {
    const uid = str(r['uid']);
    return { kind: uid.slice(0, uid.indexOf(':')) as Ref['kind'], id: str(r['id']), uid };
  });
}

export function editEvidence(app: App, a: { id: string; title?: string | null; links?: string[] | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    const ev = await resolveAs(tx, a.id, ['evidence'], 'id');
    const cur = (await tx.one(`MATCH (e:Evidence {id: $id}) RETURN e.title AS title`, { id: ev.id }))!;
    const from: Record<string, unknown> = {};
    const to: Record<string, unknown> = {};
    const title = a.title == null ? null : a.title.trim();
    if (title !== null && title !== str(cur['title'])) {
      from['title'] = str(cur['title']);
      to['title'] = title;
    }
    const before = await shownNow(tx, ev.id);
    let after = before;
    if (a.links != null) {
      after = await targetsOf(tx, a.links, null);
      const b = before.map((r) => r.uid).sort();
      const c = after.map((r) => r.uid).sort();
      if (JSON.stringify(b) !== JSON.stringify(c)) {
        from['links'] = before.map(showLabel);
        to['links'] = after.map(showLabel);
      }
    }
    if (Object.keys(to).length === 0) return refuse('nothing to change');
    if (to['title'] !== undefined) await tx.exec(`MATCH (e:Evidence {id: $id}) SET e.title = $t`, { id: ev.id, t: title });
    if (to['links'] !== undefined) {
      await tx.exec(`MATCH (:Evidence {id: $id})-[r:SHOWS]->() DELETE r`, { id: ev.id });
      await showEdges(tx, ev.id, after.map((r) => r.uid));
    }
    const touchedLinks = to['links'] !== undefined ? [...before, ...after].map((r) => r.uid) : [];
    return {
      action: 'evidence.edit',
      summary: `${ctx.by} changed ${Object.keys(to).join(' and ')} of evidence ${ev.id}`,
      from,
      to,
      touched: [ev.uid, ...touchedLinks],
      // the owner can take a move, a link change or a rename back until it is picked up
      undo: ctx.isOwner ? { t: 'evidence', id: ev.id, title: to['title'] !== undefined ? str(cur['title']) : null, links: to['links'] !== undefined ? before.map((r) => r.uid) : null } : undefined,
    };
  });
}

/** Undo of `editEvidence`: the old title and the old set of shown records, as they were. */
export async function undoEvidence(tx: Tx, u: { id: string; title: string | null; links: string[] | null }): Promise<string[]> {
  const now = await shownNow(tx, u.id);
  if (u.title !== null) await tx.exec(`MATCH (e:Evidence {id: $id}) SET e.title = $t`, { id: u.id, t: u.title });
  if (u.links !== null) {
    await tx.exec(`MATCH (:Evidence {id: $id})-[r:SHOWS]->() DELETE r`, { id: u.id });
    await showEdges(tx, u.id, u.links);
  }
  return [`evidence:${u.id}`, ...now.map((r) => r.uid), ...(u.links ?? [])];
}

function linkOp(on: boolean) {
  return (app: App, a: { id: string; targets: string[]; role?: string | null; caller: Caller }): Promise<Done> =>
    mutate(app, a.caller, async (tx, ctx): Promise<Outcome | Skipped> => {
      const role = roleOf(a.role);
      const ev = await resolveAs(tx, a.id, ['evidence'], 'id');
      const targets = await targetsOf(tx, a.targets ?? [], null);
      if (targets.length === 0) return bad('"targets" must name at least one record');
      const have = new Set((await shownNow(tx, ev.id)).map((r) => r.uid));
      const changed: Ref[] = [];
      for (const t of targets) if (on !== have.has(t.uid) || (on && role !== null && t.kind === 'bug')) changed.push(t);
      if (on === false) {
        // taking a decision off also takes its option pictures off
        for (const t of targets) {
          if (t.kind === 'decision') {
            for (const u of have) if (u.startsWith(`option:${t.id}/`) && !changed.some((c) => c.uid === u)) changed.push({ kind: 'option', id: u.slice(7), uid: u });
          }
        }
      }
      if (changed.length === 0) return { skipped: true, id: ev.id, message: `${ev.id} is ${on ? 'already linked to' : 'not linked to'} ${targets.map(showLabel).join(', ')}` };
      if (on) await showEdges(tx, ev.id, changed.map((r) => r.uid), role);
      else await tx.exec(`MATCH (:Evidence {id: $id})-[r:SHOWS]->(t:Record) WHERE t.uid IN $uids DELETE r`, { id: ev.id, uids: changed.map((r) => r.uid) });
      return {
        action: on ? 'evidence.link' : 'evidence.unlink',
        summary: `${ctx.by} ${on ? 'linked' : 'unlinked'} evidence ${ev.id} ${on ? 'to' : 'from'} ${changed.map(showLabel).join(', ')}`,
        from: on ? null : changed.map(showLabel),
        to: on ? changed.map(showLabel) : null,
        touched: [ev.uid, ...changed.map((r) => r.uid)],
      };
    });
}
export const linkEvidence = linkOp(true);
export const unlinkEvidence = linkOp(false);

// ───────────────────────── comments ─────────────────────────

/** Ids with a prefix (BUG-…, I-…, P-…, W…) named in a comment's text: the records it is also about (O3). Releases and slugs are offered in the composer, not linked. */
const TEXT_IDS = /(?<![A-Za-z0-9-])(BUG-\d{8}-[a-z0-9]+(?:-[a-z0-9]+)*|I-\d{3,}|P-\d{3,}|W\d+)(?![A-Za-z0-9-])/g;

const MAX_TEXT_CANDIDATES = 50;

export function comment(app: App, a: { id: string; text: string; also?: string[] | null; caller: Caller }): Promise<Done> {
  return mutate(app, a.caller, async (tx, ctx) => {
    const target = await resolveAs(tx, a.id, ['work', 'item', 'bug', 'decision', 'initiative', 'release'], 'id').catch((e: unknown) => {
      if (e instanceof Error && /is a /.test(e.message)) return bad(`cannot comment on ${String(a.id).slice(0, 80)}: comments go on work, items, initiatives, decisions, releases and bugs`);
      throw e;
    });
    const text = reqText(a.text, 'text', 20000);
    const also = a.also ?? [];
    if (also.length > 20) return bad('"also" names too many records (at most 20)');
    const person: Ref[] = [];
    for (const x of also) {
      const r = await resolve(tx, x, 'also');
      if (r.uid !== target.uid && !person.some((p) => p.uid === r.uid)) person.push(r);
    }
    const fromText: Ref[] = [];
    // only the first 50 distinct candidates are looked up: 20 000 characters of ids would otherwise cost thousands of queries inside the write lock (L5)
    for (const m of [...new Set(text.match(TEXT_IDS) ?? [])].slice(0, MAX_TEXT_CANDIDATES)) {
      const r = await resolve(tx, m, 'text').catch(() => null);
      if (r && r.uid !== target.uid && !person.some((p) => p.uid === r.uid)) fromText.push(r);
      if (fromText.length >= 20) break;
    }
    const id = `CM-${ctx.n}`;
    await tx.exec(
      `MATCH (t:Record {uid: $uid}) CREATE (c:Comment:Record {id: $id, uid: $cuid, text: $text, at: datetime($now), by: $by}) CREATE (c)-[:COMMENT_ON]->(t)`,
      { uid: target.uid, id, cuid: `comment:${id}`, text, now: ctx.now, by: ctx.by },
    );
    for (const [list, source] of [[person, 'person'], [fromText, 'text']] as const) {
      if (list.length > 0) await tx.exec(`MATCH (c:Comment {id: $id}) UNWIND $uids AS u MATCH (t:Record {uid: u}) CREATE (c)-[:ALSO_ABOUT {source: $source, by: $by, at: datetime($now)}]->(t)`, { id, uids: list.map((r) => r.uid), source, by: ctx.by, now: ctx.now });
    }
    return { action: 'comment', summary: `${ctx.by} commented on ${target.id}: ${text.length > 300 ? `${text.slice(0, 300)}...` : text}`, from: null, to: text, id, touched: [target.uid, ...person.map((r) => r.uid), ...fromText.map((r) => r.uid)] };
  });
}
