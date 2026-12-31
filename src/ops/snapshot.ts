// `dragsilk snapshot`: one self-contained, read-only HTML file. The built page's JS and CSS are inlined, the answers of the
// page's query documents are embedded as JSON (the page assembles its state from them, exactly as it does live), small
// pictures are inlined as data URIs. Nothing in it fetches anything.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { extname, join, resolve } from 'node:path';

export const SNAPSHOT_PICTURE_LIMIT = 300 * 1024;
const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif' };

/** The documents the page reads, and the name each answer has in the page's `Raw` (web/src/graph.ts). */
export const SNAPSHOT_DOCS: [string, string][] = [
  ['roadmap', 'roadmap.graphql'],
  ['work', 'work-in-flight.graphql'],
  ['workFacts', 'work-facts.graphql'],
  ['turns', 'turns.graphql'],
  ['bugs', 'bugs-open.graphql'],
  ['owned', 'bugs-owner-comments.graphql'],
  ['queue', 'bugs-queue.graphql'],
  ['myOrder', 'bugs-my-order.graphql'],
  ['decisions', 'decisions.graphql'],
  ['evidence', 'evidence.graphql'],
  ['archive', 'archive.graphql'],
  ['health', 'health.graphql'],
  ['pending', 'owner-changes-pending.graphql'],
  ['checkouts', 'checkouts.graphql'],
];

/** JSON that is safe inside a <script> element: no `<` at all, and no line separators. */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').split(String.fromCharCode(0x2028)).join('\\u2028').split(String.fromCharCode(0x2029)).join('\\u2029');
}

/** JS source that is safe inside a <script> element: `</script` and `<!--` cannot close or confuse the element. */
export function jsForScript(js: string): string {
  return js.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\u0021--');
}

export type Read = (query: string, variables?: Record<string, unknown>) => Promise<Record<string, any>>;

export interface SnapshotResult {
  path: string;
  bytes: number;
  pictures_inlined: number;
  listed_by_name: number;
  records: number;
}

export async function makeSnapshot(read: Read, o: { repoRoot: string; dataDir: string; dist?: string; now?: Date }): Promise<SnapshotResult> {
  const dist = resolve(o.dist ?? process.env['DRAGSILK_WEB_DIST'] ?? join(o.repoRoot, 'web', 'dist'));
  const indexHtml = join(dist, 'index.html');
  if (!existsSync(indexHtml)) throw new Error(`the page is not built (no ${indexHtml}): run "pnpm build" first`);
  const html = readFileSync(indexHtml, 'utf8');
  const js = /<script[^>]*\ssrc="([^"]+\.js)"/.exec(html)?.[1];
  const css = /<link[^>]*\shref="([^"]+\.css)"/.exec(html)?.[1];
  if (!js) throw new Error('the built page has no script to inline');
  const readDist = (rel: string): string => readFileSync(resolve(dist, rel.replace(/^\.?\//, '')), 'utf8');
  const docs = (f: string): string => readFileSync(join(o.repoRoot, 'graphql', 'queries', f), 'utf8');

  const raw: Record<string, unknown> = {};
  for (const [name, file] of SNAPSHOT_DOCS) raw[name] = await read(docs(file));

  // the detail of every record the page can open: items, work, decisions, evidence, releases, open bugs
  const r = raw as Record<string, any>;
  const ids = new Set<string>();
  for (const rel of r['roadmap'].releases) {
    ids.add(rel.id);
    for (const e of rel.items.edges) ids.add(e.node.id);
  }
  for (const w of r['work'].works) ids.add(w.id);
  for (const d of r['decisions'].decisions) ids.add(d.id);
  for (const e of r['evidence'].evidences) ids.add(e.id);
  for (const b of r['bugs'].bugs) ids.add(b.id);
  for (const k of ['items', 'works', 'decisions', 'bugs']) for (const x of r['archive'][k] ?? []) ids.add(x.id);
  const records: Record<string, unknown> = {};
  const todo = [...ids];
  const record = docs('record.graphql');
  const pump = async (): Promise<void> => {
    for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
      try {
        records[id] = await read(record, { id });
      } catch {
        /* a record that vanished while reading */
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, pump));

  const files: Record<string, string> = {};
  let listed = 0;
  for (const e of r['evidence'].evidences) {
    const mime = MIME[extname(e.file).toLowerCase()];
    const path = join(o.dataDir, 'evidence', 'files', e.file);
    let size = -1;
    try {
      size = statSync(path).size;
    } catch {
      /* missing on disk */
    }
    if (mime && e.kind === 'picture' && size >= 0 && size < SNAPSHOT_PICTURE_LIMIT) files[e.file] = `data:${mime};base64,${readFileSync(path).toString('base64')}`;
    else listed++;
  }

  const made = (o.now ?? new Date()).toISOString();
  const data = { raw, records, files, made };
  // The file opens from disk, where no server sends a policy: it carries its own (a meta tag), with the hash of each of its two
  // scripts instead of 'unsafe-inline', so a script that is not one of these two cannot run, nothing can be fetched, and a
  // picture can only be a data: URI.
  const dataScript = `window.__SNAPSHOT__=${jsonForScript(data)};`;
  const pageScript = `\n${jsForScript(readDist(js))}\n`;
  const sha = (t: string): string => `'sha256-${createHash('sha256').update(t, 'utf8').digest('base64')}'`;
  const csp = `default-src 'none'; script-src ${sha(dataScript)} ${sha(pageScript)}; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'`;
  const doc = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Dragsilk, snapshot ${made.slice(0, 16).replace('T', ' ')} UTC</title>
${css ? `<style>\n${readDist(css).replace(/<\/(style)/gi, '<\\/$1')}\n</style>` : ''}
</head>
<body>
<div id="root"></div>
<script>${dataScript}</script>
<script type="module">${pageScript}</script>
</body>
</html>
`;
  const stamp = made.slice(0, 19).replace(/:/g, '-');
  const out = join(o.dataDir, 'snapshots', `snapshot-${stamp}.html`);
  mkdirSync(join(o.dataDir, 'snapshots'), { recursive: true });
  const tmp = `${out}.part`;
  writeFileSync(tmp, doc);
  renameSync(tmp, out);
  return { path: out, bytes: Buffer.byteLength(doc), pictures_inlined: Object.keys(files).length, listed_by_name: listed, records: Object.keys(records).length };
}
