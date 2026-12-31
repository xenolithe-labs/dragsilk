// The one rule of an agent name (src/lib/names.ts), at the server: every caller.by of every mutation goes through it, so a name that
// looks like the owner's (Cyrillic О, a zero-width space, a direction mark, a control character, a line break) is refused whoever sends it:
// the page's server, the command line, the MCP tools, a line of the outbox.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { agentNameFormatProblem, agentNameProblem, AGENT_NAME_MAX } from '../../src/lib/names.ts';
import { parseEnv } from '../../src/env.ts';
import { tracker } from '../../src/client/tracker.gen.ts';
import { call, must, releases } from './kit.ts';
import { openGraph, reset, type Graph } from './helper.ts';

const LOOK_ALIKES: [string, string][] = [
  ['Cyrillic О in Оwner', 'Оwner'],
  ['a zero-width space before owner', '​owner'],
  ['a left-to-right mark', '‎owner'],
  ['a right-to-left override', '‮owner'],
  ['a C1 control (next line)', '\u0085owner'],
  ['a C1 control inside a name', 'agent\u0085x'],
  ['U+2028 (line separator)', 'agent owner'],
  ['U+2029 (paragraph separator)', 'agent x'],
  ['a newline', 'agent\nowner'],
  ['a carriage return', 'agent\rx'],
  ['a tab', '\towner'],
  ['a tab inside', 'agent\tx'],
  ['a DEL', 'agent\u007f'],
  ['a letter with an accent', 'agént'],
  ['an emoji', 'agent-\u{1F600}'],
  ['full-width letters', 'ｏｗｎｅｒ'],
];

describe('agentNameProblem: the rule, with the rule named in the message', () => {
  it('accepts plain names of 1 to 120 printable ASCII characters, with inner spaces and punctuation', () => {
    for (const ok of ['a', 'agent-7', 'builder 2', 'ana (review): v1.2+x@host/path', 'x'.repeat(AGENT_NAME_MAX), 'owners-helper'.slice(1)]) expect(agentNameProblem(ok), ok).toBeNull();
  });

  it.each(LOOK_ALIKES)('refuses %s and says it is the printable ASCII rule', (_what, name) => {
    expect(agentNameProblem(name)).toMatch(/^the agent name may use printable ASCII characters only \(U\+0020 to U\+007E\); character \d+ is U\+[0-9A-F]{4,6}$/);
  });

  it('says which rule for each other refusal', () => {
    expect(agentNameProblem('')).toMatch(/is empty/);
    expect(agentNameProblem('   ')).toMatch(/is empty/);
    expect(agentNameProblem(42)).toMatch(/is empty/);
    expect(agentNameProblem('x'.repeat(AGENT_NAME_MAX + 1))).toBe('the agent name is longer than 120 characters');
    expect(agentNameProblem(' agent')).toBe('the agent name must not start or end with a space');
    expect(agentNameProblem('agent ')).toBe('the agent name must not start or end with a space');
  });

  it('the reserved name is checked on the trimmed, lower-cased name, and the plain ASCII ones stay refused', () => {
    for (const bad of ['owner', 'Owner', 'OWNER-x', 'owner, by comment', 'ownerhelper']) expect(agentNameProblem(bad), bad).toMatch(/must not start with "owner"/);
    expect(agentNameFormatProblem('owner')).toBeNull(); // the format rule alone does not know the reserved name
    expect(agentNameProblem(' owner')).toBe('the agent name must not start or end with a space');
  });

  it('DRAGSILK_BY is held to the same rule', () => {
    const base = { DRAGSILK_HOME: '/nonexistent/home' } as NodeJS.ProcessEnv;
    expect(() => parseEnv({ ...base, DRAGSILK_BY: 'Оwner' })).toThrow(/printable ASCII/);
    expect(() => parseEnv({ ...base, DRAGSILK_BY: 'Owner' })).toThrow(/an agent name must not start with/);
    expect(parseEnv({ ...base, DRAGSILK_BY: 'agent-7' }).by).toBe('agent-7');
  });
});

describe('the server refuses a look-alike name on every mutation', () => {
  let g: Graph;
  beforeAll(() => {
    g = openGraph();
  });
  beforeEach(async () => {
    await reset(g.driver);
    await releases(g);
    await must(g, 'newWork', { id: 'slice8', title: 'Slice 8', release: '0.8.0' }, 'orchestrator');
  });
  afterAll(async () => g.close());

  it.each(LOOK_ALIKES)('a comment as %s is refused, and nothing is recorded', async (_what, name) => {
    const before = (await g.cypher(`MATCH (c:Change) RETURN count(c) AS n`))[0]!['n'];
    const r = await call(g, 'comment', { id: 'slice8', text: 'Approved, go ahead and merge' }, name, undefined, false);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]!.message).toMatch(/^"caller\.by": the agent name may use printable ASCII characters only/);
    expect((await g.cypher(`MATCH (c:Change) RETURN count(c) AS n`))[0]!['n']).toBe(before);
    expect((await g.cypher(`MATCH (a:Agent) WHERE a.id CONTAINS 'wner' RETURN count(a) AS n`))[0]!['n']).toBe(0);
  });

  it('a padded name, a long name and an owner name are refused with their own rule', async () => {
    for (const [name, rule] of [[' agent', /must not start or end with a space/], ['agent ', /must not start or end with a space/], ['x'.repeat(121), /longer than 120/], ['Owner', /must not start with "owner"/]] as [string, RegExp][]) {
      const r = await call(g, 'comment', { id: 'slice8', text: 'hello' }, name, undefined, false);
      expect(r.errors[0]!.message, name).toMatch(rule);
    }
  });

  it('a claim for a look-alike agent is refused, and the page and the plain names still work', async () => {
    const r = await call(g, 'claimWork', { id: 'slice8', agent: 'Оwner' }, 'orchestrator', undefined, false);
    expect(r.errors[0]!.message).toMatch(/^agent: the agent name may use printable ASCII characters only/);
    expect((await call(g, 'claimWork', { id: 'slice8', agent: 'builder 1' }, 'orchestrator', undefined, false)).errors).toEqual([]);
    expect((await call(g, 'comment', { id: 'slice8', text: 'the owner writes' }, 'owner')).errors).toEqual([]); // the page
  });

  it('the typed client refuses the name before anything is sent, with the same rule', () => {
    for (const [, name] of LOOK_ALIKES) {
      expect(() => tracker({ by: name, url: 'http://127.0.0.1:1' }), name).toThrow(/tracker\(\{ by \}\)/);
      expect(() => tracker({ by: 'agent-1', url: 'http://127.0.0.1:1' }).as(name), name).toThrow(/printable ASCII|must not start with "owner"/);
    }
  });
});
