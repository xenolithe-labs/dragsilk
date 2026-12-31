// The public pages (public-docs/, laid over the root by the cut) link only to files the public tree has, and the schemas they link to are the
// generated ones in schema/: there is ONE schema folder, so a copy cannot drift from what the code reads (docs-2 at the integration).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT } from './helpers.ts';

// the development checkout keeps the pages in public-docs/; the PUBLIC tree has them at its root (README.md and the other notices, docs/)
const DEV = existsSync(join(ROOT, 'public-docs'));
const DOCS = DEV ? join(ROOT, 'public-docs') : ROOT;
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : n.endsWith('.md') ? [p] : [];
});
const pages = (dir: string): string[] => (DEV ? walk(dir) : [...readdirSync(dir).filter((n) => n.endsWith('.md')).map((n) => join(dir, n)), ...walk(join(dir, 'docs'))]);
/** Relative link targets of a page: `[text](target)`, without http(s), mailto and pure anchors; the anchor part dropped. */
const links = (text: string): string[] => [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]!).filter((t) => !/^(https?:|mailto:|#)/.test(t)).map((t) => t.replace(/#.*$/, ''));

describe('the public pages', () => {
  it('keep no copy of the schemas: schema/ is the one schema folder', () => {
    expect(existsSync(join(DOCS, 'schemas'))).toBe(false);
  });
  it('link only to files of the public tree (a page or file of public-docs/, or a file at the root after the overlay)', () => {
    const broken: string[] = [];
    for (const page of pages(DOCS)) {
      const rel = relative(DOCS, dirname(page));
      for (const target of links(readFileSync(page, 'utf8'))) {
        const inCut = normalize(join(rel, target));
        if (inCut.startsWith('..')) broken.push(`${relative(ROOT, page)} -> ${target} (outside the tree)`);
        else if (!existsSync(join(DOCS, inCut)) && !existsSync(join(ROOT, inCut))) broken.push(`${relative(ROOT, page)} -> ${target}`);
      }
    }
    expect(broken).toEqual([]);
  });
  it('the schemas they link to are the generated files', () => {
    const named = pages(DOCS).flatMap((p) => links(readFileSync(p, 'utf8'))).filter((t) => /schema\/[a-z]+\.schema\.json$/.test(t));
    expect(named.length).toBeGreaterThan(0);
    for (const t of named) expect(existsSync(join(ROOT, 'schema', t.slice(t.lastIndexOf('/') + 1))), t).toBe(true);
  });
});
