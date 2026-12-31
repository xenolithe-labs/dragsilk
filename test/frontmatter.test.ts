import { afterAll, describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDocument, readDocument, splitSections } from '../src/lib/frontmatter.ts';
import { cleanup, tmp } from './helpers.ts';

afterAll(cleanup);

const DOC = `---
id: x-1
title: A title
zeta: 1
alpha:
  - one
  - two
custom_unknown: keep me
---

Intro text with a rule below.

---

still the body

## Brief

Do the thing.

## Mystery section

Unknown to the tool.

\`\`\`
## Not a heading
\`\`\`

## Next step

Later.
`;

describe('front matter', () => {
  it('reads keys, unknown keys and a body that holds --- lines', () => {
    const p = parseDocument(DOC);
    expect(p.fm['custom_unknown']).toBe('keep me');
    expect(p.fm['alpha']).toEqual(['one', 'two']);
    expect(p.fm['zeta']).toBe('1'); // numbers are text
  });

  it('a body containing --- lines is not cut at them', () => {
    const p = parseDocument(DOC);
    expect(p.body).toContain('Intro text with a rule below.\n\n---\n\nstill the body');
    expect(p.fm['id']).toBe('x-1');
  });

  it('keeps unknown sections and ignores headings in code fences', () => {
    const p = parseDocument(DOC);
    expect(splitSections(p.body).sections.map((s) => s.name)).toEqual(['Brief', 'Mystery section', 'Next step']);
  });

  it('reads a file from disk, and says so plainly when it cannot', () => {
    const root = tmp();
    const f = join(root, 'r.md');
    writeFileSync(f, '---\nid: a\n---\n\nBody --- here\n');
    expect(readDocument(f).body).toBe('Body --- here\n');
    expect(() => readDocument(join(root, 'missing.md'))).toThrow(/cannot read/);
  });

  it('refuses a file with no or broken front matter', () => {
    expect(() => parseDocument('no front matter')).toThrow(/front matter/);
    expect(() => parseDocument('---\nid: a\n')).toThrow(/not closed/);
    expect(() => parseDocument('---\n: : :\n  - [\n---\n')).toThrow(/YAML/);
  });
});

describe('splitSections fences', () => {
  it('a four-backtick fence holding a three-backtick fence does not end early', () => {
    const body = '## A\n\n````md\n```\n## not a heading\n```\n## still inside\n````\n\n## B\n\nb\n';
    expect(splitSections(body).sections.map((s) => s.name)).toEqual(['A', 'B']);
  });
  it('a tilde fence is not closed by backticks, and a shorter closer does not close', () => {
    expect(splitSections('## A\n~~~~\n```\n## x\n~~~\n## y\n~~~~\n## B\n').sections.map((s) => s.name)).toEqual(['A', 'B']);
  });
  it('a closing fence takes no info string', () => {
    expect(splitSections('## A\n```js\n```js\n## x\n```\n## B\n').sections.map((s) => s.name)).toEqual(['A', 'B']);
  });
});

describe('hostile front matter (security review S1)', () => {
  it('refuses 40,000 key lines in under 100 ms, before the YAML parser sees them', () => {
    const text = `---\n${Array.from({ length: 40_000 }, (_, i) => `k${i}: v`).join('\n')}\n---\nbody\n`;
    const t0 = performance.now();
    expect(() => parseDocument(text)).toThrow(/front matter is longer than/);
    expect(performance.now() - t0).toBeLessThan(100);
  });
  it('refuses a block over 16 KB on few lines, and accepts one at the limits', () => {
    expect(() => parseDocument(`---\nk: ${'x'.repeat(17_000)}\n---\n`)).toThrow(/front matter is longer than/);
    const ok = `---\n${Array.from({ length: 400 }, (_, i) => `k${i}: v`).join('\n')}\n---\nbody\n`;
    expect(Object.keys(parseDocument(ok).fm)).toHaveLength(400);
  });
  // R3 (security review 2): each cap has a test that only it can fail
  it('the byte cap alone refuses: 400 lines (under the line cap) of 50 bytes, 20 KB', () => {
    const lines = Array.from({ length: 400 }, (_, i) => `k${i}: ${'x'.repeat(40)}`);
    const block = lines.join('\n');
    expect(block.length).toBeGreaterThan(16 * 1024);
    expect(() => parseDocument(`---\n${block}\n---\nbody\n`)).toThrow(/front matter is longer than/);
  });
  it('the line cap alone refuses: 600 short lines (under 16 KB)', () => {
    const block = Array.from({ length: 600 }, (_, i) => `k${i}: v`).join('\n');
    expect(block.length).toBeLessThan(16 * 1024);
    expect(() => parseDocument(`---\n${block}\n---\nbody\n`)).toThrow(/front matter is longer than/);
  });
});
