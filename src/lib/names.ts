// Names that only the owner may have. An agent called "owner..." would look like the owner in the history, so no
// agent name may start with it. The check is on the trimmed, lower-cased name.
export const looksLikeOwner = (name: string): boolean => name.trim().toLowerCase().startsWith('owner');

export const OWNER_NAME_MESSAGE = 'an agent name must not start with "owner": that name is the owner\'s own. Use your own agent name (for example the work slug\'s agent).';

/** The longest agent name. */
export const AGENT_NAME_MAX = 120;

const PRINTABLE_ASCII = /^[\u0020-\u007e]*$/;

/**
 * The one rule of an agent name, for every place a name enters (`--agent`, DRAGSILK_BY, the `caller.by` of every write, a line
 * of the outbox, a claim, the per-call name of the MCP tools, the typed client): 1 to 120 characters, printable ASCII only
 * (U+0020 to U+007E), no space at the start or the end. Anything else is refused, so a name cannot hide a character (a Cyrillic
 * letter that looks like a Latin one, a zero-width space, a direction mark, a control character, a line break) and cannot pass as the
 * owner. This is the part that does not depend on who asks; `agentNameProblem` adds the reserved name. A message says which rule.
 */
export function agentNameFormatProblem(name: unknown): string | null {
  if (typeof name !== 'string' || name.trim() === '') return 'the agent name is empty: give your own agent name (1 to 120 printable ASCII characters)';
  if (name.length > AGENT_NAME_MAX) return `the agent name is longer than ${AGENT_NAME_MAX} characters`;
  if (!PRINTABLE_ASCII.test(name)) {
    const at = [...name].findIndex((c) => !PRINTABLE_ASCII.test(c));
    const c = [...name][at]!;
    return `the agent name may use printable ASCII characters only (U+0020 to U+007E); character ${at + 1} is U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;
  }
  if (name !== name.trim()) return 'the agent name must not start or end with a space';
  return null;
}

/** Why `name` is not an agent name, or null: the format rule above, then the reserved "owner" names. */
export function agentNameProblem(name: unknown): string | null {
  const format = agentNameFormatProblem(name);
  if (format !== null) return format;
  return looksLikeOwner(name as string) ? OWNER_NAME_MESSAGE : null;
}

/** The one `by` the CLI may send for an answer the owner gave in a comment (PROTOCOL.md promises this path). */
export const OWNER_BY_COMMENT = 'owner, by comment';
