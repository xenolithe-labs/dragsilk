// The agent surface of the typed client (I-134, D726): which entries of the operation table an agent program may call,
// and a small table of declared reads. src/client/generate.ts turns this file, MUTATION_ARGS (src/cli/ops.ts) and
// graphql/schema.graphql into src/client/tracker.gen.ts; test/client/typed-client.test.ts fails when they differ.
// Pure data: no imports, no network.

/**
 * The mutations of MUTATION_ARGS an agent program may call, each with the one line its function shows. The function has
 * the mutation's name and takes exactly the mutation's arguments (all but `caller`, which the client adds).
 */
export const AGENT_MUTATIONS = {
  claimWork: 'Claim a work item: the agent name, and the model, branch and worktree it works in.',
  setStage: 'Move a work item to a stage (brief, design, build, review, ...); state and who it waits on are optional.',
  recordCheck: 'Record one check of a work item: result pass | fail | not-run; put the command and its exit code in note.',
  proveCheck: 'Record a check with the run that proves it (a clean run at the newest commit).',
  recordReview: 'Record a review of a work item: kind, verdict, and the review file in the repository.',
  addNote: 'Add a note to a work item; section plan | deviation | next | report | log.',
  handBack: 'Hand a work item back: a one-line summary and the full report.',
  linkBug: 'Link a bug (BUG-...) to a work item.',
  ask: 'Ask the owner a decision: a title, two or more options, your recommendation (an option key) and what it is about.',
  comment: 'Comment on a record; also = other record ids the comment is about.',
  commentAlso: 'Say a comment is also about another record.',
  linkEvidence: 'Link evidence already in the tracker (E-...) to more records.',
  addResearch: 'Record research: a title, its location (repo:path or a web address) and what it is about.',
  researchAlso: 'Say a research record is also about another record.',
  setSummary: "Set a record's summary (one line) and context (a short paragraph).",
  addExtractedFact: 'Record a fact your model extracted from a record\'s text, with its source and model.',
  dismissExtractedFact: 'Close an extracted fact you wrote (before the owner judges it).',
  addDependency: 'Work `id` depends on work `on` (no cycles).',
  removeDependency: 'Take a dependency between two work items away.',
  renewLease: 'Extend the lease of a work item you hold.',
} as const satisfies Record<string, string>;

/**
 * Every other entry of MUTATION_ARGS, with why an agent program does not get it. The test fails when an entry of the
 * table is in neither list, so a new mutation forces a choice.
 */
export const NOT_FOR_AGENTS = {
  answerDecision: 'owner only',
  logDecision: 'owner only (the D-number of an answer)',
  acknowledge: 'the orchestrator picks up owner changes',
  setItemStatus: 'the orchestrator',
  editItem: 'the orchestrator',
  addItem: 'the orchestrator',
  setItemInitiative: 'the orchestrator',
  linkItem: 'the orchestrator',
  unlinkItem: 'the orchestrator',
  newWork: 'the orchestrator',
  newInitiative: 'the orchestrator',
  editInitiative: 'the orchestrator',
  setInitiativeRepoSlug: 'the orchestrator',
  editDecision: 'the orchestrator',
  recommendDecision: 'the orchestrator',
  archive: 'the orchestrator',
  restore: 'the orchestrator',
  removeStub: 'the orchestrator',
  setWorkOwed: 'the orchestrator',
  linkMerge: 'the orchestrator',
  confirmExtractedFact: 'owner only',
  stopLink: 'the orchestrator (closes a link with no undo; dragsilk stop-link)',
  setExpectedArea: 'the orchestrator',
  removeExpectedArea: 'the orchestrator',
  setFeatureDocument: 'the orchestrator',
  researchRemove: 'the orchestrator',
  researchSupersede: 'the orchestrator',
  commentAlsoRemove: 'the orchestrator',
  addEvidence: 'its file must first be copied into the tracker home (dragsilk evidence does it; the upload endpoint is page only)',
  linkBugFile: 'dragsilk bug-file reads the repository to check the path',
  unlinkBugFile: 'dragsilk bug-file',
  recheckBugFile: 'dragsilk bug-file',
  syncNow: 'sync and import are the machine\'s, not a program\'s',
  importLegacy: 'sync and import',
  importRuns: 'sync and import',
  setRunCause: 'dragsilk runs',
} as const satisfies Record<string, string>;

export interface ReadEntry {
  /** The one line its function shows. */
  doc: string;
  /** A fixed read document with one root field; its variables become the function's argument object. */
  document: string;
}

/** The declared reads. Each document is validated against graphql/schema.graphql by the generator and the test. */
export const AGENT_READS = {
  context: {
    doc: 'Context before work about any record: one ranked text of at most budget characters (default and ceiling are settings).',
    document: 'query($id: ID!, $budget: Int) { contextRead(id: $id, budget: $budget) { id kind budget chars text cut firstCut lines { id kind tier status } } }',
  },
  find: {
    doc: 'Records whose id or title holds every word of q; live ones first.',
    document: 'query($q: String!, $limit: Int) { findRecords(q: $q, limit: $limit) { id kind title status archived } }',
  },
  research: {
    doc: 'Research records, newest first. about = a record id; state = current | superseded; search over title and summary.',
    document: 'query($about: ID, $state: String, $search: String, $limit: Int) { researchList(about: $about, state: $state, search: $search, limit: $limit) { id title summary date state location { text } about { id kind } } }',
  },
  comments: {
    doc: 'Comments, newest first; about = a record id.',
    document: 'query($about: ID, $limit: Int) { commentList(about: $about, limit: $limit) { id text at by origin originKind } }',
  },
  history: {
    doc: 'Every change that touched one record, newest first.',
    document: 'query($id: ID!, $limit: Int) { history(id: $id, limit: $limit) { id n at by action summary } }',
  },
  turns: {
    doc: "Whose turn it is on every open decision, waiting work item and commented bug.",
    document: 'query { turns { asOf rows { id kind who cause since } } }',
  },
  link: {
    doc: 'The stable link of a record in the page.',
    document: 'query($id: ID!) { link(id: $id) }',
  },
} as const satisfies Record<string, ReadEntry>;
