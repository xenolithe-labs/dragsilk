// The context bundle's table (W210 a): the typed edges that already exist, with the direction to read them, the rank of the
// neighbour they reach, and how many of them a bundle takes. A new reason for two records to be related is one row here, not
// a new edge. Read time only: nothing is stored, so nothing can go stale, and a cache rebuild changes nothing.
export interface ContextRow {
  /** The type of the record the bundle is for. */
  from: string;
  /** The edge type, read from `from` (`out`) or into `from` (`in`). */
  via: string;
  dir: 'out' | 'in';
  /** The label of the neighbour. */
  to: string;
  /** 1 explains this record; 2 is closely related; 3 is something that depends on it. */
  rank: 1 | 2 | 3;
  /** At most this many of the newest (inbound rows only). */
  newest?: number;
  /** The link in plain words, after the kind: a hub says "32 items in this release", a neighbour line "item it is in I-041". The page never shows the edge name. */
  word?: string;
}

/** The words of a neighbour line (round 5, review C11): the same table as the hub words, found by what the record is, the edge and the neighbour's kind. */
export const lineWord = (fromKind: string, via: string, dir: string, toKind: string): string =>
  CONTEXT_TABLE.find((r) => r.from.toLowerCase() === fromKind.toLowerCase() && r.via === via && r.dir === dir && r.to.toLowerCase() === toKind.toLowerCase())?.word ?? '';

export const CONTEXT_CAP = 7;
/** A node with more inbound links than this (counted over the inbound rows of the table, nothing else: not its history or project edges) shows counts and its newest few, no neighbour lines (W210). */
export const HUB_LINKS = 25;
export const HUB_NEWEST = 3;

export const CONTEXT_TABLE: readonly ContextRow[] = [
  { from: 'Decision', via: 'ABOUT', dir: 'out', to: 'Work', rank: 1, word: 'this is about' },
  { from: 'Decision', via: 'ABOUT', dir: 'out', to: 'Item', rank: 1, word: 'this is about' },
  { from: 'Decision', via: 'ABOUT', dir: 'out', to: 'Bug', rank: 1, word: 'this is about' },
  { from: 'Decision', via: 'CONCERNS', dir: 'out', to: 'Release', rank: 2, word: 'this concerns' },
  { from: 'Work', via: 'BUILDS', dir: 'out', to: 'Item', rank: 1, word: 'it builds' },
  { from: 'Work', via: 'FOR_RELEASE', dir: 'out', to: 'Release', rank: 2, word: 'it is for' },
  { from: 'Work', via: 'ABOUT', dir: 'in', to: 'Decision', rank: 3, newest: 3, word: 'about this work item' },
  { from: 'Work', via: 'FOUND_BY', dir: 'in', to: 'Bug', rank: 3, newest: 3, word: 'found by this work item' },
  { from: 'Item', via: 'IN_INITIATIVE', dir: 'out', to: 'Initiative', rank: 1, word: 'it is in' },
  { from: 'Item', via: 'IN_RELEASE', dir: 'out', to: 'Release', rank: 1, word: 'it is in' },
  { from: 'Item', via: 'ABOUT', dir: 'in', to: 'Decision', rank: 2, newest: 3, word: 'about this item' },
  { from: 'Item', via: 'BUILDS', dir: 'in', to: 'Work', rank: 3, newest: 3, word: 'building this item' },
  { from: 'Item', via: 'COVERS', dir: 'out', to: 'Bug', rank: 2, newest: 3, word: 'it covers' },
  { from: 'Bug', via: 'FOUND_BY', dir: 'out', to: 'Work', rank: 1, word: 'that found it' },
  { from: 'Bug', via: 'HOLDS', dir: 'out', to: 'Release', rank: 1, word: 'it holds back' },
  { from: 'Bug', via: 'COVERS', dir: 'in', to: 'Item', rank: 1, word: 'covering this bug' },
  { from: 'Bug', via: 'ABOUT', dir: 'in', to: 'Decision', rank: 2, newest: 3, word: 'about this bug' },
  { from: 'Initiative', via: 'GROUP_IN', dir: 'out', to: 'Release', rank: 2, word: 'it works in' },
  { from: 'Initiative', via: 'IN_INITIATIVE', dir: 'in', to: 'Item', rank: 3, newest: 3, word: 'in this initiative' },
  { from: 'Release', via: 'IN_RELEASE', dir: 'in', to: 'Item', rank: 3, newest: 3, word: 'in this release' },
  { from: 'Release', via: 'CONCERNS', dir: 'in', to: 'Decision', rank: 3, newest: 3, word: 'about this release' },
  { from: 'Release', via: 'GROUP_IN', dir: 'in', to: 'Initiative', rank: 3, newest: 3, word: 'working in this release' },
  { from: 'Evidence', via: 'SHOWS', dir: 'out', to: 'Work', rank: 1, word: 'it shows' },
  { from: 'Evidence', via: 'SHOWS', dir: 'out', to: 'Item', rank: 1, word: 'it shows' },
  { from: 'Evidence', via: 'SHOWS', dir: 'out', to: 'Bug', rank: 1, word: 'it shows' },
  { from: 'Evidence', via: 'SHOWS', dir: 'out', to: 'Decision', rank: 1, word: 'it shows' },
  { from: 'Comment', via: 'COMMENT_ON', dir: 'out', to: 'Work', rank: 1, word: 'it comments on' },
  { from: 'Comment', via: 'COMMENT_ON', dir: 'out', to: 'Item', rank: 1, word: 'it comments on' },
  { from: 'Comment', via: 'COMMENT_ON', dir: 'out', to: 'Bug', rank: 1, word: 'it comments on' },
  { from: 'Comment', via: 'COMMENT_ON', dir: 'out', to: 'Decision', rank: 1, word: 'it comments on' },
  { from: 'Research', via: 'ABOUT', dir: 'out', to: 'Work', rank: 1, word: 'it is about' },
  { from: 'Research', via: 'ABOUT', dir: 'out', to: 'Item', rank: 1, word: 'it is about' },
  { from: 'Research', via: 'ABOUT', dir: 'out', to: 'Bug', rank: 1, word: 'it is about' },
];
