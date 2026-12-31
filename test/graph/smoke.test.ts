import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openGraph, reset, type Graph } from './helper.ts';

let g: Graph;
beforeAll(async () => {
  g = openGraph();
  await reset(g.driver);
});
afterAll(async () => g.close());

describe('smoke', () => {
  it('builds the schema and answers health', async () => {
    const r = await g.gql('{ health { database version nodeCount } }');
    console.log(JSON.stringify(r));
    expect(r.errors).toBeUndefined();
  });
  it('generated read works', async () => {
    const r = await g.gql('{ stages(sort: [{position: ASC}]) { id title position } }');
    console.log(JSON.stringify(r).slice(0, 300));
    expect(r.errors).toBeUndefined();
  });
});
