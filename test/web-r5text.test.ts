// Round 5: the small pure functions of the context and the Summary field (web/src/r5text.ts), and the plain release names (web/src/relname.ts).
import { describe, expect, it } from 'vitest';
import { FOLD_MAX, capFirst, countOf, cutAtWord, foldFirst, sentenceEnds, oneLine, relatedLabel, splitContext, summaryRefusal } from '../web/src/r5text.ts';
import { releaseIn, releaseLabel, shortText, soleProject } from '../web/src/relname.ts';

describe('the two parts of a context', () => {
  it('splits at the two markers, trims, and says null when a marker is missing or out of order', () => {
    expect(splitContext('Where it comes from: the owner asked. Why it matters: it unblocks the build.')).toEqual({ from: 'the owner asked.', why: 'it unblocks the build.' });
    expect(splitContext('Why it matters: b. Where it comes from: a.')).toBeNull();
    expect(splitContext('Older free text with no marker.')).toBeNull();
    expect(splitContext('Where it comes from: only the first part.')).toBeNull();
  });
  it('capitalises the first letter for display only', () => {
    expect(capFirst('you decided that')).toBe('You decided that');
    expect(capFirst('')).toBe('');
  });
  it('the fold rule: at most two sentences or 320 characters, whichever is shorter, always at a sentence end', () => {
    const s = (n: number, c: string) => `${c.repeat(n - 1)}.`;
    // a part of 320 characters or less never folds, whatever its number of sentences
    const three = `${s(40, 'A')} ${s(40, 'B')} ${s(40, 'C')}`;
    expect(three.length).toBeLessThanOrEqual(FOLD_MAX);
    expect(foldFirst(three)).toEqual({ head: three, cut: false });
    // a long part: the first two sentences when they fit in 320
    const long = `${s(100, 'A')} ${s(100, 'B')} ${s(100, 'C')} ${s(100, 'D')}`;
    expect(foldFirst(long)).toEqual({ head: `${s(100, 'A')} ${s(100, 'B')}`, cut: true });
    // two sentences that do not fit: the first only
    const wide = `${s(100, 'A')} ${s(250, 'B')} ${s(100, 'C')}`;
    expect(foldFirst(wide)).toEqual({ head: s(100, 'A'), cut: true });
    // a first sentence over 320 is shown whole, and there is nothing more to open when it is the only one
    const huge = `${s(400, 'A')} ${s(30, 'B')}`;
    expect(foldFirst(huge)).toEqual({ head: s(400, 'A'), cut: true });
    expect(foldFirst(s(500, 'A'))).toEqual({ head: s(500, 'A'), cut: false });
    // never an ellipsis, never half a word
    expect(foldFirst(long).head.endsWith('.')).toBe(true);
  });
  it('a long first part (as W215 has) shows what fits of its first two sentences, ending at a sentence', () => {
    const t =
      'A security review of the Community build found that text in a database can steer an agent, so a link an agent writes must be limited to https and nothing else, which becomes Community (W187). An agent with the write switch on changes the file at once, with no approval screen, and the undo copy is replaced by the next write. The owner asked on 24 Dec that every change an agent makes can be taken back, and that the page says so in plain words next to the switch, so that nobody has to guess what a copy holds or for how long. A fourth sentence that finishes the thought and makes the part as long as the real one.';
    expect(t.length).toBeGreaterThan(520);
    const f = foldFirst(t);
    expect(f.cut).toBe(true);
    expect(f.head.length).toBeLessThanOrEqual(FOLD_MAX);
    expect(f.head.endsWith('Community (W187).')).toBe(true);
  });
  it('a sentence end is a mark, white space and a capital; "e.g. the" and "0.8.0" are not ends', () => {
    expect(sentenceEnds('One. Two? Three! Four')).toEqual([4, 9, 16]);
    expect(sentenceEnds('See e.g. the file for 0.8.0 and (W187). Then go.')).toEqual([39]);
    expect(sentenceEnds('First line.\n\nSecond line without a mark')).toEqual([11]);
  });
});

describe('a neighbour line is cut at a word', () => {
  it('cuts at the last space at or before the limit and says so with an ellipsis', () => {
    expect(cutAtWord('The tracker gives every record a project, so Acme App work can be told apart.', 40)).toEqual({ head: 'The tracker gives every record a…', cut: true });
    expect(cutAtWord('short', 40)).toEqual({ head: 'short', cut: false });
  });
});

describe('the count line of a hub and of Related', () => {
  it('names the kind in the plural and the singular, work as "work item"', () => {
    expect(countOf(1, 'item')).toBe('1 item');
    expect(countOf(32, 'item')).toBe('32 items');
    expect(countOf(3, 'work')).toBe('3 work items');
    expect(countOf(39, 'decision')).toBe('39 decisions');
  });
  it('counts the neighbours, and for a hub the links that point at it', () => {
    expect(relatedLabel({ neighbours: [1, 2], hub: false, inboundTotal: 0 })).toBe('Related (2)');
    expect(relatedLabel({ neighbours: [], hub: true, inboundTotal: 71 })).toBe('Related (71)');
  });
});

describe('the Summary field', () => {
  it('turns line breaks and the white space around them into one space', () => {
    expect(oneLine('First line\nSecond line\r\n  Third line.')).toBe('First line Second line Third line.');
    expect(oneLine('a\u2028b')).toBe('a b');
  });
  it('refuses in words for a person: empty, a repeat of the title, over 240', () => {
    expect(summaryRefusal('  ', 'A title')).toBe('Say in one line what this is.');
    expect(summaryRefusal('A title', 'A title')).toMatch(/^A summary must say more than the title does/);
    expect(summaryRefusal('x'.repeat(241), 'A title')).toMatch(/at most 240 characters/);
    expect(summaryRefusal('Says what the record is, which the title does not.', 'A title')).toBe('');
  });
});

describe('release names on a page of one project', () => {
  it('shortens only inside the page project; a mixed page keeps the full id', () => {
    expect(releaseIn('acme-app@0.8.0', 'acme-app')).toBe('0.8.0');
    expect(releaseIn('beta-app@0.1.0', 'acme-app')).toBe('0.1.0 · beta-app');
    expect(releaseIn('acme-app@0.8.0', null)).toBe('0.8.0 · acme-app');
    expect(releaseLabel('acme-app@0.8.0')).toBe('0.8.0 · acme-app');
    expect(releaseLabel('0.8.0')).toBe('0.8.0');
    expect(releaseIn('0.8.0', 'acme-app')).toBe('0.8.0');
  });
  it('knows the project of a set of releases, and null for two projects, none, or a bare id', () => {
    expect(soleProject(['acme-app@0.7.1', 'acme-app@0.8.0'])).toBe('acme-app');
    expect(soleProject(['acme-app@0.7.1', 'beta-app@0.1.0'])).toBeNull();
    expect(soleProject(['', ''])).toBeNull();
    expect(soleProject(['0.8.0'])).toBeNull();
  });
  it('shortens a sentence the server wrote', () => {
    expect(shortText('added I-096 "Item" to acme-app@0.8.0 from acme-app@0.7.1', 'acme-app')).toBe('added I-096 "Item" to 0.8.0 from 0.7.1');
    expect(shortText('moved to beta-app@0.1.0', 'acme-app')).toBe('moved to beta-app@0.1.0');
    expect(shortText('moved to beta-app@0.1.0', null)).toBe('moved to beta-app@0.1.0');
  });
});
