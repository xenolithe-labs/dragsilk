// The help text of `dragsilk` is a list of command lines: a line that starts (after two spaces) with a command word begins that
// command's entry, and the lines after it that do not (an indented continuation, a note in brackets) belong to it.
// `dragsilk help <command>` and `dragsilk <command> --help` print one entry; the tests read the list of commands from the same text.

const COMMAND_LINE = /^ {2}([a-z][a-z0-9-]*)(?=\s|$)/;

/** The entries of the help, by command word, in the order of the text. A command with several lines (`list`, `new`) has them all. */
export function helpEntries(usage: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let current: string | null = null;
  for (const line of usage.split('\n')) {
    const m = COMMAND_LINE.exec(line);
    if (m) {
      current = m[1]!;
      out.set(current, [...(out.get(current) ?? []), line]);
    } else if (current !== null && /^ {3,}\S/.test(line)) out.get(current)!.push(line);
    else current = null;
  }
  return out;
}

/** The command words of the help. */
export const commandWords = (usage: string): string[] => [...helpEntries(usage).keys()];

/** The lines of one command, or null when the help has no such command. */
export function helpOf(usage: string, command: string): string | null {
  const lines = helpEntries(usage).get(command);
  return lines === undefined ? null : lines.join('\n');
}

/** Edit distance between two short words (insertions, deletions, substitutions). */
export function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length]!;
}

/** The closest words to `word` among `known` (at most `n`): nearest first, a word that starts with the typed one counts as near, ties in the order of the list. */
export function closestWords(word: string, known: readonly string[], n = 3): string[] {
  const score = (k: string): number => (k.startsWith(word) || word.startsWith(k) ? 0 : editDistance(word, k));
  return known
    .map((k, i) => ({ k, s: score(k), i }))
    .sort((x, y) => x.s - y.s || x.i - y.i)
    .slice(0, n)
    .map((x) => x.k);
}

/** The one-line answer to an unknown command: its name, the three closest commands, and where the whole help is. */
export function unknownCommandText(usage: string, cmd: string): string {
  const close = closestWords(cmd.toLowerCase(), [...commandWords(usage).filter((w) => !/^migrate|^import-seed$/.test(w)), 'help']);
  return `unknown command "${cmd}". Closest: ${close.join(', ')}. Run \`dragsilk help\` for the list.`;
}
