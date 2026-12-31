// SEC2 fix round (h1-glob): the hostile-input vector of round4/review/SECURITY-S2.md as a time-boxed test. No database.
import { describe, expect, it } from 'vitest';
import { compileGlob, globMatcher, globProblem } from '../src/registry/glob.ts';

const timed = <T>(f: () => T): { v: T; ms: number } => {
  const t = performance.now();
  const v = f();
  return { v, ms: performance.now() - t };
};

// The matcher of round 3 (a regular expression per pattern): the reference for what a pattern means.
function referenceRegex(g: string): RegExp {
  const escape = (s: string): string => s.replace(/[.+^$|()\\{}[\]*?]/g, '\\$&');
  let re = '^';
  const parts = g.split('/');
  for (const [i, part] of parts.entries()) {
    const last = i === parts.length - 1;
    if (part === '**') {
      re += last ? '.*' : '(?:[^/]+/)*';
      continue;
    }
    let seg = '';
    for (let k = 0; k < part.length; k++) {
      const ch = part[k]!;
      if (ch === '*') {
        while (part[k + 1] === '*') k++;
        seg += '[^/]*';
      } else if (ch === '?') seg += '[^/]';
      else seg += escape(ch);
    }
    re += seg + (last ? '' : '/');
  }
  re += g.endsWith('/') ? '.*$' : '$';
  return new RegExp(re);
}

describe('H1: the glob matcher does not backtrack', () => {
  it('the 109 s pattern (8 times *a, then *b) against 60 a finishes in milliseconds', () => {
    const pattern = `${'*a'.repeat(12)}*b`;
    const path = 'a'.repeat(60);
    const { v, ms } = timed(() => globMatcher(pattern)(path));
    expect(v).toBe(false);
    expect(ms).toBeLessThan(100);
  });

  it('a run of ** folders against a deep path finishes in milliseconds', () => {
    const pattern = `${'**/'.repeat(12)}x`;
    const path = `${'a/'.repeat(40)}y`;
    const { v, ms } = timed(() => globMatcher(pattern)(path));
    expect(v).toBe(false);
    expect(ms).toBeLessThan(100);
  });

  it('globProblem refuses more than 3 runs of * in a name and more than 3 ** in a pattern', () => {
    expect(globProblem('*a*a*b')).toBeNull();
    expect(globProblem('*a*a*a*b')).toMatch(/\*/);
    expect(globProblem('**/**/**/x')).toBeNull();
    expect(globProblem('**/**/**/**/x')).toMatch(/\*\*/);
    expect(compileGlob('*a*a*a*a*b')('aaaa')).toBe(false);
  });

  const PATTERNS = [
    'a/b.ts', 'a/*.ts', 'a/**', 'a/**/b.ts', '**/b.ts', '**', 'a/', 'a/**/', '*', '*.ts', 'a?c', '?', 'a/*/c', 'a/**/**/c', '**/x/**/y',
    'packages/ui/src/**', 'packages/*/src/*.test.ts', '*a*b*c', 'src/**/*.test.tsx', 'x**y', 'a/b*', '**/*.md', 'docs/*/README.md', 'a/*', 'a.b/c+d/e',
  ];
  const PATHS = [
    'a', 'a/b.ts', 'a/c.ts', 'a/b/b.ts', 'a/x/y/b.ts', 'b.ts', 'x/b.ts', 'a/c', 'abc', 'axc', 'a/x/c', 'a/c/c', 'a/x/y/c', 'x/y', 'x/m/y', 'x/m/n/y', 'xy', 'xzzy',
    'packages/ui/src/a.ts', 'packages/ui/src/d/e.ts', 'packages/ui/src', 'packages/q/src/a.test.ts', 'packages/q/src/d/a.test.ts', 'aXbYc', 'abc', 'cba',
    'src/a.test.tsx', 'src/a/b/c.test.tsx', 'src/a.tsx', 'README.md', 'docs/x/README.md', 'docs/x/y/README.md', 'a/bcd', 'a/b', 'a.b/c+d/e', 'aXb/c+d/e', 'ab',
  ];
  it('means what the regular expression meant, for patterns and paths without a trap', () => {
    const bad: string[] = [];
    for (const g of PATTERNS) {
      const rx = referenceRegex(g);
      const m = globMatcher(g);
      for (const p of PATHS) if (rx.test(p) !== m(p)) bad.push(`${g} vs ${p}: reference ${rx.test(p)}`);
    }
    expect(bad).toEqual([]);
  });
});

