import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MAX_BYTES, parseAllow, scanFolder } from '../scripts/secrets-scan.ts';
import { ROOT } from './helpers.ts';

const base = mkdtempSync(join(tmpdir(), 'dragsilk-secscan-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
/** A fresh folder for one case. */
const fresh = (): string => {
  const d = join(base, `case${n++}`);
  mkdirSync(d, { recursive: true });
  return d;
};
// the token is composed here and never written whole to a file of the project (the project's own scan would flag this file)
const fake = ['gh', 'p_', 'a1B2c3D4e5'.repeat(4)].join('');
const SCAN = join(ROOT, 'scripts', 'secrets-scan.ts');
const cli = (...args: string[]) => spawnSync('node', [SCAN, ...args], { encoding: 'utf8' });

describe('secrets:scan', () => {
  it('finds a token, names the file and line and never prints the value; skips .git, a top node_modules and ignored prefixes, and says so', () => {
    const dir = fresh();
    mkdirSync(join(dir, 'src'));
    mkdirSync(join(dir, '.git'));
    mkdirSync(join(dir, 'node_modules'));
    mkdirSync(join(dir, 'fixtures'));
    writeFileSync(join(dir, 'clean.md'), 'nothing here\n');
    writeFileSync(join(dir, 'src', 'a.ts'), `const x = 1;\nconst t = '${fake}';\n`);
    writeFileSync(join(dir, '.git', 'cfg'), fake);
    writeFileSync(join(dir, 'node_modules', 'm.js'), fake);
    writeFileSync(join(dir, 'fixtures', 'f.txt'), fake);
    const r = scanFolder(dir, ['fixtures']);
    expect(r.hits).toEqual([{ file: 'src/a.ts', line: 2, rule: 'token-shape' }]);
    expect(r.foldersSkipped.sort()).toEqual(['.git', 'node_modules']);
    expect(r.ignored).toBe(1);
    const out = cli(dir, '--ignore', 'fixtures');
    expect(out.status).toBe(1);
    expect(out.stdout).toContain('src/a.ts:2: token-shape');
    expect(out.stdout).toContain('folders left out: .git, node_modules');
    expect(out.stdout).toContain('1 ignored by --ignore');
    expect(out.stdout).not.toContain(fake);
  });

  it('exits 0 on a clean folder and 2 without a folder', () => {
    const clean = fresh();
    writeFileSync(join(clean, 'a.txt'), 'hello\n');
    expect(execFileSync('node', [SCAN, clean], { encoding: 'utf8' })).toMatch(/1 files, 0 findings, 0 skipped/);
    expect(cli().status).toBe(2);
  });

  it('a node_modules folder below the top is scanned (a committed one in a public cut must not hide)', () => {
    const dir = fresh();
    mkdirSync(join(dir, 'web', 'node_modules'), { recursive: true });
    writeFileSync(join(dir, 'web', 'node_modules', 'x.js'), `const t = '${fake}';\n`);
    expect(scanFolder(dir).hits.map((h) => h.file)).toEqual(['web/node_modules/x.js']);
  });

  it('a 3 MB file with the token on line 1 is found (it is not skipped for its size)', () => {
    const dir = fresh();
    writeFileSync(join(dir, 'big.txt'), `${fake}\n${'filler line of plain words\n'.repeat(120_000)}`);
    expect(readFileSync(join(dir, 'big.txt')).length).toBeGreaterThan(3 * 1024 * 1024);
    const out = cli(dir);
    expect(out.status).toBe(1);
    expect(out.stdout).toContain('big.txt:1: token-shape');
  });

  it('a token that crosses the edge of a window is found, with the right line number', () => {
    const dir = fresh();
    const lines = Math.floor((1024 * 1024 - 20) / 5); // "abcd\n" is 5 bytes: the token starts about 20 bytes before the edge of the first window
    const text = `${'abcd\n'.repeat(lines)}${fake}\n${'abcd\n'.repeat(400_000)}`;
    const at = Buffer.byteLength(text.slice(0, text.indexOf(fake)));
    expect(at).toBeLessThan(1024 * 1024);
    expect(at + fake.length).toBeGreaterThan(1024 * 1024); // it starts before the edge of the first window and ends after it
    writeFileSync(join(dir, 'edge.txt'), text);
    const hit = scanFolder(dir).hits[0];
    expect(hit?.rule).toBe('token-shape');
    expect(hit?.line).toBe(text.slice(0, text.indexOf(fake)).split('\n').length);
  });

  it('a file with a NUL byte is scanned as text, not skipped; a UTF-16 file with a byte order mark too; the count is printed', () => {
    const dir = fresh();
    writeFileSync(join(dir, 'nul.dat'), Buffer.concat([Buffer.from('header\0\0\n'), Buffer.from(`${fake}\n`)]));
    writeFileSync(join(dir, 'utf16.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`note\n${fake}\n`, 'utf16le')]));
    writeFileSync(join(dir, 'utf16be.txt'), Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(`note\n${fake}\n`, 'utf16le').swap16()]));
    const r = scanFolder(dir);
    expect(r.hits.map((h) => h.file).sort()).toEqual(['nul.dat', 'utf16.txt', 'utf16be.txt']);
    expect(r.binary).toBe(3);
    const out = cli(dir);
    expect(out.status).toBe(1);
    expect(out.stdout).toContain('3 read as binary text');
  });

  it('a symbolic link is not followed: it is reported as skipped, and the exit is 1 unless --allow-skipped', () => {
    const outside = fresh();
    writeFileSync(join(outside, 'secret.txt'), `${fake}\n`);
    const dir = fresh();
    writeFileSync(join(dir, 'ok.txt'), 'fine\n');
    symlinkSync(join(outside, 'secret.txt'), join(dir, 'link.txt'));
    symlinkSync(outside, join(dir, 'linkdir'));
    const r = scanFolder(dir);
    expect(r.hits).toEqual([]);
    expect(r.symlinks).toBe(2);
    expect(r.skipped.map((s) => s.file).sort()).toEqual(['link.txt', 'linkdir']);
    const out = cli(dir);
    expect(out.status).toBe(1);
    expect(out.stdout).toContain('skipped: link.txt (symbolic link)');
    expect(out.stdout).toContain('2 symlinks');
    expect(cli(dir, '--allow-skipped').status).toBe(0);
  });

  it('a file over the hard cap is reported as too large and is not read; exit 1 unless --allow-skipped', () => {
    const dir = fresh();
    const f = join(dir, 'huge.bin');
    writeFileSync(f, '');
    truncateSync(f, MAX_BYTES + 1); // sparse: no disk is used
    const out = cli(dir);
    expect(out.status).toBe(1);
    expect(out.stdout).toContain('skipped: huge.bin (too large)');
    expect(cli(dir, '--allow-skipped').status).toBe(0);
  });

  it('an allow file expects a rule in a path; a real finding in the same file is still found', () => {
    const dir = fresh();
    writeFileSync(join(dir, 'doc.md'), `Set the password: hunter2hunter2\nand later ${fake}\n`);
    writeFileSync(join(dir, 'other.md'), 'Set the password: hunter2hunter2\n');
    expect(scanFolder(dir).hits.map((h) => `${h.file}:${h.rule}`).sort()).toEqual(['doc.md:labelled-value', 'other.md:labelled-value']);
    const allow = parseAllow('# a comment\ndoc.md labelled-value  # why\nother.md labelled-value\n');
    const r = scanFolder(dir, [], allow);
    expect(r.hits).toEqual([{ file: 'doc.md', line: 2, rule: 'token-shape' }]);
    expect(r.allowed).toBe(2);
    // another rule in an allowed path is not allowed, and the allow file is only used when named
    expect(scanFolder(dir, [], parseAllow('doc.md private-key')).hits).toHaveLength(2);
    writeFileSync(join(dir, 'secrets-allow.txt'), 'doc.md\nother.md\n');
    expect(scanFolder(dir).hits.length).toBeGreaterThan(0);
  });

  it("the project's own committed tree gives zero findings with its allow file (pnpm secrets:scan:self)", () => {
    const dir = fresh();
    execFileSync('sh', ['-c', `git -C '${ROOT}' archive HEAD | tar -x -C '${dir}'`]);
    const script = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts['secrets:scan:self']!;
    expect(script).toMatch(/^node scripts\/secrets-scan\.ts \. --allow scripts\/secrets-allow\.txt/);
    const out = spawnSync('sh', ['-c', script], { cwd: dir, encoding: 'utf8' });
    expect(out.stdout, out.stderr).toMatch(/ 0 findings, 0 skipped/);
    expect(out.status).toBe(0);
  }, 120_000);
});
