// I-115: the bounded, ranked context read (`contextRead`, `dragsilk prime`) and the command line of the text search (`dragsilk find`).
// Synthetic records only, made here (neutral names, no real records, no absolute paths).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { clip, DEFAULT_PRIME_BUDGET_CHARS, pack, PRIME_BUDGET_MIN, rank, type Candidate, type ContextRead } from '../../src/graph/context-read.ts';
import { findCommand, primeCommand } from '../../src/cli/context-read.ts';
import { openGraph, reset, TEST_CONFIG, type Graph } from './helper.ts';
import { must, releases } from './kit.ts';

/** The tests that make many records get more time than the default 60 s: the machine they run on may be loaded. */
const SLOW = 240_000;

let g: Graph;
beforeAll(() => {
  g = openGraph();
});
beforeEach(async () => {
  await reset(g.driver);
  await releases(g);
});
afterAll(async () => g.close());

const SEL = 'id kind budget chars text lines { id kind tier why status line } cut cutKinds { kind count } firstCut';
async function prime(id: string, budget?: number): Promise<ContextRead> {
  const r = await g.gql(`query($id: ID!, $budget: Int) { contextRead(id: $id, budget: $budget) { ${SEL} } }`, { id, budget: budget ?? null });
  expect(r.errors, JSON.stringify(r.errors)).toBeUndefined();
  return r.data!['contextRead'] as ContextRead;
}
const at = (id: string, label: string, day: string): Promise<unknown> => g.cypher(`MATCH (n:${label} {id: $id}) SET n.created = datetime($t), n.updated = datetime($t)`, { id, t: `2026-12-${day}T10:00:00Z` });

/** A small synthetic project: an initiative, an item in it, the work that builds it, decisions open and answered, research and notes. */
async function acme(): Promise<{ item: string; init: string; openOnWork: string; openOnItem: string; answered: string; research: string; oldResearch: string }> {
  const item = (await must(g, 'addItem', { title: 'acme-app login page', release: '0.8.0', summary: 'The login page of acme-app, with its form and its errors.' })).id!;
  const init = (await must(g, 'newInitiative', { title: 'acme-app accounts', summary: 'Everything a user of acme-app needs to have an account.', items: [item] })).id!;
  await must(g, 'newWork', { id: 'acme-login', title: 'Build the acme-app login', item, summary: 'The first slice of the login page: the form only.', context: 'Where it comes from: the accounts plan. Why it matters: nothing else can be tried without a login.' });
  const openOnWork = (await must(g, 'ask', { title: 'Which field first?', options: [{ key: 'a', text: 'Email' }, { key: 'b', text: 'Name' }], about: ['acme-login'], summary: 'Which field of the form comes first.' })).id!;
  const openOnItem = (await must(g, 'ask', { title: 'Remember me?', options: [{ key: 'a', text: 'Yes' }, { key: 'b', text: 'No' }], about: [item], summary: 'Whether the login page keeps a user signed in.' })).id!;
  const answered = (await must(g, 'ask', { title: 'Colour of the button?', options: [{ key: 'a', text: 'Blue' }, { key: 'b', text: 'Grey' }], about: [item], summary: 'The colour of the sign in button.' })).id!;
  await must(g, 'answerDecision', { id: answered, answer: 'a' });
  const research = (await must(g, 'addResearch', { title: 'Login forms that work', location: 'https://example.com/login-forms', summary: 'What makes a login form easy to use.', about: ['acme-login'] })).id!;
  const oldResearch = (await must(g, 'addResearch', { title: 'Older notes on forms', location: 'https://example.com/old-forms', summary: 'An earlier reading, replaced.', about: [item] })).id!;
  await must(g, 'researchSupersede', { id: oldResearch, by: research });
  await must(g, 'addNote', { id: 'acme-login', section: 'report', text: 'The form is built; the errors are not yet.' }, 'builder-1');
  await must(g, 'addNote', { id: 'acme-login', section: 'next', text: 'Add the error messages under each field.' }, 'builder-1');
  // explicit times, so "newest first" does not depend on how fast the calls above ran
  await at(openOnWork, 'Decision', '20');
  await at(openOnItem, 'Decision', '21');
  await at(answered, 'Decision', '10');
  return { item, init, openOnWork, openOnItem, answered, research, oldResearch };
}

describe('the ranking', () => {
  it('a work item: its context and explainers, then open decisions, research, notes, and closed records last', async () => {
    const a = await acme();
    const r = await prime('acme-login', 12000);
    expect(r.cut).toBe(0);
    expect(r.firstCut).toBeNull();
    const order = r.lines.map((l) => `${l.tier} ${l.kind} ${l.id}`);
    expect(order).toEqual([
      '1 context acme-login',
      `1 item ${a.item}`,
      // the release and the initiative explain the item, one hop further
      ...order.filter((x) => x.startsWith('1 ') && !x.includes('context') && !x.includes(` ${a.item}`)),
      // open and waiting: one hop before two, then newest first
      `2 decision ${a.openOnWork}`,
      `2 decision ${a.openOnItem}`,
      `3 research ${a.research}`,
      // the next step first, then the dated notes
      '4 note acme-login/next',
      `4 note ${r.lines.find((l) => l.kind === 'note' && l.id.startsWith('NT-'))!.id}`,
      ...order.filter((x) => x.startsWith('6 ')),
    ]);
    expect(order.filter((x) => x.startsWith('1 ')).map((x) => x.split(' ').slice(1).join(' ')).sort()).toEqual(['context acme-login', `initiative ${a.init}`, `item ${a.item}`, 'release 0.8.0'].sort());
    expect(order.filter((x) => x.startsWith('6 ')).sort()).toEqual([`6 decision ${a.answered}`, `6 research ${a.oldResearch}`].sort());
    expect(r.text.split('\n')[0]).toBe('work acme-login [running]: Build the acme-app login');
    expect(r.text.split('\n')[1]).toBe('  The first slice of the login page: the form only.');
    expect(r.text).toContain('- note next step: Add the error messages under each field.');
  }, SLOW);

  it('a tight budget cuts the lowest tier first and the footer counts what was cut', async () => {
    const a = await acme();
    const full = await prime('acme-login', 12000);
    const tight = await prime('acme-login', PRIME_BUDGET_MIN + 150);
    expect(tight.text.length).toBeLessThanOrEqual(PRIME_BUDGET_MIN + 150);
    expect(tight.lines.length).toBeLessThan(full.lines.length);
    // what is kept is the best part of the full answer, in the same order
    expect(tight.lines.map((l) => l.id)).toEqual(full.lines.slice(0, tight.lines.length).map((l) => l.id));
    expect(tight.cut).toBe(full.lines.length - tight.lines.length);
    expect(tight.firstCut).toBe(full.lines[tight.lines.length]!.id);
    expect(tight.text).toContain(`more not shown`);
    expect(tight.lines.map((l) => l.id)).not.toContain(a.answered);
    expect(tight.cutKinds.reduce((n, k) => n + k.count, 0)).toBe(tight.cut);
  }, SLOW);

  it('ranks by tier, then hops, then newest, then the highest id; a record reached twice keeps its best place', () => {
    const c = (id: string, tier: number, hops: number, stamp: string): Candidate => ({ id, kind: 'item', tier, hops, stamp, why: 'x', status: null, text: id });
    const r = rank([c('I-002', 5, 1, '2026-12-01'), c('I-001', 2, 2, '2026-12-05'), c('I-003', 2, 1, '2026-12-01'), c('I-004', 2, 1, '2026-12-09'), c('I-010', 2, 1, '2026-12-09'), c('I-002', 1, 2, '')]);
    expect(r.map((x) => x.id)).toEqual(['I-002', 'I-010', 'I-004', 'I-003', 'I-001']);
  });
});

describe('the size cap', () => {
  it('the text is never longer than the budget, footer included, for any budget from the floor up (synthetic, many long lines)', async () => {
    // 40 items in one release with long summaries, and a long title on the release: far more than any budget below holds
    for (let k = 1; k <= 40; k++) await must(g, 'addItem', { title: `acme-app part ${k}`, release: '0.8.0', summary: `Part ${k} of acme-app: ${'a sentence that goes on and on '.repeat(7).trim()}.` });
    await g.cypher(`MATCH (r:Release {id: '0.8.0'}) SET r.title = $t, r.summary = $s`, { t: `acme-app release ${'with a very long name '.repeat(40)}`, s: 'x'.repeat(239) });
    for (const budget of [PRIME_BUDGET_MIN, 201, 233, 257, 300, 499, 777, 1000, DEFAULT_PRIME_BUDGET_CHARS, 2048, 4999, 12000]) {
      const r = await prime('0.8.0', budget);
      expect(r.budget).toBe(budget);
      expect(r.text.length, `budget ${budget}`).toBeLessThanOrEqual(budget);
      expect(r.chars).toBe(r.text.length);
      expect(r.cut, `budget ${budget}`).toBe(40 - r.lines.length);
      // whenever something is cut the footer says so; below 4999 characters these 40 long lines never all fit
      if (r.cut > 0) expect(r.text, `budget ${budget}`).toMatch(/more not shown: \d+ item/);
      else expect(r.text).not.toMatch(/more not shown/);
      if (budget < 4999) expect(r.cut, `budget ${budget}`).toBeGreaterThan(0);
    }
    // above the ceiling setting the budget is clamped; below the floor it is refused
    expect((await prime('0.8.0', 10_000_000)).budget).toBe(12000);
    const low = await g.gql(`{ contextRead(id: "0.8.0", budget: 199) { text } }`);
    expect(low.errors?.[0]?.extensions?.['code']).toBe('BAD_INPUT');
    // no budget: the default setting
    expect((await prime('0.8.0')).budget).toBe(DEFAULT_PRIME_BUDGET_CHARS);
  }, SLOW);

  it('pack keeps the promise for random inputs: odd lengths, characters outside the basic plane, long headers', () => {
    let seed = 7;
    const rnd = (n: number): number => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
    const word = (): string => ['acme', 'app', 'ünïcode', 'emoji\u{1F600}', 'x'.repeat(rnd(300))][rnd(5)]!;
    for (let run = 0; run < 300; run++) {
      const ranked = rank(Array.from({ length: rnd(60) }, (_, i): Candidate => ({ id: `I-${100 + i}`, kind: ['item', 'decision', 'work', 'research'][rnd(4)]!, tier: 1 + rnd(6), hops: 1 + rnd(2), stamp: `2026-12-${10 + rnd(20)}`, why: 'it is in', status: rnd(2) ? 'open' : null, text: Array.from({ length: rnd(30) }, word).join(' ') })));
      const unread = new Map(rnd(2) ? [['item', rnd(5000)]] : []);
      const budget = PRIME_BUDGET_MIN + rnd(3000);
      const r = pack({ id: 'acme-x', kind: 'work', header: Array.from({ length: rnd(200) }, word).join(' '), summary: rnd(2) ? 'y'.repeat(rnd(400)) : null, ranked, unread, budget, max: 12000, lineChars: 40 + rnd(400) });
      expect(r.text.length, `run ${run}`).toBeLessThanOrEqual(budget);
      expect(r.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
      expect(r.cut).toBe(ranked.length - r.lines.length + [...unread.values()].reduce((a, b) => a + b, 0));
    }
    expect(clip('ab\u{1F600}cd', 4)).toBe('ab…');
  });

  it('the budget settings are read from the settings file and used', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acme-settings-'));
    try {
      const file = join(dir, 'settings.json');
      // the settings file holds installation settings only (fw-3a): project keys live in profiles
      writeFileSync(file, JSON.stringify({ next_w: TEST_CONFIG.next_w, port: TEST_CONFIG.port, prime_budget_chars: 300, prime_budget_max_chars: 900, prime_line_chars: 80 }));
      const c = { ...TEST_CONFIG, ...loadConfig(file) };
      expect(c).toMatchObject({ prime_budget_chars: 300, prime_budget_max_chars: 900, prime_line_chars: 80 });
      const own = openGraph();
      try {
        Object.assign(own.app, { config: c });
        await acme();
        const r = (await own.gql(`{ contextRead(id: "acme-login") { budget text lines { line } } }`)).data!['contextRead'] as { budget: number; text: string; lines: { line: string }[] };
        expect(r.budget).toBe(300);
        expect(r.text.length).toBeLessThanOrEqual(300);
        for (const l of r.lines) expect(l.line.length).toBeLessThanOrEqual(80);
        expect(((await own.gql(`{ contextRead(id: "acme-login", budget: 5000) { budget } }`)).data!['contextRead'] as { budget: number }).budget).toBe(900);
      } finally {
        await own.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, SLOW);
});

describe('the commands', () => {
  it('dragsilk prime prints the server text as it is; dragsilk find prints one row per record', async () => {
    await acme();
    const read = async <T,>(q: string, v: Record<string, unknown>): Promise<T> => {
      const r = await g.gql(q, v);
      expect(r.errors).toBeUndefined();
      return r.data as T;
    };
    let out = '';
    await primeCommand(read, ['acme-login', '--budget', '400'], (t) => void (out += t));
    expect(out).toBe(`${(await prime('acme-login', 400)).text}\n`);
    out = '';
    await findCommand(read, ['acme-app', 'login'], (t) => void (out += t));
    expect(out).toMatch(/^acme-login\s+work\s+running\s+Build the acme-app login$/m);
    expect(out).toMatch(/^I-\d+\s+item\s+\S+\s+acme-app login page$/m);
    expect(out.trim().split('\n').at(-1)).toBe('2 found');
  }, SLOW);
});
