// Plain-text helpers of the page, with no React and no browser calls, so a unit test can read them (test/web-plain.test.ts).

import { shownText } from '../../src/lib/shown-text.ts';

/** Strip control, bidirectional and zero-width characters from text that came from a file or the registry. The ONE function the server's read gate judges and serves
 *  (src/lib/shown-text.ts): what the page draws is what the gate judged, and test/shown-text.test.ts fails when the two drift. */
export const cleanText = shownText;

/** Summary text as plain words (C3c): a research summary is plain text, so a markdown marker the writer typed is not shown: no list marker at the
 *  start of a line, no [text](link) (the text stays), no heading, quote, emphasis or code marks. Line breaks become spaces. */
export function plainText(raw: string | null | undefined): string {
  const inline = (t: string): string =>
    t
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/<(https?:[^>\s]+)>/g, '$1')
      .replace(/(\*\*|__)(.+?)\1/g, '$2')
      .replace(/(^|[\s(])([*_])([^*_\n]+)\2(?=[\s).,;:!?]|$)/g, '$1$3')
      .replace(/`([^`]+)`/g, '$1')
      .trim();
  const out: string[] = [];
  let text = cleanText(raw ?? '');
  // a list the server kept on one line ("- a - b - c") is read as the list it was
  if (!/\n/.test(text) && /^\s*[-*+]\s+\S/.test(text) && / [-*+] \S/.test(text)) text = text.replace(/^\s*[-*+]\s+/, '- ').replace(/ [-*+] (?=\S)/g, '\n- ');
  for (const line of text.split(/\r?\n/)) {
    const item = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    const t = inline(item ? item[1]! : line.replace(/^\s{0,3}#{1,6}\s+/, '').replace(/^\s*>\s?/, ''));
    if (t) out.push(item && !/[.;:!?]$/.test(t) ? `${t};` : t);
  }
  return out.join(' ').replace(/;$/, '.');
}
/** A group tag as the boards write it: "Feature", "Bug". */
export const capital = (s: string): string => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/**
 * The day of a research note in the reader's own time (G12). A bare date (2026-12-26) is that day, and so is a date at UTC midnight
 * (2026-12-26T00:00:00Z: the way a date without a time is stored); any other moment is shown in local time.
 */
export const dayWord = (iso: string | null | undefined): string => {
  if (!iso) return '';
  const bare = /^(\d{4})-(\d{2})-(\d{2})(?:T00:00:00(?:\.0+)?Z)?$/.exec(iso.trim());
  if (bare) return `${Number(bare[3])} ${MON[Number(bare[2]) - 1] ?? ''}`.trim();
  const d = new Date(iso);
  return !Number.isNaN(d.getTime()) ? `${d.getDate()} ${MON[d.getMonth()]}` : '';
};
