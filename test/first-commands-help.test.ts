// I-144 groups 5 and 6: the help of one command, and the commands the help lists. No server and no database.
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ROOT, tmp } from './helpers.ts';
import { cli } from './cli-run.ts';
import { commandWords } from '../src/cli/help.ts';

describe('5 and 6: the help of one command, and the commands the help lists', () => {
  it('dragsilk <command> --help and dragsilk help <command> print that command\'s lines, exit 0', async () => {
    for (const args of [['claim', '--help'], ['help', 'claim']]) {
      const r = await cli(args);
      expect(r.code, args.join(' ')).toBe(0);
      expect(r.out).toMatch(/^ {2}claim <slug> --agent/m);
      expect(r.out).not.toMatch(/^ {2}stage /m);
    }
    const list = await cli(['list', '-h']);
    expect(list.code).toBe(0);
    expect(list.out).toMatch(/list work/);
    expect(list.out).not.toMatch(/^ {2}claim /m);
    const bad = await cli(['help', 'nonsense']);
    expect(bad.code).toBe(64);
    expect(bad.err).toContain('no command named "nonsense"');
  });

  it('comment, also, area and recheck are lines of their own; every command the program runs is in the help', async () => {
    const help = (await cli(['help'])).out;
    const words = commandWords(help);
    for (const w of ['comment', 'also', 'area', 'recheck', 'ack', 'unlink', 'restore', 'export', 'backup', 'outbox', 'doctor', 'snapshot', 'help']) expect(words, w).toContain(w);
    expect(help).not.toMatch(/^ {2}comment .*\balso <CM-id>/m);
    // the owner's migrations and the seed import are not in the public help
    for (const w of words) expect(w).not.toMatch(/^migrate|^import-seed$/);
    // every `case` of the program's switch is in the help (the owner-only ones apart)
    const src = readFileSync(`${ROOT}/bin/dragsilk.ts`, 'utf8');
    const cases = [...src.slice(src.indexOf('async function main()')).matchAll(/^ {4}case '([a-z-]+)':/gm)].map((m) => m[1]!);
    expect(cases.length).toBeGreaterThan(40);
    expect(cases.filter((c) => !words.includes(c) && !/^migrate|^import-seed$/.test(c))).toEqual([]);
    const area = await cli(['help', 'area']);
    expect(area.code).toBe(0);
    expect(area.out).toMatch(/^ {2}area <I-id>/m);
  });
});

describe('4: a data folder with no settings file', () => {
  it('dragsilk doctor says in one plain line that no installation was found, with no stack', async () => {
    const home = tmp('first-empty-home-');
    const r = await cli(['doctor'], { DRAGSILK_HOME: home });
    expect(r.code).toBe(1);
    expect(r.err.trim().split('\n')).toHaveLength(1);
    expect(r.err).toContain(`no installation was found at ${home}`);
    expect(r.err).toContain('pnpm bootstrap');
    expect(r.err).not.toMatch(/unexpected error|\n\s+at /);
  });
});

describe('7: dragsilk mcp checks that a tracker answers first', () => {
  it('DRAGSILK_URL with nothing behind it is one line and a non-zero exit, not "serving on stdio"', async () => {
    const { createServer } = await import('node:net');
    const dead = await new Promise<number>((ok) => {
      const s = createServer();
      s.listen(0, '127.0.0.1', () => {
        const p = (s.address() as { port: number }).port;
        s.close(() => ok(p)); // a port that was free a moment ago: nothing listens on it
      });
    });
    const home = tmp('first-mcp-home-');
    writeFileSync(`${home}/dragsilk.config.json`, JSON.stringify({ next_w: 1, port: 4601 }));
    const r = await cli(['mcp'], { DRAGSILK_HOME: home, DRAGSILK_URL: `http://127.0.0.1:${dead}` });
    expect(r.code).toBe(1);
    expect(r.err).toContain(`nothing answers at http://127.0.0.1:${dead}`);
    expect(r.err).not.toContain('serving on stdio');
    expect(r.err.trim().split('\n')).toHaveLength(1);
  });
});

describe('15: the settings need nothing but what a person sets', () => {
  it('a file with only default_project is valid; the port and next_w have defaults', async () => {
    const { loadConfig } = await import('../src/config.ts');
    const dir = tmp('first-settings-');
    writeFileSync(`${dir}/ok.json`, JSON.stringify({ default_project: 'acme-app' }));
    expect(loadConfig(`${dir}/ok.json`)).toMatchObject({ port: 4600, next_w: 1, default_project: 'acme-app' });
    writeFileSync(`${dir}/set.json`, JSON.stringify({ port: 4603, next_w: 40 }));
    expect(loadConfig(`${dir}/set.json`)).toMatchObject({ port: 4603, next_w: 40 });
  });
  it('a port outside the range says the range in words', async () => {
    const { loadConfig } = await import('../src/config.ts');
    const dir = tmp('first-settings-');
    for (const port of [5000, 4599, 4600.5]) {
      writeFileSync(`${dir}/p.json`, JSON.stringify({ port }));
      expect(() => loadConfig(`${dir}/p.json`), String(port)).toThrow(/port: must be a whole number from 4600 to 4610/);
    }
  });
});
