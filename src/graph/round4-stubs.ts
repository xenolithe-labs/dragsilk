// Round 4, slice 1: the answers of the new GraphQL fields until the real code is built. A read answers EMPTY (with the
// words the page shows for "nothing yet"); a write REFUSES with "not built yet", so a page test cannot pass on a
// stub that pretends to have saved. Builder S1b replaces these one by one in code-check.ts, judgements.ts, evidence.ts
// and the comments code; this file is the only place the stubs live, so replacing one is one import change in
// resolvers.ts. Nothing here reads git.
import { read, type App, type Done } from './core.ts';
import { notFound, refuse } from './errors.ts';
import { ITEM_RE, INITIATIVE_RE, BUG_RE, SLUG_RE } from './ids.ts';

type Args = Record<string, unknown>;

const NO_LINKS = 'the tracker has no code links for this bug yet';

/** A write that is declared in the schema but built later. */
export const notBuilt = (what: string): never => refuse(`${what} is not built yet (round 4, slice 1 part 2); nothing was changed`);
/** The same as a function that rejects (a resolver must not throw before `guard` has the promise). */
export const later = (what: string) => async (): Promise<Done> => notBuilt(what);

export async function bugCode(app: App, a: { id: string }): Promise<Args> {
  const hit = await read(app, (tx) => tx.one(`MATCH (b:Bug {id: $id}) RETURN b.id AS id, b.firstSeenHead AS head, b.firstSeenAt AS at`, { id: a.id }));
  if (!hit) return notFound(`unknown bug ${String(a.id).slice(0, 80)}`);
  return {
    id: a.id,
    checking: false,
    comparison: null,
    note: NO_LINKS,
    firstSeenHead: hit['head'] ?? null,
    firstSeenAt: hit['at'] ?? null,
    bulkImport: false,
    linesChanged: 0,
    changedElsewhere: 0,
    links: [],
    alsoNamed: [],
    fixOnBranch: null,
  };
}

export async function recordCode(app: App, a: { id: string }): Promise<Args> {
  const id = String(a.id);
  const kind = INITIATIVE_RE.test(id) ? 'initiative' : ITEM_RE.test(id) ? 'item' : BUG_RE.test(id) ? 'bug' : SLUG_RE.test(id) ? 'work' : null;
  if (kind === null) return notFound(`"${id.slice(0, 80)}" is not an initiative, item, bug or work id`);
  const label = { initiative: 'Initiative', item: 'Item', bug: 'Bug', work: 'Work' }[kind];
  const hit = await read(app, (tx) => tx.one(`MATCH (r:Record {uid: $uid}) RETURN r.id AS id`, { uid: `${kind}:${id}` }));
  if (!hit) return notFound(`unknown ${label.toLowerCase()} ${id.slice(0, 80)}`);
  return { id, kind, fromBranch: false, note: 'the tracker has no code links here yet', files: 0, commits: 0, packages: [], expectedArea: [], outsideExpected: [], merges: [] };
}

export const commentList = (): Promise<Args[]> => Promise.resolve([]);


/** The custom-resolver fields of Bug and Comment: empty. */
export const bugFields = {
  pictures: (): unknown[] => [],
  thumbnail: (): null => null,
  codeMarker: (): null => null,
};
export const commentFields = { also: (): unknown[] => [] };
