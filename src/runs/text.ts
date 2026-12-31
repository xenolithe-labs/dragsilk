// Text from a run record is hostile data: it is cut BEFORE any pattern runs on it, cleaned of control and direction characters, and
// redacted (test knowledge, design 2.4). The patterns are linear on the bounded input: nothing here can take longer for a longer file.
import { createHash } from 'node:crypto';

export const ERROR_MAX = 300;
/** An error message is cut to this many characters before anything is looked for in it (the first line of it is what is kept). */
export const ERROR_INPUT_MAX = 4096;
const ANSI = /\u001b\[[0-9;?]{0,40}[ -/]{0,10}[@-~]/g;
// C0 except tab and newline, DEL, C1 (U+0080 to U+009F), line and paragraph separators, and the direction characters
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const REDACTED = '[redacted]';
const KEYS = '(?:proxy-)?authorization|x-api-key|api[-_]?key|(?:access|refresh|id)[-_]?token|token|passwd|password|secret|cookie|set-cookie|session(?:id)?';

/** Strip escape sequences, control and direction characters; keep tab and newline. The input is cut first. */
export const plainText = (s: string, cap = 100_000): string => (s.length > cap ? s.slice(0, cap) : s).replace(ANSI, '').replace(CONTROL, '');

/** The first line of an error text with secrets and home folders replaced, at most `max` characters. */
export function errorLine(message: unknown, max = ERROR_MAX): string {
  let s = plainText(typeof message === 'string' ? message.slice(0, ERROR_INPUT_MAX) : '', ERROR_INPUT_MAX);
  const first = s.split('\n').find((l) => l.trim() !== '') ?? '';
  s = first.trim();
  // a value is redacted when it follows a key AND a separator (`token=abc`, `Authorization: x`), or when it follows a secret word and looks like a
  // value (has a digit, or is 16 characters or more): "token expired" and "session expired after 30m" stay as they are. Idempotent: running it
  // again on its own result changes nothing.
  s = s
    .replace(/\bBearer\s{1,3}(?!\[redacted\])\S{1,300}/gi, `Bearer ${REDACTED}`)
    .replace(/\b([a-z][a-z0-9+.-]{0,30}:\/\/)(?!\[redacted\]@)[^\s@]{0,200}@/gi, `$1${REDACTED}@`)
    .replace(new RegExp(`\\b(${KEYS})\\b(\\s{0,3}[:=]\\s{0,3})(?!\\[redacted\\](?:\\s|$))\\S{1,200}`, 'gi'), `$1$2${REDACTED}`)
    .replace(new RegExp(`\\b(${KEYS})\\b(\\s{1,3})((?=\\S{0,200}\\d)\\S{1,200}|\\S{16,200})`, 'gi'), (m, k: string, sp: string, v: string) => (v === REDACTED ? m : `${k}${sp}${REDACTED}`))
    .replace(/[A-Za-z0-9+/=_-]{40,}/g, REDACTED)
    .replace(/\/(Users|home)\/(?!<user>)[^/\s"'<\[]{1,100}/g, '/$1/<user>');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** A short plain text field (a title, a reason): cut, cleaned, one line, cut again. */
export function shortText(v: unknown, max: number): string {
  const s = plainText(typeof v === 'string' ? v.slice(0, max * 4 + 16) : '', max * 4 + 16).replace(/\s*\n\s*/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** The error with numbers, hashes and durations blanked: two sightings of one failure give one text. */
const normalise = (s: string): string =>
  s
    .replace(/0x[0-9a-f]+/gi, '#')
    .replace(/\b[0-9a-f]{7,}\b/gi, '#')
    .replace(/\d+(?:\.\d+)?(?:ms|s|px|%)?/g, '#');

/** The signature of a failure: a hash of the test's file and the normalised error line (16 hex characters). */
export const signatureOf = (file: string, line: string): string => createHash('sha1').update(`${file}\u0000${normalise(line)}`).digest('hex').slice(0, 16);

export const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
