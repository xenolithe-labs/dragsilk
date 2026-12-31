// What a linked path is: code, document or test (design 10, review 28). Pure; the read of bugCode is in fix-s2-link-keys.test.ts.
import { describe, expect, it } from 'vitest';
import { pathKind } from '../src/graph/code-check.ts';

describe('pathKind', () => {
  it('tests', () => {
    for (const p of ['e2e-real/spec/a.spec.ts', 'e2e/x.ts', 'src/a.test.ts', 'src/a.spec.tsx', 'packages/x/__tests__/a.ts', 'test/foo.ts', 'src-tauri/tests/a.rs']) expect(pathKind(p), p).toBe('test');
  });
  it('documents', () => {
    for (const p of ['docs/a.json', 'website/docs/guide/a.mdx', 'README.md', 'src/notes.md', 'x/y.txt']) expect(pathKind(p), p).toBe('document');
  });
  it('code', () => {
    for (const p of ['src/a.ts', 'src-tauri/src/lib.rs', 'packages/x/src/index.tsx', 'package.json', 'src/contest.ts']) expect(pathKind(p), p).toBe('code');
  });
});
