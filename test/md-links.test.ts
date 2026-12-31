// Links in markdown the page draws (security review S5): only http(s) without credentials become links, and the host is shown
// beside the link text, so `[docs](https://phish.example)` cannot hide where it goes.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';

// The root tsconfig has no --jsx, so the page's component is loaded at run time (the web tsconfig type-checks it).
const uiPath = fileURLToPath(new URL('../web/src/ui.tsx', import.meta.url));
const { Md } = (await import(/* @vite-ignore */ uiPath)) as { Md: (p: { text: string }) => unknown };

const html = (text: string): string => renderToStaticMarkup(createElement(Md as never, { text }));

describe('Md links', () => {
  it('shows the host beside the link text', () => {
    const h = html('[the docs](https://phish.example/login)');
    expect(h).toContain('href="https://phish.example/login"');
    expect(h).toContain('(phish.example)');
  });
  it('drops javascript:, data: and credential urls to plain text', () => {
    for (const u of ['javascript:alert(1)', 'data:text/html,x', 'https://user:pw@evil.example/']) {
      const h = html(`[click](${u})`);
      expect(h, u).not.toContain('<a ');
      expect(h, u).toContain('click');
    }
  });
  it("keeps the tracker's own paths (/files/...) as links without a host, and drops //host", () => {
    const own = html('[picture](/files/E-0003.png)');
    expect(own).toContain('href="/files/E-0003.png"');
    expect(own).not.toContain('muted');
    expect(html('[x](//evil.example/a)')).not.toContain('<a ');
  });
  it('keeps an in-page anchor as a link without a host', () => {
    const h = html('[down](#section)');
    expect(h).toContain('href="#section"');
    expect(h).not.toContain('()');
  });
});
