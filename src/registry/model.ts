// The pure part of the features import: which package or folder a manifest's `packages` entry names, what kind of document a
// path is, which features a file belongs to (the three reaches of design note 9.3 and O20). No git, no graph: the import feeds
// these the file list of a commit.
import { compileGlob } from './glob.ts';
import type { DocumentType, RegFeature } from './feature.ts';

// ───────────────────────── packages ─────────────────────────

export interface PackageInfo {
  /** A package name of the manifest's `packages[]`, or a folder path (`src/app`). */
  name: string;
  folder: string;
}

export interface PackagePart {
  /** The entry, as written. */
  raw: string;
  /** The resolved package, or null for an odd entry. */
  pkg: PackageInfo | null;
  /** Always null for a manifest entry (the edge keeps the property for records written before). */
  note: string | null;
}

export class PackageIndex {
  readonly byName = new Map<string, PackageInfo>();
  readonly folders: PackageInfo[];
  private readonly dirs: Set<string>;
  constructor(discovered: readonly PackageInfo[], files: readonly string[]) {
    for (const p of discovered) this.byName.set(p.name, p);
    this.folders = [...discovered].sort((a, b) => b.folder.length - a.folder.length);
    // every folder that holds a file, for "is this text a folder of the repository"
    this.dirs = new Set();
    for (const f of files) {
      let i = f.lastIndexOf('/');
      while (i > 0) {
        const d = f.slice(0, i);
        if (this.dirs.has(d)) break;
        this.dirs.add(d);
        i = d.lastIndexOf('/');
      }
    }
  }

  /** One `packages` entry of a feature: a package name of the manifest, or a folder of the repository; else odd (null). */
  resolveOne(raw: string): PackagePart {
    const base = raw.trim();
    const hit = this.byName.get(base);
    if (hit) return { raw, pkg: hit, note: null };
    if (/^[A-Za-z0-9._/-]+$/.test(base) && !base.startsWith('/') && !base.includes('..') && this.dirs.has(base.replace(/\/$/, ''))) {
      const folder = base.replace(/\/$/, '');
      // a folder that is a listed package's own folder is that package, not a second one
      const own = this.folders.find((p) => p.folder === folder);
      return { raw, pkg: own ?? { name: folder, folder }, note: null };
    }
    return { raw, pkg: null, note: null };
  }

  /** The package a file lies in (the longest folder wins), or null: "not in a package". */
  packageOfFile(path: string): PackageInfo | null {
    for (const p of this.folders) if (path.startsWith(`${p.folder}/`) || (p.folder === '' && !path.includes('/'))) return p;
    return null;
  }
}

// ───────────────────────── documents ─────────────────────────

/**
 * The folder the project keeps its help pages in, from the manifest's `help` files: their longest common folder (`site/docs` for
 * `site/docs/a/x.md` and `site/docs/b/y.md`), or '' when there is none in common. A document found by its text, or confirmed by a
 * person, inside it is a help page.
 */
export function helpRootOf(helpFiles: readonly string[]): string {
  const dirs = helpFiles.map((p) => p.split('/').slice(0, -1));
  if (dirs.length === 0) return '';
  let common = dirs[0]!;
  for (const d of dirs.slice(1)) {
    let i = 0;
    while (i < common.length && i < d.length && common[i] === d[i]) i++;
    common = common.slice(0, i);
  }
  return common.join('/');
}

/** The kind of a document found by its text, from the names of its folders (a project's own conventions are in its manifest's `documents`). */
export function documentTypeOf(path: string, helpRoot = ''): DocumentType {
  if (helpRoot !== '' && path.startsWith(`${helpRoot}/`)) return 'help';
  const segs = path.toLowerCase().split('/');
  const dirs = segs.slice(0, -1);
  if (dirs.includes('architecture') || dirs.includes('adr')) return 'architecture';
  if (dirs.includes('initiatives')) return 'initiative-plan';
  if (segs[0] === 'design') return 'board';
  if (/decision/.test(segs[segs.length - 1] ?? '')) return 'decision';
  return 'other';
}

/** Does the text start a generated file (design 9.3: first 10 lines say GENERATED or "do not edit")? */
export function looksGenerated(text: string): boolean {
  const head = text.split('\n', 10).join('\n');
  return /\bGENERATED\b/.test(head) || /do not edit/i.test(head);
}

// ───────────────────────── file -> feature (three reaches) ─────────────────────────

export type Reach = 'pattern' | 'package' | 'shared';

export interface FeatureHit {
  id: string;
  reach: Reach;
}

export interface FeatureMatcher {
  /** Features whose patterns match a file, with how many (the shared count). */
  patternMatches(path: string): string[];
  /** The three reaches for one file: pattern (direct), owner package, shared. Direct first. */
  reaches(path: string): { hits: FeatureHit[]; sharedBy: number };
  /** The files (of `files`) a feature reaches, by reach. */
  filesOf(featureId: string, files: readonly string[]): { pattern: string[]; package: string[]; shared: string[] };
  /** Does a feature's pattern list match any file? */
  patternFileCount(featureId: string): number;
}

/** The most files one matcher looks at (M2 of SECURITY-S2); the real tree has about 15 000. */
export const MAX_MATCH_FILES = 200_000;

/** The folder a pattern lives in: its leading names with no wildcard, without the last name (`a/b/*.ts` is `a/b`; `**` is the root). */
function literalPrefix(g: string): string {
  const parts = g.split('/');
  const out: string[] = [];
  for (const [i, part] of parts.entries()) {
    if (i === parts.length - 1 || /[*?]/.test(part)) break;
    out.push(part);
  }
  return out.join('/');
}

/** `deadline`: a time (ms since the epoch) after which the build gives up with an error, so a bad registry stops at the time budget. */
export function buildMatcher(features: readonly RegFeature[], owners: ReadonlyMap<string, readonly string[]>, allFiles: readonly string[], sharedN: number, deadline?: number): FeatureMatcher {
  const files = allFiles.length > MAX_MATCH_FILES ? allFiles.slice(0, MAX_MATCH_FILES) : allFiles;
  const compiled = features.map((f) => ({ id: f.id, tests: f.exercisedBy.map(compileGlob) }));
  // patterns by literal folder: a file only meets the patterns of the folders it is inside
  const byFolder = new Map<string, { at: number; test: (p: string) => boolean }[]>();
  for (const [at, f] of features.entries()) for (const g of f.exercisedBy) {
    const k = literalPrefix(g);
    const list = byFolder.get(k) ?? byFolder.set(k, []).get(k)!;
    list.push({ at, test: compileGlob(g) });
  }
  const hitsOf = (path: string): string[] => {
    const hit = new Set<number>();
    let end = -1;
    for (;;) {
      const folder = end < 0 ? '' : path.slice(0, end);
      for (const c of byFolder.get(folder) ?? []) if (!hit.has(c.at) && c.test(path)) hit.add(c.at);
      end = path.indexOf('/', end + 1);
      if (end < 0) break;
    }
    return [...hit].sort((a, b) => a - b).map((i) => compiled[i]!.id);
  };
  const byFile = new Map<string, string[]>();
  const counts = new Map<string, number>();
  for (const [n, path] of files.entries()) {
    if (deadline !== undefined && n % 1000 === 0 && Date.now() > deadline) throw new Error('the feature matcher passed its time budget');
    const hit = hitsOf(path);
    if (hit.length > 0) {
      byFile.set(path, hit);
      for (const id of hit) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  const folders = new Map<string, string[]>(); // folder -> feature ids owned by that package folder
  for (const [id, fs] of owners) for (const folder of fs) folders.set(folder, [...(folders.get(folder) ?? []), id]);
  const folderList = [...folders.keys()].sort((a, b) => b.length - a.length);
  const ownersOf = (path: string): string[] => {
    const out: string[] = [];
    for (const folder of folderList) if (path.startsWith(`${folder}/`)) out.push(...folders.get(folder)!);
    return out;
  };
  const patternMatches = (path: string): string[] => byFile.get(path) ?? hitsOf(path);
  return {
    patternMatches,
    reaches(path) {
      const pm = patternMatches(path);
      const hits: FeatureHit[] = [];
      const seen = new Set<string>();
      const shared = pm.length > sharedN;
      for (const id of pm) {
        hits.push({ id, reach: shared ? 'shared' : 'pattern' });
        seen.add(id);
      }
      for (const id of ownersOf(path)) if (!seen.has(id)) hits.push({ id, reach: 'package' }), seen.add(id);
      hits.sort((a, b) => ({ pattern: 0, package: 1, shared: 2 })[a.reach] - ({ pattern: 0, package: 1, shared: 2 })[b.reach] || (a.id < b.id ? -1 : 1));
      return { hits, sharedBy: pm.length };
    },
    filesOf(featureId, all) {
      const f = compiled.find((c) => c.id === featureId);
      const out = { pattern: [] as string[], package: [] as string[], shared: [] as string[] };
      const mine = owners.get(featureId) ?? [];
      for (const path of all) {
        const pm = f && f.tests.length > 0 && f.tests.some((t) => t(path)) ? (byFile.get(path) ?? []).length : 0;
        if (pm > 0) (pm > sharedN ? out.shared : out.pattern).push(path);
        else if (mine.some((folder) => path.startsWith(`${folder}/`))) out.package.push(path);
      }
      return out;
    },
    patternFileCount: (id) => counts.get(id) ?? 0,
  };
}
