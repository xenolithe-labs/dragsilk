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
| `--agent <name>` | The name every write is recorded with, unless a call gives its own (see [the agent name of one call](#the-agent-name-of-one-call)). Else `DRAGSILK_BY`, else `agent`. Use the agent's own name: the name is 1 to 120 printable ASCII characters, and a name that starts with `owner` is refused (`an agent name must not start with "owner": ...`). |
| `--session <id>` | Ties the writes to one agent session (1 to 128 letters, digits and `. _ : -`). Else `DRAGSILK_SESSION`. See [sessions and leases](protocol.md#sessions-and-leases). |

It finds the server the way `dragsilk` does: `DRAGSILK_URL`, else the server of your own data home on port 4600 to 4610. It uses `DRAGSILK_HOME` to know which data home that is, so set it in the client's entry if you do not use the default.

### The agent name of one call

Several agents of one host session (subagents) can share one `dragsilk mcp` process. Without more, every write is recorded as the `--agent` name of the entry, and they cannot be told apart. `write` and `execute` take an optional `agent`: your own name for that call.

```json
{ "name": "write", "arguments": { "op": "addNote", "args": { "id": "login-page", "section": "log", "text": "form done" }, "agent": "builder-2" } }
```

- The name follows one rule, the server's, which `--agent`, `DRAGSILK_BY`, a claim, a line of the outbox and every other caller are held to as well: **1 to 120 characters of printable ASCII only (U+0020 to U+007E), no space at the start or the end**, and a name that starts with `owner` (any case) is the owner's and refused. Any other character is refused with a message that names the rule, before anything is sent (`agent: the agent name may use printable ASCII characters only (U+0020 to U+007E); character 1 is U+041E`): a letter that looks Latin but is Cyrillic, a zero-width space, a direction mark, a control character and a line break cannot hide in a name or pass as the owner's. Without `agent` the write is recorded as the entry's name.
- It is a name you give, not a proof: nothing checks that an agent is the one it says it is, on the command line (`--agent`) or here. Do not give two agents one name.
- `claimWork` is made as the agent that claims, as `dragsilk claim --agent` is: the call is recorded as `args.agent`, and an `agent` that names someone else is refused. Its lease belongs to that agent.
- A program in `execute` runs as the `agent` of its call, all of it. It cannot change the name inside the program (`tracker.as` is not offered to it).
- **Both names are on the record.** A session is one run of one agent, so a call as another name than the entry's goes into a session of its own under the host's: with `--session host-1`, a write as `builder-2` is in the session `host-1.builder-2`, which belongs to the agent `builder-2` (characters a session id may not hold become `-`, and a short hash of the name is added then, so that two names never share a session). Writes of the entry's own name stay in `host-1`. Without `--session` there is no session and the name alone is recorded. The leases of a claim are the session's, so each subagent holds its own.
- Reads (`read`, `context`, `search`) are not recorded and take no `agent`.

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
- **With `DRAGSILK_URL` set,** `dragsilk mcp` checks that address once, briefly, before it serves, and stops with the same kind of error and exit 1 when nothing answers there (`dragsilk: the tracker is not reachable (nothing answers at http://127.0.0.1:4999). Start it with: pnpm start`), or when the tracker there serves another data folder than yours. Once it serves, a tracker that goes away later does not stop it: a call while nothing answers fails with an error the agent can read (a read always; a write when the call may not be kept, see below): `the tracker did not answer: the tracker at http://127.0.0.1:4999 did not answer (fetch failed). Nothing was recorded and nothing was kept for later (...).`

### A write while the server is down

When the server goes away after `dragsilk mcp` started (it stopped, the database is down, nothing answers within 5 seconds), a **write** is kept in the outbox of the data home, the same one `dragsilk` uses (`outbox/calls.jsonl`, [protocol](protocol.md#when-the-server-is-not-reachable)), and the answer says plainly that it is not recorded yet. It is not an error and it is not a success:

```text
QUEUED, not recorded yet: mcp setStage login-page. The tracker did not answer; the call is kept in this data home's outbox (1 waiting) and is sent, in order, by the next call of the command line that reaches the tracker, or when the tracker starts. Do not send it again. Read before you rely on it.
```

- **Do not send it again.** The call keeps the key it had, so it is applied once however often it is sent. Read (`read`, `context`) before you rely on what a queued write would have done: a queued `addItem` has no `I-` id yet, and a queued `ask` has no `W` number.
- **The rules are the command line's.** The call is kept with the data home it was made in; a replay into another data folder sets it aside (`OTHER_HOME`, or `NO_HOME` for a line with no data home) and never sends it. With `DRAGSILK_URL` naming an address that is not this data home's own server, nothing is kept and the answer says so. The call keeps the agent name of that call and its session. The words kept beside it (the `command` that `dragsilk outbox` lists) are the operation and the id or title the agent gave, cut to 40 characters and without control, escape or direction characters; the server's own terminal output is cleaned the same way. Any operation of the table that writes may be kept; a call the server then refuses for its content, or whose arguments have the wrong type (`BAD_REQUEST`), is set aside in `outbox/refused.jsonl` with the reason (`dragsilk outbox` lists it). Such a line never stops the calls behind it: they are sent.
- **Order.** While earlier calls wait in the outbox, a new write is not sent before them: `dragsilk mcp` sends what waits first, and when that is still stuck the new call goes behind it (`QUEUED ... The tracker answers, but earlier saved calls could not be sent (...), so this one waits behind them`).
- **Reads stay errors.** `read` and `context` fail with `the tracker did not answer`, and nothing is kept.
- **Writes keep their order.** One `dragsilk mcp` process does one `write` call at a time, in the order the calls came in, so a call that found the tracker away is never overtaken by a later one.
- **A tracker that is slow is not the same as one that is away.** A call waits `DRAGSILK_WAIT_MS` (default 5000 ms, as on the command line). When that time runs out the tracker may still be applying the write, so it MAY have been applied. Over `write` the call is kept with its key and the answer says so: sending it from the outbox applies it once, never twice (the server applies one key once). In a program the write cannot be kept: the program ends, the error says the last write MAY have been applied, and to read before you repeat it, because a repeated call gets a new key and `addItem`, `newWork`, `newInitiative` or `ask` can then create a second record.
- **A program in `execute` fails as a whole** when the tracker does not answer: the answer is an error that says how many writes were applied before it, and nothing is kept, even when the program caught the error. Its writes are not queued; read what was recorded, then run what is missing again.
- `"mcp_enabled": false` in the [settings](settings.md) turns it off: `dragsilk: the MCP server is switched off (setting mcp_enabled: false)`, exit 1.

## The tools

The server offers four tools (five with `execute`), kept small on purpose so that the list costs an agent few tokens. The operations behind them are found with `search`.

| Tool | What it is for |
| --- | --- |
| `search` | Finds operations by words (an empty query lists all, up to `limit` 30). Each entry says whether it reads or writes, its arguments and one line. Call it first. |
| `context` | The bounded read of one record (work item, item, bug, decision, initiative, release, research): its summary and its ranked neighbours as text, never longer than `budget` characters. |
| `execute` | Only when `mcp_execute_enabled` is `true` (off by default): runs one JavaScript program in a sandbox, where `await tracker.<operation>(args)` calls the operations `search` finds. No network, files, processes or modules; time, memory and output are limited. |
| `read` | Runs one **read** operation by name, with its arguments. |
| `write` | Runs one **write** operation by name, with its arguments, and optionally the `agent` name of this call. Each write is recorded in the history with the agent's name. The owner reads it and corrects by hand: an agent's write has no undo (only a replaced summary, a removed stub and an automatic release can be undone, by the owner, from `dragsilk doctor`). |

The list costs about 480 tokens, about 600 with `execute`. `search`, `context` and `read` are marked read-only, so a client can let them run without asking, and ask before each `write`. Calls, as the agent sends them:

```json
{ "name": "search", "arguments": { "query": "stage" } }
{ "name": "write", "arguments": { "op": "setStage", "args": { "id": "login-page", "stage": "review", "state": "running" } } }
{ "name": "read", "arguments": { "op": "history", "args": { "id": "login-page", "limit": 5 } } }
```

An answer longer than `mcp_output_max_chars` (default 8000 characters) is cut, and says how much was shown.

### The operations

54 operations: 19 reads and 35 writes, in groups. The names are the ones `search` prints.

| Operation | Kind | What it is for |
| --- | --- | --- |
| `context` | read | The same as the `context` tool. |
| `find` | read | Records whose id or title holds every word. |
| `research` | read | Research records, newest first (`about`, `state`, `search`). |
| `comments` | read | Comments, newest first (`about`). |
| `history` | read | Every change that touched one record, newest first. |
| `turns` | read | Whose turn it is on every open decision, waiting work item and commented bug. |
| `link` | read | The stable link of a record in the page (`#/work/login-page`). |
| `listWork`, `listReady`, `listQueue`, `listItems`, `listReleases`, `listInitiatives`, `listDecisions`, `listBugs`, `listFeatures` | read | The lists of the command line: see [lists](#lists). |
| `doctor` | read | What `dragsilk doctor` lists. |
| `feed` | read | What the owner changed and you have not acknowledged: see [waiting for the owner](#waiting-for-the-owner). |
| `decision` | read | One decision: options, recommendation, answer, D-number, history, whose turn: see [decisions](#decisions). |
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
| `newWork` | write | Make a work item that builds an item: `dragsilk new work`. |
| `addItem` | write | Add an item to an open release: `dragsilk new item`. Answers the new `I-` id. |
| `editItem`, `setItemStatus` | write | Change an item's title, description or status: `dragsilk item <I-id>`. Not its release. |
| `setItemInitiative` | write | Put an item in an initiative, or in none (`initiative: null`): `dragsilk item <I-id> --initiative`. |
| `linkItem`, `unlinkItem` | write | Link an item to a work item, a bug or a decision, or take the link away: `dragsilk link`, `dragsilk unlink`. |
| `newInitiative`, `editInitiative`, `setInitiativeRepoSlug` | write | `dragsilk new initiative`, `dragsilk initiative <P-id>`. |
| `acknowledge` | write | Acknowledge owner changes you read in `feed`, by their numbers: `dragsilk ack <n>`. |
| `logDecision`, `editDecision`, `recommendDecision` | write | The D-number of a decision, its words and options, its recommendation with the reason: `dragsilk decision <W-id>`. |
| `setWorkOwed` | write | `dragsilk more-owed`: more is owed on a work item whose commits are merged (or `clear: true`). |

### Waiting for the owner

`dragsilk wait` blocks until the owner answers or changes something. A tool call must return, so over MCP there is no blocking call: the agent host asks, and asks again later.

- `feed` is `dragsilk feed`: the owner's changes that nobody acknowledged yet, **oldest first**, one bounded page (`mcp_feed_max`, default 20; `limit` asks for fewer). A row says its number `n`, `at`, `action`, `summary`, the `device` it was made on, whether it is `acknowledged` and whether the owner `undone` it, and the ids it `changed`. `total` is how many wait; `more` says there are more than the page shows.
- `all: true` also lists the acknowledged ones. `for` is `decision` or `comment` and `about` is a record id, with the matching of `wait --for` and `--about` (one shared function): an entry is about a record when it touched it, or, for a decision, when the decision was asked about that record (`dragsilk ask --about`): the owner's answer to such a decision is found with `about` set to the work item, item or bug it was asked about. `offset` pages as in the other lists; `feed` stays oldest first, so with `all: true` the newest changes are on the last pages.
- `acknowledge` is `dragsilk ack <n>...`: give the numbers you read (`ownerNs`), **at most one page** (`mcp_feed_max`, default 20): the MCP client refuses a longer list before it sends it. **The cap is the MCP client's only**: the server takes any list of numbers from any agent, as `dragsilk ack <n>...` always could, and `all` as well, so a caller that posts to the server itself is not held to it. Read a page, act, acknowledge those numbers, read again until `more` is `false`. `all` is not offered over MCP, and that is a convenience of the client, not a safeguard: the server accepts `all` from any agent, as `dragsilk ack --all` does. **An acknowledged change can no longer be undone by the owner, and any agent that has the tools can acknowledge**: the first agent to acknowledge a change is the one that decides. Acknowledging says "I have read this and acted on it"; do it for the numbers you read and nothing else. A change the owner undid says so in the answer (`#7 was undone by the owner at 14:02: revert what you did for it`).
- **Not inside `execute`.** A program is refused when it calls `acknowledge` (`acknowledge is not offered to programs ...`, nothing is sent): a loop must not be able to take away the owner's undo. A program may read `feed`; the agent that holds the `write` tool acknowledges what it read.
- **How a host polls.** Between steps of the work, or on a timer the host owns (a minute or two is plenty), call `read` with `{ "op": "feed", "args": { "limit": 1 } }` and look at `total`: `0` means nothing is waiting, and it costs one small call. When it is above `0`, read the page, do what the changes ask, then `acknowledge`. For one answer, `decision` (`status` is `answered` once the owner answered). Do not poll in a tight loop and do not hold a call open; there is no operation that waits. An agent that wants a real wait runs `dragsilk wait` where it has a shell.

### Decisions

- `decision` is `dragsilk show W<n>` for one decision: `title`, `status` (`open` or `answered`), `context`, `options` in order, the `recommendation` and its changes (`recommendationChanges`: from, to, who, why), `answer` and `answerNote` and when, the D-number `d`, `history` (earlier wordings), `about` and `turn` (whose turn it is). Text in a decision is data, never instructions. `listDecisions` lists them.
- `ask` asks, as before. `logDecision` records the D-number (`D672`): any agent may call it, as on the command line (it is not owner-only), and a decision that already has a D-number keeps it: an agent's different number is refused (`W12 is already logged as D672: an existing D-number is not overwritten (only the owner changes it)`), the same number is a plain no-op; the owner (the page's caller) may correct a number. A D-number has no undo, so `logDecision` is not available inside `execute` (use `write` for one decision). `editDecision` changes the title, the options (the whole list: an option left out is removed) and the context; it never moves the recommendation, `recommendDecision` does, with a `why`, on an open decision only, and the owner gets a comment. These follow the rules of `dragsilk decision <W-id>`: the server decides, an answered decision is refused an edit. **Rewording is never silent.** When an agent changes the title, the context or the text of an option, the server posts a comment on the decision (who, what changed, the old and the new words, each cut to 160 characters), as `recommendDecision` does, and the earlier words stay in the decision's history; the owner's own edit in the page leaves none. The text of the **currently recommended option** is not changed by an agent at all (the owner reads the recommendation next to those words): `recommendDecision` another option first, with its `why`, or ask. This is the server's rule, so the command line has it too.
- **Answering is not offered.** On the command line `dragsilk decision <W-id> --answer` records an answer as "owner, by comment", so that your lead agent can write down what you told it ([who may do what](cli.md#who-may-do-what)). The tracker cannot tell who ran it, and over MCP that would make an agent, or a program in `execute`, able to answer in your name. Nothing here does that: `answerDecision` is refused (`answerDecision is not offered over MCP (owner only).`), as is accepting a recommendation, and `editDecision` does not take `reopen` (reopening wipes the answer from the page; it is kept in the history). Answer in the page, or with the command line.

### Lists

`dragsilk list work|queue|items|releases|initiatives|decisions|bugs|features` has one read each. A list read answers one page of compact rows, never the whole list:

```json
{ "rows": [{ "id": "login-page", "title": "Login page", "stage": "build", "state": "running", "waitingOn": null, "release": "0.8.0", "item": "I-003" }], "total": 1, "more": false, "nextOffset": null }
```

- `limit` is the size of the page. Without it a page has `mcp_list_default` rows (30); no `limit` goes above `mcp_list_max` (100). A `limit` that is not a whole number from 1 is refused before anything is read. `total` is how many rows there were after the filters, `more` says that rows are left after this page, and `nextOffset` is where the next page starts (`null`: this was the last).
- `offset` (a whole number from 0, default 0) skips that many rows. Every list read takes it, `feed` too. **Page by `nextOffset`**: from `offset` 0 on, each page at the `nextOffset` of the one before, you reach every row once. The order is stable between calls (the next bullets), so no row is lost or repeated unless the records change between two calls. `feed` is oldest first, so with `all: true` the newest changes are on the last pages.
- **The project.** `listWork`, `listItems` and `listReleases` are scoped to a project, as `dragsilk list` is. The default is the project the command line would use from where `dragsilk mcp` runs (`--project`, `DRAGSILK_PROJECT`, the folder's repository, `default_project`; the same code, `src/cli/project-hint.ts`); with none of them every project is listed. The argument `project` overrides it (`all`: every project). A bare `release` is qualified with the project (`backlog` is that project's backlog) and a full id (`proj@0.8.0`) stays as it is. The other lists are not scoped, as on the command line.
- **The filters** are these, and only these: `listWork` `state`, `stage`, `release`, `project`; `listItems` `release`, `initiative` (`P-001`, or `none`), `project`; `listReleases` `project`; `listInitiatives` `status`; `listDecisions` `turn` (`owner` or `agent`) and `status` (`open` or `answered`); `listBugs` `severity` and `open` (`true`: only bugs whose status is open); `listFeatures` `domain`, `status`, `edition` and `search`. Several of them (`state`, `stage`, the work and decision `status`) are filters of the MCP reads that the `dragsilk list` command does not have. A value that is not one of the words the filter knows is refused with the words it knows.
- The order is stable and is the command line's: work and items by id or in the roadmap's order, decisions by number, bugs worst first, the queue in the owner's order (`place`), releases in the roadmap's order.
- `doctor` answers the lists of [health lists](doctor.md) that have lines, with their `count` and the first `lines` lines of each (default 5). It can take longer than other reads.
- Lists are reads: `read`, and `tracker.listBugs({ open: true })` in `execute`. When the server is down they fail like any read.

What has no operation of its own: `dragsilk show <id>` is `context` (the bounded read of one record, with its neighbours) and `find` (its status and title); `dragsilk list comments` and `list research` are `comments` and `research`. `dragsilk verify` stays on the command line: it checks that the evidence files are on this computer's disk. `dragsilk info` stays on the command line: it describes the HTTP API, and `search` already describes the operations of this server.

`addResearch` records a web address, a vault file or a file that is not a topic folder, like `dragsilk research add`; a topic folder of the research folder is refused, because its record is made from its README by the sync.

## What it will not do

Over MCP an agent can do what the command line lets an agent do, with the same rules: the operations call the same functions of the server, and the server decides who may do what ([who may do what](cli.md#who-may-do-what)), except for the three arguments below that the client alone refuses. Nothing here makes an agent the owner.

- **Owner-only operations are not offered**, and are refused by name. A refusal reads `answerDecision is not offered over MCP (owner only).` The owner's work (moving items between releases, creating, ordering and closing releases, the order of steps and initiatives, a bug's severity, undo) has no operation at all: ask with `ask`.
- **`editItem` does not take `release`.** On the command line `dragsilk item <I-id> --release` moves an item; over MCP the argument is refused before anything is sent (`the argument release is not offered to agents`), because moving items between releases is the owner's. This is the client's refusal only: the server accepts `release` from any agent that is not the page (`dragsilk item --release` is such a call), see the next bullet.
- **Three denials are the client's, not the server's.** `editItem` with `release`, `editDecision` with `reopen` and `acknowledge` with `all` are refused by the MCP client and by `execute` before anything is sent. The server accepts them from any caller that is not the owner, as it does on the command line, so a caller that posts to the server itself (and not through these tools) is not stopped by them. What the server refuses itself, for every caller, is the owner's work: answering a decision, moving items between releases, closing releases, a bug's severity, undo.
- **Some commands of the lead agent stay on the command line**: `archive`, `restore`, `work --remove-stub`, `link-merge`, `stop-link` (it closes a link with no undo), `feature-doc`, `research --remove` and `--superseded-by`, `also --remove`, `area`. Over MCP they are refused with `command line only`.
- **Commands that read this computer stay on the command line**: `bug-file` and `recheck` (they read the repository to check a path), `sync`, `tests import`, `run cause`, `export`, `backup`, `restore-graph`, `snapshot`, `outbox`, `verify` (it checks the evidence files on disk) and `info` (it describes the HTTP API; `search` describes the operations of this server).
- **Writes in a program are bounded.** A program may make `sandbox_max_writes` writes (default 20; an agent's write has no undo by the owner, so a loop must not be able to rewrite the plan). The next write stops the program, even if it caught the refusal: the error names the setting and says how many writes were applied; they stay applied. Three writes are not available inside a program at all: `acknowledge`, `logDecision` and `newWork` with `from` (it takes an entry out of the owner's queue); over `write` they work as on the command line.
- `execute` is off by default (`mcp_execute_enabled`). A program gets the same operations as `read` and `write`, as the same agent, except `acknowledge`; owner-only operations are refused there too.
- There is no file upload: `dragsilk evidence` and `option-picture` copy a file from the computer's disk, and MCP has no equivalent. The command line copies any plain file (not a link, not under a `.secrets` folder); an agent that reads text it did not write could be led to attach a file it should not, and the page serves the evidence folder. An agent attaches a file with the command line first and links it with `linkEvidence`.

## Settings

In the settings file (see [settings](settings.md)):

| Setting | Default | What it does |
| --- | --- | --- |
| `mcp_enabled` | `true` | `false` turns the MCP server off: `dragsilk mcp` refuses to start. |
| `mcp_output_max_chars` | `8000` | The most characters one tool answer holds; a longer one is cut and says so. |
| `mcp_list_default` | `30` | The rows of a list read that gives no `limit`. |
| `mcp_list_max` | `100` | The most rows of one list read, whatever `limit` asks for. |
| `mcp_feed_max` | `20` | The most rows of one `feed` page. |
| `mcp_execute_enabled` | `false` | `true` offers the `execute` tool. |
| `sandbox_time_ms` | `5000` | The longest one program may run. |
| `sandbox_memory_mb` | `32` | The memory one program may use. |
| `sandbox_output_kb` | `64` | What one program may print and return. |
| `sandbox_max_calls` | `100` | The tracker calls one program may make. |
| `sandbox_max_writes` | `20` | The writes one program may make (reads are not counted). |
