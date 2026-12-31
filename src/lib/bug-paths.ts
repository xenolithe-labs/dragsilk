// The code a bug file names (contract P6): backticked `path`, `path:120-140` and `path::functionName` in the bug's text.
// Pure: no git, no disk. What it returns is hostile text: every path is a file key (src/git/safe.ts) before it leaves.
import { pathProblem } from '../git/safe.ts';

export interface PathMention {
  /** The text between the backticks, as written. */
  raw: string;
  path: string;
  /** `120-140` (a single line `120` is `120-120`), or null. */
  lines: string | null;
  /** A function name, or null. */
  symbol: string | null;
}

const TOKEN = /^([^\s:`]+)(?::(\d{1,7})(?:-(\d{1,7}))?)?(?:::([A-Za-z_$][\w$.]{0,119})(?:\(\))?)?$/;
/** Documents, specs and pictures are "also named", not code: suspected means code. */
const NOT_CODE = /\.(md|mdx|txt|png|jpe?g|gif|webp|svg|mp4|mov|webm|pdf|log)$/i;
const MAX_MENTIONS = 100;

/** The paths a bug's text names in inline backticks (fenced blocks are skipped), first mention of each (path, lines, symbol) only. */
export function mentionedPaths(text: string): PathMention[] {
  const body = text.replace(/```[\s\S]*?```/g, ' ').replace(/~~~[\s\S]*?~~~/g, ' ');
  const out: PathMention[] = [];
  const seen = new Set<string>();
  for (const m of body.matchAll(/`([^`\n]{1,300})`/g)) {
    const raw = (m[1] ?? '').trim();
    const t = TOKEN.exec(raw);
    if (!t) continue;
    const path = (t[1] ?? '').replace(/^\.\//, '');
    if (path.includes('://') || (!path.includes('/') && !/\.[A-Za-z0-9]{1,8}$/.test(path))) continue;
    if (NOT_CODE.test(path) || path.startsWith('docs/') || pathProblem(path) !== null) continue;
    const from = t[2];
    const to = t[3];
    let lines: string | null = null;
    if (from !== undefined) {
      const a = Number(from);
      const b = to !== undefined ? Number(to) : a;
      if (a < 1 || b < a) continue;
      lines = `${a}-${b}`;
    }
    const key = `${path}|${lines ?? ''}|${t[4] ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ raw, path, lines, symbol: t[4] ?? null });
    if (out.length >= MAX_MENTIONS) break;
  }
  return out;
}

/** Documents and specs a bug names in backticks (for the "also named" line): `.md` files and anything under docs/. */
export function namedDocuments(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.replace(/```[\s\S]*?```/g, ' ').matchAll(/`([^`\n]{1,300})`/g)) {
    const p = (m[1] ?? '').trim().replace(/^\.\//, '').replace(/[:#].*$/, '');
    if ((NOT_CODE.test(p) || p.startsWith('docs/')) && pathProblem(p) === null && /\.[A-Za-z0-9]{1,8}$/.test(p)) out.add(p);
    if (out.size >= 50) break;
  }
  return [...out];
}
