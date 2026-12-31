// The information endpoint (W176 C): GET /api/info answers, for an agent that knows nothing yet, where the GraphQL API is, how to
// authenticate, where the schema is, every operation with a short example, and the rules of the protocol. The operations and
// their arguments come from the schema the server runs (so they cannot drift); the rules come from the public protocol page (D768: one source,
// docs/protocol.md, which the development checkout keeps in public-docs/docs/protocol.md; no other file is read). No secret is
// in it: the tracker has no token, the password of the database never leaves the server, and nothing here reads a secret file.
import { existsSync, readFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import {
  isEnumType, isInputObjectType, isListType, isNonNullType, isObjectType, isScalarType, print, parse,
  type GraphQLArgument, type GraphQLField, type GraphQLInputType, type GraphQLNamedType, type GraphQLOutputType, type GraphQLSchema, type GraphQLType,
} from 'graphql';
import { repoRoot } from '../env.ts';
import { ALL_EDGE_TYPES, ALL_LABELS, EDGES, NODES } from '../model/model.ts';
import { CHECK_RESULTS, ITEM_STATUSES, NOTE_SECTION, REVIEW_KINDS, STAGES } from '../lib/types.ts';

/** The header every POST to /graphql carries (the server refuses a POST without it). One constant for the server and this page. */
export const DRAGSILK_HEADER = 'X-Dragsilk';
export const GRAPHQL_PATH = '/graphql';
export const INFO_PATH = '/api/info';
export const SCHEMA_PATH_URL = '/api/schema';

const named = (t: GraphQLInputType | GraphQLOutputType): GraphQLNamedType => {
  let x: GraphQLType = t;
  while (isNonNullType(x) || isListType(x)) x = x.ofType;
  return x as GraphQLNamedType;
};

/** A short, valid example value of an input type. */
function sample(t: GraphQLInputType, hint: string, depth = 0): string {
  if (isNonNullType(t)) return sample(t.ofType, hint, depth);
  if (isListType(t)) return `[${sample(t.ofType, hint, depth)}]`;
  if (isEnumType(t)) return t.getValues()[0]!.name;
  if (isInputObjectType(t)) {
    if (depth > 2) return '{}';
    const fields = Object.values(t.getFields()).filter((f) => isNonNullType(f.type));
    return `{${fields.map((f) => `${f.name}: ${sample(f.type, f.name, depth + 1)}`).join(', ')}}`;
  }
  switch ((t as { name: string }).name) {
    case 'Int':
    case 'Float':
      return '1';
    case 'Boolean':
      return 'true';
    case 'ID':
      return `"<${hint === 'id' ? 'record id' : hint}>"`;
    default:
      return `"<${hint}>"`;
  }
}

function selection(t: GraphQLOutputType, depth = 0): string {
  const n = named(t);
  if (isScalarType(n) || isEnumType(n)) return '';
  if (!isObjectType(n) || depth > 1) return '{ __typename }';
  const fields = Object.values(n.getFields()).filter((f) => f.args.length === 0);
  const scalars = fields.filter((f) => { const x = named(f.type); return isScalarType(x) || isEnumType(x); }).slice(0, 4).map((f) => f.name);
  const more = n.name === 'Done' ? ' change { id n summary }' : '';
  return `{ ${scalars.join(' ') || '__typename'}${more} }`;
}

export interface OperationInfo {
  name: string;
  kind: 'query' | 'mutation';
  description: string;
  args: { name: string; type: string; required: boolean }[];
  example: string;
}

function operation(kind: 'query' | 'mutation', f: GraphQLField<unknown, unknown>): OperationInfo {
  const args = f.args.filter((a: GraphQLArgument) => a.name !== 'caller');
  const required = args.filter((a) => isNonNullType(a.type) && a.defaultValue === undefined);
  const parts = required.map((a) => `${a.name}: ${sample(a.type, a.name)}`);
  if (kind === 'mutation') parts.push('caller: {by: "<your agent id>"}');
  const call = `${f.name}${parts.length ? `(${parts.join(', ')})` : ''} ${selection(f.type)}`.trim();
  const doc = `${kind === 'mutation' ? 'mutation' : 'query'} { ${call} }`;
  // an example that is not valid GraphQL would mislead the one reader this page is for
  print(parse(doc));
  return {
    name: f.name,
    kind,
    description: (f.description ?? '').trim(),
    args: f.args.map((a) => ({ name: a.name, type: String(a.type), required: isNonNullType(a.type) && a.defaultValue === undefined })),
    example: doc,
  };
}

export function operationsOf(schema: GraphQLSchema): OperationInfo[] {
  const out: OperationInfo[] = [];
  for (const [kind, t] of [['query', schema.getQueryType()], ['mutation', schema.getMutationType()]] as const) {
    if (!t) continue;
    for (const f of Object.values(t.getFields())) out.push(operation(kind, f as GraphQLField<unknown, unknown>));
  }
  return out;
}

/** The rules of the protocol page, one entry per bullet: the list under its `## Rules` heading (or a `Rules:` line) until the next `## ` heading. */
export function rulesOf(protocol: string): string[] {
  const m = /\n(?:## Rules|Rules:)[ \t]*\n/.exec(protocol);
  if (!m) return [];
  const rest = protocol.slice(m.index + m[0].length - 1);
  const end = rest.search(/\n## /);
  const block = end < 0 ? rest : rest.slice(0, end);
  const rules: string[] = [];
  for (const line of block.split('\n')) {
    if (line.startsWith('- ')) rules.push(line.slice(2).trim());
    else if (/^\s+\S/.test(line) && rules.length) rules[rules.length - 1] += ` ${line.trim()}`;
  }
  return rules;
}

export interface Who {
  /** The folder the tracker runs from. */
  repoRoot: string;
  /** The home folder of the user who runs it. */
  home: string;
  /** The user name. */
  user: string;
}

/**
 * Text that leaves this machine (to a phone, to an agent) never names where the tracker lives or who runs it (M1). Any absolute path
 * under /Users/<name>/ or /home/<name>/ goes, whatever the checkout is called; so do the folder the tracker runs from, the home folder
 * and the user name wherever they stand (also inside a longer word). The folder is checked as given, so a renamed checkout cannot
 * leave the old name behind.
 */
export function scrubPaths(text: string, who: Who): string {
  let out = text;
  if (who.repoRoot) out = out.split(who.repoRoot).join('<the tracker folder>');
  out = out.replace(/\/(?:Users|home)\/[^/\s`'")\]]+(?:\/[^\s`'")\]]*)?/g, '<a folder on this computer>');
  if (who.home && who.home !== '/') out = out.split(who.home).join('~');
  if (who.user && who.user.length >= 3) out = out.split(who.user).join('<user>');
  return out;
}

let protocolMemo: string | null | undefined;
/** The protocol page: docs/protocol.md of the public tree, public-docs/docs/protocol.md in the development checkout (laid over the root by the cut). */
export const protocolPage = (): string | null => [join(repoRoot, 'public-docs', 'docs', 'protocol.md'), join(repoRoot, 'docs', 'protocol.md')].find((f) => existsSync(f)) ?? null;

/** The protocol page with this machine's folder, home and user name taken out. Null when the page is not there. */
export function protocolText(): string | null {
  if (protocolMemo === undefined) {
    try {
      const page = protocolPage();
      protocolMemo = page === null ? null : scrubPaths(readFileSync(page, 'utf8'), { repoRoot, home: homedir(), user: userInfo().username });
    } catch {
      protocolMemo = null;
    }
  }
  return protocolMemo;
}

export function buildInfo(o: { origin: string; schema: GraphQLSchema; networkOn: boolean; homeId?: string; profiles?: readonly { id: string; file: string; sha256: string }[] }): Record<string, unknown> {
  const protocol = protocolText();
  return {
    name: 'Dragsilk',
    ...(o.homeId ? { dataHome: { id: o.homeId, note: 'Which data folder this server serves (a hash of its path, not the path). `dragsilk` talks only to the server of its own data folder.' } } : {}),
    about: 'A local work tracker: one graph (Neo4j) behind one GraphQL API. Read and write it through GraphQL; `dragsilk` is only a thin client of this same API.',
    graphql: {
      url: `${o.origin}${GRAPHQL_PATH}`,
      method: 'POST',
      headers: { 'content-type': 'application/json', [DRAGSILK_HEADER.toLowerCase()]: '1' },
      body: '{"query": "<GraphQL document>", "variables": {…}}',
      answers: 'HTTP 200 with {data, errors}. A refusal has errors[0].extensions.code of BAD_INPUT, NOT_FOUND, REFUSED or TOO_LARGE and says in plain words what to do. 503 = the database is down.',
    },
    authentication: {
      password: 'none. There is no token or password to send, and none is shown here.',
      required: `Every POST carries the header ${DRAGSILK_HEADER}: 1 (the server refuses a POST without it).`,
      reach: o.networkOn ? 'The server answers this computer (127.0.0.1) and paired devices on the home network.' : 'The server answers this computer (127.0.0.1) only.',
      whoYouAre: 'Every mutation takes caller: {by: "<your agent id>", clientKey: "<optional unique key>"}. The same clientKey makes a repeated call apply once. A name that starts with "owner" is refused: it belongs to the owner\'s page.',
    },
    schema: { sdl: `${o.origin}${SCHEMA_PATH_URL}`, introspection: 'also available by the standard introspection query on POST /graphql' },
    model: {
      note: 'Only what is declared here may be stored; the server refuses any other label, edge type or property, and GraphQL inputs are closed.',
      labels: [...ALL_LABELS].sort(),
      edgeTypes: [...ALL_EDGE_TYPES].sort(),
      nodes: Object.fromEntries(Object.entries(NODES).map(([k, v]) => [k, { labels: v.labels, properties: v.props, cache: v.cache === true }])),
      edges: Object.fromEntries(Object.entries(EDGES).map(([k, v]) => [k, { from: v.from, to: v.to, properties: v.props, cache: v.cache === true }])),
    },
    vocabulary: {
      note: 'Words a mutation argument may take where GraphQL cannot hold them as enum values (they have a hyphen). The server refuses any other.',
      stages: [...STAGES],
      itemStatuses: [...ITEM_STATUSES],
      releaseStatuses: ['planned', 'in-progress', 'released'],
      checkResults: [...CHECK_RESULTS],
      reviewKinds: [...REVIEW_KINDS],
      noteSections: Object.keys(NOTE_SECTION),
      releaseIds: '<project>@<version>, for example my-app@1.2.0 or my-app@backlog; a bare version works where one project has it',
    },
    /** The project profiles the server read at its start, with the hash of each file: a start with an older file is visible. */
    profiles: (o.profiles ?? []).map((p) => ({ id: p.id, file: p.file, sha256: p.sha256 })),
    operations: operationsOf(o.schema),
    rules: protocol ? rulesOf(protocol) : [],
    protocol: protocol ?? 'The protocol page (docs/protocol.md) is not available on this server.',
  };
}
