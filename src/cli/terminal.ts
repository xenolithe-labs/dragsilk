// What the owner's terminal is shown (M3). Text from git, from a bug file, from a comment or from a path is data written
// by someone else: an escape sequence in it can set the window title, move the cursor or write the clipboard. One helper,
// installed once on stdout and stderr of `dragsilk`, so every printer is covered and a new one cannot forget.
import { BIDI } from '../git/safe.ts';

const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g; // everything but tab and newline
const BIDI_ALL = new RegExp(BIDI.source, 'g');

/** The text without control characters (ESC, BEL, C1 and DEL; tab and newline stay) and without direction characters. */
export const stripTerminal = (s: string): string => s.replace(CONTROLS, '').replace(BIDI_ALL, '');

/**
 * Text from outside, as one short line of plain characters: line breaks and tabs become spaces, control, escape and direction
 * characters are dropped, and it is cut to `max` characters (with a dot-dot-dot). For what is stored beside a call (the `command` of an outbox
 * line) and what the server prints about it.
 */
export function plainLine(s: string, max: number): string {
  const t = stripTerminal(s.replace(/[\n\r\t\u2028\u2029]/g, ' ')).replace(/ {2,}/g, ' ').trim();
  return t.length > max ? `${t.slice(0, Math.max(0, max - 3))}...` : t;
}

interface Writable {
  write: (chunk: string | Uint8Array, ...rest: never[]) => boolean;
}

/** Make `stream.write` strip every string it is given (binary chunks pass through: `dragsilk` writes none). */
export function guardOutput(stream: Writable): void {
  const raw = stream.write.bind(stream) as (chunk: string | Uint8Array, ...rest: unknown[]) => boolean;
  stream.write = ((chunk: string | Uint8Array, ...rest: unknown[]): boolean => raw(typeof chunk === 'string' ? stripTerminal(chunk) : chunk, ...rest)) as Writable['write'];
}
