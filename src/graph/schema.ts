// The GraphQL schema: graphql/schema.graphql built by the Neo4j GraphQL Library (7.x), with our resolvers.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Neo4jGraphQL } from '@neo4j/graphql';
import type { GraphQLSchema } from 'graphql';
import type { App } from './core.ts';
import { buildResolvers } from './resolvers.ts';
import { repoRoot } from '../env.ts';

export const SCHEMA_PATH = join(repoRoot, 'graphql', 'schema.graphql');

export async function buildSchema(app: App): Promise<GraphQLSchema> {
  const typeDefs = readFileSync(SCHEMA_PATH, 'utf8');
  const lib = new Neo4jGraphQL({ typeDefs, driver: app.driver, resolvers: buildResolvers(app) });
  return lib.getSchema();
}
