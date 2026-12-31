// SEC2 fix round (h2-research): the hostile-input vector of round4/review/SECURITY-S2.md as a time-boxed test. No database.
import { describe, expect, it } from 'vitest';
import { parseResearch } from '../src/registry/research.ts';

const timed = <T>(f: () => T): { v: T; ms: number } => {
  const t = performance.now();
  const v = f();
  return { v, ms: performance.now() - t };
};

describe('H2: research text regexes are cut and linear', () => {
  const doc = (title: string): string => `${title}\n\nDate: 2026-12-01\n\n## Result\n\nIt works.\n`;
  it('a title with 20000 spaces then x finishes in milliseconds and still reads the title', () => {
    const { v, ms } = timed(() => parseResearch('hostile', doc(`# a${' '.repeat(20000)}x`), new Set()));
    expect(ms).toBeLessThan(200);
    expect(v.title.startsWith('a')).toBe(true);
    expect(v.summary).toBe('It works.');
  });
  it('a title with 100000 # then x finishes in milliseconds', () => {
    const { ms } = timed(() => parseResearch('hostile', doc(`# a${'#'.repeat(100000)} x`), new Set()));
    expect(ms).toBeLessThan(200);
  });
  it('other lines are cut too: a long Date line, a long heading, a long paragraph', () => {
    const text = `# T\n\n**Date:**${' '.repeat(50000)}2026\n\n## Summary${' '.repeat(50000)}\n\n${'word '.repeat(100000)}\n`;
    const { ms } = timed(() => parseResearch('hostile', text, new Set()));
    expect(ms).toBeLessThan(500);
  });
  it('a normal title keeps its words and drops closing hashes', () => {
    expect(parseResearch('f', '# Hello world ##\n\nBody.\n', new Set()).title).toBe('Hello world');
    expect(parseResearch('f', '#   Spaced   \n\nBody.\n', new Set()).title).toBe('Spaced');
    expect(parseResearch('f', '#NoSpace\n\nBody.\n', new Set()).title).toBe('f');
  });
});

