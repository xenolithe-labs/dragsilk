// The information endpoint (W176 C): an agent that knows nothing finds the API, how to authenticate, the schema, every operation
// with an example and the rules; no secret is in it; it passes the same gates as /graphql.
import { request } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'graphql';
import { repoRoot } from '../src/env.ts';
import { rulesOf } from '../src/server/info.ts';
import { cleanup, startTestServer, type TestServer } from './helpers.ts';
import { openGraph, testNeo, type Graph } from './graph/helper.ts';

let S: TestServer;
let g: Graph;
beforeAll(async () => {
  g = openGraph();
  S = await startTestServer();
});
afterAll(async () => {
  await S.close();
  await g.close();
  cleanup();
});
const get = async (path: string): Promise<{ status: number; text: string }> => {
  const r = await fetch(`${S.url}${path}`);
  return { status: r.status, text: await r.text() };
};
interface Info {
  name: string;
  graphql: { url: string; method: string; headers: Record<string, string> };
  authentication: Record<string, string>;
  schema: { sdl: string };
  model: { labels: string[]; edgeTypes: string[] };
  operations: { name: string; kind: string; example: string; description: string }[];
  rules: string[];
  protocol: string;
}

describe('GET /api/info', () => {
  it('tells an agent with no prior knowledge where the API is and how to call it', async () => {
    const r = await get('/api/info');
    expect(r.status).toBe(200);
    const info = JSON.parse(r.text) as Info;
    expect(info.graphql.url).toBe(`${S.url}/graphql`);
    expect(info.graphql.method).toBe('POST');
    expect(info.graphql.headers['x-dragsilk']).toBe('1');
    expect(info.authentication['required']).toContain('X-Dragsilk: 1');
    expect(info.authentication['whoYouAre']).toContain('caller');
    expect(info.model.labels).toContain('Project');
    expect(info.model.edgeTypes).toContain('OF_PROJECT');
  });
  it('lists every query and mutation with a valid example', async () => {
    const info = JSON.parse((await get('/api/info')).text) as Info;
    const s = await g.schema();
    const want = [...Object.keys(s.getMutationType()!.getFields()), ...Object.keys(s.getQueryType()!.getFields())];
    for (const name of want) {
      const op = info.operations.find((o) => o.name === name);
      expect(op, name).toBeTruthy();
      expect(() => parse(op!.example), `${name}: ${op!.example}`).not.toThrow();
      expect(op!.example).toContain(name);
    }
    expect(info.operations.find((o) => o.name === 'ask')!.example).toContain('caller: {by:');
  });
  it('carries the rules of the protocol, and the schema is served where it says', async () => {
    const info = JSON.parse((await get('/api/info')).text) as Info;
    expect(info.rules.some((x) => /Stages, in order/.test(x))).toBe(true);
    expect(info.rules.some((x) => /^Who you are: /.test(x))).toBe(true);
    // one source in both layouts: the public protocol page, never the private PROTOCOL.md
    expect(info.protocol).toMatch(/^# The protocol\n/);
    expect(info.protocol).not.toContain('# The tracker protocol');
    const sdl = await get('/api/schema');
    expect(sdl.status).toBe(200);
    expect(sdl.text).toContain('type Mutation');
    expect(info.schema.sdl).toBe(`${S.url}/api/schema`);
  });
  it('holds no secret: not the database password, not this machine\'s folder, not a path under .secrets', async () => {
    const text = (await get('/api/info')).text + (await get('/api/schema')).text;
    expect(text).not.toContain(testNeo().password);
    expect(text).not.toContain(repoRoot);
    expect(text).not.toMatch(/neo4j-auth|devices\.json|BEGIN [A-Z ]*PRIVATE/);
  });
  it('answers GET /graphql with a pointer to it', async () => {
    expect((await get('/graphql')).text).toContain('/api/info');
  });
  it('is behind the same Host gate as /graphql', async () => {
    const wrong = (path: string): Promise<number> =>
      new Promise((ok) => {
        const u = new URL(S.url);
        const req = request({ host: u.hostname, port: u.port, path, headers: { host: 'evil.example' } }, (res) => {
          res.resume();
          ok(res.statusCode ?? 0);
        });
        req.end();
      });
    expect(await wrong('/graphql')).toBe(403);
    expect(await wrong('/api/info')).toBe(403);
    expect(await wrong('/api/schema')).toBe(403);
  });
});

describe('rulesOf', () => {
  it('reads the bullets under "Rules:" until the next heading', () => {
    const md = 'x\n\nRules:\n\n- one\n  continued\n- two\n\n## Next\n\n- not a rule\n';
    expect(rulesOf(md)).toEqual(['one continued', 'two']);
  });
  it('reads the bullets under a "## Rules" heading the same way, and nothing from a page without one', () => {
    expect(rulesOf('# P\n\n## Rules\n\n- one\n  continued\n- two\n\nA paragraph.\n\n## Next\n\n- not a rule\n')).toEqual(['one continued', 'two']);
    expect(rulesOf('# P\n\n## Rulesets\n\n- no\n')).toEqual([]);
  });
});
