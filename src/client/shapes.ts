// The list reads of the agent table (I-151): what each declared list document answers, turned into compact rows. Pure
// functions of plain data: no imports, no network, no Node API, so the same code runs in the typed client and in the
// sandbox. The table says which shape a read uses (`list` in src/client/agent-ops.ts); runtime.ts calls it after the
// read, and cuts the rows to the limit.
import { decisionIdsOf, matchesAbout, matchesKind } from '../lib/feed-match.ts';
import { inProjectOf, qualifyReleaseIn } from '../lib/project-scope.ts';

/** One page of a list: at most `limit` rows from `offset`, how many there were in all, and where the next page starts (null: this is the last). */
export interface Page<R> {
  rows: R[];
  total: number;
  more: boolean;
  nextOffset: number | null;
}

/** The defaults of the settings mcp_list_default and mcp_list_max (the MCP server passes the operator's values). */
export const DEFAULT_LIST_DEFAULT = 30;
export const DEFAULT_LIST_MAX = 100;

export interface ListLimits {
  listDefault: number;
  listMax: number;
}

/** The page of `feed` when the setting mcp_feed_max is not given (the default of that setting). */
export const DEFAULT_FEED_MAX = 20;

type Args = Record<string, unknown>;
type Rec = Record<string, unknown>;

/** The size of one page: `limit` when given (a whole number from 1), cut to the ceiling; else the default. */
export function pageSize(limit: unknown, l: ListLimits): number {
  if (limit === undefined || limit === null) return Math.min(l.listDefault, l.listMax);
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1) throw new Error('limit must be a whole number from 1');
  return Math.min(limit, l.listMax);
}

/** `offset`: a whole number from 0 (default 0): the rows before it are skipped. The order of `all` is stable (see each shape), so pages from 0 on, each at the `nextOffset` of the one before, reach every row once. */
export function pageOffset(offset: unknown): number {
  if (offset === undefined || offset === null) return 0;
  if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) throw new Error('offset must be a whole number from 0');
  return offset;
}

export const toPage = <R>(all: R[], size: number, offset = 0): Page<R> => {
  const end = offset + size;
  return { rows: all.slice(offset, end), total: all.length, more: all.length > end, nextOffset: all.length > end ? end : null };
};

const text = (a: Args, name: string): string | undefined => {
  const v = a[name];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new Error(`${name} must be text`);
  return v;
};
const flag = (a: Args, name: string): boolean => {
  const v = a[name];
  if (v === undefined || v === null) return false;
  if (typeof v !== 'boolean') throw new Error(`${name} must be true or false`);
  return v;
};
const oneOf = (v: string | undefined, allowed: readonly string[], name: string): string | undefined => {
  if (v !== undefined && !allowed.includes(v)) throw new Error(`${name} "${v.slice(0, 40)}" is not one of: ${allowed.join(', ')}`);
  return v;
};
const list = (v: unknown): Rec[] => (Array.isArray(v) ? (v as Rec[]) : []);
const first = (v: unknown): string | null => {
  const x = list(v)[0];
  return typeof x?.['id'] === 'string' ? x['id'] : null;
};
const byId = (a: Rec, b: Rec): number => String(a['id']).localeCompare(String(b['id']));
const num = (id: unknown): number => Number(String(id).replace(/\D/g, ''));
const SEVERITY_RANK: Record<string, number> = { blocker: 0, unknown: 1, major: 2, minor: 3 };

/** The project a list is scoped to: the `project` argument (`all` or none: every project). */
const projectOf = (a: Args): string | null => {
  const p = text(a, 'project');
  if (p === undefined || p === 'all') return null;
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(p)) throw new Error(`project "${p.slice(0, 40)}" is not a project id (or all)`);
  return p;
};
/** The release filter as `dragsilk list items --release` means it: a bare version gets the project, `backlog` is that project's backlog; the full id stays. */
const inRelease = (release: unknown, wanted: string, project: string | null): boolean => typeof release === 'string' && release === qualifyReleaseIn(wanted, project);

/** Each shape: the answer of its document (the one root field's value) and the arguments -> every row, in order. */
export const SHAPES: Record<string, (data: unknown, a: Args) => unknown[]> = {
  work(data, a) {
    const state = text(a, 'state');
    const stage = text(a, 'stage');
    const release = text(a, 'release');
    const project = projectOf(a);
    return list(data)
      .map((w) => ({ id: w['id'], title: w['title'], stage: w['stage'], state: w['state'], waitingOn: w['waitingOn'] ?? null, release: first(w['inRelease']) ?? first(w['release']), item: first(w['builds']) }))
      .filter((w) => inProjectOf(project, w.release) && (state === undefined || w.state === state) && (stage === undefined || w.stage === stage) && (release === undefined || inRelease(w.release, release, project)))
      .sort(byId);
  },
  ready(data) {
    return list(data)
      .map((w) => ({ id: w['id'], title: w['title'], stage: w['stage'], state: w['state'], release: (w['release'] as string | null) ?? null, item: (w['item'] as string | null) ?? null, dependsOn: (w['dependsOn'] as string[] | undefined) ?? [], unblocks: w['unblocks'] }))
      .sort(byId);
  },
  queue(data) {
    const conn = (list(data)[0]?.['entriesConnection'] ?? {}) as Rec;
    return list(conn['edges']).map((e, i) => ({ place: i + 1, id: (e['node'] as Rec)['id'], title: (e['node'] as Rec)['title'] }));
  },
  items(data, a) {
    const release = text(a, 'release');
    const initiative = text(a, 'initiative');
    const project = projectOf(a);
    return list(data)
      .flatMap((r) => list(r['entries']).flatMap((e) => list(e['items'])))
      .map((i) => ({ id: i['id'], title: i['title'], status: i['status'], release: (i['release'] as string | null) ?? null, initiative: (i['initiative'] as string | null) ?? null }))
      .filter((i) => inProjectOf(project, i.release) && (release === undefined || inRelease(i.release, release, project)) && (initiative === undefined || (initiative === 'none' ? i.initiative === null : i.initiative === initiative)));
  },
  releases(data, a) {
    const project = projectOf(a);
    return list(data).filter((r) => inProjectOf(project, r['id'] as string)).map((r, n) => {
      const c = (r['counts'] ?? {}) as Rec;
      return { place: n + 1, id: r['id'], title: r['title'] ?? null, kind: r['kind'], status: r['status'], items: c['total'], done: c['done'], heldBugs: r['heldBugCount'], work: r['workCount'] };
    });
  },
  initiatives(data, a) {
    const status = oneOf(text(a, 'status'), ['active', 'paused', 'done', 'dropped'], 'status');
    const board = (data ?? {}) as Rec;
    return list(board['initiatives'])
      .filter((p) => status === undefined || p['status'] === status)
      .map((p) => {
        const c = (p['counts'] ?? {}) as Rec;
        return {
          id: p['id'],
          title: p['title'],
          status: p['status'],
          items: c['total'],
          done: c['done'],
          releases: list(p['releases']).map((r) => `${String(r['release'])}:${String(r['count'])}`),
          work: list(p['workByState']).map((w) => `${String(w['count'])} ${String(w['state'])}`),
          openDecisions: list(p['openDecisions']).length,
          holdingBugs: list(p['holdingBugs']).length,
        };
      });
  },
  decisions(data, a) {
    const turn = oneOf(text(a, 'turn'), ['owner', 'agent'], 'turn');
    const status = oneOf(text(a, 'status'), ['open', 'answered'], 'status');
    return list(data)
      .map((d) => {
        const t = (d['turn'] ?? null) as Rec | null;
        return { id: d['id'], title: d['title'], status: d['status'], d: (d['d'] as string | null) ?? null, recommendation: first(list(d['recommends']).map((o) => ({ id: o['key'] }))), turn: (t?.['who'] as string | undefined) ?? null, since: (t?.['since'] as string | undefined) ?? null };
      })
      .filter((d) => (turn === undefined || d.turn === turn) && (status === undefined || d.status === status))
      .sort((x, y) => num(x.id) - num(y.id));
  },
  bugs(data, a) {
    const severity = oneOf(text(a, 'severity'), ['blocker', 'unknown', 'major', 'minor'], 'severity');
    const open = flag(a, 'open');
    return list(data)
      .filter((b) => (severity === undefined || b['severity'] === severity) && (!open || b['status'] === 'open'))
      .sort((x, y) => (SEVERITY_RANK[String(x['severity'])] ?? 9) - (SEVERITY_RANK[String(y['severity'])] ?? 9) || String(y['found'] ?? '').localeCompare(String(x['found'] ?? '')) || String(y['id']).localeCompare(String(x['id'])))
      .map((b) => ({ id: b['id'], title: b['title'], severity: b['severity'], ownerSeverity: b['ownerSeverity'] ?? null, status: b['status'], found: b['found'] ?? null }));
  },
  features(data) {
    const view = (data ?? {}) as Rec;
    return list(view['domains']).flatMap((d) => list(d['rows'])).map((f) => ({ id: f['id'], domain: f['domain'], status: f['status'], edition: f['edition'], description: f['description'] }));
  },
  feed(data, a) {
    const kind = oneOf(text(a, 'for'), ['decision', 'comment'], 'for');
    const about = text(a, 'about');
    const ids = (c: Rec): string[] => list(c['changed']).map((x) => String(x['id']));
    const whole = (data ?? {}) as Rec; // { ownerChanges, decisions }: the decisions say what each was asked about
    const rows = list(whole['ownerChanges']).map((c) => ({ c, e: { action: String(c['action']), changed: list(c['changed']).map((x) => ({ __typename: String(x['__typename']), id: String(x['id']) })) } }));
    // the same matching as `dragsilk wait --for/--about` (src/lib/feed-match.ts): a decision asked about the record counts too
    const aboutOf = new Map<string, string[]>();
    for (const d of list(whole['decisions'])) aboutOf.set(String(d['id']), list(d['about']).map((r) => String(r['id'])));
    const wanted = new Set(about === undefined ? [] : [about]);
    return rows
      .filter(({ e }) => matchesKind(e, kind) && matchesAbout(e, wanted, aboutOf))
      .map(({ c }) => ({ n: c['ownerN'], at: c['at'], action: c['action'], summary: c['summary'], device: (c['device'] as string | null) ?? null, acknowledged: c['pickedUpAt'] !== null && c['pickedUpAt'] !== undefined, undone: c['undone'] === true, changed: ids(c) }));
  },
  decision(data) {
    return list(data).map((d) => {
      const t = (d['turn'] ?? null) as Rec | null;
      let changes: Rec[] = [];
      try {
        const parsed: unknown = JSON.parse(typeof d['recChanges'] === 'string' && d['recChanges'] !== '' ? d['recChanges'] : '[]');
        changes = list(parsed);
      } catch {
        changes = []; // a list that does not parse is not shown; the history still says what happened
      }
      return {
        id: d['id'],
        title: d['title'],
        status: d['status'],
        context: (d['context'] as string | null) ?? null,
        answer: (d['answer'] as string | null) ?? '',
        answerNote: (d['answerNote'] as string | null) ?? '',
        answeredAt: (d['answeredAt'] as string | null) ?? null,
        d: (d['d'] as string | null) ?? null,
        history: (d['history'] as string | null) ?? null,
        recommendation: first(list(d['recommends']).map((o) => ({ id: o['key'] }))),
        recommendationChanges: changes.map((c) => ({ from: (c['from'] as string | null) ?? null, to: c['to'], at: c['at'], by: c['by'], why: c['why'] })),
        options: [...list(d['options'])].sort((x, y) => Number(x['position']) - Number(y['position'])).map((o) => ({ key: o['key'], text: o['text'] })),
        about: list(d['about']).map((x) => String(x['id'])),
        turn: (t?.['who'] as string | undefined) ?? null,
        turnSince: (t?.['since'] as string | undefined) ?? null,
      };
    });
  },
  doctor(data, a) {
    const n = a['lines'] === undefined || a['lines'] === null ? 5 : a['lines'];
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) throw new Error('lines must be a whole number from 0');
    const d = (data ?? {}) as Rec;
    return list(d['lists'])
      .filter((l) => typeof l['count'] === 'number' && l['count'] > 0)
      .map((l) => ({ key: l['key'], title: l['title'], information: l['information'] === true, count: l['count'], lines: list(l['lines']).slice(0, n).map((x) => `${String(x['text'])}${typeof x['command'] === 'string' ? ` [${x['command']}]` : ''}`) }));
  },
};
