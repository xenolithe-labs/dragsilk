import { createContext, useContext } from 'react';

// Release names (W200 b): an id is `<project>@<version>` (`my-app@1.2.0`, `my-app@backlog`). A page shows the short name
// (the version) inside a project; the full id is what links, calls and keys use.

/** The short name: `1.2.0` for `my-app@1.2.0`; an id with no project is its own short name. */
export const releaseName = (id: string): string => {
  const at = id.indexOf('@');
  return at < 0 ? id : id.slice(at + 1);
};

/** The project part of a release id, or '' when it has none. */
export const releaseProject = (id: string): string => {
  const at = id.indexOf('@');
  return at < 0 ? '' : id.slice(0, at);
};

/** The shelf `backlog` of any project. */
export const isBacklog = (id: string): boolean => releaseName(id) === 'backlog';

/** The backlog shelf of the project of release `id` (the bare name when `id` has no project). */
export const backlogOf = (id: string): string => (releaseProject(id) ? `${releaseProject(id)}@backlog` : 'backlog');

/** The project all of `ids` belong to, or null when they are of several projects (or of none): the page is then a mixed page. */
export const soleProject = (ids: readonly string[]): string | null => {
  const ps = new Set(ids.filter(Boolean).map(releaseProject));
  const one = ps.size === 1 ? [...ps][0]! : '';
  return one || null;
};

/** One spelling of a release on a page of several projects (review C4): "0.7.1 · my-app", the same as the page header and the form. The id (links, calls, keys) stays whole. */
export const releaseLabel = (id: string): string => (releaseProject(id) ? `${releaseName(id)} · ${releaseProject(id)}` : id);

/** The release as a page names it: the short name when the page belongs to `project`, "version · project" on any other page. */
export const releaseIn = (id: string, project: string | null | undefined): string => (project && releaseProject(id) === project ? releaseName(id) : releaseLabel(id));

/** The project the page in view belongs to (null: a mixed page such as the Roadmap shows full names). */
export const RelScope = createContext<string | null>(null);
/** `rel(id)`: the name to show for a release on this page. */
export const useRel = (): ((id: string) => string) => {
  const p = useContext(RelScope);
  return (id: string) => releaseIn(id, p);
};

/** A sentence the server wrote ("added I-096 to e2eproj@2.0.0") on a page of one project: the project part of a release id is left out. */
export const shortText = (text: string, project: string | null | undefined): string => (project ? text.split(`${project}@`).join('') : text);
/** `short(text)` for the page in view. */
export const useShortText = (): ((text: string) => string) => {
  const p = useContext(RelScope);
  return (text: string) => shortText(text, p);
};
