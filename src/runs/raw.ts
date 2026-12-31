// The raw report archive of a run (test knowledge, decision W226 answer b / D689): the files the reader reads (the run record `dragsilk-run.json` and the
// attachments it names), kept WHOLE in one zstd file per run inside that run's archive folder. They are NOT redacted: that is
// the owner's decision while everything is local (README, "Raw reports"), and the reason this module has no reader that a server route can call:
// the only way to open a raw file is `dragsilk run raw`, a local command. Never kept: traces, videos, screenshots, logs, anything the record does not name.
//
// The container, before compression (no time in it, so the same files give the same bytes):
//   "STGRAW1\n" · uint32 big-endian header length · header JSON {"files":[{"name","bytes","sha256"}]} · the file bytes, one after the other, in the order of the header.
import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { gunzipSync, zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { Refused } from './types.ts';

/** The name of the raw file inside an archived run folder. It does not end in `.gz`, so the rebuild never reads it as an archived file. */
export const RAW_FILE = '_raw.zst';
const MAGIC = 'STGRAW1\n';
/** A name inside the raw file: plain, no separator, no `..`, no dot at the front (the same rule as a run file name, and nothing wider). */
export const RAW_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
export const RAW_LIMIT_DEFAULT_MB = 128;
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

export interface RawEntry {
  name: string;
  bytes: number;
}
/** What the identity file of an archived folder says about its raw file (and what the graph's run record is made from). */
export interface RawKept {
  state: 'kept';
  file: typeof RAW_FILE;
  /** Size and SHA-256 of the compressed file, like every other archived file. */
  bytes: number;
  sha256: string;
  /** The size of the files inside, whole. */
  wholeBytes: number;
  /** Names and sizes only. */
  entries: RawEntry[];
  /** When the raw file was written (an ISO time). */
  at: string;
}
export interface RawOverLimit {
  state: 'over-limit';
  wholeBytes: number;
  limitMb: number;
  at: string;
}
export type RawRecord = RawKept | RawOverLimit;

const nonNeg = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
/** The raw record of an identity file, checked: a malformed one (a hand edit, a later version) is no raw record at all, never a throw. */
export function validRaw(v: unknown): RawRecord | null {
  if (typeof v !== 'object' || v === null) return null;
  const r = v as Record<string, unknown>;
  if (typeof r['at'] !== 'string' || !nonNeg(r['wholeBytes'])) return null;
  if (r['state'] === 'over-limit') return nonNeg(r['limitMb']) ? { state: 'over-limit', wholeBytes: r['wholeBytes'], limitMb: r['limitMb'], at: r['at'] } : null;
  if (r['state'] !== 'kept' || r['file'] !== RAW_FILE || !nonNeg(r['bytes']) || typeof r['sha256'] !== 'string' || !/^[0-9a-f]{64}$/.test(r['sha256']) || !Array.isArray(r['entries'])) return null;
  const entries: RawEntry[] = [];
  for (const e of r['entries'] as unknown[]) {
    const x = e as Record<string, unknown> | null;
    if (typeof x?.['name'] !== 'string' || !RAW_NAME.test(x['name']) || x['name'].includes('..') || !nonNeg(x['bytes'])) return null;
    entries.push({ name: x['name'], bytes: x['bytes'] });
  }
  return { state: 'kept', file: RAW_FILE, bytes: r['bytes'], sha256: r['sha256'], wholeBytes: r['wholeBytes'], entries, at: r['at'] };
}

export const rawLimitBytes = (c: { runs_raw_max_mb?: number | undefined }): number => (c.runs_raw_max_mb ?? RAW_LIMIT_DEFAULT_MB) * 1024 * 1024;

export interface RawBuilt {
  record: RawRecord;
  /** The compressed file; null when the run is over the limit. */
  zst: Buffer | null;
}

/** The container of a set of files (names checked, sorted, so the same files give the same bytes). */
export function packRaw(files: ReadonlyMap<string, Buffer>): Buffer {
  const names = [...files.keys()].sort();
  for (const n of names) if (!RAW_NAME.test(n) || n.includes('..')) throw new Refused(`the file name ${n.slice(0, 40)} cannot be kept in the raw archive`);
  const header = Buffer.from(JSON.stringify({ files: names.map((n) => ({ name: n, bytes: files.get(n)!.length, sha256: sha(files.get(n)!) })) }));
  const len = Buffer.alloc(4);
  len.writeUInt32BE(header.length);
  return Buffer.concat([Buffer.from(MAGIC), len, header, ...names.map((n) => files.get(n)!)]);
}

/** Compress the files of one run, or say they are over the limit. */
export function buildRaw(files: ReadonlyMap<string, Buffer>, limitBytes: number, limitMb: number, at: string): RawBuilt {
  const whole = [...files.values()].reduce((a, b) => a + b.length, 0);
  if (whole > limitBytes) return { record: { state: 'over-limit', wholeBytes: whole, limitMb, at }, zst: null };
  const zst = zstdCompressSync(packRaw(files));
  return {
    record: { state: 'kept', file: RAW_FILE, bytes: zst.length, sha256: sha(zst), wholeBytes: whole, entries: [...files].map(([name, b]) => ({ name, bytes: b.length })).sort((a, b) => (a.name < b.name ? -1 : 1)), at },
    zst,
  };
}

interface Header {
  files: { name: string; bytes: number; sha256: string }[];
}

/**
 * Open a container: every name is checked against the plain-name rule, sizes and hashes must add up, and the decompressed size is bounded by
 * what the identity says (a file that claims more is refused: a bomb is not unpacked).
 */
export function openRaw(zst: Buffer, wholeBytes: number): { name: string; data: Buffer }[] {
  let plain: Buffer;
  try {
    plain = zstdDecompressSync(zst, { maxOutputLength: wholeBytes + 64 * 1024 });
  } catch {
    throw new Refused('the raw file cannot be unpacked (damaged, or larger than its identity says)');
  }
  if (plain.length < MAGIC.length + 4 || plain.subarray(0, MAGIC.length).toString('latin1') !== MAGIC) throw new Refused('the raw file is not a raw archive of this tracker');
  const hlen = plain.readUInt32BE(MAGIC.length);
  const hstart = MAGIC.length + 4;
  if (hstart + hlen > plain.length) throw new Refused('the raw file header is damaged');
  let header: Header;
  try {
    header = JSON.parse(plain.subarray(hstart, hstart + hlen).toString('utf8')) as Header;
  } catch {
    throw new Refused('the raw file header is damaged');
  }
  if (!Array.isArray(header.files)) throw new Refused('the raw file header is damaged');
  let off = hstart + hlen;
  const out: { name: string; data: Buffer }[] = [];
  const seen = new Set<string>();
  for (const f of header.files) {
    if (typeof f?.name !== 'string' || typeof f.bytes !== 'number' || typeof f.sha256 !== 'string') throw new Refused('the raw file header is damaged');
    // a name that would leave the output folder (zip-slip: "../x", "/etc/x", "a/b", a backslash, a NUL) is refused, whatever wrote the file
    if (!RAW_NAME.test(f.name) || f.name.includes('..')) throw new Refused(`the raw file holds a name that is not a plain file name (${JSON.stringify(f.name.slice(0, 40))}): refused`);
    // case-folded: two names that differ only in case are one file on a case-insensitive disk
    if (seen.has(f.name.toLowerCase())) throw new Refused(`the raw file holds the name ${f.name} twice (names are compared without case)`);
    seen.add(f.name.toLowerCase());
    if (!Number.isInteger(f.bytes) || f.bytes < 0 || off + f.bytes > plain.length) throw new Refused('the raw file is damaged (a size does not fit)');
    const data = plain.subarray(off, off + f.bytes);
    if (sha(data) !== f.sha256) throw new Refused(`the file ${f.name} inside the raw file does not match its hash`);
    out.push({ name: f.name, data });
    off += f.bytes;
  }
  return out;
}

// ── the files on disk ──

const IDENTITY_GZ = '_identity.json.gz';
/** The raw part of an archived folder's identity file, or null (no identity, or an archive from before raw files were kept). */
export function rawRecordOf(runsDir: string, machine: string, folder: string): RawRecord | null {
  try {
    const id = JSON.parse(gunzipSync(readFileSync(join(runsDir, machine, folder, IDENTITY_GZ))).toString('utf8')) as { raw?: unknown };
    return validRaw(id.raw);
  } catch {
    return null;
  }
}

/** Does the identity file hold a `raw` field that is not a valid raw record (it counts as "no raw report")? */
export function rawMalformed(runsDir: string, machine: string, folder: string): boolean {
  try {
    const id = JSON.parse(gunzipSync(readFileSync(join(runsDir, machine, folder, IDENTITY_GZ))).toString('utf8')) as { raw?: unknown };
    return id.raw !== undefined && validRaw(id.raw) === null;
  } catch {
    return false;
  }
}

/** Is the raw file of an archived folder as its identity file says? null = yes, or no raw file was kept; `strict` also hashes it. */
export function rawProblem(runsDir: string, machine: string, folder: string, strict = false, rec: RawRecord | null = rawRecordOf(runsDir, machine, folder)): string | null {
  if (rec === null || rec.state !== 'kept') return null;
  const p = join(runsDir, machine, folder, RAW_FILE);
  let st;
  try {
    st = lstatSync(p);
  } catch {
    return 'the raw file is missing';
  }
  if (!st.isFile() || st.size !== rec.bytes) return 'the raw file is damaged (size)';
  if (strict && sha(readFileSync(p)) !== rec.sha256) return 'the raw file is damaged (hash)';
  return null;
}

export interface Extracted {
  out: string;
  written: RawEntry[];
}

/**
 * Unpack the raw file of one archived run (or one file of it) into `out`: the identity file's hash first (and the graph's, when given), every
 * name checked, nothing overwritten (all targets are checked before the first is written, and each is opened exclusively), mode 0600.
 * It returns names and sizes, never content.
 */
export function extractRaw(o: { runsDir: string; machine: string; folder: string; out?: string | undefined; only?: string | undefined; expectSha?: string | null | undefined }): Extracted {
  const { runsDir, machine, folder } = o;
  const rec = rawRecordOf(runsDir, machine, folder);
  if (rec === null) throw new Refused('this run has no raw report (it was archived before raw reports were kept, or its identity file is gone)');
  if (rec.state !== 'kept') throw new Refused(`this run has no raw report: its files were ${Math.round(rec.wholeBytes / 1024 / 1024)} MB, over the limit of ${rec.limitMb} MB (setting runs_raw_max_mb)`);
  const path = join(runsDir, machine, folder, RAW_FILE);
  if (!existsSync(path)) throw new Refused('the raw file is missing from the archive');
  const bytes = readFileSync(path);
  const h = sha(bytes);
  if (h !== rec.sha256) throw new Refused('the raw file does not match the SHA-256 in its identity file: nothing was unpacked');
  if (o.expectSha && o.expectSha !== h) throw new Refused('the raw file does not match the SHA-256 the graph holds for this run: nothing was unpacked');
  const entries = openRaw(bytes, rec.wholeBytes);
  const chosen = o.only === undefined ? entries : entries.filter((e) => e.name === o.only);
  if (o.only !== undefined && chosen.length === 0) throw new Refused(`the raw file holds no file named ${JSON.stringify(o.only.slice(0, 60))}; it holds: ${entries.map((e) => e.name).join(', ')}`);
  // everything is checked before a folder is made, so a refusal leaves nothing behind
  if (o.out !== undefined) {
    let st: ReturnType<typeof lstatSync> | null = null;
    try {
      st = lstatSync(o.out);
    } catch {
      st = null;
    }
    if (st !== null && (st.isSymbolicLink() || !st.isDirectory())) throw new Refused('the output folder is not a plain folder (a link, a file, or a link that points nowhere)');
  }
  const names = new Set<string>();
  for (const e of chosen) {
    if (names.has(e.name.toLowerCase())) throw new Refused(`the raw file holds the name ${e.name} twice (names are compared without case)`);
    names.add(e.name.toLowerCase());
  }
  const checkTargets = (root: string): void => {
    for (const e of chosen) {
      const to = resolve(root, e.name);
      if (!to.startsWith(root + sep)) throw new Refused(`${e.name} would leave the output folder: refused`);
      const exists = readdirSync(root).some((n) => n.toLowerCase() === e.name.toLowerCase());
      if (exists) throw new Refused(`${to} already exists: nothing was unpacked (the unpack never overwrites; give another --out)`);
    }
  };
  if (o.out !== undefined && existsSync(o.out)) checkTargets(realpathSync(o.out));
  const made = o.out === undefined;
  const outDir = o.out ?? mkdtempSync(join(tmpdir(), 'dragsilk-raw-'));
  if (!made && !existsSync(outDir)) mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const root = realpathSync(outDir);
  try {
    checkTargets(root);
  } catch (e) {
    if (made) rmSync(outDir, { recursive: true, force: true });
    throw e;
  }
  const targets = chosen.map((e) => ({ e, to: resolve(root, e.name) }));
  for (const t of targets) {
    const fd = openSync(t.to, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      writeSync(fd, t.e.data);
      if (fstatSync(fd).size !== t.e.data.length) throw new Refused(`${t.e.name} was not written whole`);
    } finally {
      closeSync(fd);
    }
  }
  return { out: root, written: targets.map((t) => ({ name: t.e.name, bytes: t.e.data.length })) };
}
