// Bounds for one GraphQL document, checked before it is validated or run: a document that is deeper, or asks for more
// root fields or more aliases, than the page ever does is refused with a plain message. (A local tool: this stops a
// runaway agent script from making the server spend minutes on one request, not an attacker.)
import { Kind, type DocumentNode, type FragmentDefinitionNode, type SelectionSetNode } from 'graphql';

export const MAX_DEPTH = 10;
export const MAX_ROOT_FIELDS = 25;
export const MAX_ALIASES = 25;

/** The reason this document is too big, or null. Fragments are followed once each (cycles count as nothing: validation refuses them next). */
export function documentTooBig(doc: DocumentNode): string | null {
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const d of doc.definitions) if (d.kind === Kind.FRAGMENT_DEFINITION) fragments.set(d.name.value, d);
  const depthMemo = new Map<string, number>();
  const active = new Set<string>();
  const depthOf = (s: SelectionSetNode | undefined): number => {
    if (!s) return 0;
    let max = 0;
    for (const sel of s.selections) {
      if (sel.kind === Kind.FIELD) max = Math.max(max, 1 + depthOf(sel.selectionSet));
      else if (sel.kind === Kind.INLINE_FRAGMENT) max = Math.max(max, depthOf(sel.selectionSet));
      else {
        const name = sel.name.value;
        if (active.has(name)) continue;
        let d = depthMemo.get(name);
        if (d === undefined) {
          active.add(name);
          d = depthOf(fragments.get(name)?.selectionSet);
          active.delete(name);
          depthMemo.set(name, d);
        }
        max = Math.max(max, d);
      }
    }
    return max;
  };
  let aliases = 0;
  const countAliases = (s: SelectionSetNode | undefined): void => {
    if (!s) return;
    for (const sel of s.selections) {
      if (sel.kind === Kind.FIELD) {
        if (sel.alias) aliases++;
        countAliases(sel.selectionSet);
      } else if (sel.kind === Kind.INLINE_FRAGMENT) countAliases(sel.selectionSet);
    }
  };
  let roots = 0;
  const rootsOf = (s: SelectionSetNode, seen: Set<string>): number => {
    let n = 0;
    for (const sel of s.selections) {
      if (sel.kind === Kind.FIELD) n++;
      else if (sel.kind === Kind.INLINE_FRAGMENT) n += rootsOf(sel.selectionSet, seen);
      else if (!seen.has(sel.name.value)) {
        seen.add(sel.name.value);
        const f = fragments.get(sel.name.value);
        if (f) n += rootsOf(f.selectionSet, seen);
      }
    }
    return n;
  };
  for (const d of doc.definitions) {
    if (d.kind === Kind.OPERATION_DEFINITION) {
      if (depthOf(d.selectionSet) > MAX_DEPTH) return `the query is nested deeper than ${MAX_DEPTH} levels`;
      roots += rootsOf(d.selectionSet, new Set());
      countAliases(d.selectionSet);
    } else if (d.kind === Kind.FRAGMENT_DEFINITION) countAliases(d.selectionSet);
  }
  if (roots > MAX_ROOT_FIELDS) return `the query asks for ${roots} fields at the top, at most ${MAX_ROOT_FIELDS} are allowed in one request`;
  if (aliases > MAX_ALIASES) return `the query uses ${aliases} aliases, at most ${MAX_ALIASES} are allowed in one request`;
  return null;
}
