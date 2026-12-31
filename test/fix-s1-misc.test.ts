// Round 4 fix round S1: L7 (quoting) and the other findings that need no database.
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { areaOf } from '../src/graph/code-links.ts';
import { shq } from '../src/git/safe.ts';

describe('L7: command lines the tracker prints', () => {
  it('shq single-quotes every argument and writes a quote as \'\\\'\'; a shell reads it back as the same text', () => {
    expect(shq('plain')).toBe("'plain'");
    expect(shq("it's")).toBe("'it'\\''s'");
    for (const hostile of ['a;touch pwn;.ts', '$(touch pwn)', '`id`', "x'; touch pwn; '", 'a b\tc', '*.ts', '--flag']) {
      const r = spawnSync('sh', ['-c', `printf %s ${shq(hostile)}`], { encoding: 'utf8' });
      expect(r.stdout).toBe(hostile);
    }
  });
  it('an expected area with a shell metacharacter is refused; a package name and a plain folder are not', () => {
    for (const bad of ['x;touch pwn;/', 'a b/', '$(id)/', 'a`b`/', 'a|b/', "it's/", 'a&b/']) expect(() => areaOf(bad), bad).toThrow();
    expect(areaOf('src/graph/')).toEqual({ area: 'src/graph/', folder: true });
    expect(areaOf('@acme/ui')).toEqual({ area: '@acme/ui', folder: false });
  });
});
