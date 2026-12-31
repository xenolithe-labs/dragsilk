// The declared model (W176 C): what the guard refuses, that the model is consistent, that every Cypher statement in src/
// passes the guard, and that the database holds nothing the model does not declare.
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertDeclared, ModelViolation, modelProblems } from '../src/db/guard.ts';
import { EDGES, NODES } from '../src/model/model.ts';
import { constraintsText, modelFindings } from '../src/graph/model-check.ts';
import { read } from '../src/graph/core.ts';
import { restoreInto } from '../src/ops/restore.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { ROOT } from './helpers.ts';

describe('the guard', () => {
  it('lets a declared write through', () => {
    expect(modelProblems(`MATCH (i:Item {id: $id}), (r:Release {id: $rel}) CREATE (i)-[:IN_RELEASE {position: toFloat($pos), since: datetime($now)}]->(r)`)).toEqual([]);
    expect(modelProblems(`MERGE (b:Bug:Record {id: $id}) ON CREATE SET b.uid = 'bug:' + $id SET b.title = $title REMOVE b.stub`)).toEqual([]);
  });
  it('refuses a label, an edge type and a property that are not declared', () => {
    expect(modelProblems(`CREATE (n:Gadget {id: $id})`)).toEqual(['label Gadget']);
    expect(modelProblems(`MATCH (a:Item), (b:Release) CREATE (a)-[:LIKES]->(b)`)).toEqual(['edge type LIKES']);
    expect(modelProblems(`MATCH (n:Item {id: $id}) SET n.colour = 'red'`)).toEqual(['property colour']);
    expect(modelProblems(`MATCH (n:Item {id: $id}) SET n += {title: $x}, n.mood = 1`)).toEqual(['property mood']);
    expect(modelProblems(`MATCH (n:Item {id: $id}) REMOVE n.flavour`)).toEqual(['property flavour']);
    expect(modelProblems(`CREATE (n:Item {id: $id, shade: 'x'})`)).toEqual(['property shade']);
    expect(modelProblems(`MATCH (a:Item), (b:Release) CREATE (a)-[:IN_RELEASE {weight: 1}]->(b)`)).toEqual(['property weight']);
  });
  it('does not read a string or a read-only statement as a model change', () => {
    expect(modelProblems(`MATCH (n:Gadget) RETURN n.colour`)).toEqual([]);
    expect(modelProblems(`MATCH (n:Item {id: $id}) SET n.uid = 'Gadget:' + $id`)).toEqual([]);
  });
  it('throws a plain error that names the statement', () => {
    expect(() => assertDeclared(`CREATE (n:Gadget)`)).toThrow(ModelViolation);
    expect(() => assertDeclared(`CREATE (n:Gadget)`)).toThrow(/does not declare label Gadget \(src\/model\/model\.ts\)/);
  });
});

describe('the model file', () => {
  it('every edge runs between declared node types', () => {
    for (const [t, e] of Object.entries(EDGES)) for (const n of [...e.from, ...e.to]) expect(Object.keys(NODES), `${t} names ${n}`).toContain(n);
  });
  it('every node type with an id that is not cache has a uniqueness constraint in db/constraints.cypher', () => {
    const text = constraintsText();
    for (const [name, spec] of Object.entries(NODES)) {
      if (spec.cache || !spec.props.includes('id') || name === 'Judgement') continue;
      expect(text, name).toMatch(new RegExp(`FOR \\(n:${spec.labels[0]}\\) REQUIRE n\\.id IS UNIQUE`));
    }
  });
  // every Cypher statement in the code is read and checked from its syntax tree by test/db-write-guard.test.ts
});

/** An export to check: the data home's own (set DRAGSILK_TEST_EXPORT=<path to a graph.jsonl>). The code checkout holds none. */
const REAL_EXPORT = process.env['DRAGSILK_TEST_EXPORT'] ?? '';

describe('what the database holds', () => {
  let g: Graph;
  beforeAll(async () => {
    g = openGraph();
    await g.cypher('MATCH (n) DETACH DELETE n');
    if (REAL_EXPORT) await restoreInto(g.driver, REAL_EXPORT);
    else await g.cypher(`CREATE (:Item:Record {id: 'I-guard'}), (:Release:Record {id: 'R-guard'})`); // the stray-record test needs one Item and one Release
  });
  afterAll(async () => g.close());
  it.skipIf(!REAL_EXPORT)('the newest committed export holds nothing the model does not declare', async () => {
    const f = await read(g.app, (tx) => modelFindings(tx));
    expect(f.map((x) => x.text)).toEqual([]);
  });
  it('a stray label, edge type, property and edge between the wrong types are all listed', async () => {
    await g.cypher(`CREATE (:Gadget {id: 'g1'})`);
    await g.cypher(`MATCH (i:Item) WITH i LIMIT 1 SET i.mood = 'odd'`);
    await g.cypher(`MATCH (a:Item), (b:Release) WITH a, b LIMIT 1 CREATE (a)-[:LIKES]->(b)`);
    await g.cypher(`MATCH (a:Release), (b:Item) WITH a, b LIMIT 1 CREATE (a)-[:IN_RELEASE]->(b)`);
    const f = (await read(g.app, (tx) => modelFindings(tx))).map((x) => x.text).join('\n');
    expect(f).toMatch(/label Gadget is not in the declared model/);
    expect(f).toMatch(/Item nodes carry the property mood/);
    expect(f).toMatch(/edge type LIKES is not in the declared model/);
    expect(f).toMatch(/IN_RELEASE edges run from Release to Item/);
    await reset(g.driver);
  });
});
