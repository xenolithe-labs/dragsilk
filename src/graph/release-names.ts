// Release names (W200 b): every release id is `<project>@<version>` (`my-app@1.2.0`, `my-app@backlog`). The id is fixed once
// made (undo plans name it); `version` is the short name a page shows inside a project. A bare version (`1.2.0`) is accepted
// wherever one project has it, or the caller knows the project (--project, the record, the folder, the setting).
import { Refusal } from './errors.ts';
import type { Tx } from './tx.ts';

/** The two shelves, by version. */
export const SHELF_VERSIONS: readonly string[] = ['backlog', 'later'];

export function splitRelease(id: string): { project: string | null; version: string } {
  const at = id.indexOf('@');
  return at < 0 ? { project: null, version: id } : { project: id.slice(0, at), version: id.slice(at + 1) };
}

/** The short name: `1.2.0` for `my-app@1.2.0`; an id with no project is its own short name. */
export const versionOf = (id: string): string => splitRelease(id).version;

export const releaseIdOf = (project: string, version: string): string => `${project}@${version}`;

/**
 * The canonical id of the release a caller named: the id itself; else `<project>@<raw>` when the project is known; else the one
 * release whose version is `raw`. Null when none; a refusal that lists the candidates when several projects have it.
 */
export async function resolveReleaseId(tx: Tx, raw: string, project?: string | null): Promise<string | null> {
  const id = raw.trim();
  if (!id) return null;
  if (await tx.one(`MATCH (r:Release {id: $id}) RETURN 1 AS x`, { id })) return id;
  if (id.includes('@')) return null;
  if (project) {
    const q = releaseIdOf(project, id);
    if (await tx.one(`MATCH (r:Release {id: $id}) RETURN 1 AS x`, { id: q })) return q;
    return null;
  }
  const rows = await tx.all(`MATCH (r:Release) WHERE r.version = $v OR r.id ENDS WITH ('@' + $v) RETURN DISTINCT r.id AS id ORDER BY r.id`, { v: id });
  if (rows.length === 1) return String(rows[0]!['id']);
  if (rows.length > 1) throw new Refusal(`release "${id.slice(0, 64)}" is in more than one project: say which (${rows.map((r) => String(r['id'])).join(', ')})`, 400, 'BAD_INPUT');
  return null;
}
