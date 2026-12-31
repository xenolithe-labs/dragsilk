// `findRecords` (fix round G2): the search behind "Jump to a record" and the phone Find. The page used to search only the records it
// had loaded, which leave out archived ones (a fixed bug, a done item) and every feature id. This reads the graph: every status of a
// record, and feature ids and descriptions. The answer says which records are archived by the one archive rule.
import { clean } from '../git/safe.ts';
import { read, type App } from './core.ts';
import { isArchived } from './plan.ts';
import type { Row } from './tx.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const MAX_WORDS = 8;

export interface Found {
  id: string;
  /** initiative | release | item | bug | work | decision | research | feature */
  kind: string;
  title: string;
  status: string | null;
  /** By the archive rule (a fixed bug, a done item or work, an answered decision, an owner's word): the page marks it "archived". */
  archived: boolean;
}

/** Words of the query: lower case, at most 8, each at most 60 characters. Every word must appear in the id or the title. */
export function wordsOf(q: string): string[] {
  return q.toLowerCase().split(/[\s,]+/).filter(Boolean).slice(0, MAX_WORDS).map((w) => w.slice(0, 60));
}

export async function findRecords(app: App, a: { q: string; limit?: number | null }): Promise<Found[]> {
  const words = wordsOf(String(a.q ?? ''));
  if (words.length === 0) return [];
  const limit = Math.max(1, Math.min(100, Number.isInteger(a.limit) ? (a.limit as number) : 30));
  return read(app, async (tx) => {
    const hits = (alias: string, ...fields: string[]): string => `all(w IN $words WHERE ${fields.map((f) => `toLower(coalesce(${alias}.${f}, '')) CONTAINS w`).join(' OR ')})`;
    const out: Found[] = [];
    const push = (kind: string, rows: Row[], mk: (r: Row) => Omit<Found, 'kind'>): void => {
      for (const r of rows) out.push({ kind, ...mk(r) });
    };
    const lim = { words, limit };
    push('initiative', await tx.all(`MATCH (n:Initiative) WHERE ${hits('n', 'id', 'title')} RETURN n.id AS id, n.title AS title, n.status AS status, n.archived AS flag ORDER BY n.id LIMIT toInteger($limit)`, lim), (r) => ({ id: str(r['id']), title: clean(r['title'], 200), status: str(r['status']) || null, archived: r['flag'] === true }));
    push('release', await tx.all(`MATCH (n:Release) WHERE ${hits('n', 'id', 'title')} RETURN n.id AS id, n.title AS title, n.status AS status ORDER BY n.position LIMIT toInteger($limit)`, lim), (r) => ({ id: str(r['id']), title: clean(r['title'], 200), status: str(r['status']) || null, archived: r['status'] === 'released' }));
    push('item', await tx.all(`MATCH (n:Item) WHERE ${hits('n', 'id', 'title')} RETURN n.id AS id, n.title AS title, n.status AS status, n.archived AS flag ORDER BY n.id LIMIT toInteger($limit)`, lim), (r) => ({ id: str(r['id']), title: clean(r['title'], 200), status: str(r['status']) || null, archived: isArchived({ kind: 'item', flag: typeof r['flag'] === 'boolean' ? r['flag'] : null, status: str(r['status']) }) }));
    push('work', await tx.all(`MATCH (n:Work) WHERE ${hits('n', 'id', 'title')} RETURN n.id AS id, n.title AS title, n.state AS status, n.archived AS flag ORDER BY n.id LIMIT toInteger($limit)`, lim), (r) => ({ id: str(r['id']), title: clean(r['title'], 200), status: str(r['status']) || null, archived: isArchived({ kind: 'work', flag: typeof r['flag'] === 'boolean' ? r['flag'] : null, status: str(r['status']) }) }));
    push('bug', await tx.all(`MATCH (n:Bug) WHERE coalesce(n.gone, false) = false AND ${hits('n', 'id', 'title')} RETURN n.id AS id, n.title AS title, n.status AS status ORDER BY n.id LIMIT toInteger($limit)`, lim), (r) => ({ id: str(r['id']), title: clean(r['title'], 200), status: str(r['status']) || null, archived: isArchived({ kind: 'bug', flag: null, status: str(r['status']) }) }));
    push('decision', await tx.all(`MATCH (n:Decision) WHERE ${hits('n', 'id', 'title')} RETURN n.id AS id, n.title AS title, n.status AS status, n.archived AS flag ORDER BY n.id LIMIT toInteger($limit)`, lim), (r) => ({ id: str(r['id']), title: clean(r['title'], 200), status: str(r['status']) || null, archived: isArchived({ kind: 'decision', flag: typeof r['flag'] === 'boolean' ? r['flag'] : null, status: str(r['status']), unpicked: false }) }));
    push('research', await tx.all(`MATCH (n:Research) WHERE ${hits('n', 'id', 'title')} RETURN n.id AS id, n.title AS title ORDER BY n.id LIMIT toInteger($limit)`, lim), (r) => ({ id: str(r['id']), title: clean(r['title'], 200), status: null, archived: false }));
    // features: the id (`insights.pathfinding`) or a word of the description
    push('feature', await tx.all(`MATCH (n:Feature) WHERE ${hits('n', 'id', 'description')} RETURN n.id AS id, n.description AS title, n.status AS status ORDER BY n.id LIMIT toInteger($limit)`, lim), (r) => ({ id: str(r['id']), title: clean(r['title'], 200), status: str(r['status']) || null, archived: false }));
    // live records first, archived after, each kind in the order above; an id typed whole comes first
    const whole = words.length === 1 ? words[0]! : null;
    const rank = (f: Found): number => (whole !== null && f.id.toLowerCase() === whole ? 0 : f.archived ? 2 : 1);
    return out.map((f, i) => ({ f, i })).sort((x, y) => rank(x.f) - rank(y.f) || x.i - y.i).map((x) => x.f).slice(0, limit);
  });
}
