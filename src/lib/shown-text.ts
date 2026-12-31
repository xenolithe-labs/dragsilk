// THE TEXT A PAGE SHOWS (m2 of the third review). One function, used by the server (the read gate judges THIS text and serves THIS text,
// src/git/gated-read.ts) and by the page (web/src/plain.ts `cleanText`, which every text of a file or the registry goes through before it is
// drawn). Pure: no imports, so the page can take it from here.
//
// It removes what a reader does not see and a net that matches words must not be fooled by: control characters (C0 except tab, line feed
// and carriage return; DEL; C1), the soft hyphen, the Arabic letter mark, zero-width characters (U+200B to U+200D), the left-to-right and
// right-to-left marks, the bidirectional embeddings, overrides and isolates, the word joiner and the invisible operators (U+2060 to
// U+2064), the combining grapheme joiner, the byte order mark and the tag characters (U+E0000 to U+E007F). `pass<U+0001>word: V`
// is the text `password: V` on the screen; before this function the net saw the first and the page drew the second.
//
// What this costs the writer: a zero-width joiner (U+200D) inside an emoji sequence or a zero-width non-joiner (U+200C) inside a Persian
// or Indic word is removed too (the emoji of a sequence are drawn one after the other, a word loses its joiner). The brief for the gate
// named them: a label can be split by them.
//
// NOT done here, on purpose: Unicode compatibility folding (NFKC). It would turn `10²` into `102`, `…` into `...` and `½` into `1⁄2` in
// a research note. The gate judges an NFKC copy of this text as well (src/lib/read-gate.ts `gateText`), so a fullwidth `ｐａｓｓｗｏｒｄ：` is
// found, and serves this text.

/**
 * Everything a reader does not see, by Unicode property and not by a list (security review 2, R1: a hand list missed the variation selectors
 * U+FE00-FE0F and U+E0100-E01EF, the Hangul and Khmer fillers, U+180B-180F, U+206A-206F ...): Default_Ignorable_Code_Point, the format
 * characters (Cf) and the control characters (Cc), except tab, line feed and carriage return. The spaces (NBSP, U+2000-200A, U+3000 ...)
 * are visible and stay. U+2800 (the blank braille pattern) is added by hand: it draws as nothing and no property says so.
 */
export const INVISIBLE_CHARS = /(?![\t\n\r])[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\u2800]/gu;
/** The same set without the `g` flag: for `.test()` (a global regex keeps a position between calls). */
export const HAS_INVISIBLE = new RegExp(INVISIBLE_CHARS.source, 'u');

/** The text as a page draws it: the invisible characters of the set above removed. Idempotent. */
export const shownText = (s: string): string => s.replace(INVISIBLE_CHARS, '');
