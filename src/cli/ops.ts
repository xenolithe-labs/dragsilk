// The mutations `dragsilk` and the outbox replay send, with the GraphQL type of each argument (copied from
// graphql/schema.graphql; test/cli/ops.test.ts checks that every entry is still true). Pure: no network, no database.

/** argument name -> GraphQL type, for every argument but `caller`. */
export const MUTATION_ARGS = {
  newWork: { id: 'ID!', title: 'String!', release: 'ID', item: 'ID', from: 'ID', summary: 'String', context: 'String' },
  newInitiative: { title: 'String!', goal: 'String', items: '[ID!]', project: 'ID', summary: 'String' },
  editInitiative: { id: 'ID!', title: 'String', goal: 'String', status: 'InitiativeStatus' },
  setItemInitiative: { id: 'ID!', initiative: 'ID', before: 'ID' },
  claimWork: { id: 'ID!', agent: 'String!', model: 'String', branch: 'String', worktree: 'String', lease: 'Int' },
  renewLease: { id: 'ID!', minutes: 'Int' },
  setStage: { id: 'ID!', stage: 'String!', state: 'WorkState', on: 'WaitingOn', note: 'String' },
  recordCheck: { id: 'ID!', name: 'String!', result: 'String!', note: 'String' },
  proveCheck: { id: 'ID!', name: 'String!', result: 'String!', run: 'String!', note: 'String' },
  recordReview: { id: 'ID!', kind: 'String!', verdict: 'String!', file: 'String' },
  addNote: { id: 'ID!', section: 'String!', text: 'String!' },
  linkBug: { id: 'ID!', bug: 'ID!' },
  handBack: { id: 'ID!', summary: 'String!', report: 'String' },
  ask: { title: 'String!', options: '[OptionInput!]!', recommendation: 'String', about: '[ID!]', context: 'String', project: 'ID', summary: 'String' },
  editDecision: { id: 'ID!', title: 'String', options: '[OptionInput!]', recommendation: 'String', context: 'String', reopen: 'Boolean' },
  recommendDecision: { id: 'ID!', option: 'String!', why: 'String!' },
  logDecision: { id: 'ID!', d: 'String!' },
  answerDecision: { id: 'ID!', answer: 'String', note: 'String' },
  setItemStatus: { id: 'ID!', status: 'String!' },
  addItem: { title: 'String!', release: 'ID!', group: 'String', description: 'String', summary: 'String', context: 'String' },
  setSummary: { id: 'ID!', summary: 'String', context: 'String', replace: 'Boolean' },
  removeStub: { id: 'ID!' },
  editItem: { id: 'ID!', title: 'String', description: 'String', status: 'String', group: 'String', release: 'ID' },
  linkItem: { id: 'ID!', target: 'ID!' },
  unlinkItem: { id: 'ID!', target: 'ID!' },
  archive: { id: 'ID!' },
  restore: { id: 'ID!' },
  acknowledge: { ownerNs: '[Int!]', all: 'Boolean', note: 'String' },
  addEvidence: { id: 'ID', file: 'String!', kind: 'String!', title: 'String', bytes: 'Int', links: '[ID!]!', option: 'String', role: 'String' },
  syncNow: { path: 'String', since: 'String', quiet: 'Boolean' },
  comment: { id: 'ID!', text: 'String!', also: '[ID!]' },
  linkEvidence: { id: 'ID!', targets: '[ID!]!', role: 'String' },
  linkBugFile: { id: 'ID!', repo: 'String', path: 'String!', lines: 'String', symbol: 'String', at: 'String', confirmed: 'Boolean' },
  unlinkBugFile: { id: 'ID!', repo: 'String', path: 'String!', lines: 'String', symbol: 'String' },
  setWorkOwed: { id: 'ID!', reason: 'String', clear: 'Boolean' },
  stopLink: { from: 'ID!', to: 'ID!', reason: 'String!', at: 'String' },
  linkMerge: { commit: 'String!', repo: 'String', work: 'ID', none: 'Boolean', reason: 'String!' },
  recheckBugFile: { id: 'ID!', repo: 'String', path: 'String!', lines: 'String', symbol: 'String' },
  commentAlso: { id: 'ID!', target: 'ID!' },
  commentAlsoRemove: { id: 'ID!', target: 'ID!' },
  setExpectedArea: { id: 'ID!', area: 'String!' },
  removeExpectedArea: { id: 'ID!', area: 'String!' },
  setFeatureDocument: { feature: 'ID!', repo: 'String', path: 'String!', verdict: 'String!' },
  addResearch: { title: 'String!', location: 'String!', summary: 'String', about: '[ID!]', project: 'ID' },
  researchAlso: { id: 'ID!', target: 'ID!' },
  researchRemove: { id: 'ID!', target: 'ID!' },
  researchSupersede: { id: 'ID!', by: 'ID' },
  setInitiativeRepoSlug: { id: 'ID!', slug: 'String' },
  importLegacy: { kind: 'String!', json: 'String!' },
  setRunCause: { machine: 'String', runId: 'String!', class: 'String', stage: 'String', signature: 'String', bug: 'ID', note: 'String', remove: 'Boolean' },
  importRuns: { rebuild: 'Boolean', rawMissing: 'Boolean', note: 'String', acceptLoss: '[String!]' },
  addDependency: { id: 'ID!', on: 'ID!' },
  removeDependency: { id: 'ID!', on: 'ID!' },
  addExtractedFact: { subject: 'ID!', statement: 'String!', object: 'ID', source: 'ID!', quote: 'String', lines: 'String', model: 'String!' },
  confirmExtractedFact: { id: 'ID!', note: 'String' },
  dismissExtractedFact: { id: 'ID!', note: 'String' },
} as const satisfies Record<string, Record<string, string>>;

export type MutationName = keyof typeof MUTATION_ARGS;
export const isMutationName = (s: string): s is MutationName => Object.hasOwn(MUTATION_ARGS, s);

export const DONE_SELECTION = 'ok id message change { id n ownerN summary }';

/** The document for one call: only the variables that are given are declared (the others stay unset). */
export function mutationDocument(name: string, variables: Record<string, unknown>): string {
  if (!isMutationName(name)) throw new Error(`unknown mutation "${name}"`);
  const types: Record<string, string> = MUTATION_ARGS[name];
  const given = Object.keys(variables).filter((k) => variables[k] !== undefined);
  for (const k of given) if (!(k in types)) throw new Error(`mutation ${name} has no argument "${k}"`);
  const decl = [...given.map((k) => `$${k}: ${types[k]}`), '$caller: CallerInput!'].join(', ');
  const args = [...given.map((k) => `${k}: $${k}`), 'caller: $caller'].join(', ');
  return `mutation(${decl}) { ${name}(${args}) { ${DONE_SELECTION} } }`;
}

/** What every mutation answers. */
export interface DoneOut {
  ok: boolean;
  id: string | null;
  message: string | null;
  change: { id: string; n: number; ownerN: number | null; summary: string } | null;
}

/** How a call went, whatever carried it (HTTP from `dragsilk`, a direct call inside the server). */
export type CallOutcome =
  | { kind: 'ok'; done: DoneOut }
  /** Nobody answered, the database is down, or the wait ran out: the call may be kept and sent later. */
  | { kind: 'unreachable'; why: string }
  /** The tracker understood and said no (BAD_INPUT, NOT_FOUND, REFUSED, TOO_LARGE, a document it did not accept). */
  | { kind: 'refused'; code: string; message: string }
  /** A fault of the tracker, or something that is not the tracker: neither sent nor thrown away. */
  | { kind: 'fault'; message: string };

const REFUSAL_CODES = new Set(['BAD_INPUT', 'NOT_FOUND', 'REFUSED', 'TOO_LARGE', 'BAD_REQUEST']);

interface GqlError {
  message?: unknown;
  extensions?: { code?: unknown };
}

/** Turn an HTTP status and a parsed JSON body into a CallOutcome for the mutation `name`. */
export function classify(status: number, body: unknown, name: string): CallOutcome {
  const o = typeof body === 'object' && body !== null ? (body as { data?: Record<string, unknown> | null; errors?: GqlError[] }) : null;
  const errors = Array.isArray(o?.errors) ? o.errors : [];
  const code = (e: GqlError | undefined): string => (typeof e?.extensions?.code === 'string' ? e.extensions.code : '');
  const text = (e: GqlError | undefined): string => (typeof e?.message === 'string' ? e.message : 'no reason given');
  // OTHER_HOME (N-8): the port now serves another data home; for this caller its own server is not reachable, and the call waits for it
  if (status === 503 || errors.some((e) => code(e) === 'DB_DOWN' || code(e) === 'DB_AUTH' || code(e) === 'OTHER_HOME')) {
    const e = errors.find((x) => code(x) === 'DB_DOWN' || code(x) === 'DB_AUTH' || code(x) === 'OTHER_HOME');
    return { kind: 'unreachable', why: e ? text(e) : "the tracker's database is not reachable" };
  }
  if (status === 200 && o?.data && typeof o.data[name] === 'object' && o.data[name] !== null && errors.length === 0) return { kind: 'ok', done: o.data[name] as DoneOut };
  const first = errors[0];
  if (first && REFUSAL_CODES.has(code(first))) return { kind: 'refused', code: code(first), message: text(first) };
  if (status === 400 && first) return { kind: 'refused', code: 'BAD_REQUEST', message: text(first) };
  return { kind: 'fault', message: `the tracker answered ${status}${first ? `: ${text(first)}` : ''}` };
}
