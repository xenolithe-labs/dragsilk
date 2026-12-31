// The QR encoder (src/lib/qr.ts). The matrices in fixtures/qr-oracle.json were made by the `qrcode` package 1.5.4 (byte
// mode, level M) in a scratch script, one text per version size that matters: 1 (no alignment pattern), 2, 3, 6, 7 (the
// first with version information), 9, 10 (16-bit length field, the largest). The same matrices were decoded to the
// original text by macOS's own reader (CoreImage) when they were made; that step is not part of this suite.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_BYTES, capacity, formatBits, matrixRows, penalty, qrMatrix, qrSvg, qrTerminal, versionBits } from '../src/lib/qr.ts';

const oracle = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'qr-oracle.json'), 'utf8')) as { text: string; version: number; mask: number; rows: string[] }[];

describe('QR encoder', () => {
  it.each(oracle.map((o) => [`${o.text.length} bytes, version ${o.version}, mask ${o.mask}`, o] as const))('is module for module the same as the reference: %s', (_name, o) => {
    const rows = matrixRows(qrMatrix(o.text));
    expect(rows.length).toBe(o.rows.length);
    expect(rows).toEqual(o.rows);
  });

  it('format information: the values of the standard (level M)', () => {
    expect(formatBits(0).toString(2).padStart(15, '0')).toBe('101010000010010');
    expect(formatBits(5).toString(2).padStart(15, '0')).toBe('100000011001110');
    expect(formatBits(2).toString(2).padStart(15, '0')).toBe('101111001111100');
    expect(formatBits(3).toString(2).padStart(15, '0')).toBe('101101101001011');
  });

  it('version information: the values of the standard (versions 7 and 10)', () => {
    expect(versionBits(7).toString(2).padStart(18, '0')).toBe('000111110010010100');
    expect(versionBits(10).toString(2).padStart(18, '0')).toBe('001010010011010011');
  });

  it('the capacities at level M in byte mode', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(capacity)).toEqual([14, 26, 42, 62, 84, 106, 122, 152, 180, 213]);
    expect(MAX_BYTES).toBe(213);
  });

  it('a pairing link of the usual size fits, and the longest computer name still fits', () => {
    const token = 'A'.repeat(43);
    expect(qrMatrix(`http://users-laptop-x1.invalid:4600/pair?t=${token}`).length).toBe(41); // version 6
    expect(qrMatrix(`http://${'n'.repeat(61)}.invalid:4600/pair?t=${token}`).length).toBeGreaterThan(41); // version 7 or 8
  });

  it('a text over 213 bytes is refused, not cut', () => {
    expect(() => qrMatrix('x'.repeat(214))).toThrow(/do not fit/);
  });

  it('the fixed patterns are there: finders, timing, the dark module', () => {
    const m = qrMatrix('hello');
    const n = m.length;
    for (const [r, c] of [[0, 0], [0, n - 7], [n - 7, 0]] as const) {
      expect(m[r]![c]).toBe(true);
      expect(m[r + 3]![c + 3]).toBe(true);
      expect(m[r + 1]![c + 1]).toBe(false);
    }
    for (let i = 8; i < n - 8; i++) expect(m[6]![i]).toBe(i % 2 === 0);
    expect(m[n - 8]![8]).toBe(true);
  });

  it('the penalty rule counts a plain stripe pattern', () => {
    const stripes = Array.from({ length: 21 }, (_r, r) => Array.from({ length: 21 }, () => r % 2 === 0));
    expect(penalty(stripes)).toBeGreaterThan(penalty(qrMatrix('a')));
  });

  it('the SVG and the terminal forms have the same size as the matrix plus the quiet zone', () => {
    const m = qrMatrix('http://192.168.1.5:4600');
    expect(qrSvg(m)).toContain(`viewBox="0 0 ${m.length + 8} ${m.length + 8}"`);
    expect(qrTerminal(m).split('\n').length).toBe(Math.ceil((m.length + 4) / 2));
  });
});
