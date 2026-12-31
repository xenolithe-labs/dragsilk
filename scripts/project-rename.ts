// `pnpm project:rename --from <id> --to <id> [--title "<name>"] [--dry-run | --apply]`: give a project of an installation another id.
//
// What changes (everything that holds the project id or one of its release ids AS AN ID, by the model in src/model/model.ts):
//   graph, in ONE write transaction (nothing is written when any step would fail):
//     Project.id (and Project.title with --title)
//     Release.id and Release.uid of every release of the project: `<from>@<version>` becomes `<to>@<version>`
//     CHANGED.fromRelease and CHANGED.toRelease (the moves History shows)
//     Change.from, Change.to and Change.resultId when the WHOLE value is the project id, one of its release ids or a release uid
//     Change.undo: every whole string of the undo plan that is such an id or uid (a sentence that mentions one stays)
//     Judgement.project and Run.project (the project of a test run), Extracted.subject/object/source (record uids)
//   files, after the graph (a second --apply finishes them when the first stopped in between):
//     the profile folder `<data home>/projects/<from>/` becomes `projects/<to>/`, with `id` inside changed
//     `default_project` in the settings file, when it names the project
//   Edges (OF_PROJECT, IN_RELEASE, FOR_RELEASE, CONCERNS, GROUP_IN, HOLDS, ...) join nodes, not ids: they follow by themselves.
// What does NOT change: prose (titles, summaries, notes, comments, decision texts, option texts: they are history), repository names
// (the key of commits and files), worktree ids and paths (real folder names), work slugs and check ids that contain the word, evidence
// files, the run files and bug files in the repositories. No History row is written: the rename is not a change of the work, and a
// rename back (`--from <to> --to <from>`) gives the same graph again, byte for byte in the export.
//
// Refusals, before anything is written: the data home's server runs (its lock, or a port of its lock, port file or settings answers);
// the outbox holds calls; the database is not this data home's (the mark every bound transaction proves, src/db/ownership.ts); the
// target id is taken (a project, a release id or uid, a record with that id, the profile folder, a value the rename back would also
// turn); a release of the project does not carry the project in its id, or a release with the prefix is not the project's.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Driver } from 'neo4j-driver';
import { withRead, withWrite } from '../src/db/access.ts';
import { failureText, isDbDown, DB_DOWN_LINE } from '../src/db/driver.ts';
import { ForeignDatabase } from '../src/db/ownership.ts';
import { parseEnv, type Env } from '../src/env.ts';
import type { Tx } from '../src/graph/tx.ts';
import { PROJECT_ID } from '../src/install/project.ts';
import { SAMPLE_PROJECT } from '../src/install/sample.ts';
import { Outbox } from '../src/cli/outbox.ts';
import { connectFromEnv } from '../src/ops/connect.ts';
import { profilesDir } from '../src/profile/paths.ts';
import { lastServerPort, lockPort, runningServer } from '../src/server/lock.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const num = (v: unknown): number => Number(v ?? 0);

export interface RenameArgs {
  from: string;
  to: string;
  /** The new title of the Project node; null keeps the title. */
  title: string | null;
}

/** One property (or edge type) and how many values of it the rename turns. */
export type Counts = Record<string, number>;

export interface GraphPlan {
  /** 'todo': the project `from` is there; 'done': only `to` is (an earlier --apply renamed the graph); 'missing': neither. */
  state: 'todo' | 'done' | 'missing';
  releases: { old: string; new: string }[];
  /** What is rewritten, by `Label.property` (nodes) and `TYPE.property` (edges). */
  rewrites: Counts;
  /** Edges that join the project or its releases (they follow the nodes; listed for the operator). */
  edges: Counts;
  /** Whole values that name an old id in a property the rename leaves alone, by `Label.property`. */
  leftIds: Counts;
  /** Property values that only mention the old id in text (prose, history), by `Label.property`. */
  mentions: Counts;
  /** The numbers `dragsilk verify` shows: they are the same after the rename. */
  verify: { items: number; work: number; decisions: number; evidence: number };
  refusals: string[];
}

export interface FilePlan {
  /** Whether `projects/<from>/` is moved, `projects/<to>/project.json` gets the new id, the settings' default_project changes. */
  moveProfile: boolean;
  fixProfileId: boolean;
  defaultProject: boolean;
  refusals: string[];
}

// ───────────────────────── the graph ─────────────────────────

/** Every whole string of an undo plan that is a key of `map` becomes its value; null when nothing changed or the text is no JSON. */
export function rewriteWholeStrings(json: string, map: ReadonlyMap<string, string>): string | null {
  let changed = false;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      const n = map.get(v);
      if (n === undefined) return v;
      changed = true;
      return n;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  const out = walk(parsed);
  return changed ? JSON.stringify(out) : null;
}

/** Does any whole string of the JSON text equal a key of `set`? */
function holdsWhole(json: string, set: ReadonlySet<string>): boolean {
  let hit = false;
  const walk = (v: unknown): void => {
    if (hit) return;
    if (typeof v === 'string') hit = set.has(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === 'object') Object.values(v as Record<string, unknown>).forEach(walk);
  };
  try {
    walk(JSON.parse(json));
  } catch {
    return false;
  }
  return hit;
}

/** The pairs old -> new the history properties are rewritten with: the project id, each release id and each release uid. */
function pairsOf(a: RenameArgs, releases: { old: string; new: string }[]): [string, string][] {
  return [[a.from, a.to], ...releases.map((r): [string, string] => [r.old, r.new]), ...releases.map((r): [string, string] => [`release:${r.old}`, `release:${r.new}`])];
}

/**
 * The properties that hold an id, each with its two statements written out (labels and properties are literals, so the model guard
 * reads them; the values travel as parameters): `count` counts the values in `$vals`, `write` turns each pair `{o, n}` of `$pairs`.
 * `of`: which pairs apply. 'ids' = the project id, each release id and each release uid; 'project' = the project id; 'releases' = the
 * release ids. The order is the order of the dry run's lines.
 */
interface IdProp {
  key: string;
  of: 'ids' | 'project' | 'releases';
  count: string;
  write: string;
}
const ID_PROPS: readonly IdProp[] = [
  { key: 'Change.from', of: 'ids', count: 'MATCH (n:Change) WHERE n.from IN $vals RETURN count(n) AS c', write: 'UNWIND $pairs AS m MATCH (x:Change) WHERE x.from = m.o SET x.from = m.n' },
  { key: 'Change.to', of: 'ids', count: 'MATCH (n:Change) WHERE n.to IN $vals RETURN count(n) AS c', write: 'UNWIND $pairs AS m MATCH (x:Change) WHERE x.to = m.o SET x.to = m.n' },
  { key: 'Change.resultId', of: 'ids', count: 'MATCH (n:Change) WHERE n.resultId IN $vals RETURN count(n) AS c', write: 'UNWIND $pairs AS m MATCH (x:Change) WHERE x.resultId = m.o SET x.resultId = m.n' },
  { key: 'Extracted.subject', of: 'ids', count: 'MATCH (n:Extracted) WHERE n.subject IN $vals RETURN count(n) AS c', write: 'UNWIND $pairs AS m MATCH (x:Extracted) WHERE x.subject = m.o SET x.subject = m.n' },
  { key: 'Extracted.object', of: 'ids', count: 'MATCH (n:Extracted) WHERE n.object IN $vals RETURN count(n) AS c', write: 'UNWIND $pairs AS m MATCH (x:Extracted) WHERE x.object = m.o SET x.object = m.n' },
  { key: 'Extracted.source', of: 'ids', count: 'MATCH (n:Extracted) WHERE n.source IN $vals RETURN count(n) AS c', write: 'UNWIND $pairs AS m MATCH (x:Extracted) WHERE x.source = m.o SET x.source = m.n' },
  { key: 'Judgement.project', of: 'project', count: 'MATCH (n:Judgement) WHERE n.project IN $vals RETURN count(n) AS c', write: 'UNWIND $pairs AS m MATCH (x:Judgement) WHERE x.project = m.o SET x.project = m.n' },
  { key: 'Run.project', of: 'project', count: 'MATCH (n:Run) WHERE n.project IN $vals RETURN count(n) AS c', write: 'UNWIND $pairs AS m MATCH (x:Run) WHERE x.project = m.o SET x.project = m.n' },
  { key: 'CHANGED.fromRelease', of: 'releases', count: 'MATCH ()-[e:CHANGED]->() WHERE e.fromRelease IN $vals RETURN count(e) AS c', write: 'UNWIND $pairs AS m MATCH ()-[e:CHANGED]->() WHERE e.fromRelease = m.o SET e.fromRelease = m.n' },
  { key: 'CHANGED.toRelease', of: 'releases', count: 'MATCH ()-[e:CHANGED]->() WHERE e.toRelease IN $vals RETURN count(e) AS c', write: 'UNWIND $pairs AS m MATCH ()-[e:CHANGED]->() WHERE e.toRelease = m.o SET e.toRelease = m.n' },
];
/** The pairs of one kind of property. */
function pairsFor(of: IdProp['of'], a: RenameArgs, releases: { old: string; new: string }[]): [string, string][] {
  if (of === 'project') return [[a.from, a.to]];
  if (of === 'releases') return releases.map((r): [string, string] => [r.old, r.new]);
  return pairsOf(a, releases);
}
/** What the rename writes, so the scan of what is left can skip it. */
const REWRITTEN = new Set(['Project.id', 'Release.id', 'Release.uid', 'Change.undo', ...ID_PROPS.map((x) => x.key)]);

/** The plan of the graph part, read in the given transaction (a read one for the dry run, the write one itself for --apply). */
export async function planGraph(tx: Tx, a: RenameArgs): Promise<GraphPlan> {
  const refusals: string[] = [];
  const has = async (id: string): Promise<boolean> => (await tx.one(`MATCH (p:Project {id: $id}) RETURN 1 AS x`, { id })) !== null;
  const fromThere = await has(a.from);
  const toThere = await has(a.to);
  const verifyRow = await tx.one(
    `CALL { MATCH (n:Item) RETURN count(n) AS items } CALL { MATCH (n:Work) RETURN count(n) AS work } CALL { MATCH (n:Decision) RETURN count(n) AS decisions } CALL { MATCH (n:Evidence) RETURN count(n) AS evidence } RETURN items, work, decisions, evidence`,
  );
  const verify = { items: num(verifyRow?.['items']), work: num(verifyRow?.['work']), decisions: num(verifyRow?.['decisions']), evidence: num(verifyRow?.['evidence']) };
  const empty = { releases: [], rewrites: {}, edges: {}, leftIds: {}, mentions: {}, verify };
  if (fromThere && toThere) return { state: 'todo', ...empty, refusals: [`both projects exist: ${a.from} and ${a.to}. The id ${a.to} is taken; nothing was changed.`] };
  if (!fromThere) return { state: toThere ? 'done' : 'missing', ...empty, refusals: toThere ? [] : [`there is no project ${a.from} (and no project ${a.to}) in this database`] };

  // the releases: of the project by its OF_PROJECT edge, or by the prefix of their id; both must agree
  const fp = `${a.from}@`;
  const rels = await tx.all(
    `MATCH (r:Release) WHERE r.id STARTS WITH $fp OR (r)-[:OF_PROJECT]->(:Project {id: $from})
     OPTIONAL MATCH (r)-[:OF_PROJECT]->(p:Project) RETURN r.id AS id, r.uid AS uid, collect(p.id) AS projects ORDER BY r.id`,
    { fp, from: a.from },
  );
  const releases: { old: string; new: string }[] = [];
  for (const r of rels) {
    const id = str(r['id']);
    const projects = (r['projects'] as unknown[]).map(str);
    if (!id.startsWith(fp)) refusals.push(`release ${id} belongs to ${a.from} but its id does not start with ${fp}: fix it first (an id is <project>@<version>)`);
    else if (projects.length !== 1 || projects[0] !== a.from) refusals.push(`release ${id} carries the prefix ${fp} but belongs to ${projects.length ? projects.join(', ') : 'no project'}`);
    else if (str(r['uid']) !== `release:${id}`) refusals.push(`release ${id} has the uid ${str(r['uid'])}, not release:${id}`);
    else releases.push({ old: id, new: `${a.to}@${id.slice(fp.length)}` });
  }

  // collisions: a target id that already exists
  const newIds = releases.map((r) => r.new);
  const taken = await tx.all(
    `MATCH (n) WHERE n.id IN $ids OR n.uid IN $uids OR n.id = $to OR n.id STARTS WITH $tp RETURN labels(n) AS l, n.id AS id ORDER BY id LIMIT 20`,
    { ids: newIds, uids: newIds.map((i) => `release:${i}`), to: a.to, tp: `${a.to}@` },
  );
  for (const t of taken) refusals.push(`the id ${str(t['id'])} is taken (a ${(t['l'] as unknown[]).map(str).filter((x) => x !== 'Record').join(':')} has it)`);
  const sameAsFrom = await tx.all(`MATCH (n) WHERE n.id = $from AND NOT n:Project RETURN labels(n) AS l LIMIT 5`, { from: a.from });
  for (const t of sameAsFrom) refusals.push(`a ${(t['l'] as unknown[]).map(str).filter((x) => x !== 'Record').join(':')} also has the id ${a.from}: a history value "${a.from}" could name either, so the rename cannot tell them apart`);

  const pairs = pairsOf(a, releases);
  const olds = pairs.map((p) => p[0]);
  const news = pairs.map((p) => p[1]);
  const rewrites: Counts = { 'Project.id': 1, ...(a.title !== null ? { 'Project.title': 1 } : {}), 'Release.id': releases.length, 'Release.uid': releases.length };
  const add = (k: string, n: number): void => {
    if (n > 0) rewrites[k] = (rewrites[k] ?? 0) + n;
  };
  // a value the rename back would turn too: then the rename is not reversible, so it is refused
  const hazard = (where: string, n: number): void => {
    if (n > 0) refusals.push(`${n} ${where} value${n === 1 ? '' : 's'} already name${n === 1 ? 's' : ''} ${a.to} or one of the new release ids: the rename back would turn ${n === 1 ? 'it' : 'them'} too`);
  };
  for (const x of ID_PROPS) {
    const ps = pairsFor(x.of, a, releases);
    add(x.key, num((await tx.one(x.count, { vals: ps.map((p) => p[0]) }))?.['c']));
    hazard(x.key, num((await tx.one(x.count, { vals: ps.map((p) => p[1]) }))?.['c']));
  }
  const relOlds = releases.map((r) => r.old);
  const map = new Map(pairs);
  const undos = await tx.all(`MATCH (c:Change) WHERE c.undo CONTAINS $from RETURN c.undo AS undo`, { from: a.from });
  add('Change.undo', undos.filter((u) => rewriteWholeStrings(str(u['undo']), map) !== null).length);
  const backSet = new Set(news);
  const undosBack = await tx.all(`MATCH (c:Change) WHERE c.undo CONTAINS $to RETURN c.undo AS undo`, { to: a.to });
  hazard('Change.undo', undosBack.filter((u) => holdsWhole(str(u['undo']), backSet)).length);

  // the edges that follow the nodes
  const edges: Counts = {};
  const edgeRows = await tx.all(
    `MATCH (n) WHERE (n:Project AND n.id = $from) OR (n:Release AND n.id IN $rels) MATCH (n)-[e]-() RETURN type(e) AS t, count(DISTINCT e) AS c ORDER BY t`,
    { from: a.from, rels: relOlds },
  );
  for (const r of edgeRows) edges[str(r['t'])] = num(r['c']);

  // what is left: whole values naming an old id in other properties, and text that mentions the old id
  const leftIds: Counts = {};
  const left = await tx.all(
    `MATCH (n) UNWIND keys(n) AS k WITH n, k, n[k] AS v
     WHERE v IN $olds OR (valueType(v) STARTS WITH 'LIST' AND any(x IN v WHERE x IN $olds))
     RETURN [l IN labels(n) WHERE l <> 'Record'][0] AS l, k, count(*) AS c ORDER BY l, k`,
    { olds },
  );
  for (const r of left) {
    const key = `${str(r['l'])}.${str(r['k'])}`;
    if (!REWRITTEN.has(key)) leftIds[key] = num(r['c']);
  }
  const leftEdges = await tx.all(
    `MATCH ()-[e]->() UNWIND keys(e) AS k WITH e, k, e[k] AS v WHERE v IN $olds RETURN type(e) AS t, k, count(*) AS c ORDER BY t, k`,
    { olds },
  );
  for (const r of leftEdges) {
    const key = `${str(r['t'])}.${str(r['k'])}`;
    if (!REWRITTEN.has(key)) leftIds[key] = num(r['c']);
  }
  const mentions: Counts = {};
  const word = a.from.toLowerCase();
  const prose = await tx.all(
    `MATCH (n) UNWIND keys(n) AS k WITH n, k, n[k] AS v
     WHERE valueType(v) STARTS WITH 'STRING' AND toLower(v) CONTAINS $w AND NOT v IN $olds
     RETURN [l IN labels(n) WHERE l <> 'Record'][0] AS l, k, count(*) AS c ORDER BY l, k`,
    { w: word, olds },
  );
  for (const r of prose) if (!(str(r['l']) === 'Change' && str(r['k']) === 'undo')) mentions[`${str(r['l'])}.${str(r['k'])}`] = num(r['c']);
  return { state: 'todo', releases, rewrites, edges, leftIds, mentions, verify, refusals };
}

/** The writes. Run inside the write transaction, after `planGraph` in the same transaction found no refusal. */
async function writeGraph(tx: Tx, a: RenameArgs, plan: GraphPlan): Promise<void> {
  await tx.exec(`MATCH (p:Project {id: $from}) SET p.id = $to`, { from: a.from, to: a.to });
  if (a.title !== null) await tx.exec(`MATCH (p:Project {id: $to}) SET p.title = $title`, { to: a.to, title: a.title });
  const rows = plan.releases.map((r) => ({ old: r.old, new: r.new, uid: `release:${r.new}` }));
  await tx.exec(`UNWIND $rows AS r MATCH (n:Release {id: r.old}) SET n.id = r.new, n.uid = r.uid`, { rows });
  for (const x of ID_PROPS) await tx.exec(x.write, { pairs: pairsFor(x.of, a, plan.releases).map(([o, n]) => ({ o, n })) });
  const map = new Map(pairsOf(a, plan.releases));
  const undos = await tx.all(`MATCH (c:Change) WHERE c.undo CONTAINS $from RETURN c.id AS id, c.undo AS undo`, { from: a.from });
  for (const u of undos) {
    const next = rewriteWholeStrings(str(u['undo']), map);
    if (next !== null) await tx.exec(`MATCH (c:Change {id: $id}) SET c.undo = $undo`, { id: str(u['id']), undo: next });
  }
  // the proof, in the same transaction: nothing of the old names is left where the rename writes
  const after = await planGraph(tx, { from: a.to, to: a.from, title: null });
  const back = Object.entries(after.rewrites).filter(([k]) => k !== 'Project.id' && k !== 'Project.title');
  const want = Object.entries(plan.rewrites).filter(([k]) => k !== 'Project.id' && k !== 'Project.title');
  if (JSON.stringify(Object.fromEntries(back)) !== JSON.stringify(Object.fromEntries(want))) {
    throw new Error(`the rename did not turn what it planned (planned ${JSON.stringify(Object.fromEntries(want))}, found ${JSON.stringify(Object.fromEntries(back))}): the transaction was rolled back, nothing was changed`);
  }
  const still = await tx.one(`MATCH (r:Release) WHERE r.id STARTS WITH $fp RETURN count(r) AS c`, { fp: `${a.from}@` });
  if (num(still?.['c']) > 0) throw new Error(`releases ${a.from}@... are still there: the transaction was rolled back, nothing was changed`);
}

// ───────────────────────── the files ─────────────────────────

const profileFile = (home: string, id: string): string => join(profilesDir({ homeDir: home }), id, 'project.json');

/** The profile's `"id": "<from>"` and the settings' `"default_project": "<from>"`, replaced in the text so the rest of the file stays as it is. */
function replaceKey(text: string, key: string, from: string, to: string): string | null {
  const re = new RegExp(`("${key}"\\s*:\\s*)"${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`);
  if (!re.test(text)) return null;
  const out = text.replace(re, `$1"${to}"`);
  const a = JSON.parse(text) as Record<string, unknown>;
  const b = JSON.parse(out) as Record<string, unknown>;
  if (a[key] !== from || b[key] !== to || JSON.stringify({ ...a, [key]: to }) !== JSON.stringify(b)) return null;
  return out;
}

export function planFiles(env: Pick<Env, 'homeDir' | 'configPath'>, a: RenameArgs, graphDone = false): FilePlan {
  const refusals: string[] = [];
  const fromFile = profileFile(env.homeDir, a.from);
  const toFile = profileFile(env.homeDir, a.to);
  const fromDir = join(profilesDir(env), a.from);
  const toDir = join(profilesDir(env), a.to);
  let moveProfile = false;
  let fixProfileId = false;
  if (existsSync(fromDir) && existsSync(toDir)) refusals.push(`both profile folders exist: ${fromDir} and ${toDir}`);
  else if (existsSync(fromDir)) {
    moveProfile = true;
    fixProfileId = existsSync(fromFile) && (JSON.parse(readFileSync(fromFile, 'utf8')) as { id?: unknown }).id === a.from;
    if (fixProfileId && replaceKey(readFileSync(fromFile, 'utf8'), 'id', a.from, a.to) === null) refusals.push(`${fromFile}: its "id" could not be changed in place`);
  } else if (existsSync(toFile)) fixProfileId = (JSON.parse(readFileSync(toFile, 'utf8')) as { id?: unknown }).id === a.from;
  let defaultProject = false;
  if (existsSync(env.configPath)) {
    const text = readFileSync(env.configPath, 'utf8');
    const s = JSON.parse(text) as { default_project?: unknown };
    if (s.default_project === a.from) {
      defaultProject = true;
      if (replaceKey(text, 'default_project', a.from, a.to) === null) refusals.push(`${env.configPath}: default_project could not be changed in place`);
    } else if (s.default_project === a.to && !graphDone) refusals.push(`${env.configPath}: default_project already names ${a.to}`);
  }
  return { moveProfile, fixProfileId, defaultProject, refusals };
}

function writeFiles(env: Pick<Env, 'homeDir' | 'configPath'>, a: RenameArgs, f: FilePlan, say: (s: string) => void): void {
  const fromDir = join(profilesDir(env), a.from);
  const toDir = join(profilesDir(env), a.to);
  if (f.moveProfile) {
    renameSync(fromDir, toDir);
    say(`profile folder: ${fromDir} -> ${toDir}`);
  }
  if (f.fixProfileId) {
    const file = profileFile(env.homeDir, a.to);
    writeFileSync(file, replaceKey(readFileSync(file, 'utf8'), 'id', a.from, a.to)!);
    say(`profile: "id" is now "${a.to}" in ${file}`);
  }
  if (f.defaultProject) {
    writeFileSync(env.configPath, replaceKey(readFileSync(env.configPath, 'utf8'), 'default_project', a.from, a.to)!);
    say(`settings: default_project is now "${a.to}" in ${env.configPath}`);
  }
}

// ───────────────────────── the server must be stopped ─────────────────────────

function portAnswers(port: number): Promise<boolean> {
  return new Promise((done) => {
    const s = connect({ host: '127.0.0.1', port });
    const end = (v: boolean): void => {
      s.destroy();
      done(v);
    };
    s.setTimeout(800, () => end(false));
    s.once('connect', () => end(true));
    s.once('error', () => end(false));
  });
}

/** The data home's server runs: its lock names a live process, or a port its lock, its port file or its settings name answers. A refusal, or null. */
export async function serverProblem(env: Pick<Env, 'homeDir' | 'configPath'>): Promise<string | null> {
  const running = runningServer(env.homeDir);
  if (running) return `the server of this data home runs (pid ${running.pid}${running.port ? `, port ${running.port}` : ', starting'}): stop it first`;
  const ports = new Set<number>();
  for (const p of [lockPort(env.homeDir), lastServerPort(env.homeDir)]) if (p !== null) ports.add(p);
  if (existsSync(env.configPath)) {
    const p = (JSON.parse(readFileSync(env.configPath, 'utf8')) as { port?: unknown }).port;
    if (typeof p === 'number') ports.add(p);
  }
  for (const port of ports) if (await portAnswers(port)) return `something answers on 127.0.0.1:${port}, a port this data home's server uses: stop the server first (if it is another program, stop it or change the port while the rename runs)`;
  return null;
}

// ───────────────────────── the command ─────────────────────────

const show = (c: Counts): string => Object.entries(c).map(([k, v]) => `${k} ${v}`).join(', ') || 'none';

export function argsProblem(a: RenameArgs): string | null {
  for (const [k, v] of [['--from', a.from], ['--to', a.to]] as const) if (!PROJECT_ID.test(v)) return `${k} "${v.slice(0, 50)}" is not a project id (lower case letters, digits and dashes, at most 40)`;
  if (a.from === a.to) return '--from and --to are the same';
  if (a.from === SAMPLE_PROJECT || a.to === SAMPLE_PROJECT) return `the sample project "${SAMPLE_PROJECT}" is not renamed (pnpm sample:remove removes it)`;
  if (a.title !== null && (a.title.trim() === '' || a.title.length > 200)) return '--title must be 1 to 200 characters';
  return null;
}

export interface RunOptions extends RenameArgs {
  apply: boolean;
  say: (s: string) => void;
  /** For the tests: a driver of their own (bound to the data home by the caller), instead of the one the environment names. */
  driver?: Driver;
}

/** The whole command. 0 = done (or nothing to do), 1 = refused, nothing changed. */
export async function runRename(env: Env, o: RunOptions): Promise<number> {
  const say = o.say;
  const a: RenameArgs = { from: o.from, to: o.to, title: o.title };
  const bad = argsProblem(a);
  if (bad) {
    say(`refused: ${bad}`);
    return 1;
  }
  const server = await serverProblem(env);
  if (server) {
    say(`refused: ${server}. Nothing was changed.`);
    return 1;
  }
  const waiting = new Outbox(join(env.homeDir, 'outbox')).count();
  if (waiting > 0) {
    say(`refused: the outbox holds ${waiting} saved call${waiting === 1 ? '' : 's'}; they may name the old ids. Start the server, send them (dragsilk outbox --replay), stop it, and run this again. Nothing was changed.`);
    return 1;
  }
  const c = o.driver ? { driver: o.driver, close: async () => undefined } : await connectFromEnv(env);
  try {
    say(`data home: ${env.homeDir}`);
    say(`database: ${env.neo4jUri}${o.apply ? ' (will be written)' : ' (dry run: read only)'}`);
    const plan = await withRead(c.driver, (tx) => planGraph(tx, a));
    const files = planFiles(env, a, plan.state === 'done');
    say(`rename project ${a.from} -> ${a.to}${a.title !== null ? ` (title "${a.title}")` : ''}`);
    if (plan.state === 'done') say(`graph: already renamed (there is a project ${a.to} and no project ${a.from})`);
    else if (plan.state === 'todo') {
      say(`releases (${plan.releases.length}): ${plan.releases.map((r) => `${r.old} -> ${r.new}`).join(', ') || 'none'}`);
      say(`rewritten: ${show(plan.rewrites)}`);
      say(`edges that follow their nodes (not written): ${show(plan.edges)}`);
      say(`left as they are, whole values that name an old id (not ids of this project's records): ${show(plan.leftIds)}`);
      say(`left as they are, text that mentions "${a.from}" (prose and history): ${show(plan.mentions)}`);
    }
    say(`files: ${[files.moveProfile ? `projects/${a.from}/ -> projects/${a.to}/` : null, files.fixProfileId ? `"id" in projects/${a.to}/project.json` : null, files.defaultProject ? 'default_project in the settings' : null].filter(Boolean).join('; ') || 'nothing to change'}`);
    const refusals = [...plan.refusals, ...files.refusals];
    for (const r of refusals) say(`refused: ${r}`);
    if (refusals.length > 0) {
      say('nothing was changed');
      return 1;
    }
    if (!o.apply) {
      say('dry run: nothing was written. Run again with --apply to rename.');
      return 0;
    }
    if (plan.state === 'todo') {
      await withWrite(c.driver, async (tx) => {
        const again = await planGraph(tx, a);
        if (again.refusals.length > 0) throw new Error(`refused in the transaction: ${again.refusals.join('; ')}`);
        if (JSON.stringify(again.rewrites) !== JSON.stringify(plan.rewrites)) throw new Error('the graph changed since the plan was read: run again');
        await writeGraph(tx, a, again);
      });
      say(`graph: renamed in one transaction (${show(plan.rewrites)})`);
    }
    writeFiles(env, a, files, say);
    say('done. What to check, and what to change by hand:');
    say(`  start the server, then: dragsilk verify  (the same numbers as a verify run before the rename; the graph holds ${plan.verify.items} items, ${plan.verify.work} work, ${plan.verify.decisions} decisions, ${plan.verify.evidence} evidence records, before and after)`);
    say(`  dragsilk list releases --project ${a.to}  (shows ${plan.releases.map((r) => r.new).join(', ') || 'the releases'}); dragsilk doctor`);
    say(`  the export in the data home (export/graph.jsonl) takes the new ids at the server's next export`);
    say(`  by hand: DRAGSILK_PROJECT=${a.from} or --project ${a.from} in shells, scripts and agent briefs; texts that name ${a.from}@<version> (briefs, docs); any copy of the profile kept outside the data home (for example a profile template in a code checkout); files of other repositories that name the project id`);
    say(`  the project of a command run in the project's repository comes from the profile (repos[].path in projects/${a.to}/project.json): nothing to change there`);
    say(`  to undo: pnpm project:rename --from ${a.to} --to ${a.from}${a.title !== null ? ' --title "<the old title>"' : ''} --apply`);
    return 0;
  } finally {
    await c.close();
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ args: process.argv.slice(2), options: { from: { type: 'string' }, to: { type: 'string' }, title: { type: 'string' }, 'dry-run': { type: 'boolean' }, apply: { type: 'boolean' } }, strict: true });
    if (!values.from || !values.to || (values.apply && values['dry-run'])) {
      process.stderr.write('usage: pnpm project:rename --from <project id> --to <new project id> [--title "<new name>"] [--dry-run (the default) | --apply]\n');
      process.exit(64);
    }
    const code = await runRename(parseEnv(process.env), { from: values.from, to: values.to, title: values.title ?? null, apply: values.apply === true, say: (s) => void process.stdout.write(`rename: ${s}\n`) });
    process.exit(code);
  } catch (e) {
    process.stderr.write(`rename: ${e instanceof ForeignDatabase ? e.message : isDbDown(e) ? DB_DOWN_LINE : failureText(e)}\n`);
    process.exit(1);
  }
}

