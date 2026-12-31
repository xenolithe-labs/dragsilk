// The text a page shows (src/lib/shown-text.ts) is ONE function, used by the server's read gate and by the page; the gate judges it, its
// NFKC form and its character-reference-decoded form, and serves it. These tests fail when the page and the gate drift apart.
import { describe, expect, it } from 'vitest';
import { gateText, secretFinding } from '../src/lib/read-gate.ts';
import { shownText } from '../src/lib/shown-text.ts';
import { cleanText } from '../web/src/plain.ts';

const V = 'Zk3!x9Qm2rTb'; // invented

describe('one function for the server and the page', () => {
  it('the page uses the very function the gate serves', () => {
    expect(cleanText).toBe(shownText);
  });

  it('it is idempotent, and nothing the page would strip is left in what the gate serves: every code point of the BMP and the tag block, alone and in a label', () => {
    const points: number[] = [];
    for (let cp = 0; cp <= 0xffff; cp++) if (cp < 0xd800 || cp > 0xdfff) points.push(cp);
    for (let cp = 0xe0000; cp <= 0xe007f; cp++) points.push(cp, 0x1f600 + (cp - 0xe0000));
    for (const cp of points) {
      const ch = String.fromCodePoint(cp);
      const text = `pass${ch}word: ${V}\nline ${ch} two\n`;
      const once = shownText(text);
      expect(shownText(once), `U+${cp.toString(16)} idempotent`).toBe(once);
      expect(cleanText(text), `U+${cp.toString(16)} page`).toBe(once);
      if (cp === 0) continue; // a NUL byte is `binary`, never served
      const g = gateText(text);
      expect(g.text, `U+${cp.toString(16)} served`).toBe(once);
      expect(cleanText(g.text), `U+${cp.toString(16)} the page strips nothing more from what was served`).toBe(g.text);
    }
  });

  it('what it removes: control (not tab, line feed, carriage return), soft hyphen, zero-width, bidi, joiners, BOM, tags; what it keeps: ordinary text, emoji, accents, CJK', () => {
    expect(shownText('a\u0001b\u007fc\u0085d­e​f‌g‍h⁠i﻿j؜k‎l‮m⁦n\u{e0041}o')).toBe('abcdefghijklmno');
    expect(shownText('tab\there\nand\r\nmore')).toBe('tab\there\nand\r\nmore');
    expect(shownText('Zoë ✓ 日本語 😀 10² … ½ ™')).toBe('Zoë ✓ 日本語 😀 10² … ½ ™'); // no compatibility folding in what is served
  });
});

describe('the net judges what the page draws', () => {
  const hit = (t: string): string | null => gateText(t).finding?.rule ?? null;
  it('a label split by an invisible character, or written with a character reference or a compatibility form, is the label', () => {
    for (const label of ['pass\u0001word', 'pass\u0085word', 'pass‎word', 'pass؜word', 'pass‮word', 'pass⁦word', 'pass​word', 'pass‌word', 'pass‍word', 'pass⁠word', 'pass﻿word', 'pass­word', 'pass\u{e0041}word']) {
      expect(hit(`${label}: ${V}`), JSON.stringify(label)).toBe('labelled-value');
    }
    expect(hit(`password\u0001: ${V}`)).toBe('labelled-value');
    expect(hit(`password: ${V}`), 'a no-break space before the value').toBe('labelled-value');
    expect(hit(`password:　${V}`), 'an ideographic space before the value').toBe('labelled-value');
    expect(hit(`password： ${V}`), 'a fullwidth colon').toBe('labelled-value');
    expect(hit(`ｐａｓｓｗｏｒｄ: ${V}`), 'fullwidth letters').toBe('labelled-value');
    expect(hit(`&#112;assword: ${V}`), 'a numeric reference in the label').toBe('labelled-value');
    expect(hit(`password&#58; ${V}`), 'a numeric reference for the colon').toBe('labelled-value');
    expect(hit(`password&#x3a; ${V}`), 'a hex reference for the colon').toBe('labelled-value');
    expect(hit(`password&colon; ${V}`), 'a named reference for the colon').toBe('labelled-value');
  });

  it('the line number counts the text that was judged; a NUL byte is binary', () => {
    expect(gateText(`a\nb\npass\u0001word: ${V}\n`).finding).toEqual({ rule: 'labelled-value', line: 3 });
    expect(gateText('text\u0000more').finding?.rule).toBe('binary');
    expect(gateText('text\u0000more').text).toBe('');
  });

  it('near misses are not hits: ordinary text with an invisible character, a reference or a compatibility form', () => {
    for (const t of ['A fine finding about​ layouts and the soft­hyphen.', 'Fish &amp; chips, 5 &lt; 6 &gt; 4, &#169; 2026, &nbsp; and &unknown;', 'Tokens are rotated.\u0001', '10² … ½ ™ é', 'the password&#33; policy is on the page']) {
      expect(hit(t), t).toBeNull();
    }
    expect(secretFinding('plain text')).toBeNull();
  });
});

describe('m-1 (round 5): Markdown backslash escapes are not drawn, so the net judges a copy without them', () => {
  const hit = (t: string): string | null => gateText(t).finding?.rule ?? null;
  it('hits: escaped underscores and punctuation in a label', () => {
    for (const t of [`API\\_KEY=${V}x1`, `STRIPE\\_KEY=${V}`, `SECRET\\_KEY=${V}`, `api\\_key: ${V}`, `password\\: ${V}`, `password \\= ${V}`]) expect(hit(t), t).not.toBeNull();
  });
  it('near misses: a backslash that is not an escape, ordinary snake_case in prose, a Windows path', () => {
    for (const t of ['The snake\\_case name of the key is shown in the list.', 'C:\\Users\\name\\notes.txt', 'Use a\\b to match a word boundary', 'The api\\_key setting is documented below.']) expect(hit(t), t).toBeNull();
  });
});
