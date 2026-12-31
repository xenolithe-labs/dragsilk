// Small file helpers of the server: content types, safe stored names, byte ranges, the upload size cap.
import { createReadStream, statSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { Transform } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Refusal } from '../graph/errors.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.heic': 'image/heic',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.woff2': 'font/woff2',
};
export const typeOf = (p: string): string => TYPES[extname(p).toLowerCase()] ?? 'application/octet-stream';

/**
 * Evidence is whatever an agent or the owner attached: only picture, video, PDF and plain-text types are shown by their own
 * type. Everything else (`.html`, `.svg`, `.js`, `.mjs`, `.css`, unknown) is a download as `application/octet-stream`, so a
 * file of the evidence folder is never run or rendered as a page of this origin (review S6). `.bmp`, `.heic`, `.mkv`, `.avi` and `.tsv` are
 * on the list again (review 2): their types are not active content (a bitmap, a video container, tab-separated text) and `nosniff` is set.
 */
const EVIDENCE_INLINE = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.mp4', '.m4v', '.mov', '.webm', '.pdf', '.txt', '.md', '.log', '.csv', '.json', '.bmp', '.heic', '.mkv', '.avi', '.tsv']);
export function evidenceHeaders(path: string): Record<string, string> {
  if (EVIDENCE_INLINE.has(extname(path).toLowerCase())) return { 'content-type': typeOf(path) };
  return { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment' };
}

const PICTURE = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif', '.heic', '.bmp']);
const VIDEO = new Set(['.mp4', '.mov', '.webm', '.m4v', '.mkv', '.avi']);
const REPORT = new Set(['.md', '.txt', '.pdf', '.html', '.htm', '.log', '.csv', '.tsv', '.json']);

export function kindOfFile(name: string): 'picture' | 'video' | 'report' | 'other' {
  const ext = extname(name).toLowerCase();
  if (PICTURE.has(ext)) return 'picture';
  if (VIDEO.has(ext)) return 'video';
  if (REPORT.has(ext)) return 'report';
  return 'other';
}

/** A file name safe on disk and in a URL: letters, digits, dot, dash, underscore. */
export function safeName(original: string): string {
  const base = basename(original.replace(/\\/g, '/'));
  let s = base.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/\.{2,}/g, '.').replace(/^[._]+/, '');
  if (s.length > 100) {
    const ext = extname(s).slice(0, 12);
    s = s.slice(0, 100 - ext.length) + ext;
  }
  return s || 'file';
}

/** A file name that is one plain segment: no slash, no dots at the start, no NUL. */
export function plainName(s: string): string | null {
  if (!s || s.includes('/') || s.includes('\\') || s.includes('\0') || s.startsWith('.') || s.includes('..')) return null;
  return s;
}

export class Cap extends Transform {
  bytes = 0;
  readonly max: number;
  constructor(max: number) {
    super();
    this.max = max;
  }
  override _transform(chunk: Buffer, _enc: BufferEncoding, cb: (e?: Error | null, d?: Buffer) => void): void {
    this.bytes += chunk.length;
    if (this.bytes > this.max) cb(new Refusal(`the file is larger than ${Math.round(this.max / 1048576)} MB`, 413, 'TOO_LARGE'));
    else cb(null, chunk);
  }
}

export function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  res.end(text);
}

/** Serve a file with content type and byte ranges. */
export function serveFile(req: IncomingMessage, res: ServerResponse, path: string, extra: Record<string, string> = {}): void {
  let st;
  try {
    st = statSync(path);
  } catch {
    return send(res, 404, 'not found');
  }
  if (!st.isFile()) return send(res, 404, 'not found');
  const headers: Record<string, string | number> = { 'content-type': typeOf(path), 'accept-ranges': 'bytes', 'x-content-type-options': 'nosniff', ...extra };
  const range = req.headers.range;
  let start = 0;
  let end = st.size - 1;
  let status = 200;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!m || (m[1] === '' && m[2] === '')) {
      res.writeHead(416, { 'content-range': `bytes */${st.size}` });
      return void res.end();
    }
    if (m[1] === '') start = Math.max(0, st.size - Number(m[2]));
    else {
      start = Number(m[1]);
      if (m[2] !== '') end = Math.min(end, Number(m[2]));
    }
    if (start >= st.size || start > end) {
      res.writeHead(416, { 'content-range': `bytes */${st.size}` });
      return void res.end();
    }
    status = 206;
    headers['content-range'] = `bytes ${start}-${end}/${st.size}`;
  }
  headers['content-length'] = st.size === 0 ? 0 : end - start + 1;
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || st.size === 0) return void res.end();
  createReadStream(path, { start, end }).on('error', () => res.destroy()).pipe(res);
}
