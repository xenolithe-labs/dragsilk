// The sync of the bug FILES and of the checkouts into the graph. The files stay in the bug folder (`sources.bugs.path`) of the project's repository and are
// never written; this only copies them in. A sync records a Change only when it changed something.
import { mutate, type App, type Caller, type Done, type Outcome, type Skipped } from './core.ts';
import { bad } from './errors.ts';
import { BUG_RE } from './ids.ts';
import { versionOf } from './release-names.ts';
import { sourceRepoOf } from '../profile/compile.ts';
import { SEVERITIES, recomputeBugs } from './bugs.ts';
import type { Row, Tx } from './tx.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const BUG_STATUSES = ['open', 'fixed', 'wontfix'] as const;
const WORKTREE_RE = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,199}$/;
const MAX_BUGS_PER_CALL = 2000;

export interface WorktreeInput {
  id: string;
  path?: string | null;
  reference: boolean;
  branch?: string | null;
  release?: string | null;
}

export function syncWorktrees(app: App, a: { worktrees: WorktreeInput[]; caller: Caller }): Promise<Done> {
  return mutate(
    app,
    a.caller,
    async (tx, ctx): Promise<Outcome | Skipped> => {
      const list = a.worktrees ?? [];
      if (list.length > 1000) return bad('at most 1000 worktrees in one call');
      const seen = new Set<string>();
      for (const w of list) {
        if (typeof w.id !== 'string' || !WORKTREE_RE.test(w.id)) return bad(`worktree id "${str(w.id).slice(0, 60)}" is not a plain folder name`);
        if (seen.has(w.id)) return bad(`worktree "${w.id}" is listed twice`);
        seen.add(w.id);
        if (typeof w.reference !== 'boolean') return bad(`worktree "${w.id}": "reference" must be true or false`);
      }
      // the settings name a release by its version (0.8.0): it is the release of that version in the one project that has it
      const knownRows = await tx.all(`MATCH (r:Release) RETURN r.id AS id`);
      const byName = new Map<string, string>();
      const ambiguous = new Set<string>();
      for (const r of knownRows) {
        const id = str(r['id']);
        byName.set(id, id);
        const v = versionOf(id);
        if (v !== id) {
          if (byName.has(v) && byName.get(v) !== id) ambiguous.add(v);
          else byName.set(v, id);
        }
      }
      for (const v of ambiguous) byName.delete(v);
      const known = new Set(byName.keys());
      const now = await tx.all(
        `UNWIND $ids AS id OPTIONAL MATCH (w:Worktree {id: id})
         OPTIONAL MATCH (w)-[:CHECKS_OUT]->(b:Branch) OPTIONAL MATCH (w)-[:CARRIES]->(r:Release)
         RETURN id, w IS NOT NULL AS exists, w.path AS path, w.reference AS reference, w.refOrder AS refOrder, b.id AS branch, r.id AS release`,
        { ids: list.map((w) => w.id) },
      );
      const byId = new Map(now.map((r) => [str(r['id']), r]));
      const changed: string[] = [];
      let carriesChanged = false;
      const unknownReleases: string[] = [];
      for (const [i, w] of list.entries()) {
        const cur = byId.get(w.id)!;
        const release = w.release && known.has(w.release) ? byName.get(w.release)! : '';
        if (w.release && !known.has(w.release)) unknownReleases.push(w.release);
        const want = { path: w.path ?? '', reference: w.reference, refOrder: w.reference ? i : -1, branch: w.branch ?? '', release };
        const have = { path: str(cur['path']), reference: cur['reference'] === true, refOrder: cur['refOrder'] == null ? -1 : Number(cur['refOrder']), branch: str(cur['branch']), release: str(cur['release']) };
        if (cur['exists'] === true && JSON.stringify(want) === JSON.stringify(have)) continue;
        changed.push(w.id);
        if (want.release !== have.release || want.reference !== have.reference) carriesChanged = true;
        await tx.exec(
          `MERGE (w:Worktree {id: $id}) SET w.path = $path, w.reference = $reference, w.refOrder = CASE WHEN $reference THEN toInteger($refOrder) ELSE null END
           WITH w OPTIONAL MATCH (w)-[o:CHECKS_OUT|CARRIES]->() DELETE o`,
          { id: w.id, path: want.path || null, reference: want.reference, refOrder: want.refOrder },
        );
        if (want.branch) await tx.exec(`MATCH (w:Worktree {id: $id}) MERGE (b:Branch {id: $b}) CREATE (w)-[:CHECKS_OUT]->(b)`, { id: w.id, b: want.branch });
        if (want.release) await tx.exec(`MATCH (w:Worktree {id: $id}), (r:Release {id: $r}) CREATE (w)-[:CARRIES]->(r)`, { id: w.id, r: want.release });
      }
      if (changed.length === 0) return { skipped: true, message: 'no worktree changed' };
      if (carriesChanged) await recomputeBugs(tx, null);
      const msg = `${changed.length} of ${list.length} worktrees changed${unknownReleases.length ? `; unknown releases not linked: ${[...new Set(unknownReleases)].join(', ')}` : ''}`;
      return {
        action: 'worktrees.sync',
        summary: `worktree sync: ${changed.length} changed (${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ', ...' : ''})`,
        from: null,
        to: changed.length,
        touched: [],
        message: msg,
      };
    },
    { kind: 'sync' },
  );
}

export interface BugFileInput {
  id: string;
  title: string;
  severity: string;
  status: string;
  kind?: string | null;
  area?: string | null;
  found?: string | null;
  source?: string | null;
  fixedIn?: string | null;
  text?: string | null;
  path?: string | null;
  seenIn: { worktree: string; severity: string; status: string }[];
}

const BUG_TEXT_FIELDS = ['title', 'severity', 'status', 'kind', 'area', 'found', 'source', 'fixedIn', 'text', 'path'] as const;

function checkBug(b: BugFileInput): void {
  if (typeof b.id !== 'string' || !BUG_RE.test(b.id)) bad(`"${str(b.id).slice(0, 80)}" is not a bug id`);
  if (typeof b.title !== 'string' || !b.title.trim()) bad(`${b.id}: no title`);
  if (!(SEVERITIES as readonly string[]).includes(b.severity)) bad(`${b.id}: severity "${str(b.severity).slice(0, 20)}" is not valid`);
  if (!(BUG_STATUSES as readonly string[]).includes(b.status)) bad(`${b.id}: status "${str(b.status).slice(0, 20)}" is not valid`);
  const seen = new Set<string>();
  for (const s of b.seenIn ?? []) {
    if (typeof s.worktree !== 'string' || !WORKTREE_RE.test(s.worktree)) bad(`${b.id}: worktree "${str(s.worktree).slice(0, 60)}" is not a plain folder name`);
    if (!(SEVERITIES as readonly string[]).includes(s.severity)) bad(`${b.id}: severity "${str(s.severity).slice(0, 20)}" in ${s.worktree} is not valid`);
    if (!(BUG_STATUSES as readonly string[]).includes(s.status)) bad(`${b.id}: status "${str(s.status).slice(0, 20)}" in ${s.worktree} is not valid`);
    if (seen.has(s.worktree)) bad(`${b.id}: worktree ${s.worktree} is listed twice`);
    seen.add(s.worktree);
  }
}

const seenKey = (s: { worktree: string; severity: string; status: string }): string => `${s.worktree}|${s.severity}|${s.status}`;

export function syncBugs(app: App, a: { bugs: BugFileInput[]; run: string; complete?: boolean | null; problems?: string[] | null; caller: Caller }): Promise<Done> {
  return mutate(
    app,
    a.caller,
    async (tx, ctx): Promise<Outcome | Skipped> => {
      const bugs = a.bugs ?? [];
      if (typeof a.run !== 'string' || !a.run.trim() || a.run.length > 100) return bad('"run" must name this sync run (1 to 100 characters)');
      if (bugs.length > MAX_BUGS_PER_CALL) return bad(`at most ${MAX_BUGS_PER_CALL} bugs in one call`);
      const ids = new Set<string>();
      for (const b of bugs) {
        checkBug(b);
        if (ids.has(b.id)) return bad(`${b.id} is listed twice in this call`);
        ids.add(b.id);
      }
      const now = await tx.all(
        `UNWIND $ids AS id OPTIONAL MATCH (b:Bug {id: id})
         OPTIONAL MATCH (b)-[s:SEEN_IN]->(w:Worktree)
         RETURN id, b IS NOT NULL AS exists, properties(b) AS p, collect(CASE WHEN w IS NULL THEN null ELSE w.id + '|' + s.severity + '|' + s.status END) AS seen`,
        { ids: [...ids] },
      );
      const byId = new Map(now.map((r) => [str(r['id']), r]));
      const created: string[] = [];
      const changed: string[] = [];
      for (const b of bugs) {
        const cur = byId.get(b.id)!;
        const p = (cur['p'] as Row | null) ?? {};
        const want: Row = {
          title: b.title.trim(),
          severity: b.severity,
          status: b.status,
          kind: b.kind ?? '',
          area: b.area ?? '',
          found: b.found ?? '',
          source: b.source ?? '',
          fixedIn: b.fixedIn ?? '',
          text: b.text ?? '',
          path: b.path ?? '',
        };
        const exists = cur['exists'] === true;
        const same =
          exists &&
          p['stub'] !== true &&
          coalesceGone(p) === false &&
          BUG_TEXT_FIELDS.every((k) => str(p[k]) === str(want[k])) &&
          JSON.stringify([...(b.seenIn ?? []).map(seenKey)].sort()) === JSON.stringify([...((cur['seen'] as (string | null)[]).filter((x): x is string => x !== null))].sort());
        if (!exists) created.push(b.id);
        else if (!same) changed.push(b.id);
        if (same) continue;
        await tx.exec(
          `MERGE (b:Bug:Record {id: $id}) ON CREATE SET b.uid = 'bug:' + $id, b.effectiveSeverity = $severity, b.severityPending = false
           SET b.title = $title, b.severity = $severity, b.status = $status, b.kind = $kind, b.area = $area, b.found = $found,
               b.source = $source, b.fixedIn = $fixedIn, b.text = $text, b.path = $path, b.gone = false
           REMOVE b.stub
           WITH b OPTIONAL MATCH (b)-[s:SEEN_IN]->() DELETE s`,
          { id: b.id, ...want },
        );
        if ((b.seenIn ?? []).length > 0) {
          await tx.exec(
            `MATCH (b:Bug {id: $id}) UNWIND $seen AS s
             MERGE (w:Worktree {id: s.worktree}) ON CREATE SET w.reference = false
             CREATE (b)-[:SEEN_IN {severity: s.severity, status: s.status, at: datetime($now)}]->(w)`,
            { id: b.id, seen: b.seenIn, now: ctx.now },
          );
        }
      }
      // a bug is of the project of the repository whose bug folder it was read from (round 5): mechanical, no Change row of its own
      await tx.exec(`UNWIND $ids AS id MATCH (b:Bug {id: id}) WHERE NOT (b)-[:OF_PROJECT]->() MATCH (p:Project {id: $project}) MERGE (b)-[:OF_PROJECT]->(p)`, { ids: [...ids], project: bugProject(app) });
      // every bug of this call was seen in this run
      await tx.exec(`UNWIND $ids AS id MATCH (b:Bug {id: id}) SET b.syncRun = $run, b.syncedAt = datetime($now)`, { ids: [...ids], run: a.run, now: ctx.now });
      const touchedIds = [...created, ...changed];
      let gone: string[] = [];
      if (a.complete === true) {
        gone = (
          await tx.all(
            `MATCH (b:Bug) WHERE (b.syncRun IS NULL OR b.syncRun <> $run) AND coalesce(b.gone, false) = false SET b.gone = true RETURN b.id AS id`,
            { run: a.run },
          )
        ).map((r) => str(r['id']));
        await tx.exec(
          `MATCH (m:Meta {id: 'meta'}) SET m.bugSyncAt = datetime($now), m.bugSyncProblems = $problems`,
          { now: ctx.now, problems: (a.problems ?? []).slice(0, 200).map((p) => str(p).slice(0, 300)) },
        );
      }
      await recomputeBugs(tx, [...touchedIds, ...gone]);
      const message = `${bugs.length} checked, ${created.length} new, ${changed.length} changed${a.complete === true ? `, ${gone.length} gone` : ''}`;
      if (touchedIds.length === 0 && gone.length === 0) return { skipped: true, id: a.run, message };
      return {
        action: 'bug.sync',
        summary: `bug sync: ${created.length} new, ${changed.length} changed${a.complete === true ? `, ${gone.length} gone` : ''}`,
        from: null,
        to: { new: created.length, changed: changed.length, gone: gone.length },
        id: a.run,
        message,
        touched: [...touchedIds, ...gone].map((id) => `bug:${id}`),
      };
    },
    { kind: 'sync' },
  );
}

function coalesceGone(p: Row): boolean {
  return p['gone'] === true;
}
export type { Tx };

/**
 * The project of the profile that owns `sources.bugs`: a bug belongs to the project whose repository it was read from. A config built in
 * memory with no profiles (tests) keeps the old answer: that repository's project, else `default_project`.
 */
export function bugProject(app: App): string | null {
  const fromRepo = sourceRepoOf(app, 'bugs')?.project ?? null;
  if (app.profiles && app.profiles.length > 0) return fromRepo;
  return fromRepo ?? app.config.default_project ?? null;
}
