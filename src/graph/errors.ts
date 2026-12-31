import { GraphQLError } from 'graphql';

export type RefusalCode = 'BAD_INPUT' | 'NOT_FOUND' | 'REFUSED' | 'TOO_LARGE' | 'MAC_ONLY';

/** A refusal in plain words: the call was understood and is not allowed. Nothing was changed. */
export class Refusal extends Error {
  readonly status: number;
  readonly code: RefusalCode;
  constructor(message: string, status = 400, code: RefusalCode = status === 404 ? 'NOT_FOUND' : 'BAD_INPUT') {
    super(message);
    this.name = 'Refusal';
    this.status = status;
    this.code = code;
  }
}

export const bad = (m: string): never => {
  throw new Refusal(m, 400, 'BAD_INPUT');
};
export const refuse = (m: string): never => {
  throw new Refusal(m, 400, 'REFUSED');
};
export const notFound = (m: string): never => {
  throw new Refusal(m, 404, 'NOT_FOUND');
};

/** The database cannot be reached (the server answers 503). */
export class DbDown extends Error {
  readonly code = 'DB_DOWN';
  constructor() {
    super("The tracker's database is not reachable. Start it with: pnpm db:up");
    this.name = 'DbDown';
  }
}

/** Turn a Refusal into the GraphQL error a client sees; everything else is left to the caller. */
export function toGraphQLError(e: Refusal): GraphQLError {
  return new GraphQLError(e.message, { extensions: { code: e.code, status: e.status }, originalError: e });
}
