// The framework's DEFAULT id expressions of the commit contract. A project's profile (`commit`, src/profile/contract.ts) may narrow them,
// never widen them; the code that reads trailers takes the project's contract and uses these only when no profile names the repository.
// Pure: no git, no disk.

/** The default work slug in a work trailer, at most 100 characters. */
export const WORK_SLUG = /^[a-z0-9][a-z0-9-]{0,99}$/;
/** The strict bug id form (the bug file's name without `.md`); a profile may name it as its `issue_id_pattern`. The framework default is wider (`^BUG-[A-Za-z0-9-]{1,200}$`). */
export const BUG_ID = /^BUG-\d{8}-[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** line 196: the literal form of "no bug": `none (<reason>)`. */
export const BUG_NONE = /^none \((.*)\)$/;

/** The longest id the tracker takes in a query (a work slug that the tracker itself makes has at most 100; trailer reading uses WORK_SLUG as is). */
export const MAX_ID = 200;

export type IdKind = 'work' | 'bug';

/** The kind of an id by its shape (P12), or null: neither a work slug nor a bug id. */
export function idKind(id: string): IdKind | null {
  if (id.length === 0 || id.length > MAX_ID) return null;
  if (WORK_SLUG.test(id)) return 'work';
  if (BUG_ID.test(id)) return 'bug';
  return null;
}

/** A commit id as typed (7 to 40 lower case hex digits). It still has to be resolved by git before it is used. */
export const SHA_RE = /^[0-9a-f]{7,40}$/;
