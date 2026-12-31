// Round 4 fix round (FX-P): the plain-text helpers of the page. Pure functions, no browser (web/src/plain.ts).
import { describe, expect, it } from 'vitest';
import { capital, cleanText, dayWord, plainText } from '../web/src/plain.ts';

describe('plainText (C3c): a research summary is plain words', () => {
  it('drops the list markers at the start of a line and joins the items', () => {
    expect(plainText('- first point\n- second point')).toBe('first point; second point.');
    expect(plainText('* one\n+ two\n3. three')).toBe('one; two; three.');
    expect(plainText('- first point - see [the doc](https://example.org/doc) and **bold**')).toBe('first point; see the doc and bold.');
  });
  it('keeps the text of a link and drops the address', () => {
    expect(plainText('see [the doc](https://example.org/a_b) now')).toBe('see the doc now');
    expect(plainText('![shot](https://example.org/p.png) after')).toBe('shot after');
  });
  it('drops emphasis, code and heading marks, keeps a snake_case word', () => {
    expect(plainText('## Result\n**bold** and *soft* and `code` and some_snake_word')).toBe('Result bold and soft and code and some_snake_word');
  });
  it('leaves a sentence with no markdown as it was, and removes control characters', () => {
    expect(plainText('It takes 3 - 4 s.')).toBe('It takes 3 - 4 s.');
    expect(plainText('a‮b')).toBe('ab');
    expect(plainText(null)).toBe('');
  });
});

describe('capital (C3c): a group tag is written as on the board', () => {
  it('capitalises the first letter only', () => {
    expect(capital('feature')).toBe('Feature');
    expect(capital('bug')).toBe('Bug');
    expect(capital('')).toBe('');
  });
});

describe('dayWord (G12): 26 Dec stays 26 Dec in any time zone', () => {
  it('reads a bare date and a date at UTC midnight as that day, whatever the zone of the machine', () => {
    expect(dayWord('2026-12-26')).toBe('26 Dec');
    expect(dayWord('2026-12-26T00:00:00Z')).toBe('26 Dec');
    expect(dayWord('2026-12-26T00:00:00.000Z')).toBe('26 Dec');
    expect(dayWord('2026-01-05')).toBe('5 Jan');
  });
  it('shows a moment with a time in local time, and nothing for no date', () => {
    const d = new Date('2026-12-26T23:30:00Z');
    expect(dayWord('2026-12-26T23:30:00Z')).toBe(`${d.getDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]}`);
    expect(dayWord(null)).toBe('');
    expect(dayWord('not a date')).toBe('');
  });
});

describe('cleanText', () => {
  it('removes bidirectional overrides', () => {
    expect(cleanText('a‮b⁦c')).toBe('abc');
  });
});
