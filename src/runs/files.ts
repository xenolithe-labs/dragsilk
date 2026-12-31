// The files side of the run import: what lies in the inbox folder, how one run folder is read (plain files only, never a symbolic
// link, size limits from the settings), and the archive under `data/runs/` (gzip, one folder per run, mode 0700 and 0600, read one
// folder at a time) that a rebuild of the observations reads (test knowledge, design 2.4, D3).
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { RUN_RECORD_FILE, MAX_RECORD_BYTES, attachmentNames } from './record.ts';
import { shortText } from './text.ts';
import { RAW_FILE, rawMalformed, rawProblem, rawRecordOf, type RawBuilt, type RawRecord } from './raw.ts';
import { Refused, type FileSet } from './types.ts';

/** The defaults of the size settings (`runs_max_file_mb`, `runs_max_folder_mb`, `runs_tick_budget_seconds`, `runs_tick_max_mb`). */
export const RUN_LIMIT_DEFAULTS = { fileMb: 120, folderMb: 400, tickSeconds: 20, tickMb: 1024 } as const;
export interface RunLimits {
  /** One report file. */
  maxFileBytes: number;
  /** All the files read of one run folder. */
  maxFolderBytes: number;
}
export const limitsOf = (c: { runs_max_file_mb?: number | undefined; runs_max_folder_mb?: number | undefined }): RunLimits => ({
  maxFileBytes: (c.runs_max_file_mb ?? RUN_LIMIT_DEFAULTS.fileMb) * 1024 * 1024,
  maxFolderBytes: (c.runs_max_folder_mb ?? RUN_LIMIT_DEFAULTS.folderMb) * 1024 * 1024,
});
/** The name of a run folder or a machine: plain, no dot at the front, no separator. */
export const FOLDER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

const isDir = (p: string): boolean => {
  try {
    return lstatSync(p).isDirectory();
  } catch {
    return false;
  }
};
const isLink = (p: string): boolean => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

/** Read a plain file, never following a link (the open itself refuses one), at most `max` bytes. */
function readCapped(path: string, max: number, what: string): Buffer {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new Refused(`${what} is not a plain file`);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Refused(`${what} is not a plain file`);
    if (st.size > max) throw new Refused(`${what} is larger than ${Math.round(max / (1024 * 1024))} MB (setting runs_max_file_mb)`);
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < buf.length) {
      const n = readSync(fd, buf, off, buf.length - off, off);
      if (n === 0) break;
      off += n;
    }
    return off === buf.length ? buf : buf.subarray(0, off);
  } finally {
    closeSync(fd);
  }
}

/** The run folders in the inbox: `<inbox>/<machine>/<folder>`. A name that is not plain, or a link, is listed with `bad` set and never followed. */
export interface FolderRef {
  machine: string;
  folder: string;
  dir: string;
  bad: string | null;
}
export function listInbox(inbox: string): { folders: FolderRef[]; missing: boolean } {
  if (!existsSync(inbox)) return { folders: [], missing: true };
  const folders: FolderRef[] = [];
  for (const m of readdirSync(inbox).sort()) {
    if (m.startsWith('.')) continue;
    const mdir = join(inbox, m);
    if (isLink(mdir)) {
      folders.push({ machine: m, folder: '(machine folder)', dir: mdir, bad: 'a machine folder that is a symbolic link is not followed' });
      continue;
    }
    if (!isDir(mdir)) continue;
    for (const f of readdirSync(mdir).sort()) {
      if (f.startsWith('.')) continue;
      const dir = join(mdir, f);
      if (isLink(dir)) {
        folders.push({ machine: m, folder: f, dir, bad: 'a run folder that is a symbolic link is not followed' });
        continue;
      }
      if (!isDir(dir)) continue;
      folders.push({ machine: m, folder: f, dir, bad: FOLDER_RE.test(f) && FOLDER_RE.test(m) ? null : 'the folder name is not a plain name' });
    }
  }
  return { folders, missing: false };
}

/** A cheap name for the state of a run folder: the names, sizes and times of its plain files (the record and its attachments). Unchanged = nothing needs reading. */
export function folderFingerprint(dir: string): string {
  const parts: string[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(dir).sort().slice(0, 300);
  } catch {
    return '';
  }
  for (const n of names) {
    if (n.startsWith('.') || n.endsWith('.tmp')) continue;
    try {
      const st = lstatSync(join(dir, n));
      if (st.isFile()) parts.push(`${n}:${st.size}:${Math.round(st.mtimeMs)}`);
    } catch {
      /* gone */
    }
  }
  return parts.join('|');
}

/** Read one run folder: the record, and the attachments it names that are there (never anything else: not `logs/`, not a file the record does not name). */
export function readRunFolder(dir: string, limits: RunLimits): FileSet {
  const files = new Map<string, Buffer>();
  let total = 0;
  const take = (name: string, max: number): Buffer => {
    const b = readCapped(join(dir, name), max, name);
    total += b.length;
    if (total > limits.maxFolderBytes) throw new Refused(`the folder is larger than ${Math.round(limits.maxFolderBytes / (1024 * 1024))} MB (setting runs_max_folder_mb)`);
    files.set(name, b);
    return b;
  };
  if (!existsSync(join(dir, RUN_RECORD_FILE)) && !isLink(join(dir, RUN_RECORD_FILE))) throw new Refused(`the folder holds no ${RUN_RECORD_FILE}`);
  const rec = take(RUN_RECORD_FILE, Math.min(limits.maxFileBytes, MAX_RECORD_BYTES));
  for (const n of attachmentNames(rec)) if (existsSync(join(dir, n)) || isLink(join(dir, n))) take(n, limits.maxFileBytes);
  return files;
}

// ── the archive ──

const IDENTITY = '_identity.json';
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

export interface ArchiveIdentity {
  /** The SHA-256 of the record as its writer wrote it (what the inbox read compares). */
  sha256: string;
  kind: string;
  /** The archived files: size and SHA-256 of each gzip file, so a damaged or missing one is found without the inbox. */
  files?: Record<string, { bytes: number; sha256: string }>;
  /** The raw report file (one zstd file per run, see raw.ts) or why there is none. Absent: archived before raw reports were kept. NOT in `files`: a missing or damaged raw file never makes the folder "not whole", so a rebuild never needs it. */
  raw?: RawRecord;
}

export function readIdentity(dir: string, limit: number): ArchiveIdentity | null {
  try {
    const v = JSON.parse(gunzipSync(readCapped(join(dir, `${IDENTITY}.gz`), limit, IDENTITY)).toString('utf8')) as ArchiveIdentity;
    return typeof v?.sha256 === 'string' && typeof v?.kind === 'string' ? v : null;
  } catch {
    return null;
  }
}

/**
 * Is an archived folder whole? null = yes; else why not. The cheap check (every listed file is there with its size) is for the sync; `strict` also
 * hashes every file (a person asked, or a rebuild). An archive written before the file list existed passes on its identity file alone.
 */
export function archiveProblem(runsDir: string, machine: string, folder: string, strict = false): string | null {
  const dir = join(runsDir, machine, folder);
  if (!existsSync(join(dir, `${IDENTITY}.gz`))) return 'the archived folder is unfinished or missing (no identity file)';
  const id = readIdentity(dir, 1024 * 1024);
  if (!id) return 'the identity file of the archived folder is damaged';
  for (const [name, f] of Object.entries(id.files ?? {})) {
    let st;
    try {
      st = lstatSync(join(dir, `${name}.gz`));
    } catch {
      return `the archived file ${name} is missing`;
    }
    if (!st.isFile() || st.size !== f.bytes) return `the archived file ${name} is damaged (size)`;
    if (strict && sha(readFileSync(join(dir, `${name}.gz`))) !== f.sha256) return `the archived file ${name} is damaged (hash)`;
  }
  return null;
}

/** Is a folder archived and whole (the cheap check)? A raw file its identity lists but that is missing or the wrong size counts as not whole HERE (the sync then writes it again from the inbox); the rebuild does not look at it. */
export const isArchived = (runsDir: string, machine: string, folder: string): boolean => archiveProblem(runsDir, machine, folder) === null && rawProblem(runsDir, machine, folder) === null;

/** Every archived folder that is not whole, by the cheap check (no file is read). */
export function archiveDamage(runsDir: string): { machine: string; folder: string; reason: string }[] {
  const out: { machine: string; folder: string; reason: string }[] = [];
  for (const n of listArchive(runsDir)) {
    const r = archiveProblem(runsDir, n.machine, n.folder);
    if (r) out.push({ ...n, reason: r });
  }
  return out;
}

export function removeArchiveFolder(runsDir: string, machine: string, folder: string): void {
  if (FOLDER_RE.test(machine) && FOLDER_RE.test(folder)) rmSync(join(runsDir, machine, folder), { recursive: true, force: true });
}

export function writeAtomic(dest: string, bytes: Buffer): void {
  const tmp = `${dest}.${process.pid}.tmp`;
  writeFileSync(tmp, bytes, { mode: 0o600 });
  renameSync(tmp, dest);
}

/**
 * Write one run folder into the archive, gzip, atomically per file, folders 0700 and files 0600; the identity (the SHA-256 of the file as its
 * writer wrote it, and the size and hash of every archived file) goes last, so a folder with no identity file is an unfinished one. Throws when the disk says no.
 */
export function archiveFolder(runsDir: string, machine: string, folder: string, files: FileSet, identity: { sha256: string; kind: string }, raw?: RawBuilt): RawRecord | null {
  const dir = join(runsDir, machine, folder);
  mkdirSync(runsDir, { recursive: true, mode: 0o700 });
  mkdirSync(join(runsDir, machine), { recursive: true, mode: 0o700 });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  rmSync(join(dir, `${IDENTITY}.gz`), { force: true });
  // the raw file belongs to the files it was made from: a changed run never keeps the old one
  rmSync(join(dir, RAW_FILE), { force: true });
  for (const old of readdirSync(dir)) if (old.endsWith('.gz') && !files.has(old.slice(0, -3))) rmSync(join(dir, old), { force: true });
  const listed: Record<string, { bytes: number; sha256: string }> = {};
  for (const [name, bytes] of files) {
    const gz = gzipSync(bytes, { level: 6 });
    writeAtomic(join(dir, `${name}.gz`), gz);
    listed[name] = { bytes: gz.length, sha256: sha(gz) };
  }
  if (raw?.zst) writeAtomic(join(dir, RAW_FILE), raw.zst);
  writeIdentity(dir, { ...identity, files: listed, ...(raw ? { raw: raw.record } : {}) });
  return raw?.record ?? null;
}

/** The identity file is always written last and in one rename, so a folder with an identity file is whole. */
export function writeIdentity(dir: string, id: ArchiveIdentity): void {
  writeAtomic(join(dir, `${IDENTITY}.gz`), gzipSync(Buffer.from(JSON.stringify(id)), { level: 6 }));
}

/** The raw side of every archived folder, by the cheap check (one identity file each): the raw files that are missing or damaged, and the runs kept without one for being over the limit. */
export function rawScan(runsDir: string): { damaged: { machine: string; folder: string; reason: string }[]; missing: { machine: string; folder: string }[]; overLimit: { machine: string; folder: string; rec: RawRecord }[]; kept: number; none: number } {
  const out: ReturnType<typeof rawScan> = { damaged: [], missing: [], overLimit: [], kept: 0, none: 0 };
  for (const n of listArchive(runsDir)) {
    const rec = rawRecordOf(runsDir, n.machine, n.folder);
    if (rec === null) {
      out.none++;
      if (rawMalformed(runsDir, n.machine, n.folder)) out.damaged.push({ ...n, reason: 'the raw record in the identity file is malformed (counted as no raw report)' });
    }
    else if (rec.state === 'over-limit') out.overLimit.push({ ...n, rec });
    else {
      out.kept++;
      const why = rawProblem(runsDir, n.machine, n.folder, false, rec);
      if (why === 'the raw file is missing') out.missing.push(n);
      else if (why) out.damaged.push({ ...n, reason: why });
    }
  }
  return out;
}

export interface ArchivedFolder {
  machine: string;
  folder: string;
  files: FileSet | null;
  identity: ArchiveIdentity | null;
  reason: string | null;
}

/** The archived folders' names (cheap), then one folder at a time: the archive is never held whole in memory. */
export function listArchive(runsDir: string): { machine: string; folder: string }[] {
  const out: { machine: string; folder: string }[] = [];
  if (!existsSync(runsDir)) return out;
  for (const m of readdirSync(runsDir).sort()) {
    const mdir = join(runsDir, m);
    if (!FOLDER_RE.test(m) || !isDir(mdir)) continue;
    for (const f of readdirSync(mdir).sort()) if (FOLDER_RE.test(f) && isDir(join(mdir, f))) out.push({ machine: m, folder: f });
  }
  return out;
}

export function readArchived(runsDir: string, machine: string, folder: string, limits: RunLimits): ArchivedFolder {
  const dir = join(runsDir, machine, folder);
  try {
    const problem = archiveProblem(runsDir, machine, folder, true);
    if (problem) return { machine, folder, files: null, identity: null, reason: problem };
    const files = new Map<string, Buffer>();
    const identity = readIdentity(dir, 1024 * 1024);
    for (const n of readdirSync(dir)) {
      if (!n.endsWith('.gz') || n === `${IDENTITY}.gz`) continue;
      files.set(n.slice(0, -3), gunzipSync(readCapped(join(dir, n), limits.maxFileBytes, n), { maxOutputLength: limits.maxFileBytes }));
    }
    if (!identity) return { machine, folder, files: null, identity: null, reason: 'the archived folder is unfinished (no identity file)' };
    const has = files.has(RUN_RECORD_FILE);
    return { machine, folder, files: has ? files : null, identity, reason: has ? null : `the archived folder holds no ${RUN_RECORD_FILE}` };
  } catch (e) {
    return { machine, folder, files: null, identity: null, reason: shortText(e instanceof Error ? e.message : String(e), 200) };
  }
}
