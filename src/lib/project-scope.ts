// The project scope of a list, one place for `dragsilk list` (bin/dragsilk.ts) and the MCP list reads (src/client/shapes.ts).
// Pure: no imports. The project itself comes from src/cli/project-hint.ts (flag, DRAGSILK_PROJECT, the folder, default_project).

/** A release name as the server wants it: a full id stays, a bare version gets the project (no project: it stays as given). */
export const qualifyReleaseIn = (raw: string, project: string | null): string => (raw.includes('@') || project === null ? raw : `${project}@${raw}`);

/** True when a release id belongs to the project asked for (no project asked: everything does). A release with no project in its id (a database not migrated yet) belongs to every project. */
export const inProjectOf = (project: string | null, releaseId: string | null | undefined): boolean => {
  if (project === null || !releaseId) return true;
  return !releaseId.includes('@') || releaseId.startsWith(`${project}@`);
};
