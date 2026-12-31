// I-144 group 2: no hint of the public source names a command the public help does not have (the owner's migrations are not in the public tree).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ROOT } from './helpers.ts';
import { cli } from './cli-run.ts';
import { commandWords } from '../src/cli/help.ts';

describe('2: a hint names only commands the public help has', () => {
  it('every `dragsilk <word>` in a text of the public source is a command of the help', async () => {
    const words = commandWords((await cli(['help'])).out);
    const files: string[] = [];
    const walk = (d: string): void => {
      for (const n of readdirSync(d)) {
        const p = `${d}/${n}`;
        if (statSync(p).isDirectory()) {
          if (p !== `${ROOT}/src/migrate`) walk(p);
        } else if (p.endsWith('.ts')) files.push(p);
      }
    };
    walk(`${ROOT}/src`);
    files.push(`${ROOT}/bin/dragsilk.ts`);
    const bad: string[] = [];
    for (const f of files) {
      for (const [i, line] of readFileSync(f, 'utf8').split('\n').entries()) {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue; // a comment is not a hint
        for (const m of line.replace(/\s\/\/ .*$/, '').matchAll(/\bdragsilk ([a-z][a-z0-9-]*)/g)) if (!words.includes(m[1]!)) bad.push(`${f.slice(ROOT.length + 1)}:${i + 1} dragsilk ${m[1]}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
