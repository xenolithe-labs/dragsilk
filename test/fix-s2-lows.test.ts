// SEC2 fix round, the Low items that can be tested without a database: L1 web addresses, L2 one-line text.
import { describe, expect, it } from 'vitest';
import { oneLineText, parseLocation, urlProblem } from '../src/graph/research.ts';

const app = { config: {} } as never;

describe('L1: web addresses', () => {
  it('refuses text direction and zero-width characters', () => {
    for (const u of ['https://evil.com/‮txt.exe', 'https://x.y/​hidden', 'https://x.y/⁦a', 'https://x.y/﻿a']) expect(urlProblem(u), u).toMatch(/direction|zero-width/);
  });
  it('stores the normalised address: punycode host, backslash read as a slash', () => {
    expect(parseLocation(app, 'https://аpple.com/x').url).toBe('https://xn--pple-43d.com/x');
    expect(parseLocation(app, 'https://example.com\\@evil.com').url).toBe('https://example.com/@evil.com');
    expect(() => parseLocation(app, 'https://example.com/a b')).toThrow();
  });
});

describe('L2: one-line text', () => {
  it('refuses C1 controls, a lone CR and text direction characters; keeps plain text', () => {
    for (const t of ['a\u0085b', 'a\rb', 'a‮b', 'a​b']) expect(() => oneLineText(t, 'title', 200, true), JSON.stringify(t)).toThrow();
    expect(oneLineText('  A plain title  ', 'title', 200, true)).toBe('A plain title');
  });
});
