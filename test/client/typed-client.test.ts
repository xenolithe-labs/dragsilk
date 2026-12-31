// The typed client (I-134): the generated file is what the tables and the schema produce, the agent surface is a
// deliberate choice for every mutation of the table, its size stays within the budget an agent reads, the runtime
// speaks track's protocol with plain fetch, and one example program runs against a real server.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MUTATION_ARGS, mutationDocument } from '../../src/cli/ops.ts';
import { AGENT_MUTATIONS, AGENT_READS, NOT_FOR_AGENTS } from '../../src/client/agent-ops.ts';
import { generate, loadSchema, OUT_INDEX, OUT_TS, render, ROOT } from '../../src/client/generate.ts';
import { CLIENT_CACHE_MAX } from '../../src/client/runtime.ts';
import { tracker, TrackerFault, TrackerRefused, TrackerUnreachable } from '../../src/client/tracker.gen.ts';
import { finishWork } from '../../examples/typed-client/finish-work.ts';
import { cleanup, startTestServer, type TestServer } from '../helpers.ts';
import { openGraph, reset, type Graph } from '../graph/helper.ts';
import { must, releases } from '../graph/kit.ts';

/** The size budget of what an agent reads (characters; about four make a token). design/open-source/features/typed-client.md */
// Why these numbers: the generated file and INDEX.md are what an agent that uses the typed client reads, and they grew with the agent
// surface (every write of the lead agent, the reads and their filters: 54 operations). 16000 characters of TypeScript and 9000 of index
// are about 4000 and 2250 tokens: a fixed ceiling a new operation has to fit under (shorten a description first), not a measure of today.
const BUDGET = { ts: 16000, index: 9000 };

describe('the generated client is in step with its sources', () => {
  it('regenerating gives the committed files byte for byte (run node src/client/generate.ts when this fails)', () => {
    const out = generate();
    expect(readFileSync(join(ROOT, OUT_TS), 'utf8')).toBe(out.ts);
    expect(readFileSync(join(ROOT, OUT_INDEX), 'utf8')).toBe(out.index);
  });

  it('every mutation of the operation table is either for agents or listed with the reason it is not', () => {
    const agent = Object.keys(AGENT_MUTATIONS);
    const not = Object.keys(NOT_FOR_AGENTS);
    expect(agent.filter((n) => not.includes(n))).toEqual([]);
    expect([...agent, ...not].sort(), 'classify the new mutation in AGENT_MUTATIONS or NOT_FOR_AGENTS (src/client/agent-ops.ts), then run node src/client/generate.ts').toEqual(Object.keys(MUTATION_ARGS).sort());
    // what the command line lets an agent do is offered (acknowledge, the D-number of a decision, the lead agent's writes); what is the owner's, or the machine's, is not
    for (const owner of ['answerDecision', 'confirmExtractedFact', 'importRuns', 'syncNow']) expect(agent).not.toContain(owner);
  });

  it('a read whose query is gone from the schema stops the generator', () => {
    const sdl = readFileSync(join(ROOT, 'graphql', 'schema.graphql'), 'utf8').replace(/^\s*findRecords\(.*$/m, '');
    expect(() => render(loadSchema(sdl))).toThrow(/read find: .*findRecords/);
  });

  it('what an agent reads stays within the budget', () => {
    const out = generate();
    expect(out.ts.length).toBeLessThanOrEqual(BUDGET.ts);
    expect(out.index.length).toBeLessThanOrEqual(BUDGET.index);
  });

  it('the client itself uses no Node-only API', () => {
    for (const f of ['src/client/runtime.ts', 'src/client/agent-ops.ts', 'src/client/tracker.gen.ts', 'src/cli/ops.ts']) {
      const src = readFileSync(join(ROOT, f), 'utf8').replace(/^\s*\/\/.*$/gm, '');
      expect(src, f).not.toMatch(/from 'node:|\bprocess\.|\brequire\(|\bBuffer\b/);
      // relative files only, and `graphql` (plain JavaScript with no Node API: query() parses its document with it)
      for (const m of src.matchAll(/from '([^']+)'/g)) expect(m[1], `${f} imports ${m[1]}`).toMatch(/^(\.\.?\/|graphql$)/);
    }
  });
});

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: { query: string; variables: Record<string, unknown> };
}
function stub(answers: (() => Response)[]): { fetch: typeof fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) as Sent['body'] });
    const next = answers.shift();
    if (!next) throw new TypeError('fetch failed');
    return next();
  }) as typeof fetch;
  return { fetch: f, sent };
}
const json = (status: number, body: unknown): (() => Response) => () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('the runtime', () => {
  it("sends track's document with the header and the caller, and numbers the writes of a run", async () => {
    const done = { ok: true, id: 'acme-app-login', message: null, change: { id: 'C-000001', n: 1, ownerN: null, summary: 's' } };
    const s = stub([json(200, { data: { setStage: done } }), json(200, { data: { addNote: done } })]);
    const t = tracker({ by: 'agent-7', run: 'r1', url: 'http://127.0.0.1:1/', fetch: s.fetch });
    expect(await t.setStage({ id: 'acme-app-login', stage: 'build', note: undefined })).toEqual(done);
    await t.addNote({ id: 'acme-app-login', section: 'plan', text: 'x' });
    expect(s.sent[0]!.url).toBe('http://127.0.0.1:1/graphql');
    expect(s.sent[0]!.headers['x-dragsilk']).toBe('1');
    expect(s.sent[0]!.body.query).toBe(mutationDocument('setStage', { id: 'acme-app-login', stage: 'build' }));
    expect(s.sent[0]!.body.variables).toEqual({ id: 'acme-app-login', stage: 'build', caller: { by: 'agent-7', clientKey: 'r1/1' } });
    expect(s.sent[1]!.body.variables['caller']).toEqual({ by: 'agent-7', clientKey: 'r1/2' });
    expect(t.applied).toBe(2);
  });

  it('a refusal, an outage and a fault are three errors, each with the writes applied before it', async () => {
    const done = { ok: true, id: 'x', message: null, change: null };
    const s = stub([json(200, { data: { addNote: done } }), json(200, { data: null, errors: [{ message: 'no such work', extensions: { code: 'NOT_FOUND' } }] }), json(503, { errors: [{ message: 'db down', extensions: { code: 'DB_DOWN' } }] }), json(500, { errors: [{ message: 'internal' }] })]);
    const t = tracker({ by: 'agent-7', run: 'r2', fetch: s.fetch });
    await t.addNote({ id: 'x', section: 'log', text: 'a' });
    const refused = await t.handBack({ id: 'nope', summary: 's' }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(TrackerRefused);
    expect(refused).toMatchObject({ code: 'NOT_FOUND', message: 'no such work', applied: 1 });
    expect(await t.context({ id: 'x' }).catch((e: unknown) => e)).toBeInstanceOf(TrackerUnreachable);
    expect(await t.find({ q: 'x' }).catch((e: unknown) => e)).toBeInstanceOf(TrackerFault);
    expect(await t.link({ id: 'x' }).catch((e: unknown) => e)).toBeInstanceOf(TrackerUnreachable); // fetch itself failed
  });

  it('a read answers its root field; query() refuses a write; the owner names are refused before anything is sent', async () => {
    const s = stub([json(200, { data: { link: '#/work/x' } })]);
    const t = tracker({ by: 'agent-7', run: 'r3', fetch: s.fetch });
    expect(await t.link({ id: 'x' })).toBe('#/work/x');
    expect(s.sent[0]!.body.query).toBe(AGENT_READS.link.document);
    await expect(t.query('# a comment\n mutation { archive(id: "x") { ok } }')).rejects.toBeInstanceOf(TrackerRefused);
    expect(() => tracker({ by: 'owner' })).toThrow(/must not start with "owner"/);
    expect(() => tracker({ by: ' ' })).toThrow(/say who is calling/);
    expect(s.sent).toHaveLength(1);
  });

  it('the per-name clients are kept up to a fixed maximum: the oldest is dropped, the entry\'s own stays, and a dropped name works again', async () => {
    const s = stub([]);
    const t = tracker({ by: 'entry-agent', run: 'cache', fetch: s.fetch });
    const first = t.as('name-0');
    expect(t.as('name-0')).toBe(first); // cached
    for (let i = 1; i <= CLIENT_CACHE_MAX + 5; i++) t.as(`name-${i}`);
    expect(t.as('name-0')).not.toBe(first); // the oldest was dropped (and is made again)
    expect(t.as('entry-agent')).toBe(t); // the entry's own client is never dropped
    expect(t.as('name-0').run).toBe(t.run); // a client made again shares the run
  });

  it('query() parses the document: a mutation or a subscription is refused however it is written, a document that does not parse is refused, a read goes through', async () => {
    const s = stub([json(200, { data: { link: '#/work/x' } }), json(200, { data: { link: '#/work/y' } })]);
    const t = tracker({ by: 'agent-7', run: 'guard', fetch: s.fetch });
    const write = 'mutation { archive(id: "x") { ok } }';
    const bypasses: [string, string][] = [
      ['a plain mutation', write],
      ['a leading comma', `, ${write}`],
      ['a carriage return after a comment', `# a comment\r${write}`],
      ['a leading fragment definition', `fragment F on Query { __typename }\n${write}`],
      ['a fragment and a comment', `fragment F on Query { __typename } # c\r\n, ${write}`],
      ['a named mutation', 'mutation Archive($id: ID!) { archive(id: $id) { ok } }'],
      ['a query first, a mutation second', `query Q { link(id: "x") }\n${write}`],
      ['a subscription', 'subscription { changed { n } }'],
      ['a leading subscription with a comma', ', subscription { changed { n } }'],
      ['an upper case keyword is no operation either', 'MUTATION { archive(id: "x") { ok } }'],
    ];
    for (const [what, doc] of bypasses) {
      const e = await t.query(doc).then(() => null, (x: unknown) => x);
      expect(e, what).toBeInstanceOf(TrackerRefused);
      expect((e as TrackerRefused).code, what).toBe('BAD_INPUT');
    }
    expect(String(((await t.query(write).catch((x: unknown) => x)) as Error).message)).toBe('query() is for reads; a write is one of the named functions');
    for (const [what, doc] of [['not a document', 'this is not graphql {'], ['an empty document', ''], ['only a fragment', 'fragment F on Query { __typename }']] as [string, string][]) {
      const e = await t.query(doc).then(() => null, (x: unknown) => x);
      expect(e, what).toBeInstanceOf(TrackerRefused);
      expect(String((e as Error).message), what).toMatch(/Nothing was sent\.$/);
    }
    expect(s.sent).toHaveLength(0);
    // a read goes through, also with a leading comma, a comment and a fragment, and the word "mutation" inside a string or a comment is only text
    expect(await t.query('query { link(id: "mutation { x }") } # mutation')).toEqual({ link: '#/work/x' });
    expect(s.sent).toHaveLength(1);
    await t.query(', # c\r\nfragment F on Query { __typename }\nquery { ...F }');
    expect(s.sent).toHaveLength(2);
  });

  it('the lists of work, items and releases are scoped to a project as `dragsilk list` scopes them: the default is the client\'s project hint, a bare release is qualified, backlog is that project\'s backlog', async () => {
    const board = {
      roadmapBoard: [
        { release: { id: 'acme@backlog' }, entries: [{ items: [{ id: 'I-1', title: 'a', status: 'planned', release: 'acme@backlog', initiative: null }] }] },
        { release: { id: 'other@backlog' }, entries: [{ items: [{ id: 'I-2', title: 'b', status: 'planned', release: 'other@backlog', initiative: null }] }] },
        { release: { id: 'acme@0.8.0' }, entries: [{ items: [{ id: 'I-3', title: 'c', status: 'planned', release: 'acme@0.8.0', initiative: null }] }] },
      ],
    };
    const ids = async (t: ReturnType<typeof tracker>, args: Record<string, unknown>) => ((await t.listItems(args as never)) as { rows: { id: string }[] }).rows.map((r) => r.id);
    const mk = (project?: string, n = 4) => tracker({ by: 'agent-7', run: 'scope', fetch: stub(Array.from({ length: n }, () => json(200, { data: board }))).fetch, ...(project ? { project } : {}) });
    const acme = mk('acme');
    expect(await ids(acme, { release: 'backlog' })).toEqual(['I-1']); // not the other project's backlog
    expect(await ids(acme, {})).toEqual(['I-1', 'I-3']); // the default project
    expect(await ids(acme, { project: 'other' })).toEqual(['I-2']); // an argument overrides the hint
    expect(await ids(acme, { project: 'all' })).toEqual(['I-1', 'I-2', 'I-3']);
    const none = mk();
    expect(await ids(none, { release: 'acme@backlog' })).toEqual(['I-1']); // a full id stays; no project: every project
    expect(await ids(none, {})).toEqual(['I-1', 'I-2', 'I-3']);
    await expect(mk('acme').listItems({ project: 'Not A Project' } as never)).rejects.toThrow(/is not a project id/);
    // work and releases too
    const rel = { releaseBoard: [{ id: 'acme@backlog', kind: 'shelf', status: 'planned', counts: { total: 1, done: 0 } }, { id: 'other@backlog', kind: 'shelf', status: 'planned', counts: { total: 2, done: 0 } }] };
    const r = tracker({ by: 'agent-7', run: 'scope2', project: 'other', fetch: stub([json(200, { data: rel })]).fetch });
    expect(((await r.listReleases({})) as { rows: { id: string; place: number }[] }).rows).toEqual([expect.objectContaining({ id: 'other@backlog', place: 1 })]);
    const works = { works: [{ id: 'w1', title: 't', stage: 'build', state: 'running', waitingOn: null, release: [{ id: 'acme@0.8.0' }], inRelease: [], builds: [] }, { id: 'w2', title: 't', stage: 'build', state: 'running', waitingOn: null, release: [], inRelease: [{ id: 'other@0.8.0' }], builds: [] }] };
    const w = tracker({ by: 'agent-7', run: 'scope3', project: 'acme', fetch: stub([json(200, { data: works }), json(200, { data: works })]).fetch });
    expect(((await w.listWork({})) as { rows: { id: string }[] }).rows.map((x) => x.id)).toEqual(['w1']);
    expect(((await w.listWork({ release: '0.8.0' })) as { rows: { id: string }[] }).rows.map((x) => x.id)).toEqual(['w1']);
  });

  it('150 decisions and 150 owner changes are reached in pages through the client, in a stable order, without loss or repeat; feed stays oldest first', async () => {
    const decisions = Array.from({ length: 150 }, (_, i) => ({ id: `W${i + 1}`, title: 't', status: 'open', d: null, recommends: [], turn: null }));
    const changes = Array.from({ length: 150 }, (_, i) => ({ ownerN: i + 1, at: 'x', action: 'item.edit', summary: `s${i + 1}`, device: null, pickedUpAt: null, undone: false, changed: [] }));
    const t = tracker({ by: 'agent-7', run: 'pages', feedMax: 50, fetch: stub(Array.from({ length: 5 }, (_, i) => json(200, { data: i < 2 ? { decisions } : { ownerChanges: changes } }))).fetch });
    const ids: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const p = (await t.listDecisions({ limit: 100, offset })) as { rows: { id: string }[]; total: number; nextOffset: number | null };
      expect(p.total).toBe(150);
      ids.push(...p.rows.map((r) => r.id));
      offset = p.nextOffset;
    }
    expect(ids).toEqual(Array.from({ length: 150 }, (_, i) => `W${i + 1}`));
    const ns: number[] = [];
    offset = 0;
    while (offset !== null) {
      const p = (await t.feed({ all: true, offset })) as { rows: { n: number }[]; nextOffset: number | null };
      ns.push(...p.rows.map((r) => r.n));
      offset = p.nextOffset;
    }
    expect(ns).toEqual(Array.from({ length: 150 }, (_, i) => i + 1)); // oldest first, and the newest are reachable
    await expect(t.listDecisions({ offset: -1 })).rejects.toThrow(/offset must be a whole number from 0/);
  });

  it('runs where there is no AbortSignal and no crypto (a sandbox): with a run id it works, without one it says so', async () => {
    const g0 = globalThis as { AbortSignal?: unknown; crypto?: unknown };
    const saved = { AbortSignal: Object.getOwnPropertyDescriptor(g0, 'AbortSignal'), crypto: Object.getOwnPropertyDescriptor(g0, 'crypto') };
    const done = { ok: true, id: 'x', message: null, change: null };
    const s = stub([json(200, { data: { addNote: done } }), json(200, { data: { link: '#/work/x' } })]);
    try {
      delete g0.AbortSignal;
      delete g0.crypto;
      expect(typeof g0.AbortSignal).toBe('undefined');
      const t = tracker({ by: 'agent-7', run: 'r4', fetch: s.fetch });
      expect(await t.addNote({ id: 'x', section: 'log', text: 'a' })).toEqual(done);
      expect(await t.link({ id: 'x' })).toBe('#/work/x');
      expect(() => tracker({ by: 'agent-7', fetch: s.fetch })).toThrow(/no crypto.randomUUID/);
    } finally {
      if (saved.AbortSignal) Object.defineProperty(g0, 'AbortSignal', saved.AbortSignal);
      if (saved.crypto) Object.defineProperty(g0, 'crypto', saved.crypto);
    }
    expect(typeof g0.AbortSignal).toBe('function');
  });
});

describe('an example program against a real server', () => {
  let g: Graph;
  let S: TestServer;
  beforeAll(async () => {
    g = openGraph();
    await reset(g.driver);
    await releases(g);
    S = await startTestServer();
  });
  afterAll(async () => {
    await S?.close();
    await g?.close();
    cleanup();
  });

  it('examples/typed-client/finish-work.ts records its writes in one run, each a Change by the agent', async () => {
    const slug = 'acme-app-login';
    await must(g, 'newWork', { id: slug, title: 'Log in to acme-app', release: '0.8.0' }, 'orchestrator');
    const t = tracker({ by: 'agent-7', url: S.url, run: 'run-example' });
    await t.claimWork({ id: slug, agent: 'agent-7', model: 'm' });
    const line = await finishWork(t, slug, [
      ['typecheck', 'pass', 'pnpm typecheck; rc=0'],
      ['unit tests', 'fail', 'pnpm test; rc=1'],
    ]);
    expect(line).toBe('acme-app-login: 6 writes in run run-example');
    const changes = await t.history({ id: slug });
    const mine = changes.filter((c) => c.by === 'agent-7');
    expect(mine).toHaveLength(6);
    const keys = await t.query<{ history: { by: string; clientKey: string | null }[] }>('query($id: ID!) { history(id: $id) { by clientKey } }', { id: slug });
    expect(keys.history.filter((c) => c.by === 'agent-7').map((c) => c.clientKey).sort()).toEqual([1, 2, 3, 4, 5, 6].map((n) => `run-example/${n}`));
    const found = await t.find({ q: 'acme-app' });
    expect(found.map((r) => r.id)).toContain(slug);
    const refused = await t.recordCheck({ id: 'no-such-work', name: 'x', result: 'pass' }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(TrackerRefused);
    expect((refused as TrackerRefused).applied).toBe(6);
  });
});
