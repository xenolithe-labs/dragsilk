// Bug pictures: evidence that SHOWS a bug, with a role (before | after | none) on the edge. Computed on read.
import { read, type App } from './core.ts';

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

export async function pictures(app: App, bug: string): Promise<Record<string, unknown>[]> {
  const rows = await read(app, (tx) =>
    tx.all(`MATCH (e:Evidence {kind: 'picture'})-[s:SHOWS]->(:Bug {id: $id}) RETURN e.id AS id, e.file AS file, e.title AS title, s.role AS role, e.at AS at ORDER BY e.at, e.id`, { id: bug }),
  );
  return rows.map((r) => ({ id: str(r['id']), file: str(r['file']), title: r['title'] == null ? null : str(r['title']), role: r['role'] == null ? null : str(r['role']), at: r['at'] ?? null }));
}

/** The first "before" picture: the thumbnail of the bug card; none when there is none. */
export async function thumbnail(app: App, bug: string): Promise<Record<string, unknown> | null> {
  return (await pictures(app, bug)).find((p) => p['role'] === 'before') ?? null;
}
