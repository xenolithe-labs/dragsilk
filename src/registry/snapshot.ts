// Everything the features import knows about one commit of the features repository, worked out from the manifest (manifest.ts) and
// the file list of that commit: no graph is read or written here (the import writes the snapshot; the tests read it). Every string in
// it went through the manifest's schema, glob.ts and the file-key rules. The research reader is at the end of this file.
import { clean, isFullSha } from '../git/safe.ts';
import { chunk } from '../sync/git.ts';
import type { GitRepo } from '../git/run.ts';
import { BUG_ID } from '../git/patterns.ts';
import { PackageIndex, buildMatcher, documentTypeOf, helpRootOf, looksGenerated, type FeatureMatcher, type PackageInfo, type PackagePart } from './model.ts';
import { FEATURE_ID_RE, MAX_FEATURE_ID, type DocumentType, type RegFeature, type RegistryIssue } from './feature.ts';
import { featuresOf, type FeaturesManifest } from './manifest.ts';
import { MAX_README, hiddenResearch, parseResearch, researchFolder, topicOf, type ResearchDoc } from './research.ts';
import { readGatedTexts, type GatedRead } from '../git/gated-read.ts';
import { GATE_VERSION, gateText, readPolicy } from '../lib/read-gate.ts';
import { createHash } from 'node:crypto';
import { treeOf, type Tree } from './source.ts';

/**
 * Bumped when what the import writes changes: 3 = the research README goes through the read gate, so a record imported before keeps no title,
 * summary or front matter of a withheld file. 4 = the import also blanks every research record it did NOT visit (a deleted topic, a README over the
 * size limit, a folder with no README, a changed research folder), so one import runs after the update even when the repository did not change.
 * 5 = the key is written last, in the transaction that writes the research, and the gate's own version is part of it (`GATE_VERSION`).
 * 6 = the proof holds the repository's name; a README that git could not read keeps no key; research is judged again as stored (round 5).
 * 7 = research is its own import (`research-import.ts`) with its own key and proof; features are read from the `features` format 1 manifest.
 */
export const IMPORT_VERSION = 7;
const MAX_SUGGESTED_PER_FEATURE = 30;

export interface DocLink {
  path: string;
  type: DocumentType;
  source: 'docs-field' | 'registry-documents' | 'text';
  state: 'linked' | 'suggested';
  anchor: string | null;
  note: string | null;
}

export interface FeatureOut {
  reg: RegFeature;
  parts: PackagePart[];
  /** Package entries that match no package name of the manifest and no folder of the commit (the page shows them). */
  odd: string[];
  documents: DocLink[];
  /** The `help` file is not in the repository at the reference commit (doctor). */
  docsMissing: boolean;
  /** How many files of the commit its patterns match. */
  patternFiles: number;
  agent: { state: 'built' | 'owed' | 'never' | null; tool: string | null; reason: string | null };
}

export interface ToolOut {
  name: string;
  state: 'built' | 'owed';
  command: string | null;
  title: string | null;
}

export interface ResearchOut {
  /** `<research folder>/<topic>`. */
  path: string;
  doc: ResearchDoc;
  /** The first commit date of the README when the text has no Date line. */
  addedOn: string | null;
  /** Front matter ids that match nothing (doctor, P14's second condition). */
  badAbout: string[];
  /** Why the README is not shown (a plain sentence without any text of the file), or null when it is. Then `doc` holds the topic name as title and nothing else. */
  notShown: string | null;
}

/** Where the manifest was read, and what it says about where it came from (the doctor's staleness line). */
export interface ManifestSource {
  location: 'repo' | 'profile';
  path: string;
  /** The blob id (repo) or `sha256:<hex>` (profile) of the manifest. */
  id: string;
  generated: { by: string | null; ref: string | null; commit: string | null; at: string | null };
}

export interface Snapshot {
  repo: string;
  ref: string;
  sha: string;
  source: ManifestSource;
  tree: Tree;
  packages: PackageInfo[];
  features: FeatureOut[];
  domains: string[];
  commands: { name: string; effect: string | null; features: string[]; shared: boolean }[];
  tools: ToolOut[];
  initiatives: { slug: string; title: string; status: string }[];
  /** Doctor lines of the import itself that are not about one feature (documents the manifest lists that are not there, ...). */
  notes: RegistryIssue[];
  matcher: FeatureMatcher;
  key: string;
}

/** What the features import was made from: the manifest's id (its blob id, or its SHA-256 in the profile folder). Equal key = the same import. */
export const featuresKey = (manifestId: string): string => `v${IMPORT_VERSION}|m=${manifestId}`;

/** What a research import reads: the git id of the research folder at the commit, with the versions of the import and of the gate. */
export async function sourceKey(repo: GitRepo, sha: string, researchFolder = ''): Promise<string> {
  const out = researchFolder === '' ? '' : await repo.tryRun(['ls-tree', '-z', sha, '--', researchFolder], { literalPathspecs: false });
  const ids = (out ?? '').split('\0').filter(Boolean).map((r) => r.replace(/^\d+ \w+ /, '').replace(/\t/, ' ')).sort();
  return `v${IMPORT_VERSION}|g${GATE_VERSION}|rf=${researchFolder}|${ids.join('|')}`;
}

/** What every proof of a read starts with: the versions of the import and of the gate that made it. A proof of another version proves nothing. */
export const GATE_PROOF_PREFIX = `${IMPORT_VERSION}.${GATE_VERSION}.`;
/**
 * The proof that THIS version of the gate read the research files of `repo` in the import made from `key`: stored on every record the import visited
 * and on the repository. It holds the repository's name, so the records of a repository that was renamed (the same files under another name) do not
 * carry the new name's proof and are blanked (m-5 of the fourth review).
 */
export const proofOf = (repo: string, key: string): string => `${GATE_PROOF_PREFIX}${createHash('sha256').update(`${repo}\0${key}`).digest('hex').slice(0, 16)}`;
/** A stored proof is current when it is of this version of the import and of the gate. */
export const isCurrentProof = (p: unknown): p is string => typeof p === 'string' && p.startsWith(GATE_PROOF_PREFIX);

const note = (kind: string, file: string, where: string, why: string, needed = true): RegistryIssue => ({ file, where: clean(where, 120), kind, why: clean(why, 240), line: null, needed });

/** What a blob read could not give: over the cap, or a batch git failed on. Each becomes one doctor line. */
interface BlobReport {
  tooLarge: string[];
  failed: string[];
}

export async function buildSnapshot(
  repo: GitRepo,
  ref: string,
  sha: string,
  manifest: FeaturesManifest,
  source: Omit<ManifestSource, 'generated'>,
  o: { sharedN: number; generated: readonly string[]; deadline?: number; researchFolder?: string; bugsFolder?: string },
): Promise<Snapshot> {
  const features0 = featuresOf(manifest);
  const tree = await treeOf(repo, sha);
  const notes: RegistryIssue[] = [];
  const report: BlobReport = { tooLarge: [], failed: [] };
  // packages: the manifest's list (name and folder); a folder that is not in the commit is a doctor line and is not a package
  const packages: PackageInfo[] = [];
  const dirs = new Set<string>();
  for (const f of tree.files) for (let i = f.lastIndexOf('/'); i > 0; i = f.lastIndexOf('/', i - 1)) dirs.add(f.slice(0, i));
  for (const p of manifest.packages ?? []) {
    if (!dirs.has(p.folder)) notes.push(note('bad-value', source.path, `packages ${p.name}`, `package ${p.name} has the folder ${p.folder}, which is not in ${repo.name} at ${ref}`, false));
    else if (!packages.some((x) => x.name === p.name)) packages.push({ name: p.name, folder: p.folder });
  }
  const index = new PackageIndex(packages, tree.files);
  const known = new Set(features0.map((f) => f.id));
  const domains = [...new Set(features0.map((f) => f.area))].sort();

  const owners = new Map<string, string[]>();
  const rawParts = new Map<string, PackagePart[]>();
  for (const f of features0) {
    const parts = f.packages.map((p) => index.resolveOne(p));
    rawParts.set(f.id, parts);
    owners.set(f.id, parts.flatMap((p) => (p.pkg ? [p.pkg.folder] : [])).filter((x) => x !== ''));
  }
  const matcher = buildMatcher(features0, owners, tree.files, o.sharedN, o.deadline);
  const suggested = await suggestedDocuments(repo, sha, tree, [...known], o.generated, o.researchFolder ?? '', o.bugsFolder ?? '', report);

  const tools = new Map<string, ToolOut>();
  for (const t of manifest.tools ?? []) if (!tools.has(t.name)) tools.set(t.name, { name: t.name, state: t.state, command: t.command ?? null, title: t.title === undefined ? null : clean(t.title, 200) });

  const helpRoot = helpRootOf(features0.flatMap((f) => (f.docs !== null ? [f.docs] : [])));
  const features: FeatureOut[] = [];
  for (const f of features0) {
    const parts = rawParts.get(f.id)!;
    const docs: DocLink[] = [];
    const have = new Set<string>();
    const add = (d: DocLink): void => {
      if (have.has(d.path)) return;
      have.add(d.path);
      docs.push(d);
    };
    let docsMissing = false;
    if (f.docs !== null) {
      if (tree.fileSet.has(f.docs)) add({ path: f.docs, type: 'help', source: 'docs-field', state: 'linked', anchor: null, note: null });
      else docsMissing = true;
    }
    for (const d of f.documents) {
      if (!tree.fileSet.has(d.path)) {
        notes.push(note('bad-value', source.path, `${f.id}.documents`, `${f.id} lists ${d.path}, which is not in ${repo.name} at ${ref}`));
        continue;
      }
      add({ path: d.path, type: d.type, source: 'registry-documents', state: 'linked', anchor: null, note: d.note });
    }
    for (const p of (suggested.get(f.id) ?? []).slice(0, MAX_SUGGESTED_PER_FEATURE)) add({ path: p, type: documentTypeOf(p, helpRoot), source: 'text', state: 'suggested', anchor: null, note: null });
    features.push({
      reg: f,
      parts,
      odd: parts.filter((p) => p.pkg === null).map((p) => p.raw),
      documents: docs,
      docsMissing,
      patternFiles: matcher.patternFileCount(f.id),
      agent: f.agent ? { state: f.agent.state, tool: f.agent.tool, reason: f.agent.reason } : { state: null, tool: null, reason: null },
    });
  }

  const initiatives: Snapshot['initiatives'] = (manifest.initiatives ?? []).map((i) => ({ slug: i.id, title: clean(i.title, 200), status: clean(i.status ?? '', 30) }));
  const commands = (manifest.commands ?? []).map((c) => ({ name: c.name, effect: c.effect === undefined ? null : clean(c.effect, 300), features: c.features.filter((id) => known.has(id)), shared: c.shared }));
  for (const [list, why] of [[report.tooLarge, 'is larger than its size limit: not read'], [report.failed, 'could not be read (git failed on its batch): not read']] as const) {
    if (list.length === 0) continue;
    notes.push(note('too-large', list[0]!, list[0]!, `${list.length} file${list.length === 1 ? '' : 's'} ${why}; the first is ${clean(list[0]!, 120)}`, false));
  }
  const g = manifest.generated_from;
  const generated = { by: manifest.generated_by === undefined ? null : clean(manifest.generated_by, 200), ref: g?.ref === undefined ? null : clean(g.ref, 120), commit: g?.commit ?? null, at: manifest.generated_at ?? null };
  return { repo: repo.name, ref, sha, source: { ...source, generated }, tree, packages, features, domains, commands, tools: [...tools.values()], initiatives, notes, matcher, key: featuresKey(source.id) };
}

/**
 * Features by the documents that name their id (design 9.3). `git grep -F` with 500 patterns takes minutes, so the documents
 * are read in chunks (`cat-file --batch`, one process each) and their text is cut into id-shaped words that are looked up in
 * the set of known ids: exact words, so `a.b` is not found inside `a.b-c`. Every Markdown file of the commit is a candidate except
 * generated files (first 10 lines say GENERATED or "do not edit", or listed in `generated_documents`), bug files (the bugs folder,
 * or a file named by a bug id) and research (they have their own links).
 */
async function suggestedDocuments(repo: GitRepo, sha: string, tree: Tree, ids: string[], generated: readonly string[], researchFolder: string, bugsFolder: string, report: BlobReport): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const known = new Set(ids.filter((id) => id.length <= MAX_FEATURE_ID && FEATURE_ID_RE.test(id)));
  if (known.size === 0 || !isFullSha(sha)) return out;
  const skip = new Set(generated);
  const isBugFile = (p: string): boolean => (bugsFolder !== '' && p.startsWith(`${bugsFolder}/`)) || BUG_ID.test((p.slice(p.lastIndexOf('/') + 1)).replace(/\.mdx?$/, ''));
  const candidates = tree.files.filter((p) => /\.mdx?$/.test(p) && !isBugFile(p) && (researchFolder === '' || !p.startsWith(`${researchFolder}/`)) && !skip.has(p)).slice(0, 20_000);
  const word = /(?<![A-Za-z0-9._/-])[a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+(?![A-Za-z0-9-])/g;
  for (const part of chunk(candidates, 200)) {
    const texts = await repo.catBlobs(part.map((path) => ({ sha, path })), 4 * 1024 * 1024, report);
    for (const p of part) {
      const text = texts.get(`${sha}:${p}`);
      if (text === null || text === undefined || looksGenerated(text)) continue; // missing, over 4 MB, or generated
      const here = new Set<string>();
      for (const m of text.matchAll(word)) if (known.has(m[0])) here.add(m[0]);
      for (const id of here) out.set(id, [...(out.get(id) ?? []), p]);
    }
  }
  return out;
}

/** The notes a README that is not shown leaves on its record: plain sentences, never text of the file. */
export const NOT_SHOWN = {
  withheld: 'not shown: looks like it holds a secret',
  denied: 'not shown: the name is on the deny list',
  notPlain: 'not shown: not a plain text file',
  unreadable: 'not shown: the path is not readable',
  tooLarge: 'not shown: larger than the import reads',
  /** A record the import did not visit: its topic is gone from the reference commit, has no README, or is outside the research folder. Written by `sweepResearch` (import.ts). */
  notRead: 'not shown: the import did not read this location',
  /** git could not read the README in the last import (a git failure, a time limit): the key is not written, so the next sync reads it again. */
  readFailed: 'not shown: git could not read this file in the last import',
  /** A record of a repository that is not in the settings now (removed or renamed): nothing of it is read. */
  repositoryGone: 'not shown: its repository is not in the settings',
  /** The import could not run (no repository folder, no reference branch): what an earlier import stored is not kept. */
  importNotRun: 'not shown: the import could not run, so this location was not read',
} as const;

// The research reader (research-import.ts calls it). It stays the last piece of this file: test/gate-version.test.ts pins its code here.
export async function readResearch(repo: GitRepo, sha: string, tree: Tree, folder: string, known: ReadonlySet<string>, domains: ReadonlySet<string>, initSlugs: ReadonlySet<string>, report: BlobReport): Promise<ResearchOut[]> {
  if (folder === '') return [];
  const readmes = tree.files.filter((f) => f.startsWith(`${folder}/`) && f.endsWith('/README.md') && topicOf(f.slice(0, f.length - '/README.md'.length), folder) !== null).slice(0, 1000);
  if (readmes.length === 0) return [];
  // the one gated read: path rules, deny list, regular file, size, read by object id, NUL, the secret net. A README that does not pass is
  // kept as a record with the topic name and nothing from its text (title, summary, front matter, ids, `Date:` line).
  const gated = new Map<string, GatedRead>();
  for (const part of chunk(readmes, 200)) for (const [k, v] of await readGatedTexts(repo, sha, part, readPolicy(folder, MAX_README))) gated.set(k, v);
  const dates = new Map<string, string>();
  const log = await repo.tryRun(['log', '--diff-filter=A', '--format=%x01%cs', '--name-only', '-z', sha, '--', folder], { timeoutMs: 30_000, literalPathspecs: true });
  if (log) {
    let when = '';
    for (const part of log.split('\0')) {
      for (const line of part.split('\n')) {
        if (line.startsWith('\x01')) when = line.slice(1).trim();
        else if (line !== '' && when !== '' && !dates.has(line)) dates.set(line, when);
      }
    }
  }
  const out: ResearchOut[] = [];
  const folders = new Set(readmes.map((r) => r.slice(0, r.lastIndexOf('/'))));
  for (const readme of readmes) {
    const dir = readme.slice(0, readme.lastIndexOf('/'));
    const g = gated.get(readme);
    const topic = dir.slice(folder.length + 1);
    if (g === undefined || g.verdict !== 'shown' || g.text === null) {
      // EVERY README that did not pass is a not-shown record, never a skip (F1 of the second review): a skipped topic kept whatever an
      // older import had stored for it. Too large and a git failure are doctor lines of the import as well.
      if (g?.verdict === 'too-large') report.tooLarge.push(readme);
      else if (g === undefined || g.verdict === 'error' || g.verdict === 'missing') report.failed.push(readme);
      const v = g?.verdict;
      const notShown = v === 'withheld' ? NOT_SHOWN.withheld : v === 'denied' ? NOT_SHOWN.denied : v === 'not-regular' || v === 'binary' ? NOT_SHOWN.notPlain : v === 'too-large' ? NOT_SHOWN.tooLarge : v === 'outside' || v === 'invalid' ? NOT_SHOWN.unreadable : NOT_SHOWN.readFailed;
      out.push({ path: dir, doc: hiddenResearch(topic), addedOn: dates.get(readme) ?? null, badAbout: [], notShown });
      continue;
    }
    const doc = parseResearch(topic, g.text, known);
    const bad: string[] = [];
    if (doc.front) {
      for (const a of doc.front.about) if (!known.has(a) && !domains.has(a)) bad.push(`about: ${a}`);
      for (const s of doc.front.initiatives) if (!initSlugs.has(s)) bad.push(`initiatives: ${s}`);
      for (const b of doc.front.bugs) if (!BUG_ID.test(b)) bad.push(`bugs: ${b}`);
      const sup = doc.front.supersededBy;
      if (sup !== null && (researchFolder(sup, folder) === null || !folders.has(researchFolder(sup, folder)!))) bad.push(`superseded_by: ${sup}`);
    }
    // JUDGED = STORED (m-1 of the fourth review): everything the import is about to store is run through the net once more, field by field. The summary joins
    // the lines of a paragraph and front matter is decoded by YAML, so a secret the README text split over two lines, or wrote in an escape, can stand whole in a field.
    const stored = [doc.title, doc.summary, doc.date ?? '', ...bad, ...doc.frontIssues, ...(doc.front ? [...doc.front.about, ...doc.front.initiatives, ...doc.front.bugs, doc.front.supersededBy ?? ''] : [])];
    if (stored.some((x) => x !== '' && gateText(x).finding !== null)) {
      out.push({ path: dir, doc: hiddenResearch(topic), addedOn: dates.get(readme) ?? null, badAbout: [], notShown: NOT_SHOWN.withheld });
      continue;
    }
    out.push({ path: dir, doc, addedOn: dates.get(readme) ?? null, badAbout: bad.map((b) => clean(b, 200)), notShown: null });
  }
  return out;
}
