// Round 5: the small pure functions of the context and the Summary field (no React, so the unit tests read them directly).
import { CONTEXT_FROM, CONTEXT_WHY, SUMMARY_MAX, summaryProblem } from '../../src/lib/summary.ts';

/** The two parts of a context, or null when it does not carry both markers (older free text). */
export function splitContext(text: string): { from: string; why: string } | null {
  const a = text.indexOf(CONTEXT_FROM);
  const b = text.indexOf(CONTEXT_WHY);
  if (a < 0 || b < a) return null;
  return { from: text.slice(a + CONTEXT_FROM.length, b).trim(), why: text.slice(b + CONTEXT_WHY.length).trim() };
}

/** The first letter in capitals (a part reads "you decided that…" after its label, and stands alone under it). */
export const capFirst = (t: string): string => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);

/** Where the sentences of `text` end: the index after the closing mark, for a full stop, "?" or "!" (with a closing bracket or quote) followed by white space and then a capital, a digit, a quote or a backtick; and at a blank line. "e.g. the" is not an end. */
export function sentenceEnds(text: string): number[] {
  const ends: number[] = [];
  const re = /[.!?]["')\]\u201d]*(?=\s+["'(`[\u201c]?[A-Z0-9])|\n\s*\n/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const at = m.index + m[0].length;
    // a blank line right after a sentence end is the same end
    if (ends.length > 0 && text.slice(ends[ends.length - 1], at).trim() === '') continue;
    ends.push(at);
  }
  return ends;
}

/** The fold rule of "Where it comes from" (round 5, review M1b): the part shows at most its first two sentences or 320 characters, whichever is shorter,
 *  always ending at a sentence end; the rest sits behind "Show all". A part of 320 characters or less never folds. When the first sentence alone is over 320 it is shown whole. */
export const FOLD_MAX = 320;
export function foldFirst(text: string): { head: string; cut: boolean } {
  const t = text.trim();
  if (t.length <= FOLD_MAX) return { head: t, cut: false };
  const ends = sentenceEnds(t).filter((e) => e < t.length);
  const two = ends[1] ?? ends[0];
  const pick = two !== undefined && t.slice(0, two).trim().length <= FOLD_MAX ? two : ends[0];
  if (pick === undefined) return { head: t, cut: false };
  return { head: t.slice(0, pick).trim(), cut: true };
}

/** `text` cut at a word at or before `max` characters, with an ellipsis. */
export function cutAtWord(text: string, max: number): { head: string; cut: boolean } {
  if (text.length <= max) return { head: text, cut: false };
  const sp = text.slice(0, max).lastIndexOf(' ');
  return { head: `${text.slice(0, sp > 0 ? sp : max).trimEnd()}…`, cut: true };
}

const NOUN: Record<string, [string, string]> = { work: ['work item', 'work items'] };
/** "1 item", "32 items", "3 work items". */
export const countOf = (n: number, kind: string): string => {
  const [one, many] = NOUN[kind] ?? [kind, `${kind}s`];
  return `${n} ${n === 1 ? one : many}`;
};

/** "Related (2)": the one line the neighbours fold into; a hub counts the links that point at it. */
export const relatedLabel = (b: { neighbours: unknown[]; hub: boolean; inboundTotal: number }): string => `Related (${b.neighbours.length + (b.hub ? b.inboundTotal : 0)})`;

/** Line breaks and runs of white space around them become one space. */
export const oneLine = (t: string): string => t.replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' ');

/** What is wrong with this summary, in words for a person; '' when it is fine. */
export function summaryRefusal(text: string, title: string): string {
  if (!text.trim()) return 'Say in one line what this is.';
  const p = summaryProblem(text, title);
  return p ? p.charAt(0).toUpperCase() + p.slice(1) : '';
}

export { SUMMARY_MAX };
