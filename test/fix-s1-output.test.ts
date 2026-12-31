// Round 4 fix round, M3: nothing that came from git, a bug file, a comment or a path reaches the owner's terminal with a
// control or escape sequence in it, and a file key cannot carry a direction override.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { guardOutput, stripTerminal } from '../src/cli/terminal.ts';
import { pathProblem } from '../src/git/safe.ts';

const ESC = '\u001b';
const BEL = '\u0007';
const root = join(import.meta.dirname, '..');

describe('M3: terminal escape sequences', () => {
  it('stripTerminal removes ESC, BEL, C1 controls, DEL and direction overrides, and keeps newline and tab', () => {
    const dirty = `a${ESC}]0;title${BEL}b${ESC}[31mred${ESC}[0m\u009b2J\u007f‮gnp.ts⁦x⁩‎‏\nline2\tend`;
    const out = stripTerminal(dirty);
    expect(out).toBe(`a]0;titleb[31mred[0m2Jgnp.tsx\nline2\tend`);
    for (const ch of [ESC, BEL, '\u009b', '\u007f', '‮', '⁦', '⁩', '‎', '‏']) expect(out).not.toContain(ch);
  });

  it('guardOutput makes a stream write only stripped text', () => {
    const got: string[] = [];
    const stream = { write: (c: string | Uint8Array): boolean => (got.push(String(c)), true) };
    guardOutput(stream);
    stream.write(`title ${ESC}]52;c;AAAA${BEL} done\n`);
    expect(got.join('')).toBe('title ]52;c;AAAA done\n');
  });

  it('the real track command prints a hostile argument with no escape character (stdout and stderr)', () => {
    const r = spawnSync('node', [join(root, 'bin/dragsilk.ts'), `frob${ESC}]0;pwned${BEL}${ESC}[31m`], { encoding: 'utf8', cwd: root, env: { PATH: process.env['PATH'] ?? '', DRAGSILK_CONFIG: join(root, 'dragsilk.config.example.json') } });
    const text = `${r.stdout}${r.stderr}`;
    expect(text).toContain('unknown command');
    expect(text).not.toContain(ESC);
    expect(text).not.toContain(BEL);
  });

  it('a file key with a direction override or isolate is refused, so a spoofed path is never stored', () => {
    for (const bad of ['src/‮gnp.ts', 'src/a⁦b.ts', 'src/a⁩.ts', 'src/‎x.ts', 'src/‏x.ts', 'src/‪a.ts']) expect(pathProblem(bad), bad).toMatch(/direction/);
    expect(pathProblem('src/ünï/ok.ts')).toBeNull();
  });
});
