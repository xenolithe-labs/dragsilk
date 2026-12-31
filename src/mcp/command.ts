// `dragsilk mcp` (later `dragsilk mcp`): the MCP server of I-116 on stdio. Stdout is the protocol channel: everything
// for a person goes to stderr. It finds the local tracker server as `dragsilk` does and calls it over HTTP only.
import { randomUUID } from 'node:crypto';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { findServer } from '../cli/client.ts';
import { tracker } from '../client/tracker.gen.ts';
import type { TrackerConfig } from '../config.ts';
import { programRunner } from './execute.ts';
import { createMcpServer, DEFAULT_MCP_OUTPUT_MAX_CHARS } from './server.ts';
import { SESSION_RE, withSession } from './session.ts';

export interface McpCommand {
  config: TrackerConfig;
  /** DRAGSILK_URL, or null to look on the configured port and up, as `dragsilk` does. */
  url: string | null;
  port: number;
  /** The id of this data home (homeIdOf): only a server of the same data home is used, as `dragsilk` does. */
  homeId: string;
  /** The agent name every write is recorded with (--agent, else DRAGSILK_BY, else "agent", as `dragsilk`). */
  by: string;
  /** The session of I-120 (--session, else DRAGSILK_SESSION), or null. */
  session: string | null;
}

/** Serve until the client closes stdin. Throws (before serving) when the switch is off or an argument is wrong. */
export async function runMcp(o: McpCommand): Promise<void> {
  if (o.config.mcp_enabled === false) throw new Error('the MCP server is switched off (setting mcp_enabled: false)');
  if (o.session !== null && !SESSION_RE.test(o.session)) throw new Error('the session id must be 1 to 128 letters, digits and . _ : -');
  const found = await findServer(o.url, { homeId: o.homeId, firstPort: o.port });
  // a server of another data home is never used: its records are not this installation's (homes-isolated F-1)
  if (found.warning !== null) throw new Error(`${found.warning}; the MCP server does not serve another data home's tracker`);
  if (found.base === null || !found.answered) throw new Error(`the tracker is not reachable (${found.reason ?? (o.url !== null ? `nothing answers at ${o.url}` : 'the tracker did not answer')}). Start it with: pnpm start`);
  const base = found.base;
  const run = `mcp-${randomUUID().slice(0, 8)}`;
  const client = tracker({ by: o.by, url: base, run, ...(o.config.mcp_list_default !== undefined ? { listDefault: o.config.mcp_list_default } : {}), ...(o.config.mcp_list_max !== undefined ? { listMax: o.config.mcp_list_max } : {}), ...(o.session !== null ? { fetch: withSession(globalThis.fetch, base, o.session, o.by.trim()) } : {}) });
  const server = createMcpServer({ client, maxChars: o.config.mcp_output_max_chars ?? DEFAULT_MCP_OUTPUT_MAX_CHARS, runner: programRunner(o.config) });
  const closed = new Promise<void>((resolve) => {
    server.server.onclose = () => resolve();
  });
  await server.connect(new StdioServerTransport());
  process.stderr.write(`dragsilk mcp: serving on stdio as ${o.by} (run ${run}${o.session !== null ? `, session ${o.session}` : ''}); tracker at ${base}\n`);
  await closed;
}
