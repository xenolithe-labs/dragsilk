// Strings that come from git, from a bug file, from the registry or from a person are hostile data. This file is where
// they are checked before they go anywhere: onto a command line, into a Cypher parameter, onto the page. Pure.
import { SHA_RE } from './patterns.ts';
import { HAS_INVISIBLE, shownText } from '../lib/shown-text.ts';

/** The file-key rules (design note 2): repo-relative, `/`-separated, no `..`, no leading `/`, no backslash, no NUL or other control character, not under `.git/`. */
export const MAX_PATH = 1024;

/** Bidirectional marks, embeddings, overrides and isolates: text that is shown in another order than it is stored (M3). */
export const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
/** Control characters and the bidirectional overrides that make a name read differently from what it is. */
const DISPLAY_STRIP = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g;

/** Why a path is not a file key, or null when it is one. A folder key ends in `/` (`folder: true`). */
export function pathProblem(path: unknown, folder = false): string | null {
  if (typeof path !== 'string' || path === '') return 'is empty';
  if (path.length > MAX_PATH) return `is longer than ${MAX_PATH} characters`;
  if (CONTROL.test(path)) return 'has a control character';
  if (BIDI.test(path)) return 'has a text direction character';
  if (HAS_INVISIBLE.test(path)) return 'has an invisible character';
  if (path.includes('\\')) return 'has a backslash';
  if (path.startsWith('/')) return 'is absolute';
  if (/^[A-Za-z]:/.test(path)) return 'starts with a drive letter';
  const body = folder ? (path.endsWith('/') ? path.slice(0, -1) : null) : path;
  if (body === null) return 'is a folder path and must end with /';
  if (!folder && path.endsWith('/')) return 'ends with /';
  if (body === '') return 'is empty';
  for (const seg of body.split('/')) {
    if (seg === '') return 'has an empty part (//)';
    if (seg === '..') return 'has a .. part';
    if (seg === '.') return 'has a . part';
    if (seg.toLowerCase() === '.git') return 'is inside .git';
  }
  return null;
}

export const isFileKey = (p: unknown): p is string => pathProblem(p) === null;

/** Why a ref name (a branch, a tag) may not be handed to git, or null. A ref is only ever passed after `--end-of-options`. */
export function refProblem(ref: unknown): string | null {
  if (typeof ref !== 'string' || ref === '') return 'is empty';
  if (ref.length > 255) return 'is longer than 255 characters';
  if (ref.startsWith('-')) return 'starts with a dash';
  if (CONTROL.test(ref)) return 'has a control character';
  if (HAS_INVISIBLE.test(ref)) return 'has an invisible character';
  if (ref.includes('..') || ref.includes('@{') || ref.endsWith('.') || ref.endsWith('/') || ref.startsWith('/') || ref.endsWith('.lock')) return 'is not a name git would accept';
  if (!/^[A-Za-z0-9._/+@#=%,-]+$/.test(ref)) return 'has a character a branch or tag name does not need here';
  return null;
}

export const isSafeRef = (r: unknown): r is string => refProblem(r) === null;

/** A full commit id as git prints it. */
export const isFullSha = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{40}$/.test(s);
export const isShaLike = (s: unknown): s is string => typeof s === 'string' && SHA_RE.test(s);

/** Text from git for display or storage: control characters and direction overrides out, newlines become a space, cut at `max`. */
export function clean(s: unknown, max: number): string {
  const raw = typeof s === 'string' ? s : s == null ? '' : String(s);
  // bound the input before any regex (every step below is linear in what is left, H1), then strip, then cut: stripping after the cut
  // let a run of hidden characters at the start eat the visible text (security review 2, R1). Never end on half a surrogate pair.
  const LIMIT = 65536;
  const text = raw.length > LIMIT ? raw.slice(0, /[\ud800-\udbff]/.test(raw[LIMIT - 1]!) ? LIMIT - 1 : LIMIT) : raw;
  const flat = shownText(text).replace(/[\r\n\u2028\u2029]+/g, ' ').replace(DISPLAY_STRIP, '').replace(/ {2,}/g, ' ').trim();
  if (flat.length <= max) return flat;
  let end = Math.max(0, max - 1);
  const last = flat.charCodeAt(end - 1);
  if (end > 0 && last >= 0xd800 && last <= 0xdbff) end--;
  return `${flat.slice(0, end)}…`;
}

/** Cut a long value for an error message without keeping control characters. */
export const shown = (s: unknown, max = 80): string => clean(s, max);

/** One argument of a command line the tracker prints for a person or an agent to run (doctor "clear it with"): single quotes, `'` as `'\''` (L7). */
export const shq = (s: unknown): string => `'${String(s ?? '').replace(/'/g, `'\\''`)}'`;

/** Characters a shell treats as more than a name; an area (a folder) with one is refused (L7). */
export const SHELL_META = /[\s;&|`$<>()\\'"*?!{}[\]#~^]/;
