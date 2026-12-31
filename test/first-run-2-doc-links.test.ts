// I-145 number 6: scripts/check-doc-links.ts works in the development layout (public-docs/) and in the PUBLIC tree (README.md and docs/ at the root).
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT, tmp } from './helpers.ts';

function tree(layout: 'public' | 'dev', broken: boolean): string {
  const t = tmp('first-doclinks-');
  mkdirSync(join(t, 'scripts'), { recursive: true });
  copyFileSync(join(ROOT, 'scripts', 'check-doc-links.ts'), join(t, 'scripts', 'check-doc-links.ts'));
  const base = layout === 'dev' ? join(t, 'public-docs') : t;
  mkdirSync(join(base, 'docs'), { recursive: true });
  mkdirSync(join(base, 'node_modules', 'x'), { recursive: true });
  writeFileSync(join(base, 'README.md'), '# Title\n\nSee [install](docs/install.md#put-it-in).\n');
  writeFileSync(join(base, 'docs', 'install.md'), `# Install\n\n## Put it in\n\n[back](../README.md) ${broken ? '[gone](missing.md)' : ''}\n`);
  writeFileSync(join(base, 'node_modules', 'x', 'README.md'), '[never read](nowhere.md)\n'); // a dependency's page is not ours
  return t;
}
const run = (t: string): { code: number; out: string; err: string } => {
  const r = spawnSync(process.execPath, [join(t, 'scripts', 'check-doc-links.ts')], { cwd: t, encoding: 'utf8' });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
};

describe('check-doc-links in both layouts', () => {
  it('the public tree (no public-docs/): reads the tree, skips node_modules, rc 0', () => {
    const r = run(tree('public', false));
    expect(r.err).toBe('');
    expect(r.out).toMatch(/2 relative links checked, 0 broken/);
    expect(r.code).toBe(0);
  });
  it('the public tree with a broken link: rc 1 and the line names the file', () => {
    const r = run(tree('public', true));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/docs\/install\.md:5: missing\.md: no such file/);
  });
  it('the development layout reads public-docs/', () => {
    const r = run(tree('dev', false));
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/2 relative links checked, 0 broken/);
  });
  it('the real checkout, no argument: rc 0', () => {
    expect(() => execFileSync(process.execPath, [join(ROOT, 'scripts', 'check-doc-links.ts')], { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' })).not.toThrow();
  });
});
