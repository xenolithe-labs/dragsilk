import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { check, isAllowed, parseAllow, parseWordList, scanText } from '../scripts/neutral-check.ts';

// The strings under test are built in pieces so this file does not trip the check itself.
const USERS = '/Us' + 'ers/';
const VOL = '/Vol' + 'umes/';

describe('the neutral check: scanText', () => {
  it('finds an absolute home path, a drive path and a local host name', () => {
    const f = scanText('a.ts', [`const p = '${USERS}jane/code';`, `const d = '${VOL}bigdrive/backup';`, `const h = 'jane-laptop${'.'}local';`].join('\n'));
    expect(f.map((x) => [x.line, x.rule])).toEqual([[1, 'home'], [2, 'volumes'], [3, 'host']]);
  });

  it('lets placeholders, member access and bare localhost through', () => {
    const text = [`// under ${USERS}<name>/ or /home/<name>/`, `const p = '${USERS}you/x'; const h = 'localhost'; const v = a.local;`, `// ${VOL}<name>`].join('\n');
    expect(scanText('a.ts', text)).toEqual([]);
  });

  it('finds a built-in word and a private word, whole words and any case only', () => {
    const f = scanText('a.ts', ['// my Mac' + 'Book', 'the acmecorp project', 'acmecorporation is another word'].join('\n'), ['AcmeCorp']);
    expect(f.map((x) => [x.line, x.rule])).toEqual([[1, 'word'], [2, 'private']]);
  });

  it('reads a private list: one word per line, # starts a comment', () => {
    expect(parseWordList('# names\nalpha\n\nbeta # a drive\n')).toEqual(['alpha', 'beta']);
  });
});

describe('the neutral check: the allow-list', () => {
  it('needs a reason, and matches a file or a folder, for one rule or every rule', () => {
    expect(() => parseAllow('[{"path":"a.ts"}]')).toThrow(/reason/);
    expect(() => parseAllow('[{"path":"a.ts","rule":"nope","reason":"x"}]')).toThrow(/rule/);
    const allow = parseAllow('[{"path":"src/old/","rule":"private","reason":"r"},{"path":"b.ts","reason":"r"}]');
    expect(isAllowed({ file: 'src/old/x.ts', line: 1, rule: 'private', match: '' }, allow)).toBe(true);
    expect(isAllowed({ file: 'src/old/x.ts', line: 1, rule: 'home', match: '' }, allow)).toBe(false);
    expect(isAllowed({ file: 'b.ts', line: 1, rule: 'host', match: '' }, allow)).toBe(true);
    expect(isAllowed({ file: 'c.ts', line: 1, rule: 'host', match: '' }, allow)).toBe(false);
  });
});

describe('the neutral check: a folder', () => {
  let dir = '';
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reports a finding per file and line, skips node_modules, and drops what the allow-list names', () => {
    dir = mkdtempSync(join(tmpdir(), 'neutral-'));
    mkdirSync(join(dir, 'src', 'sub'), { recursive: true });
    mkdirSync(join(dir, 'src', 'node_modules'), { recursive: true });
    writeFileSync(join(dir, 'src', 'clean.ts'), 'export const x = 1;\n');
    writeFileSync(join(dir, 'src', 'sub', 'dirty.ts'), `export const p = '${USERS}jane/x';\n`);
    writeFileSync(join(dir, 'src', 'node_modules', 'dep.ts'), `export const p = '${USERS}jane/x';\n`);
    const r = check({ root: dir, folders: ['src'], allow: [] });
    expect(r.files).toBe(2);
    expect(r.findings).toEqual([{ file: 'src/sub/dirty.ts', line: 1, rule: 'home', match: `${USERS}jane` }]);
    const r2 = check({ root: dir, folders: ['src'], allow: parseAllow('[{"path":"src/sub/dirty.ts","rule":"home","reason":"a fixture"}]') });
    expect(r2.findings).toEqual([]);
    expect(r2.allowed).toBe(1);
  });
});
