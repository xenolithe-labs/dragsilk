// node scripts/check-doc-links.ts [folder]
// Checks every Markdown link under a folder: a relative target must exist, and a #fragment must match a heading of the target.
// Web links are not fetched. Exit 1 when any link is broken.
// Without a folder it works in both layouts: in the development checkout it reads `public-docs/` (laid over the root by the cut); in the PUBLIC
// tree, which has no `public-docs/` (its pages are README.md and docs/ at the root), it reads the whole tree.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const tree = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = process.argv[2] !== undefined ? resolve(process.argv[2]) : existsSync(join(tree, 'public-docs')) ? join(tree, 'public-docs') : tree;
/** In the development layout the pages sit in public-docs/ but are laid over the root by the cut: a link may reach a file of the root (../schema/...). */
const overlay = root === join(tree, 'public-docs');
const SKIP = new Set(['node_modules', '.git', 'dist']);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    if (SKIP.has(n)) return [];
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.md') ? [p] : [];
  });
}

/** GitHub's heading anchor: lower case, punctuation dropped, spaces to dashes. */
const slug = (h: string): string => h.trim().toLowerCase().replace(/`/g, '').replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');

function anchors(file: string): Set<string> {
  const out = new Set<string>();
  let fence = false;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line.startsWith('```')) fence = !fence;
    const m = !fence && /^#{1,6}\s+(.*)$/.exec(line);
    if (m) out.add(slug(m[1]!));
  }
  return out;
}

let bad = 0;
let count = 0;
for (const file of files(root)) {
  let fence = false;
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    if (line.startsWith('```')) fence = !fence;
    if (fence) return;
    for (const m of line.replace(/`[^`]*`/g, '').matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = m[1]!;
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      count++;
      const [path, frag] = target.split('#') as [string, string | undefined];
      let dest = path === '' ? file : resolve(dirname(file), path);
      if (overlay && !existsSync(dest)) {
        const laid = resolve(tree, dirname(relative(root, file)), path);
        if (existsSync(laid)) dest = laid;
      }
      const problem = !existsSync(dest) ? 'no such file' : frag && dest.endsWith('.md') && !anchors(dest).has(frag) ? `no heading "${frag}"` : null;
      if (problem) {
        bad++;
        console.error(`${file}:${i + 1}: ${target}: ${problem}`);
      }
    }
  });
}
console.log(`${count} relative links checked, ${bad} broken`);
process.exit(bad ? 1 : 0);
