// Round 4 fix round, H1: cleaning text from git or a bug file takes linear time.
import { describe, expect, it } from 'vitest';
import { clean } from '../src/git/safe.ts';
import { fixedInTokens } from '../src/sync/git-bugs.ts';

describe('H1: clean() is linear', () => {
  it('a 1 MB whitespace-heavy subject is cleaned in well under a second', () => {
    const s = 'feat: a' + ' '.repeat(Number(process.env["H1_N"] ?? 1_000_000)) + 'b';
    const t0 = Date.now();
    const out = clean(s, 200);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(out.startsWith('feat: a')).toBe(true);
    expect(out.length).toBeLessThanOrEqual(200);
  });
  it('mixed newlines and spaces are linear too, and still flatten to one space', () => {
    const s = 'a' + ' \n '.repeat(Number(process.env["H1_N"] ?? 300_000)) + 'b';
    const t0 = Date.now();
    clean(s, 200);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(clean('a \n\n  b\r\nc', 50)).toBe('a b c');
  });
  it('a 1 MB fixed_in token of dots is read fast', () => {
    const t0 = Date.now();
    fixedInTokens('a' + '.'.repeat(Number(process.env["H1_N"] ?? 1_000_000)) + 'a');
    expect(Date.now() - t0).toBeLessThan(500);
  });
});
