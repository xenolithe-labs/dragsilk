// `contextBundle(id)` (W210 a): the record's own context and the summary line of each neighbour, read from the typed edges
// by CONTEXT_TABLE. Read time only. A line is shown as data: markup and control characters out, cut at the cap, with the id,
// the kind and who wrote it, so a reader (an agent) can weigh it and never takes it as an instruction.
import { read, type App } from './core.ts';
import { resolve } from './ids.ts';
import { CONTEXT_CAP, CONTEXT_TABLE, HUB_LINKS, HUB_NEWEST, type ContextRow } from './context-table.ts';
import { cleanLine } from '../lib/summary.ts';
import { shownText } from '../lib/shown-text.ts';
import type { Row, Tx } from './tx.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const KIND = (label: string): string => label.toLowerCase();

export interface ContextLine {
  id: string;
  kind: string;
  line: string;
  titleOnly: boolean;
  source: string;
  via: string;
  direction: string;
  project: string | null;
}
export interface ContextCount {
  kind: string;
  via: string;
  word: string;
  count: number;
  newest: ContextLine[];
}
export interface ContextBundle {
  id: string;
  kind: string;
  title: string | null;
  summary: string | null;
  summarySource: string | null;
  context: string | null;
  neighbours: ContextLine[];
  inbound: ContextCount[];
  hub: boolean;
  inboundTotal: number;
}

/** The line a neighbour shows: its summary, else its title (marked), else its id. */
function lineOf(row: Row, via: string, dir: string, project: string | null): ContextLine {
  const summary = str(row['summary']).trim();
  const title = str(row['title']).trim() || str(row['text']).trim();
  return {
    id: str(row['id']),
    kind: KIND(str(row['label'])),
    line: cleanLine(summary || title || str(row['id'])),
    titleOnly: summary === '',
    source: summary === '' ? 'title' : str(row['summarySource']) || 'person',
    via,
    direction: dir,
    project,
  };
}

/** The project of a record, inside the query that reads it: direct, or through its release, or through the item it builds. */
const PROJECT_OF = (v: string): string =>
  `coalesce(head([(${v})-[:OF_PROJECT]->(p:Project) | p.id]), head([(${v})-[:IN_RELEASE]->(:Release)-[:OF_PROJECT]->(p:Project) | p.id]), head([(${v})-[:BUILDS]->(:Item)-[:IN_RELEASE]->(:Release)-[:OF_PROJECT]->(p:Project) | p.id]), head([(${v})-[:FOR_RELEASE]->(:Release)-[:OF_PROJECT]->(p:Project) | p.id]))`;

const pattern = (r: ContextRow): string => (r.dir === 'out' ? `(n)-[:${r.via}]->(x:${r.to})` : `(n)<-[:${r.via}]-(x:${r.to})`);

export async function bundleOf(tx: Tx, rawId: string): Promise<ContextBundle> {
  const ref = await resolve(tx, rawId);
  const own = (await tx.one(`MATCH (n:Record {uid: $uid}) RETURN labels(n) AS labels, n.title AS title, n.summary AS summary, n.summarySource AS source, n.context AS context, ${PROJECT_OF('n')} AS project`, { uid: ref.uid }))!;
  const label = (own['labels'] as string[]).find((l) => l !== 'Record') ?? 'Record';
  const rows = CONTEXT_TABLE.filter((r) => r.from === label);
  // ONE statement counts the inbound rows of the table (COUNT {} over a fixed pattern reads the degree, it does not expand the neighbours);
  // the hub rule counts those and nothing else, so a node with many history or evidence edges is not a hub (M8)
  const inboundRows = rows.map((r, at) => ({ r, at })).filter((x) => x.r.dir === 'in');
  const counts = new Map<number, number>();
  if (inboundRows.length > 0) {
    const c = await tx.one(`MATCH (n:Record {uid: $uid}) RETURN ${inboundRows.map((x) => `COUNT { (n)<-[:${x.r.via}]-(:${x.r.to}) } AS c${x.at}`).join(', ')}`, { uid: ref.uid });
    for (const x of inboundRows) counts.set(x.at, Number(c?.[`c${x.at}`] ?? 0));
  }
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const hub = total > HUB_LINKS;
  // ONE statement reads the newest few of every row, with the neighbour's project worked out inside it (no lookup per neighbour)
  const branches = rows
    .map((r, at) => ({ r, at }))
    .filter((x) => !(hub && x.r.dir === 'in' && (counts.get(x.at) ?? 0) === 0))
    .map((x) => `WITH n MATCH ${pattern(x.r)} WHERE x <> n WITH x, coalesce(x.created, x.updated, x.at) AS stamp RETURN x, ${x.at} AS ix ORDER BY stamp IS NULL, stamp DESC, size(x.id) DESC, x.id DESC LIMIT ${hub && x.r.dir === 'in' ? HUB_NEWEST : (x.r.newest ?? CONTEXT_CAP)}`);
  const got: Row[] =
    branches.length === 0
      ? []
      : await tx.all(
          `MATCH (n:Record {uid: $uid}) CALL { ${branches.join(' UNION ALL ')} }
           RETURN ix, x.id AS id, x.uid AS uid, x.title AS title, x.text AS text, x.summary AS summary, x.summarySource AS summarySource, coalesce(x.created, x.updated, x.at) AS stamp, ${PROJECT_OF('x')} AS project`,
          { uid: ref.uid },
        );
  const ownProject = own['project'] == null ? null : str(own['project']);
  const other = (x: Row): string | null => (x['project'] != null && str(x['project']) !== ownProject ? str(x['project']) : null);
  const found: { rank: number; at: number; line: ContextLine; stamp: string }[] = [];
  const inbound: ContextCount[] = [];
  const seen = new Set<string>([ref.id]);
  for (const [at, r] of rows.entries()) {
    // newest first by created time (work: updated), ties by the number of the id, highest first: never the order the database happens to return
    const mine: Row[] = got
      .filter((x) => Number(x['ix']) === at)
      .map((x): Row => ({ ...x, label: r.to }))
      .sort((a, b) => (str(a['stamp']) < str(b['stamp']) ? 1 : str(a['stamp']) > str(b['stamp']) ? -1 : str(b['id']).length - str(a['id']).length || (str(a['id']) < str(b['id']) ? 1 : -1)));
    if (hub && r.dir === 'in') {
      const c = counts.get(at) ?? 0;
      if (c === 0) continue;
      inbound.push({ kind: KIND(r.to), via: r.via, word: r.word ?? '', count: c, newest: mine.map((x) => lineOf(x, r.via, r.dir, other(x))) });
      continue;
    }
    for (const x of mine) {
      const id = str(x['id']);
      if (seen.has(id)) continue;
      seen.add(id);
      found.push({ rank: r.rank, at, stamp: str(x['stamp']), line: lineOf(x, r.via, r.dir, other(x)) });
    }
  }
  found.sort((a, b) => a.rank - b.rank || a.at - b.at || (a.stamp < b.stamp ? 1 : a.stamp > b.stamp ? -1 : 0));
  return {
    id: ref.id,
    kind: KIND(label),
    title: own['title'] == null ? null : shownText(str(own['title'])),
    summary: own['summary'] == null ? null : shownText(str(own['summary'])),
    summarySource: own['source'] == null ? null : str(own['source']),
    context: own['context'] == null ? null : shownText(str(own['context'])),
    neighbours: found.slice(0, CONTEXT_CAP).map((f) => f.line),
    inbound,
    hub,
    inboundTotal: total,
  };
}

export const contextBundle = (app: App, id: string): Promise<ContextBundle> => read(app, (tx) => bundleOf(tx, id));
