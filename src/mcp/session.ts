import { createHash } from 'node:crypto';

// The agent session of I-120 (branch oss/sessions-leases) on the writes of the MCP server. That branch adds
// `caller.session` to the schema; a server without it refuses the field. So the session is sent only when the server's
// own schema says CallerInput has it (asked once, by the standard introspection query), and never otherwise: on a server
// without sessions every write works as before. The typed client is not changed: this wraps the fetch it is given.

/** A session id as I-120 accepts it: 1 to 128 letters, digits and `. _ : -` (no `/`, so never a path). */
export const SESSION_RE = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * The session of one call. A session is one run of ONE agent (the server refuses a session id that another agent used), so
 * a call made as another agent than the entry's (a subagent, `as`) gets its own session under the host's: the host's id, a
 * dot, and the agent's name with every character a session id may not hold made a dash. Both are then on the record: the
 * Change belongs to the derived session, which belongs to the subagent, and its id starts with the host's session.
 */
export function sessionFor(session: string, entryBy: string, by: string): string {
  if (by === entryBy) return session;
  const slug = by.replace(/[^A-Za-z0-9._:-]/g, '-').replace(/^[^A-Za-z0-9]+/, '') || 'agent';
  const plain = `${session}.${slug}`;
  if (slug === by && plain.length <= 128) return plain;
  // two names that become one id ("a b" and "a-b") or one that is cut would share a session, and the server refuses a session that
  // belongs to another agent: a short hash of the name keeps them apart
  return `${plain.slice(0, 121)}-${createHash('sha256').update(by).digest('hex').slice(0, 6)}`;
}

const PROBE = '{ __type(name: "CallerInput") { inputFields { name } } }';

/** A fetch that adds `session` to `variables.caller` of every write, when the tracker at `url` knows the field. */
export function withSession(base: typeof fetch, url: string, session: string, entryBy?: string): typeof fetch {
  let known: boolean | null = null; // null: not asked yet, or the server did not answer (ask again next time)
  async function supported(): Promise<boolean> {
    if (known !== null) return known;
    try {
      const res = await base(`${url.replace(/\/+$/, '')}/graphql`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-dragsilk': '1' },
        body: JSON.stringify({ query: PROBE }),
        redirect: 'error',
      });
      const body = (await res.json()) as { data?: { __type?: { inputFields?: { name?: unknown }[] } | null } };
      known = Array.isArray(body.data?.__type?.inputFields) && body.data.__type.inputFields.some((f) => f.name === 'session');
      return known;
    } catch {
      return false;
    }
  }
  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (typeof init?.body === 'string' && init.body.includes('"caller"')) {
      const body = JSON.parse(init.body) as { variables?: { caller?: Record<string, unknown> } };
      if (body.variables?.caller && (await supported())) {
        const by = body.variables.caller['by'];
        body.variables.caller['session'] = entryBy !== undefined && typeof by === 'string' ? sessionFor(session, entryBy, by) : session;
        return base(input, { ...init, body: JSON.stringify(body) });
      }
    }
    return base(input, init);
  }) as typeof fetch;
}
