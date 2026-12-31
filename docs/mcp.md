# Use Dragsilk from an MCP client

`dragsilk mcp` is an MCP server on stdio. An agent host that speaks the Model Context Protocol can read and write your tracker without a shell. It runs on the same computer as the Dragsilk server, talks to it over its local HTTP API, and never opens the database itself.

Check first: the server is running, and `dragsilk info` works in a terminal.

## Start it

```sh
dragsilk mcp --agent my-agent
```

An MCP client starts this command itself. It prints one line on stderr (stdout is the protocol channel) and then serves until the client closes stdin:

```text
dragsilk mcp: serving on stdio as my-agent (run mcp-82475a05); tracker at http://127.0.0.1:4600
```

| Flag | Meaning |
| --- | --- |
| `--agent <name>` | The name every write is recorded with. Else `DRAGSILK_BY`, else `agent`. Use the agent's own name: a name that starts with `owner` is refused (`"owner" is the owner's name. Use your own agent name.`). |
| `--session <id>` | Ties the writes to one agent session (1 to 128 letters, digits and `. _ : -`). Else `DRAGSILK_SESSION`. See [sessions and leases](protocol.md#sessions-and-leases). |

It finds the server the way `dragsilk` does: `DRAGSILK_URL`, else the server of your own data home on port 4600 to 4610. It uses `DRAGSILK_HOME` to know which data home that is, so set it in the client's entry if you do not use the default.

## Add it to your agent's configuration

Most MCP clients take a list of servers, each with a command to start. In the common `mcpServers` form:

```json
{
  "mcpServers": {
    "dragsilk": {
      "command": "node",
      "args": ["/path/to/dragsilk/bin/dragsilk.ts", "mcp", "--agent", "my-agent"],
      "env": { "DRAGSILK_HOME": "/home/you/.dragsilk" }
    }
  }
}
```

If you have a `dragsilk` alias or script on the client's path, `"command": "dragsilk"` with `"args": ["mcp", "--agent", "my-agent"]` does the same. Add `"DRAGSILK_URL": "http://127.0.0.1:4687"` to `env` when your server is not on 4600 to 4610.

## When no tracker answers

The server has to be running.

- **Without `DRAGSILK_URL`,** `dragsilk mcp` looks for the server of your data home before it serves. If there is none it stops with an error and exit 1:

  ```text
  dragsilk: the tracker is not reachable (nothing is listening (connection refused)). Start it with: pnpm start
  ```

  If a server of another data home answers on 4600 it says so and does not use it.
- **With `DRAGSILK_URL` set,** `dragsilk mcp` does not check. It starts, and every call then fails with an error the agent can read: `the tracker did not answer: the tracker at http://127.0.0.1:4999 did not answer (fetch failed). Nothing was recorded or kept for later.`
- There is **no outbox** over MCP. When the server is down a write fails and nothing is kept for later. (`dragsilk` on the command line does keep it: see [protocol](protocol.md#when-the-server-is-not-reachable).)
- `"mcp_enabled": false` in the [settings](settings.md) turns it off: `dragsilk: the MCP server is switched off (setting mcp_enabled: false)`, exit 1.

## The tools

The server offers four tools (five with `execute`), kept small on purpose so that the list costs an agent few tokens. The operations behind them are found with `search`.

| Tool | What it is for |
| --- | --- |
| `search` | Finds operations by words (an empty query lists all, up to `limit` 30). Each entry says whether it reads or writes, its arguments and one line. Call it first. |
| `context` | The bounded read of one record (work item, item, bug, decision, initiative, release, research): its summary and its ranked neighbours as text, never longer than `budget` characters. |
| `execute` | Only when `mcp_execute_enabled` is `true` (off by default): runs one JavaScript program in a sandbox, where `await tracker.<operation>(args)` calls the operations `search` finds. No network, files, processes or modules; time, memory and output are limited. |
| `read` | Runs one **read** operation by name, with its arguments. |
| `write` | Runs one **write** operation by name, with its arguments. Each write is recorded with the agent's name and the owner can undo it. |

The list costs about 480 tokens, about 600 with `execute`. `search`, `context` and `read` are marked read-only, so a client can let them run without asking, and ask before each `write`. Calls, as the agent sends them:

```json
{ "name": "search", "arguments": { "query": "stage" } }
{ "name": "write", "arguments": { "op": "setStage", "args": { "id": "login-page", "stage": "review", "state": "running" } } }
{ "name": "read", "arguments": { "op": "history", "args": { "id": "login-page", "limit": 5 } } }
```

An answer longer than `mcp_output_max_chars` (default 8000 characters) is cut, and says how much was shown.

### The operations

27 operations: 7 reads and 20 writes. The names are the ones `search` prints.

| Operation | Kind | What it is for |
| --- | --- | --- |
| `context` | read | The same as the `context` tool. |
| `find` | read | Records whose id or title holds every word. |
| `research` | read | Research records, newest first (`about`, `state`, `search`). |
| `comments` | read | Comments, newest first (`about`). |
| `history` | read | Every change that touched one record, newest first. |
| `turns` | read | Whose turn it is on every open decision, waiting work item and commented bug. |
| `link` | read | The stable link of a record in the page (`#/work/login-page`). |
| `claimWork` | write | Take a work item: the same as `dragsilk claim`. |
| `renewLease` | write | Extend your lease. |
| `setStage` | write | Move a work item to a stage, with a state and who it waits on. |
| `recordCheck` | write | Record a check: pass, fail or not-run. |
| `proveCheck` | write | Record a check with the run that proves it. |
| `recordReview` | write | Record a review and its verdict. |
| `addNote` | write | Add a note to a section of a work item. |
| `handBack` | write | Hand a work item back. |
| `linkBug` | write | Link a bug to a work item. |
| `ask` | write | Ask the owner a question with lettered options. |
| `comment`, `commentAlso` | write | Comment on a record; make a comment also about another record. |
| `linkEvidence` | write | Link evidence already in the tracker (`E-...`) to more records. |
| `addResearch`, `researchAlso` | write | See the note below; link a research record to another. |
| `setSummary` | write | Set a record's one-line summary or context. |
| `addExtractedFact`, `dismissExtractedFact` | write | Record, or dismiss, a fact your model extracted from a record's text. |
| `addDependency`, `removeDependency` | write | Say a work item waits for another, or no longer does. |

`addResearch` records a web address, a vault file or a file that is not a topic folder, like `dragsilk research add`; a topic folder of the research folder is refused, because its record is made from its README by the sync.

## What it will not do

- **Owner-only and lead-agent operations are not offered**, and are refused by name. A refusal reads `answerDecision is not offered over MCP (owner only).` The full list is in the [command reference](cli.md#who-may-do-what).
- `execute` is off by default (`mcp_execute_enabled`). A program gets the same operations as `read` and `write`, as the same agent; owner-only operations are refused there too.
- There is no file upload: `dragsilk evidence` copies a file from the computer's disk, and MCP has no equivalent. An agent attaches a file with the command line first and links it with `linkEvidence`.
- There is no outbox: when the server is down, a write fails and nothing is kept for later.

## Settings

In the settings file (see [settings](settings.md)):

| Setting | Default | What it does |
| --- | --- | --- |
| `mcp_enabled` | `true` | `false` turns the MCP server off: `dragsilk mcp` refuses to start. |
| `mcp_output_max_chars` | `8000` | The most characters one tool answer holds; a longer one is cut and says so. |
| `mcp_execute_enabled` | `false` | `true` offers the `execute` tool. |
| `sandbox_time_ms` | `5000` | The longest one program may run. |
| `sandbox_memory_mb` | `32` | The memory one program may use. |
| `sandbox_output_kb` | `64` | What one program may print and return. |
| `sandbox_max_calls` | `100` | The tracker calls one program may make. |
