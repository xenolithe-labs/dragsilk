// The commit message rule of a repository (the commit contract of its project, src/profile/contract.ts): a subject `type(scope): summary` or
// `type: summary`, and the work trailer (`Work: <slug>` by default) in the LAST paragraph, which is the only place git's `%(trailers)` (and so
// the tracker's sync) reads it from. A commit was invisible to the tracker when the trailer was in an earlier paragraph. Pure: no git, no disk.
// The hook is scripts/git-hooks/commit-msg, which runs scripts/commit-msg-check.ts, which calls this.
import { DEFAULT_CONTRACT, type CommitContract } from '../profile/contract.ts';

/** What the message check needs of a contract. */
export type MessageContract = Pick<CommitContract, 'workTrailer' | 'issueTrailer' | 'workSlug'>;

/** `type: summary` or `type(scope): summary` (a `!` before the colon marks a breaking change). */
export const SUBJECT_RE = /^[a-z][a-z0-9-]*(\([a-z0-9][a-z0-9._/,-]*\))?!?: \S/;
/** The subjects git writes for commits that are folded away before a push (`git commit --fixup`, `--squash`): they carry no work item of their own. */
export const FOLDED_RE = /^(fixup|squash|amend)! \S/;
/** `git revert` writes `Revert "<old subject>"`: allowed, and it still needs `Work:`. */
export const REVERT_RE = /^Revert ".+"$/;
/** A trailer line as git reads it (`Key: value`); a continuation line starts with whitespace. */
const TRAILER_LINE = /^[A-Za-z][A-Za-z0-9-]*:[ \t]*\S/;
/** The tracker's own exports (`records: graph export ...`) carry no work item. */
export const EXEMPT_PREFIX = 'records:';

export type CommitMessageProblem =
  | { code: 'empty'; why: string }
  | { code: 'subject'; why: string }
  | { code: 'work-missing'; why: string }
  | { code: 'work-not-last'; why: string }
  | { code: 'work-not-trailer'; why: string }
  | { code: 'work-malformed'; why: string }
  | { code: 'work-twice'; why: string };

export interface CommitMessageResult {
  ok: boolean;
  exempt: boolean;
  problems: CommitMessageProblem[];
}

/** What git leaves after its own cleanup: no comment lines, nothing after a scissors line, no trailing blanks. */
export function cleanMessage(raw: string): string {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const cut = lines.findIndex((l) => /^# -{10,} >8 -{10,}$/.test(l));
  const kept = (cut === -1 ? lines : lines.slice(0, cut)).filter((l) => !l.startsWith('#')).map((l) => l.replace(/\s+$/, ''));
  while (kept.length > 0 && kept[0] === '') kept.shift();
  while (kept.length > 0 && kept[kept.length - 1] === '') kept.pop();
  return kept.join('\n');
}

/** The paragraphs of a cleaned message: runs of lines between blank lines. The subject is the first line of the first one. */
export function paragraphs(clean: string): string[][] {
  const out: string[][] = [];
  let cur: string[] = [];
  for (const line of clean.split('\n')) {
    if (line.trim() === '') {
      if (cur.length > 0) out.push(cur);
      cur = [];
    } else cur.push(line);
  }
  if (cur.length > 0) out.push(cur);
  return out;
}

export function checkCommitMessage(raw: string, contract: MessageContract = DEFAULT_CONTRACT): CommitMessageResult {
  const W = contract.workTrailer;
  const WORK_LINE = new RegExp(`^${W.replace(/[^A-Za-z-]/g, '')}:\\s*(.*)$`);
  const clean = cleanMessage(raw);
  if (clean === '') return { ok: false, exempt: false, problems: [{ code: 'empty', why: 'the message is empty' }] };
  const paras = paragraphs(clean);
  const subject = paras[0]![0]!;
  if (subject.startsWith(EXEMPT_PREFIX) || FOLDED_RE.test(subject)) return { ok: true, exempt: true, problems: [] };
  const problems: CommitMessageProblem[] = [];
  if (/^Merge /.test(subject)) problems.push({ code: 'subject', why: `git's own "Merge ..." first line is refused: write the merge message yourself, for example git merge -m "merge: <what>" -m "Work: <slug>" <branch> (or git commit after a stopped merge, with a message in the right form)` });
  else if (!SUBJECT_RE.test(subject) && !REVERT_RE.test(subject)) problems.push({ code: 'subject', why: `the first line "${subject.slice(0, 80)}" is not "type(scope): summary" or "type: summary"` });

  // The work trailer is searched in every paragraph after the subject line (the subject line itself is never a trailer).
  const found: { para: number; value: string }[] = [];
  paras.forEach((p, i) => {
    p.forEach((line, j) => {
      if (i === 0 && j === 0) return;
      const m = WORK_LINE.exec(line);
      if (m) found.push({ para: i, value: (m[1] ?? '').trim() });
    });
  });
  const last = paras.length - 1;
  const inLast = last > 0 ? found.filter((f) => f.para === last) : [];
  if (inLast.length > 1) problems.push({ code: 'work-twice', why: `there is more than one ${W}: line in the last paragraph; a commit names one work item` });
  else if (inLast.length === 0) {
    if (found.length > 0 && last > 0) problems.push({ code: 'work-not-last', why: `${W}: is not in the last paragraph: a blank line between "${W}:" and a trailer line after it makes ${W}: not last, and the tracker reads only the last paragraph` });
    else if (found.length > 0) problems.push({ code: 'work-missing', why: `${W}: sits in the same paragraph as the first line; leave a blank line after the first line, then put ${W}: in the last paragraph` });
    else problems.push({ code: 'work-missing', why: `there is no "${W}: <slug>" line in the last paragraph` });
  } else if (!paras[last]!.every((l, i) => (i === 0 ? TRAILER_LINE.test(l) : TRAILER_LINE.test(l) || /^[ \t]+\S/.test(l)))) {
    problems.push({ code: 'work-not-trailer', why: `the last paragraph is not a trailer block: it has prose lines, and git reads ${W}: as a trailer only when every line of that paragraph is a trailer line (Key: value). Put ${W}: and the other trailers in a paragraph of their own at the end` });
  } else if (!contract.workSlug.test(inLast[0]!.value)) problems.push({ code: 'work-malformed', why: `"${W}: ${inLast[0]!.value.slice(0, 40)}" is not a work slug (lowercase letters, digits and dashes)` });
  return { ok: problems.length === 0, exempt: false, problems };
}

/** The plain refusal: what is wrong, and the right form. */
export function refusalText(r: CommitMessageResult, contract: MessageContract = DEFAULT_CONTRACT): string {
  return [
    'commit refused: the message does not follow this repository\'s rule.',
    ...r.problems.map((p) => `  - ${p.why}`),
    '',
    `The right form (${contract.workTrailer}: in the LAST paragraph, no blank line between it and the trailer lines after it):`,
    '',
    '  feat(scope): what the commit does in one line',
    '',
    '  Optional longer words.',
    '',
    `  ${contract.workTrailer}: <work-slug>`,
    `  ${contract.issueTrailer}: <bug id>      (only when the commit is about a bug)`,
    '',
    'The tracker\'s own exports ("records: ...") are exempt. Merge commits follow the same rule ("merge: <what>").',
  ].join('\n');
}
