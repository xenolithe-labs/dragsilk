// An attached Markdown file is shown rendered, with a Rendered / Source switch (web/src/textfile.tsx, used by the evidence viewer, the large view and the phone lightbox).
// The component is rendered to static markup in Node (no browser, no database); the keyboard walk of the real switch is test/e2e/md-evidence.mjs.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Md } from '../web/src/ui.tsx';
import { RENDER_MAX, TextFile, isMarkdownFile, splitFrontMatter } from '../web/src/textfile.tsx';

// Linkify (ids in text) reads the page's store; there is none in Node, so it sees an empty snapshot.
vi.mock('../web/src/store.tsx', async (orig) => ({ ...(await orig<object>()), useStore: () => ({ state: null }) }));

const html = (file: string, text: string): string => renderToStaticMarkup(createElement(TextFile, { file, text }));
const DOC = '# Plan\n\n## Steps\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst x = 1;\n```\n\n- [x] done\n- [ ] open\n';

describe('which files are Markdown', () => {
  it('by the file name only, any case', () => {
    expect(['plan.md', 'PLAN.MD', 'a.b.Markdown', 'x.markdown'].map(isMarkdownFile)).toEqual([true, true, true, true]);
    expect(['plan.txt', 'notes.md.txt', 'readme', 'a.mdx', 'data.json'].map(isMarkdownFile)).toEqual([false, false, false, false, false]);
  });
});

describe('a Markdown file', () => {
  it('shows headings, a table, a code block and task boxes, and no raw "#"; the switch starts on Rendered', () => {
    const h = html('plan.md', DOC);
    expect(h).toMatch(/<h3 class="md-h">Plan<\/h3>/);
    expect(h).toContain('<table>');
    expect(h).toContain('<code class="language-ts">');
    expect(h).toMatch(/<input type="checkbox"[^>]*checked/);
    expect(h).not.toContain('# Plan');
    expect(h).toMatch(/<input type="radio"[^>]*checked=""[^>]*value="rendered"/);
    expect(h).not.toContain('class="rtext"');
  });
  it('a table sits in its own scrolling, keyboard-reachable box', () => {
    expect(html('plan.md', DOC)).toMatch(/<div class="md-tbl" role="region" aria-label="Table" tabindex="0"><table>/);
  });
  it('no script, no style, no picture element, no remote picture, links open in a new tab', () => {
    const h = html('x.md', '<script>alert(1)</script>\n\n<style>body{display:none}</style>\n\n<img src="http://example.invalid/x.png">\n\n![chart](http://example.invalid/y.png)\n\n[go](https://example.com) [bad](javascript:alert(1))\n');
    expect(h).not.toMatch(/<script|<style|<img|example\.invalid\/[xy]\.png/i);
    expect(h).toContain('[picture: chart]');
    expect(h).toContain('target="_blank" rel="noreferrer noopener"');
    expect(h).not.toContain('javascript:');
  });
  it('front matter is a collapsed block with its line count, not a heading', () => {
    const h = html('b.md', '---\ntitle: A\nstatus: done\n---\n# Body\n');
    expect(h).toContain('<details class="tf-fm"><summary>Front matter (2 lines)</summary>');
    expect(h).not.toMatch(/<h[1-6][^>]*>title: A/);
    expect(h).toContain('>Body</h3>');
    expect(splitFrontMatter('no front matter\n---\nnot a block\n').front).toBeNull();
    expect(splitFrontMatter('---\nunclosed\n').front).toBeNull();
  });
  it('over the size limit it is Source with one line saying why, and no switch', () => {
    const h = html('big.md', `# T\n${'x'.repeat(RENDER_MAX)}`);
    expect(h).toContain('Shown as source: this Markdown file is over 200 KB');
    expect(h).not.toContain('type="radio"');
    expect(h).toContain('class="rtext"');
  });
  it('rendering 200 KB of Markdown (the limit) stays fast; 500 KB is timed to justify the limit', () => {
    const para = '## Section\n\nSome *text* with `code` and a [link](https://example.com) and an id W140.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- item one\n- item two\n\n';
    const make = (n: number): string => para.repeat(Math.ceil(n / para.length)).slice(0, n);
    const time = (n: number): number => {
      const t = performance.now();
      renderToStaticMarkup(createElement(Md, { text: make(n), doc: true }));
      return Math.round(performance.now() - t);
    };
    const ms200 = time(RENDER_MAX);
    const ms500 = time(500_000); // what drawing a 500 KB file would cost: the component never does it
    console.log(`render 200 KB: ${ms200} ms; 500 KB: ${ms500} ms`);
    expect(ms200).toBeLessThan(5000);
  });
});

describe('every other text file', () => {
  it('a .txt file is the plain pre, byte for byte, with no switch', () => {
    const t = '# not a heading\n<script>x</script>\n  | a | b |\n';
    expect(html('notes.txt', t)).toBe(`<pre class="rtext">${t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre>`);
  });
});
