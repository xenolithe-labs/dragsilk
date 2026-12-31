// The Research page's search (web/src/researchfind.ts): what a query matches, how rows are ranked and marked, and how fast it types with 1,000 notes.
// The page itself (the tab, the address, the keys) is walked in a browser by test/e2e/research-tab.mjs.
import { describe, expect, it } from 'vitest';
import type { ResearchRow } from '../web/src/r4feat.ts';
import { NO_FILTER, highlightParts, indexRows, kindsOf, projectsOf, searchRows, snippet } from '../web/src/researchfind.ts';
import { BASE_ROWS, manyRows } from './fixtures/research-rows.ts';

const rows = BASE_ROWS as unknown as ResearchRow[];
const index = indexRows(rows);
const ids = (q: string, f = NO_FILTER, order: 'best' | 'new' = 'best') => searchRows(index, q, f, order).map((r) => r.id);

describe('what a query matches', () => {
  it('the title, the summary, the id, a subject (id or title), the path or host, and the project', () => {
    expect(ids('layouts compared')).toEqual(['R-901']); // title
    expect(ids('frame times')).toEqual(['R-902']); // summary only
    expect(ids('R-903')).toEqual(['R-903']); // id
    expect(ids('I-901')).toEqual(['R-902']); // subject id
    expect(ids('lake view')).toEqual(['R-902']); // subject title ("Make the lake view faster") and title words
    expect(ids('river-notes')).toEqual(['R-905']); // vault path
    expect(ids('example.com')).toEqual(['R-904']); // web host
    expect(ids('other-app').sort()).toEqual(['R-906']); // project (repository)
  });
  it('every word must start a word of some field; a word that starts none finds nothing', () => {
    expect(ids('forest zebra')).toEqual([]);
    expect(ids('forest compar')).toEqual(['R-901', 'R-906']);
    expect(ids('orest')).toEqual([]); // a prefix, not a substring
  });
  it('no words: every note that passes the filters, newest first', () => {
    expect(ids('')).toEqual(['R-901', 'R-902', 'R-903', 'R-904', 'R-905', 'R-906', 'R-907']);
  });
});

describe('the filters', () => {
  it('state, where it lives, the kind of subject and the project each narrow the list, and combine with words', () => {
    expect(ids('', { ...NO_FILTER, state: 'superseded' })).toEqual(['R-906']);
    expect(ids('', { ...NO_FILTER, where: 'web' })).toEqual(['R-904']);
    expect(ids('', { ...NO_FILTER, kind: 'bug' })).toEqual(['R-903']);
    expect(ids('', { ...NO_FILTER, project: 'other-app' })).toEqual(['R-906']);
    expect(ids('forest', { ...NO_FILTER, state: 'current' })).toEqual(['R-901']);
  });
  it('a dismissed subject does not count for the kind filter', () => {
    const r = { ...rows[0]!, about: [{ ...rows[0]!.about![0]!, kind: 'bug', state: 'dismissed' }] } as ResearchRow;
    expect(searchRows(indexRows([r]), '', { ...NO_FILTER, kind: 'bug' })).toEqual([]);
  });
  it('the choices offered come from the notes', () => {
    expect(projectsOf(rows)).toEqual(['demo-app', 'other-app']);
    expect(kindsOf(rows)).toEqual(['bug', 'decision', 'feature', 'initiative', 'item', 'work']);
  });
});

describe('order', () => {
  it('with words: a title hit outranks a summary hit; "newest first" ignores the score', () => {
    const a = { ...rows[1]!, id: 'R-950', title: 'Unrelated', summary: 'a river runs through it', date: '2026-12-30' } as ResearchRow;
    const b = { ...rows[1]!, id: 'R-951', title: 'River basics', summary: 'water', date: '2026-01-01', about: [] } as ResearchRow;
    const ix = indexRows([a, b]);
    expect(searchRows(ix, 'river', NO_FILTER, 'best').map((r) => r.id)).toEqual(['R-951', 'R-950']);
    expect(searchRows(ix, 'river', NO_FILTER, 'new').map((r) => r.id)).toEqual(['R-950', 'R-951']);
  });
});

describe('marking the matched words', () => {
  it('marks the matched start of each word and keeps the text whole', () => {
    const parts = highlightParts('Forest layouts for the forestry', 'forest lay');
    expect(parts.filter((p) => p.hit).map((p) => p.text)).toEqual(['Forest', 'lay', 'forest']);
    expect(parts.map((p) => p.text).join('')).toBe('Forest layouts for the forestry');
  });
  it('no words: nothing is marked', () => {
    expect(highlightParts('anything', '  ')).toEqual([{ text: 'anything', hit: false }]);
  });
  it('a long summary is cut around the first match, with ellipses', () => {
    const t = `${'filler '.repeat(60)}needle ${'more '.repeat(60)}`;
    const s = snippet(t, 'needle');
    expect(s).toContain('needle');
    expect(s.length).toBeLessThan(t.length / 1.5);
    expect(s.startsWith('…') && s.endsWith('…')).toBe(true);
  });
});

describe('typing with 1,000 notes', () => {
  it('indexes once, then a keystroke (a search of the whole list) costs a few milliseconds', () => {
    const big = manyRows(1000) as unknown as ResearchRow[];
    const t0 = performance.now();
    const ix = indexRows(big);
    const indexMs = performance.now() - t0;
    const word = 'forest layout study';
    const times: number[] = [];
    for (let i = 1; i <= word.length; i++) {
      const t = performance.now();
      searchRows(ix, word.slice(0, i), NO_FILTER, 'best');
      times.push(performance.now() - t);
    }
    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    console.log(`1000 notes: index ${indexMs.toFixed(1)} ms once; search per keystroke ${avg.toFixed(2)} ms on average, worst ${Math.max(...times).toFixed(2)} ms`);
    expect(Math.max(...times)).toBeLessThan(100);
  });
});
