// Which entries of the owner's feed a filter means: one place for `dragsilk wait` (bin/dragsilk.ts) and the MCP `feed` read
// (src/client/shapes.ts). Pure: no imports.

export interface FeedEntryLike {
  action: string;
  changed: { __typename?: string; id: string }[];
}

/** The entry is about a decision: its action says so, or it touched a decision or one of its options. */
export const isDecisionEntry = (c: FeedEntryLike): boolean => c.action.startsWith('decision.') || c.changed.some((x) => x.__typename === 'Decision' || x.__typename === 'Option');

/** The decisions an entry touched (an option `W12/a` is its decision `W12`). */
export const decisionIdsOf = (c: FeedEntryLike): string[] => c.changed.filter((x) => x.__typename === 'Decision' || x.__typename === 'Option').map((x) => x.id.split('/')[0]!);

/** `for`: decision | comment keep only those entries; feed and any keep all. */
export const matchesKind = (c: FeedEntryLike, kind: string | undefined): boolean => (kind !== 'decision' || isDecisionEntry(c)) && (kind !== 'comment' || c.action === 'comment');

/**
 * `about`: an entry is about a record when it touched it, or (a decision) when the decision was asked about it (`dragsilk ask --about
 * <slug>`): `aboutOf` says, per decision id, the record ids it was asked about.
 */
export const matchesAbout = (c: FeedEntryLike, about: ReadonlySet<string>, aboutOf: ReadonlyMap<string, readonly string[]>): boolean =>
  about.size === 0 || c.changed.some((x) => about.has(x.id) || about.has(x.id.split('/')[0]!)) || decisionIdsOf(c).some((id) => (aboutOf.get(id) ?? []).some((a) => about.has(a)));
