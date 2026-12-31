// The ONE gated read of a repository file's text for a page (the research page, the research import, `dragsilk research check`; the
// documents feature passes its own policy). In this order, for every path:
//   1. the path rules and the deny list (`pathVerdict`, src/lib/read-gate.ts) and the git path check (`pathProblem`): no git is run for a
//      path that fails;
//   2. the tree entry at the commit (`ls-tree -z -l`, a literal pathspec): it must be a regular file (100644 or 100755), not a symlink, a
//      folder or a submodule;
//   3. the size from the entry must fit the policy's cap;
//   4. the blob is read BY THE OBJECT ID the tree entry returned (never again by `<sha>:<path>`), and git must answer with that id, the type
//      blob and that size: what was checked is what is read;
//   5. no NUL byte;
//   6. the text is made what the page draws (`shownText`: control, zero-width and bidirectional characters removed) and the secret net
//      judges THAT text, its NFKC form and its character-reference-decoded form (`gateText`): a hit withholds the whole text, and the
//      text that is served is the one that was judged, never the raw file (so the line numbers of a hit count the text the page draws).
// The answer carries the text only for `shown`; for every other verdict it carries the verdict, a plain reason without file text, and for
// a withheld text the rule name and line number. Nothing else of the file leaves this function.
import { isFullSha, pathProblem } from './safe.ts';
import { GitError, type GitRepo, type TreeEntry } from './run.ts';
import { gateText, isRegularFileMode, pathVerdict, type ReadPolicy, type SecretRule } from '../lib/read-gate.ts';

export type GatedVerdict = 'shown' | 'withheld' | 'denied' | 'outside' | 'invalid' | 'not-regular' | 'binary' | 'too-large' | 'missing' | 'error';

export interface GatedRead {
  path: string;
  verdict: GatedVerdict;
  /** The text, only when the verdict is `shown`. */
  text: string | null;
  /** The rule of the net, when the verdict is `withheld` (or `binary`). */
  rule: SecretRule | null;
  /** The line of the first hit, when withheld. */
  line: number | null;
  /** One plain phrase, never text of the file. */
  reason: string;
}

const done = (path: string, verdict: GatedVerdict, reason: string, text: string | null = null, rule: SecretRule | null = null, line: number | null = null): GatedRead => ({ path, verdict, text, rule, line, reason });

/**
 * The net over many files without holding the event loop: `gateText` of each text, and a turn of the event loop (`setImmediate`) after every
 * one, so a timer, a request or a phone's poll is served between two files. The net is synchronous and linear (about 100 ms for the worst
 * 512 KB text, 19 s for 200 of them in one go: m5 of the third review). NOT done: a turn inside one file. The net reads a text in one forward
 * scan with state across lines (tables, the line under a label), so a cut in the middle is not cheap and not exact; one file costs at most
 * about 100 ms.
 */
export async function gateTexts(texts: readonly string[]): Promise<ReturnType<typeof gateText>[]> {
  const out: ReturnType<typeof gateText>[] = [];
  for (const text of texts) {
    out.push(gateText(text));
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return out;
}

/** Read these paths of a commit through the gate. One `ls-tree` per 200 paths and one `cat-file --batch` per 32 MB, whatever the number. */
export async function readGatedTexts(repo: GitRepo, sha: string, paths: readonly string[], policy: ReadPolicy): Promise<Map<string, GatedRead>> {
  const out = new Map<string, GatedRead>();
  if (!isFullSha(sha)) throw new GitError('refused', 'readGatedTexts takes a full commit id');
  const eligible: string[] = [];
  for (const path of new Set(paths)) {
    const v = pathVerdict(path, policy);
    if (!v.ok) {
      out.set(path, done(path, v.kind, v.text));
      continue;
    }
    if (pathProblem(path) !== null) {
      out.set(path, done(path, 'invalid', 'is not a file key'));
      continue;
    }
    eligible.push(path);
  }
  if (eligible.length === 0) return out;
  let entries: Map<string, TreeEntry>;
  try {
    entries = await repo.treeEntries(sha, eligible);
  } catch (e) {
    if (!(e instanceof GitError)) throw e;
    for (const path of eligible) out.set(path, done(path, 'error', 'git could not list it'));
    return out;
  }
  const toRead: { path: string; entry: TreeEntry }[] = [];
  for (const path of eligible) {
    const entry = entries.get(path);
    if (entry === undefined) out.set(path, done(path, 'missing', 'is not there at this commit'));
    else if (entry.type !== 'blob' || !isRegularFileMode(entry.mode)) out.set(path, done(path, 'not-regular', 'is not a regular file (a link, a folder or a submodule)'));
    else if (entry.size !== null && entry.size < 0) out.set(path, done(path, 'error', 'git could not read it (the file is not in this clone)'));
    else if (entry.size === null || entry.size > policy.maxBytes) out.set(path, done(path, 'too-large', `is larger than ${Math.round(policy.maxBytes / 1024)} KB`));
    else toRead.push({ path, entry });
  }
  const blobs = await repo.readBlobsByOid(toRead.map((r) => ({ oid: r.entry.oid, size: r.entry.size! })), policy.maxBytes).catch((e: unknown) => (e instanceof GitError ? new Map<string, string | null>() : Promise.reject(e)));
  const texts = toRead.flatMap(({ path, entry }) => {
    const text = blobs.get(entry.oid);
    if (text === null || text === undefined) {
      out.set(path, done(path, 'error', 'git could not read it'));
      return [];
    }
    return [{ path, text }];
  });
  // the net is synchronous: the files are judged one turn of the event loop apart (m5 of the third review)
  const judged = await gateTexts(texts.map((t) => t.text));
  texts.forEach(({ path }, i) => {
    const { text: shown, finding: f } = judged[i]!;
    if (f === null) out.set(path, done(path, 'shown', 'is shown', shown));
    else if (f.rule === 'binary') out.set(path, done(path, 'binary', 'is not a plain text file', null, 'binary', f.line));
    else out.set(path, done(path, 'withheld', 'looks like it holds a secret', null, f.rule, f.line));
  });
  return out;
}

/** One path through the gate (the research page, the documents page): `readGatedTexts` of one. */
export async function readGatedText(repo: GitRepo, sha: string, path: string, policy: ReadPolicy): Promise<GatedRead> {
  return (await readGatedTexts(repo, sha, [path], policy)).get(path)!;
}
