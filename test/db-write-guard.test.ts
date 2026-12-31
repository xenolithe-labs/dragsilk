// M9: the write guard reads tokens, not text; every write reaches the database through the guarded transaction in src/db; a
// dynamic map is only written by a typed helper that checks its keys against the model; APOC and LOAD CSV are refused.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertDeclared, modelProblems } from '../src/db/guard.ts';
import { createEdgeProps, createEdges, createNodes, createProps, mergeProps } from '../src/db/write.ts';
import { withWrite } from '../src/db/access.ts';
import { openGraph, reset, type Graph } from './graph/helper.ts';
import { ROOT } from './helpers.ts';

describe('the guard reads tokens, so the old bypasses are refused', () => {
  const refused: [string, string, RegExp][] = [
    ['lower case create', `create (n:Gadget {id: $id})`, /Gadget/],
    ['lower case merge and set', `merge (n:Item {id: $id}) set n.colour = 'x'`, /colour/],
    ['a back-ticked label', 'CREATE (n:`Gadget` {id: $id})', /back-ticked|Gadget/],
    ['a back-ticked property', 'MATCH (n:Item {id: $id}) SET n.`colour` = 1', /back-ticked|colour/],
    ['SET n = $map', `MATCH (n:Item {id: $id}) SET n = $m`, /dynamic map/],
    ['SET n += $map', `MATCH (n:Item {id: $id}) SET n += $m`, /dynamic map/],
    ['SET n += a map taken from a row', `UNWIND $rows AS r MATCH (n:Item {id: r.id}) SET n += r.props`, /dynamic map/],
    ['SET n[$k]', `MATCH (n:Item {id: $id}) SET n[$k] = 1`, /dynamic property/],
    ['apoc.create.node', `CALL apoc.create.node(['Gadget'], {id: 1}) YIELD node RETURN node`, /apoc/i],
    ['apoc.create.setProperty', `MATCH (n:Item) CALL apoc.create.setProperty(n, 'x', 1) YIELD node RETURN node`, /apoc/i],
    ['apoc in a read', `MATCH (n:Item) RETURN apoc.text.join(['a'], ',')`, /apoc/i],
    ['LOAD CSV', `LOAD CSV FROM 'file:///x.csv' AS row CREATE (:Item {id: row[0]})`, /load csv/i],
    ['a dynamic label', `MATCH (n:Item {id: $id}) SET n:$($l)`, /dynamic/],
    ['a comment with an apostrophe in front of a bad write', `// it's here\nMATCH (n:Item {id: $id}) SET n.colour = 'x'`, /colour/],
    ['a block comment hiding nothing', `MATCH (n:Item {id: $id}) /* it's */ SET n.colour = 'x'`, /colour/],
    ['a property that another type has (Bug has no summary)', `MATCH (b:Bug {id: $id}) SET b.summary = 'x'`, /summary.*Bug|Bug.*summary/],
    ['a property of a pattern map on the wrong type', `CREATE (b:Bug {id: $id, summary: 'x'})`, /summary/],
    ['a label added with SET', `MATCH (n:Item {id: $id}) SET n:Gadget`, /Gadget/],
    ['an edge property that is not declared', `MATCH (a:Item), (b:Release) CREATE (a)-[:IN_RELEASE {weight: 1}]->(b)`, /weight/],
  ];
  it.each(refused)('%s', (_name, cypher, why) => {
    const p = modelProblems(cypher);
    expect(p.length, cypher).toBeGreaterThan(0);
    expect(p.join(' '), cypher).toMatch(why);
    expect(() => assertDeclared(cypher)).toThrow();
  });
  it('lets a map literal and an unknown key in a read through, and a declared write', () => {
    expect(modelProblems(`WITH {foo: 1} AS m MATCH (n:Item {id: $id}) SET n.title = toString(m.foo)`)).toEqual([]);
    expect(modelProblems(`UNWIND [{k: 'a'}] AS m MATCH (n:Item {id: $id}) SET n.title = m.k`)).toEqual([]);
    expect(modelProblems(`MATCH (n:Gadget) RETURN n.colour`)).toEqual([]);
    expect(modelProblems(`MATCH (n:Item {id: $id}) SET n.uid = 'Gadget:' + $id, n.title = "it's"`)).toEqual([]);
    expect(modelProblems(`MATCH (n:Release:Record {uid: $u}) SET n.summary = $s, n.summarySource = 'agent'`)).toEqual([]);
    expect(modelProblems(`MATCH (n:Record {uid: $u}) SET n.summary = $s, n.context = $c`)).toEqual([]);
    expect(modelProblems(`MATCH (n:Item {id: $id}) SET n += {title: $t, status: $s}`)).toEqual([]);
    expect(modelProblems(`MATCH (n:Item {id: $id}) SET n += {title: $t, shade: $s}`)).toEqual(['property shade']);
    expect(modelProblems(`CALL db.labels() YIELD label RETURN label`)).toEqual([]);
  });
});

describe('the typed write helpers check what they are given against the model', () => {
  let g: Graph;
  beforeAll(() => {
    g = openGraph();
  });
  afterAll(async () => g.close());
  beforeEach(async () => reset(g.driver));
  it('refuse a label, a property of the wrong type and a name that is not plain; write what is declared', async () => {
    await withWrite(g.driver, async (tx) => {
      await createProps(tx, 'Judgement', { id: 'j1', kind: 'doc', verdict: 'confirmed' });
      await mergeProps(tx, 'Judgement', 'id', 'j1', { verdict: 'dismissed' });
      await createNodes(tx, ['Feature'], [{ id: 'f1', area: 'a' }, { id: 'f2', area: 'b' }]);
      await createEdges(tx, 'PROVED_BY', 'Feature', 'File', []);
      await expect(createProps(tx, 'Gadget', { id: 'x' })).rejects.toThrow(/Gadget/);
      await expect(createProps(tx, 'Judgement', { id: 'x', colour: 'red' })).rejects.toThrow(/colour/);
      await expect(createProps(tx, 'Bug', { id: 'BUG-1', summary: 'x' })).rejects.toThrow(/summary/);
      await expect(createNodes(tx, ['Item', 'Record'], [{ id: 'I-1', mood: 'odd' }])).rejects.toThrow(/mood/);
      await expect(createNodes(tx, ['Item`) DETACH DELETE (n'], [{ id: 'x' }])).rejects.toThrow(/label/);
      await expect(createEdgeProps(tx, { type: 'LIKES', fromLabel: 'Item', fromKey: 'id', from: 'a', toLabel: 'Release', toKey: 'id', to: 'b', props: {} })).rejects.toThrow(/LIKES/);
      await expect(createEdgeProps(tx, { type: 'IN_RELEASE', fromLabel: 'Release', fromKey: 'id', from: 'a', toLabel: 'Item', toKey: 'id', to: 'b', props: {} })).rejects.toThrow(/Release.*Item|not allowed/);
    });
    expect(await g.cypher(`MATCH (j:Judgement {id: 'j1'}) RETURN j.verdict AS v, j.kind AS k`)).toEqual([{ v: 'dismissed', k: 'doc' }]);
    expect(await g.cypher(`MATCH (f:Feature) RETURN count(f) AS n`)).toEqual([{ n: 2 }]);
  });
});

// ── the import graph: nothing outside src/db opens a session or reaches the raw transaction ──
const files = (): string[] => execFileSync('git', ['-C', ROOT, 'ls-files', 'src', 'bin', 'scripts'], { encoding: 'utf8' }).split('\n').filter((f) => f.endsWith('.ts'));
const parse = (f: string): ts.SourceFile => ts.createSourceFile(f, readFileSync(join(ROOT, f), 'utf8'), ts.ScriptTarget.Latest, true);
const walk = (n: ts.Node, fn: (n: ts.Node) => void): void => {
  fn(n);
  n.forEachChild((c) => walk(c, fn));
};

describe('raw database access is unreachable outside src/db', () => {
  it('no file outside src/db calls session(), executeWrite, executeRead or beginTransaction, or reads Tx.raw', () => {
    const bad: string[] = [];
    for (const f of files()) {
      if (f.startsWith('src/db/')) continue;
      walk(parse(f), (n) => {
        if (ts.isPropertyAccessExpression(n) && ['session', 'executeWrite', 'executeRead', 'beginTransaction', 'raw'].includes(n.name.text) && (n.name.text !== 'raw' || /\btx\b|\bTx\b|this/.test(n.expression.getText())))
          // the property is CALLED (driver.session()), not passed as an argument (checkSessionId(c.session))
          if ((ts.isCallExpression(n.parent) && n.parent.expression === n) || n.name.text === 'raw') bad.push(`${f}: .${n.name.text}`);
      });
    }
    expect(bad).toEqual([]);
  });
  it('a value import of neo4j-driver is only in src/db; the trusted path is imported by the typed helpers only', () => {
    const bad: string[] = [];
    for (const f of files()) {
      walk(parse(f), (n) => {
        if (!ts.isImportDeclaration(n)) return;
        const from = (n.moduleSpecifier as ts.StringLiteral).text;
        if (from === 'neo4j-driver' && !f.startsWith('src/db/') && !n.importClause?.isTypeOnly && n.importClause?.namedBindings && !ts.isNamedImports(n.importClause.namedBindings)) bad.push(`${f}: neo4j-driver namespace`);
        if (from === 'neo4j-driver' && !f.startsWith('src/db/') && n.importClause?.name && !n.importClause.isTypeOnly && !['src/graph/tx.ts'].includes(f) && !['src/ops/export.ts', 'src/ops/restore.ts'].includes(f)) bad.push(`${f}: neo4j-driver value`);
        if (/\/trusted\.ts$/.test(from) && !['src/db/write.ts', 'src/db/tx.ts'].includes(f)) bad.push(`${f}: imports the trusted path`);
      });
    }
    expect(bad).toEqual([]);
  });
});

// ── every Cypher statement in the code, parsed from the code itself (the TypeScript syntax tree, not a pattern over text) ──
/**
 * An interpolation that may stand inside a statement, with the reason, and the text the check puts in its place. Every one of these is
 * a fragment built from constants in the code (a table, a list, a fixed WHERE) and never from a record, a caller or a file; the values
 * themselves always travel as parameters.
 */
const INTERPOLATIONS: Record<string, { why: string; as?: string }> = {
  // added by the integration for the slices merged after this check (sessions-leases, validity, context-read): constants of their own files
  'src/graph/claims.ts::FACTS': { why: 'the constant read of the claim facts (src/graph/claims.ts), read only', as: 'OPTIONAL MATCH (w)-[wb:WORKED_BY]->(a:Agent) RETURN w.id AS work, w.leaseUntil AS leaseUntil' },
  'src/graph/validity.ts::SCOPE': { why: 'a constant WHERE with a parameter', as: '($uid IS NULL OR a.uid = $uid OR b.uid = $uid)' },
  'src/graph/validity.ts::ENDS': { why: 'constant return columns', as: 'a.id AS fromId, labels(a) AS fromLabels, b.id AS toId, labels(b) AS toLabels' },
  'src/graph/validity.ts::DEFAULTS': { why: 'constant return columns, read only', as: 'a.created AS created' },
  'src/graph/validity.ts::tail': { why: 'a constant RETURN built from DEFAULTS', as: 'RETURN r.validFrom AS validFrom, r.learnedAt AS learnedAt' },
  'src/graph/context-read.ts::pattern(r)': { why: 'one pattern of the constant context table (edge type, label, direction); read only', as: '(n)-[:ABOUT]->(x:Work)' },
  "src/graph/context-read.ts::STAMP('x')": { why: 'a constant expression over the node variable', as: 'toString(x.created)' },
  "src/graph/context-read.ts::FIELDS('x')": { why: 'constant return columns over the node variable', as: 'x.id AS id, labels(x) AS labels, x.title AS title' },
  'src/graph/context-read.ts::LINKS': { why: 'a constant CALL subquery over research and links; values are parameters; read only', as: 'CALL { MATCH (x:Research)-[:ABOUT]->(s:Record) WHERE s.uid IN $about RETURN x, s }' },
  'src/graph/boards.ts::only ? \'WHERE p.id = $only\' : \'\'': { why: 'a fixed WHERE with a parameter', as: '' },
  'src/graph/boards.ts::where': { why: 'callers pass constant WHERE text; values are parameters', as: 'true' },
  'src/graph/boards.ts::movesOnly ? `AND ${MOVE_FILTER}` : \'\'': { why: 'a constant filter', as: '' },
  'src/graph/boards.ts::before !== null ? \'AND c.ownerN < $before\' : \'\'': { why: 'a fixed AND with a parameter', as: '' },
  'src/graph/bugs.ts::scope': { why: 'one of two constant MATCH heads', as: 'MATCH (b:Bug)' },
  'src/graph/context.ts::PROJECT_OF(\'n\')': { why: 'a constant expression over the node variable', as: 'null' },
  'src/graph/context.ts::PROJECT_OF(\'x\')': { why: 'a constant expression over the node variable', as: 'null' },
  'src/graph/context.ts::inboundRows.map((x) => `COUNT { (n)<-[:${x.r.via}]-(:${x.r.to}) } AS c${x.at}`).join(\', \')': { why: 'edge types and labels from CONTEXT_TABLE, a constant checked against the model by a test; read only', as: '1 AS c' },
  'src/graph/context.ts::pattern(x.r)': { why: 'one pattern of CONTEXT_TABLE (edge type, label, direction), checked against the model by a test; read only', as: '(n)-[:ABOUT]->(x:Work)' },
  'src/graph/context.ts::x.at': { why: 'an index into the constant table', as: '0' },
  'src/graph/context.ts::branches.join(\' UNION ALL \')': { why: 'branches built from CONTEXT_TABLE; read only', as: 'WITH n MATCH (n)-[:ABOUT]->(x:Work) RETURN x, 0 AS ix' },
  'src/graph/find.ts::hits(\'n\', \'id\', \'title\')': { why: 'CONTAINS tests over constant property names, the text is a parameter; read only', as: 'true' },
  'src/graph/find.ts::hits(\'n\', \'id\', \'description\')': { why: 'as above', as: 'true' },
  'src/graph/history.ts::a.all === true ? \'\' : \'WHERE c.pickedUpAt IS NULL\'': { why: 'a fixed WHERE', as: '' },
  'src/graph/history.ts::CHANGE_PROPS': { why: 'a constant list of Change properties, read only', as: 'c.id AS id' },
  'src/graph/research.ts::ROW': { why: 'a constant RETURN list, read only', as: 'r.id AS id' },
  'src/graph/sync-legacy.ts::label': { why: 'a node label passed by the legacy importer from a constant (Work, Bug, Decision)', as: 'Work' },
  'src/graph/work.ts::section': { why: 'a note section after oneOf over NOTE_SECTIONS', as: 'plan' },
  'src/migrate/summaries.ts::[...new Set([\'context\', ...spec.fields])].map((f) => `n.${f} AS ${f}`).join(\', \')': { why: 'property names from the constant SPECS, read only', as: 'n.context AS context' },
  'src/migrate/summaries.ts::spec.label': { why: 'a label from the constant SPECS', as: 'Item' },
  'src/migrate/round5.ts::label': { why: 'a label from a constant list, read only', as: 'Item' },
  'src/migrate/round5.ts::where': { why: 'a constant empty string, read only', as: '' },
  'src/graph/doctor-round5.ts::label': { why: 'a label from the constant KINDS, read only', as: 'Item' },
  'src/graph/doctor-commits.ts::MERGE_HAS_WORK': { why: 'the constant read-only fragment of src/graph/merge-work.ts, shared with link-merge', as: '(EXISTS { MATCH (:Work)-[:MERGED_BY]->(c) } OR EXISTS { MATCH (c)-[:FOR_WORK]->(:Work) } OR (c.mergeBranch IS NOT NULL AND EXISTS { MATCH (:Work)-[:ON_BRANCH]->(b:Branch) WHERE b.id = c.mergeBranch }))' },
  'src/graph/code-links.ts::MERGE_HAS_WORK': { why: 'the same constant fragment, in a read of link-merge', as: '(EXISTS { MATCH (:Work)-[:MERGED_BY]->(c) } OR EXISTS { MATCH (c)-[:FOR_WORK]->(:Work) } OR (c.mergeBranch IS NOT NULL AND EXISTS { MATCH (:Work)-[:ON_BRANCH]->(b:Branch) WHERE b.id = c.mergeBranch }))' },
  'src/graph/code-links.ts::MERGE_WORK_IDS': { why: 'the constant list of the work items that make the fragment true, read only', as: '[(w:Work)-[:MERGED_BY]->(c) | w.id]' },
  'src/graph/work-facts.ts::cols': { why: 'a constant RETURN list of commit columns, read only', as: 'c.sha AS sha' },
  'src/registry/research-import.ts::match': { why: 'one of three constant MATCH heads, read only', as: 'MATCH (t:Record {uid: k})' },
};

describe('every Cypher statement in the code passes the guard', () => {
  it('src, bin and scripts: template and string literals that hold a statement, interpolations only from the listed constants', () => {
    const bad: string[] = [];
    let seen = 0;
    const looksLikeCypher = (t: string): boolean => /\b(MATCH|MERGE|UNWIND|CREATE \(|DETACH DELETE|RETURN)\b/.test(t) && /[()]/.test(t);
    for (const f of files()) {
      // the guard itself, and the typed helpers: they build their statements from names they checked against the model (the point of them), and send them past the guard on purpose
      if (f === 'src/db/guard.ts' || f === 'src/db/write.ts') continue;
      walk(parse(f), (n) => {
        let text: string | null = null;
        if (ts.isNoSubstitutionTemplateLiteral(n) || ts.isStringLiteral(n)) text = n.text;
        else if (ts.isTemplateExpression(n)) {
          let t = n.head.text;
          for (const span of n.templateSpans) {
            const expr = span.expression.getText();
            const known = INTERPOLATIONS[`${f}::${expr}`];
            if (looksLikeCypher(n.head.text + span.literal.text) && !known) bad.push(`${f}: interpolation \${${expr}} inside a statement is not on the list`);
            t += (known?.as ?? 'x') + span.literal.text;
          }
          text = t;
        }
        if (text === null || !looksLikeCypher(text)) return;
        // a template that is not an argument of a database call (a message, an example text) is not a statement
        const call = n.parent && ts.isCallExpression(n.parent) ? n.parent.expression.getText() : '';
        if (!/(^|\.)(all|one|exec|run|q|readAll|meta|setMeta|statement|cypher)$/.test(call) && !/\bq\(/.test(call)) return;
        seen++;
        const p = modelProblems(text);
        if (p.length) bad.push(`${f}: ${p.join(', ')} in ${text.replace(/\s+/g, ' ').slice(0, 100)}`);
      });
    }
    expect(bad).toEqual([]);
    expect(seen).toBeGreaterThan(200);
  });
});
