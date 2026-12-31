// `dragsilk doctor` and the Code links panel: lists of what a person or an agent should look at, each line with the one
// command that clears it. Everything is read from the graph (the code cache and the judgements); nothing is written.
// A list that cannot fire before the project's commit rule starts says so (`beforeRule`) instead of reading as a green "none".
// "For information" lists (R6, bulk imports) never change the exit code. Builder S1b adds the lists that need
// changed-since and judgements with `registerDoctorList`.
import { read, type App } from './core.ts';
import { bad } from './errors.ts';
// the owners' lists register themselves as these load; the registry lives in doctor-kit.ts so the import cycle is safe in any order
import { MAX_LINES, core, extra, registerDoctorList, short, str, type Made } from './doctor-kit.ts';
import './doctor-commits.ts';
import './doctor-bugs.ts';
import type { Row, Tx } from './tx.ts';

export interface DoctorLineOut {
  id: string | null;
  text: string;
  command: string | null;
  /** B2: set only on a line whose command creates a work item (`dragsilk new work …`): the inputs of that same command, so a page can offer one button. */
  createWork?: { id: string; title: string; release: string; summary: string } | null;
}

export interface DoctorListOut {
  key: string;
  title: string;
  information: boolean;
  beforeRule: boolean;
  /** D2: why the list exists and what clearing it does, in words (one place: `DOCTOR_WHY`). */
  why: string;
  count: number;
  lines: DoctorLineOut[];
}

export interface DoctorOut {
  exitCode: number;
  total: number;
  ruleStart: string | null;
  /** B1: commits the rule does not cover (a branch forked before the start, merged in after it). Not violations, never counted in `total`. */
  beforeRuleCommits: number;
  /** The first 200 of them, newest first as git lists them: `id` the short sha, `text` its subject. */
  beforeRuleSample: DoctorLineOut[];
  lists: DoctorListOut[];
}

/** D2: the words under "Examples and why", per list key. A list with no entry here gets `DEFAULT_WHY`; a test pins that every key has an entry. */
export const DOCTOR_WHY: Record<string, string> = {
  'stubs-over-cap': 'Information only: the tracker keeps at most stub_cap open stubs; link, claim or remove one (dragsilk work <slug> --remove-stub) and the next sync makes the next.',
  'summary-replaced': 'An agent replaced a summary a person wrote, on purpose (replace flag). The owner can undo it with undoAgentChange, by the change number on the line.',
  'work-no-commits': 'The commit hook runs it; if it did not run in that worktree, this does.',
  'merged-no-work': 'A merge whose history cannot be rewritten gets its work item by hand (dragsilk link-merge), or is marked as having none on purpose; both are kept in the export and the next sync leaves them as they are. A branch that is planned (a work item on it) clears the line by itself.',
  'fixed-no-fix-commit': 'The fix commit is how the confirmed files are found.',
  'commits-not-seen': 'A commit names work the tracker was never told about. Create the work item with the command shown, or fix the trailer; nothing is created from commit text.',
  'malformed-trailers': 'A history is not rewritten: the line stays, and the next commit is written right.',
  'rule-start-problem': 'The tracker could not read where the commit rule starts (the marker file or the commit the project profile names), so the lists that need the rule start cannot be trusted.',
  'refused-paths': 'Paths the tracker will not follow (absolute, with .., or inside .git).',
  'no-picture': 'The agent who next reproduces one adds it; the bugs that hold a release get theirs in the release pass.',
  'bugs-folder-missing': 'The bug files are read from sources.bugs.path of the project profile (default .dragsilk/bugs) in every checkout; no checkout has that folder. Fix the path, or add the folder with a bug file; until then no bug is marked gone.',
  'bulk-fix': 'A commit that touches that many files says little about one bug.',
  'fix-other-files': 'Information only: it may be a fix to another file, or the wrong bug in the trailer.',
  'commit-date-out-of-range': 'Information only: the commit is kept, with no date.',
  'bulk-bug-import': 'Information only: bugs first committed in one import have an observed-at commit that may be newer than the bug.',
  'judgement-repo-missing': 'A judgement is kept when its repository goes: configure the repository again, or remove the judgement.',
  'judgement-target-missing': 'A judgement is kept when its target goes: the page lists it so you can re-point or remove it.',
  'features-manifest-invalid': 'The tracker keeps what it last imported until the manifest is fixed; the line names where, never the file text.',
  'features-manifest-stale': 'Information only: run the project\'s converter (or commit its new manifest) and sync again.',
  'feature-docs-unmapped': 'The manifest is the only copy: the page cannot edit it.',
  'feature-no-help-page': 'The manifest is the only copy: the page cannot edit it.',
  'feature-pattern-no-file': 'Fix the pattern in the manifest; the next sync clears it.',
  'domain-one-feature': 'Information: the tracker reads domain names as the manifest has them and does not tidy them.',
  'research-location-gone': 'The research file is not where the tracker last saw it: restore the folder, or mark the note replaced.',
  'research-location-unreadable': 'Information only: the page does not read a repository file outside the research folder or one whose name is on the deny list. Put the note in the research folder, add a record for it, and mark this one replaced.',
  'research-not-shown': 'Information only: the import kept this research record but not the text of its README (it looks like it holds a secret, its name is on the deny list, or it is not a plain text file). Run dragsilk research check to see the rule and line; remove the secret from the file or leave it.',
  'research-front-matter-ids': 'The note names an id the tracker does not know: fix the id in the note.',
  'research-unattached': 'Information only: a note that is about nothing is hard to find from a feature or a bug.',
};
export const DEFAULT_WHY = 'Run the command shown on the line; the next sync checks it.';

export interface DoctorEnv {
  app: App;
  tx: Tx;
  /** The structure-start commit of any repository that has one, or null. */
  ruleStart: string | null;
}

export type DoctorListMaker = (e: DoctorEnv) => Promise<(Omit<DoctorListOut, 'count' | 'why'> & { total?: number }) | null>;

export { registerDoctorList };

/** The lists of the owners' files, in the position each had in the old single list (so the order of the answer is the same). */
async function makers(e: DoctorEnv): Promise<Made[]> {
  const out: Made[] = [];
  for (const { m } of [...core].sort((a, b) => a.pos - b.pos)) {
    const l = await m(e);
    if (l) out.push(l);
  }
  return out;
}

/**
 * The lists that encode HOW a team moves its work (a stage or an item status to set by hand once git shows it done), not a fault in the records:
 * for information only unless the settings name them in `doctor_strict`. The line still says the command that clears it.
 */
export const PROCESS_LISTS: readonly string[] = ['work-merged-stage-behind', 'item-all-work-done'];

/** The line for a `doctor_strict` key that is not a process list (it names the key and the allowed ones), or null. */
export function doctorStrictProblem(strict: readonly string[] | undefined): string | null {
  const unknown = (strict ?? []).find((k) => !PROCESS_LISTS.includes(k));
  return unknown === undefined ? null : `doctor_strict in the settings: "${unknown.slice(0, 60)}" is not a process list (allowed: ${PROCESS_LISTS.join(', ')})`;
}

/** The line for a `doctor_off` key that is not a doctor list (it names the key and the known keys), or null. Checked when the server starts and again on each doctor call. */
export function doctorOffProblem(off: readonly string[] | undefined, alsoKnown: readonly string[] = []): string | null {
  const known = new Set([...Object.keys(DOCTOR_WHY), ...alsoKnown]);
  const unknown = (off ?? []).find((k) => !known.has(k));
  return unknown === undefined ? null : `doctor_off in the settings: "${unknown.slice(0, 60)}" is not a doctor list (known: ${[...known].sort().join(', ')})`;
}

export async function buildDoctor(app: App): Promise<DoctorOut> {
  return read(app, async (tx) => {
    const rule: Row | null = await tx.one(`MATCH (r:Repository) WHERE r.ruleStart IS NOT NULL RETURN r.ruleStart AS s ORDER BY r.name LIMIT 1`);
    const ruleStart = typeof rule?.['s'] === 'string' ? rule['s'] : null;
    const env: DoctorEnv = { app, tx, ruleStart };
    const lists = await makers(env);
    for (const m of extra) {
      const l = await m(env);
      if (l) lists.push(l);
    }
    // doctor_off (installation settings): lists neither shown nor counted; an unknown key is an error that lists the known ones
    const off = new Set(app.config.doctor_off ?? []);
    const wrong = doctorOffProblem([...off], lists.map((l) => l.key));
    if (wrong !== null) return bad(wrong);
    const wrongStrict = doctorStrictProblem(app.config.doctor_strict);
    if (wrongStrict !== null) return bad(wrongStrict);
    const strict = new Set(app.config.doctor_strict ?? []);
    const done: DoctorListOut[] = lists.filter((l) => !off.has(l.key)).map((l) => ({ key: l.key, title: l.title, information: l.information || (PROCESS_LISTS.includes(l.key) && !strict.has(l.key)), beforeRule: l.beforeRule, why: DOCTOR_WHY[l.key] ?? DEFAULT_WHY, count: l.total ?? l.lines.length, lines: l.lines }));
    const total = done.filter((l) => !l.information).reduce((n, l) => n + l.count, 0);
    const pre = await tx.one(`MATCH (r:Repository) WHERE r.preRuleCount IS NOT NULL RETURN sum(r.preRuleCount) AS n, collect(r.preRuleSample) AS samples`);
    const sample: DoctorLineOut[] = [];
    for (const raw of (pre?.['samples'] as unknown[] | undefined) ?? []) {
      try {
        const p = JSON.parse(str(raw)) as { sha?: unknown; subject?: unknown }[];
        for (const c of p) if (sample.length < MAX_LINES) sample.push({ id: short(c.sha), text: `${short(c.sha)} ${str(c.subject)}`, command: null });
      } catch {
        /* a sample that does not parse is left out; the count stands */
      }
    }
    return { exitCode: total > 0 ? 5 : 0, total, ruleStart, beforeRuleCommits: Number(pre?.['n'] ?? 0), beforeRuleSample: sample, lists: done };
  });
}

DOCTOR_WHY['work-slug-invalid'] = 'Only a plain slug becomes a work item; the tracker never makes one from text it cannot trust.';
DOCTOR_WHY['work-from-commit'] = 'Information only: the commit named this work and nobody had told the tracker. Link it to an item or claim it.';
DOCTOR_WHY['model-unknown'] = 'The server writes only what src/model/model.ts declares; something else in the database came from outside it (a hand edit, an old version).';
DOCTOR_WHY['project-rules'] = 'A record reaches its project through one of five kinds, and four rules keep that answer single (docs/protocol.md, Projects and release names).';
DOCTOR_WHY['no-summary'] = 'A neighbour shows this line; with none it shows the title. Information until the old records are filled in.';
DOCTOR_WHY['summary-rules'] = 'A summary is one line of at most 240 characters that says more than the title; a context has both parts and at most 900 characters.';
DOCTOR_WHY['decision-context-parts'] = 'Information only: a decision written before the two parts existed keeps its text.';
