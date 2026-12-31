// The two texts a record can carry (W210 a, W211 a).
//   summary  what the record is, at most 240 characters, one line: the line its neighbours borrow.
//   context  why the record exists, two parts, at most 900 characters:
//            "Where it comes from: … Why it matters: …"
// summarySource says who wrote the summary: person, agent or rule.
import { shownText } from './shown-text.ts';

export const SUMMARY_MAX = 240;
export const CONTEXT_MAX = 900;
export const SUMMARY_SOURCES = ['person', 'agent', 'rule'] as const;
export type SummarySource = (typeof SUMMARY_SOURCES)[number];
export const CONTEXT_FROM = 'Where it comes from:';
export const CONTEXT_WHY = 'Why it matters:';

const CONTROL = /[\u0000-\u001f\u007f\u2028\u2029]/;
const squash = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** What is wrong with a summary for a record with this title, or null. */
export function summaryProblem(text: string, title: string): string | null {
  const s = text.trim();
  if (!s) return 'a summary says what the record is, in a line: it must not be empty';
  if (CONTROL.test(s)) return 'a summary is one line of plain text (no new line or control characters)';
  if (s.length > SUMMARY_MAX) return `a summary is at most ${SUMMARY_MAX} characters (this one has ${s.length})`;
  const a = squash(s);
  const t = squash(title);
  if (t && (a === t || t.startsWith(a) || (a.startsWith(t) && a.length <= t.length + 3))) return 'a summary must say more than the title does (it repeats it)';
  return null;
}

/** What is wrong with a context, or null: both parts, in order, at most 900 characters, plain text. */
export function contextProblem(text: string): string | null {
  const s = text.trim();
  if (s.length > CONTEXT_MAX) return `a context is at most ${CONTEXT_MAX} characters (this one has ${s.length})`;
  // a context may run over lines but holds no control characters other than new line and tab
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029]/.test(s)) return 'a context is plain text (no control characters)';
  const from = s.indexOf(CONTEXT_FROM);
  const why = s.indexOf(CONTEXT_WHY);
  if (from < 0 || why < 0 || why < from) return `a context has two parts: "${CONTEXT_FROM} … ${CONTEXT_WHY} …"`;
  if (s.slice(from + CONTEXT_FROM.length, why).trim() === '' || s.slice(why + CONTEXT_WHY.length).trim() === '') return 'both parts of a context need words';
  return null;
}

/** A line of another record's text, made safe to show inside a page about this one: markup and control characters out, cut at the cap. */
export function cleanLine(text: string, max = SUMMARY_MAX): string {
  const s = shownText(text)
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    .replace(/`|\*\*|__/g, '')
    .replace(/(^|\s)[#>*]+\s?/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}
