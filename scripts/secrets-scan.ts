// `pnpm secrets:scan <folder> [--ignore <relative prefix>]... [--allow <file>] [--allow-skipped]`: scans every file under the folder with the
// tracker's own secret rules (src/lib/read-gate.ts: private keys, token shapes, labelled values, URL credentials ...). Prints `file:line: rule`,
// never the text, and exits 1 when anything is found or any file could not be scanned (2 on a usage error).
//
// Nothing is skipped without being said (security review 2, H1):
//   - a file is read in windows of 1 MB that overlap by 256 bytes, so a big file (the graph export) is scanned whole; only a file over 256 MB is
//     skipped, and printed as `skipped: <file> (too large)`.
//   - a file with a NUL byte is not "binary, so fine": a UTF-16 file (with a byte order mark) is read as UTF-16, any other file as latin1 text
//     with the NUL bytes removed. The count of such files is printed.
//   - a symbolic link is never followed; it is printed as `skipped: <file> (symbolic link)` and counted.
//   - `.git` (anywhere) and `node_modules` (at the top of the folder only; a node_modules deeper down IS scanned) are named in the summary.
//   - `--ignore <prefix>` skips a path on purpose (named in the summary as well).
// Any skipped file (not an ignored or a named folder) makes the exit code 1 unless `--allow-skipped` is given.
//
// `--allow <file>` is for a project's own fixtures: every line is `<path or folder prefix>` or `<path or folder prefix> <rule>`, `#` starts a comment.
// A finding in an allowed path (with that rule, when one is named) is counted, not reported. It is an explicit flag on purpose: a scanned tree
// must never be able to switch off its own scan, so the file is not looked for in the folder.
// A history scan (`gitleaks detect`) is a separate check; this one is the dependency-free one that CI, the public cut and a developer can all run.
import { lstatSync, openSync, closeSync, readSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { secretFinding } from '../src/lib/read-gate.ts';

/** A file over this is skipped (and said so). */
export const MAX_BYTES = 256 * 1024 * 1024;
const WINDOW = 1024 * 1024;
const OVERLAP = 256;
/** Skipped at the top of the scanned folder only: `node_modules` deeper down is scanned (a committed one in a public cut must not hide). */
const TOP_ONLY_DIRS = new Set(['node_modules']);
/** Skipped anywhere. */
const GIT_DIR = '.git';

export interface ScanHit {
  file: string;
  line: number;
  rule: string;
}

export interface ScanResult {
  hits: ScanHit[];
  files: number;
  /** `{ file, why }`: a file that was NOT scanned and is not an ignored path. */
  skipped: { file: string; why: string }[];
  /** Files with a NUL byte that were scanned as text anyway. */
  binary: number;
  symlinks: number;
  /** Folders left out on purpose: name (relative path) of each. */
  foldersSkipped: string[];
  ignored: number;
  /** Findings that an allow file said to expect. */
  allowed: number;
}

export interface AllowRule {
  path: string;
  rule: string | null;
}

export function parseAllow(text: string): AllowRule[] {
  const out: AllowRule[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) continue;
    const [path, rule] = line.split(/\s+/);
    out.push({ path: path!, rule: rule ?? null });
  }
  return out;
}

const under = (rel: string, p: string): boolean => rel === p || rel.startsWith(p.endsWith('/') ? p : `${p}/`);

/** How a buffer is turned into text, and how many of its bytes make one newline. */
function decode(buf: Buffer): { text: string; binary: boolean } {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return { text: buf.subarray(2).toString('utf16le'), binary: true };
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return { text: Buffer.from(buf.subarray(2)).swap16().toString('utf16le'), binary: true };
  if (buf.includes(0)) return { text: Buffer.from(buf.filter((b) => b !== 0)).toString('latin1'), binary: true };
  return { text: buf.toString('utf8'), binary: false };
}

const countNewlines = (buf: Buffer, from: number, to: number): number => {
  let n = 0;
  for (let i = buf.indexOf(0x0a, from); i >= 0 && i < to; i = buf.indexOf(0x0a, i + 1)) n++;
  return n;
};

/**
 * The first finding of one file that is not allowed, read in overlapping windows. A finding the allow file expects is counted and its line is
 * blanked, then the rest of the file is looked at again (a file with an allowed finding can still hold a real one) - for a file of one window.
 */
function scanFile(path: string, size: number, isAllowed: (rule: string) => boolean): { hit: { line: number; rule: string } | null; binary: boolean; allowed: number } {
  let allowed = 0;
  if (size <= WINDOW) {
    const d = decode(readFileSync(path));
    let text = d.text;
    for (let i = 0; i < 500; i++) {
      const f = secretFinding(text);
      if (f === null || f.rule === 'binary') break;
      if (!isAllowed(f.rule)) return { hit: { line: f.line, rule: f.rule }, binary: d.binary, allowed };
      allowed++;
      const lines = text.split('\n');
      lines[f.line - 1] = '';
      text = lines.join('\n');
    }
    return { hit: null, binary: d.binary, allowed };
  }
  const fd = openSync(path, 'r');
  let binary = false;
  try {
    const buf = Buffer.alloc(WINDOW);
    let start = 0;
    let line = 1; // the line number of the first byte of the window
    for (;;) {
      const n = readSync(fd, buf, 0, WINDOW, start);
      if (n === 0) break;
      const win = buf.subarray(0, n);
      const d = decode(Buffer.from(win));
      if (d.binary) binary = true;
      const f = secretFinding(d.text);
      if (f && f.rule !== 'binary') {
        if (!isAllowed(f.rule)) return { hit: { line: line + f.line - 1, rule: f.rule }, binary, allowed };
        allowed++; // a big file: its first allowed finding only (the windows are not rescanned)
      }
      if (n < WINDOW) break;
      line += countNewlines(win, 0, WINDOW - OVERLAP);
      start += WINDOW - OVERLAP;
    }
  } finally {
    closeSync(fd);
  }
  return { hit: null, binary, allowed };
}

export function scanFolder(folder: string, ignore: readonly string[] = [], allow: readonly AllowRule[] = []): ScanResult {
  const root = resolve(folder);
  const r: ScanResult = { hits: [], files: 0, skipped: [], binary: 0, symlinks: 0, foldersSkipped: [], ignored: 0, allowed: 0 };
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      const rel = relative(root, path).split('\\').join('/');
      if (ignore.some((p) => under(rel, p))) {
        r.ignored++;
        continue;
      }
      if (e.isSymbolicLink()) {
        r.symlinks++;
        r.skipped.push({ file: rel, why: 'symbolic link' });
        continue;
      }
      if (e.isDirectory()) {
        if (e.name === GIT_DIR || (TOP_ONLY_DIRS.has(e.name) && dir === root)) r.foldersSkipped.push(rel);
        else walk(path);
        continue;
      }
      if (!e.isFile()) {
        r.skipped.push({ file: rel, why: 'not a regular file' });
        continue;
      }
      const size = lstatSync(path).size;
      if (size > MAX_BYTES) {
        r.skipped.push({ file: rel, why: 'too large' });
        continue;
      }
      r.files++;
      try {
        const s = scanFile(path, size, (rule) => allow.some((a) => under(rel, a.path) && (a.rule === null || a.rule === rule)));
        if (s.binary) r.binary++;
        r.allowed += s.allowed;
        if (s.hit) r.hits.push({ file: rel, line: s.hit.line, rule: s.hit.rule });
      } catch (err) {
        r.skipped.push({ file: rel, why: `cannot read: ${(err as NodeJS.ErrnoException).code ?? 'error'}` });
      }
    }
  };
  walk(root);
  return r;
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({
      args: process.argv.slice(2),
      options: { ignore: { type: 'string', multiple: true }, allow: { type: 'string' }, 'allow-skipped': { type: 'boolean' } },
      allowPositionals: true,
      strict: true,
    });
    if (positionals.length !== 1) throw new Error('usage: pnpm secrets:scan <folder> [--ignore <relative prefix>]... [--allow <file>] [--allow-skipped]');
    const allow = values.allow ? parseAllow(readFileSync(values.allow, 'utf8')) : [];
    const r = scanFolder(positionals[0]!, values.ignore ?? [], allow);
    for (const h of r.hits) process.stdout.write(`${h.file}:${h.line}: ${h.rule}\n`);
    for (const s of r.skipped) process.stdout.write(`skipped: ${s.file} (${s.why})\n`);
    const parts = [
      `${r.files} files`,
      `${r.hits.length} finding${r.hits.length === 1 ? '' : 's'}`,
      `${r.skipped.length} skipped (${r.symlinks} symlinks)`,
      `${r.binary} read as binary text`,
      `${r.allowed} allowed by the allow file`,
      `${r.ignored} ignored by --ignore`,
      `folders left out: ${r.foldersSkipped.length === 0 ? 'none' : r.foldersSkipped.join(', ')}`,
    ];
    process.stdout.write(`secrets:scan: ${parts.join(', ')}\n`);
    process.exit(r.hits.length === 0 && (r.skipped.length === 0 || values['allow-skipped'] === true) ? 0 : 1);
  } catch (e) {
    process.stderr.write(`secrets:scan: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(2);
  }
}
