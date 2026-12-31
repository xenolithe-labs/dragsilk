import { createRequire } from 'node:module';
import { defineConfig } from 'vitest/config';

// `graphql` ships an ESM and a CommonJS build. @neo4j/graphql (CommonJS) loads the CommonJS one; plain Node ESM
// resolves `graphql` to that same build, but Vite prefers the ESM build, which would make two copies in the tests
// ("Cannot use GraphQLSchema ... from another module"). The alias pins the tests to the CommonJS build too.
const graphqlCjs = createRequire(import.meta.url).resolve('graphql');

export default defineConfig({
  resolve: { alias: { graphql: graphqlCjs } },
  test: {
    include: ['test/**/*.test.ts', 'private/**/*.test.ts'],
    testTimeout: 60000,
    hookTimeout: 120000,
    globalSetup: ['test/global-setup.ts'],
    // The graph tests share one database, wiped between files: one file at a time.
    fileParallelism: false,
  },
});
