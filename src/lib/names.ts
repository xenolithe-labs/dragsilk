// Names that only the owner may have. An agent called "owner..." would look like the owner in the history, so no
// agent name may start with it (the check is on the name as typed, case does not matter, leading spaces are ignored).
export const looksLikeOwner = (name: string): boolean => /^\s*owner/i.test(name);

export const OWNER_NAME_MESSAGE = 'an agent name must not start with "owner": that name is the owner\'s own. Use your own agent name (for example the work slug\'s agent).';

/** The one `by` the CLI may send for an answer the owner gave in a comment (PROTOCOL.md promises this path). */
export const OWNER_BY_COMMENT = 'owner, by comment';
