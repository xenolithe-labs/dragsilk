// Id patterns and the one lookup that turns an id the caller gave into a record.
import { bad, notFound } from './errors.ts';
import { resolveReleaseId } from './release-names.ts';
import type { Tx } from './tx.ts';

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;
export const ITEM_RE = /^I-\d{3,}$/;
export const DECISION_RE = /^W\d+$/;
export const BUG_RE = /^BUG-[A-Za-z0-9-]{1,200}$/;
export const EVIDENCE_RE = /^E-\d{4,}$/;
export const OPTION_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
export const OPTION_ID_RE = /^W\d+\/[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
export const RELEASE_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/;
export const D_RE = /^D\d+$/;
/** Round 4, slice 2: a research record. */
export const RESEARCH_RE = /^R-\d{3,}$/;
export const INITIATIVE_RE = /^P-\d{3,}$/;
/** The shape of the version part of a NEW release: a version number (git-safe for integrate/<version>, never another record's id). */
export const NEW_RELEASE_RE = /^\d+\.\d+(\.\d+)?(-[a-z0-9]+)?$/;
/** A project id: a slug of at most 40 characters. A release id is `<project>@<version>` (W200). */
export const PROJECT_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** The two shelves: they cannot be released and sit after the releases. */
export const SHELF_IDS: readonly string[] = ['backlog', 'later'];

export type Kind = 'release' | 'item' | 'work' | 'bug' | 'decision' | 'option' | 'evidence' | 'initiative' | 'research';

export const LABEL: Record<Kind, string> = {
  release: 'Release',
  item: 'Item',
  work: 'Work',
  bug: 'Bug',
  decision: 'Decision',
  option: 'Option',
  evidence: 'Evidence',
  initiative: 'Initiative',
  research: 'Research',
};
const KINDS = Object.keys(LABEL) as Kind[];

export const uidOf = (kind: Kind, id: string): string => `${kind}:${id}`;

export interface Ref {
  kind: Kind;
  id: string;
  uid: string;
}

const short = (s: string): string => s.replace(/[\u0000-\u001f]/g, ' ').slice(0, 80);

/** The kind an id has by its shape alone; null for a slug or release name (the graph decides those). */
export function kindByShape(id: string): Kind | null {
  if (ITEM_RE.test(id)) return 'item';
  if (INITIATIVE_RE.test(id)) return 'initiative';
  if (DECISION_RE.test(id)) return 'decision';
  if (BUG_RE.test(id)) return 'bug';
  if (EVIDENCE_RE.test(id)) return 'evidence';
  if (RESEARCH_RE.test(id)) return 'research';
  if (OPTION_ID_RE.test(id)) return 'option';
  return null;
}

/** An id of a record that exists. `kind:id` (for example `release:backlog`) names the kind outright. */
export async function resolve(tx: Tx, raw: unknown, what = 'id'): Promise<Ref> {
  if (typeof raw !== 'string' || raw.trim() === '') return bad(`"${what}" must be a record id`);
  const id = raw.trim();
  if (id.length > 220) return bad(`"${what}" is too long`);
  const colon = id.indexOf(':');
  if (colon > 0 && (KINDS as string[]).includes(id.slice(0, colon))) {
    const kind = id.slice(0, colon) as Kind;
    const bare = id.slice(colon + 1);
    const hit = await tx.one(`MATCH (n:Record {uid: $uid}) RETURN n.id AS id`, { uid: uidOf(kind, bare) });
    return hit ? { kind, id: bare, uid: uidOf(kind, bare) } : notFound(`unknown record "${short(id)}"`);
  }
  const shaped = kindByShape(id);
  if (shaped) {
    const hit = await tx.one(`MATCH (n:Record {uid: $uid}) RETURN n.id AS id`, { uid: uidOf(shaped, id) });
    return hit ? { kind: shaped, id, uid: uidOf(shaped, id) } : notFound(`unknown ${shaped} "${short(id)}"`);
  }
  if (SLUG_RE.test(id)) {
    const w = await tx.one(`MATCH (n:Record {uid: $uid}) RETURN n.id AS id`, { uid: uidOf('work', id) });
    if (w) return { kind: 'work', id, uid: uidOf('work', id) };
  }
  if (RELEASE_RE.test(id)) {
    const r = await tx.one(`MATCH (n:Record {uid: $uid}) RETURN n.id AS id`, { uid: uidOf('release', id) });
    if (r) return { kind: 'release', id, uid: uidOf('release', id) };
    // a bare version (0.8.0, backlog) names the release of the one project that has it
    const full = await resolveReleaseId(tx, id);
    if (full) return { kind: 'release', id: full, uid: uidOf('release', full) };
  }
  if (!SLUG_RE.test(id) && !RELEASE_RE.test(id)) return bad(`"${short(id)}" is not a record id`);
  return notFound(`unknown record "${short(id)}"`);
}

/** Like resolve, but the record must be one of these kinds. */
export async function resolveAs(tx: Tx, raw: unknown, kinds: Kind[], what: string): Promise<Ref> {
  const r = await resolve(tx, raw, what);
  if (!kinds.includes(r.kind)) return bad(`"${what}" "${short(r.id)}" is a ${r.kind}; a ${kinds.join(' or ')} is needed`);
  return r;
}
