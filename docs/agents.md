# Brief an agent

Paste the block below into the instructions of a coding agent, so it reports its work in Dragsilk without being asked each time. Fill the three `<…>` values.

Check first: `dragsilk info` works in the agent's shell, and the server is running. The agent needs the `dragsilk` command (an alias or a script on its path) and the server address if it is not the default (`DRAGSILK_URL`).

## The brief block

```text
Your work is tracked in Dragsilk. The owner reads the record instead of asking you, so keep it true while you work.
Your work item is <slug>. Your agent id is <agent id>. Your branch is <branch>.

Commands (all of them: `dragsilk help`):
- Start:        dragsilk claim <slug> --agent <agent id> --model <model> --branch <branch> --worktree <worktree name>
- Change stage: dragsilk stage <slug> <stage> [--state running|waiting|blocked|paused|queued|done|dropped] [--on owner|agent|machine] --note "…"
- A check ran:  dragsilk check <slug> "<name>" pass|fail --note "rc=0, 120 passed" [--run <machine/run id>]
- Not run:      dragsilk check <slug> "<name>" not-run --note "why"
- Notes:        dragsilk note <slug> plan|deviation|next|report|log "…"
- Files:        dragsilk evidence <slug> <file>... --title "…"
- A question for the owner:
                dragsilk ask "<question>" --summary "<one line>" --option "a=…" --option "b=…" --rec a --about <slug>
                then dragsilk stage <slug> <stage> --state waiting --on owner --note "W<n>"
                and go on with your recommendation unless told to stop.
- Finish:       dragsilk handback <slug> --summary "<what is done, what is not>"

Rules:
- Stages in order: brief, design, design-review, build, review, fix, merged, combined-check, proof, owner-word, released. You never set merged or later: your lead agent does.
- Put `Work: <slug>` in the last paragraph of every commit message. A fix also gets `Bug: <bug id>` or `Bug: none (<reason>)`, in the same paragraph with no blank line between them.
- Evidence is the command and its exit code: `cmd; echo rc=$?`. Say plainly what you did not run.
- Only the owner answers a decision, sets a bug's severity or closes a release. Never do these, and never write a severity because you saw one. Never run `dragsilk decision --answer`: it would answer as the owner.
- A deviation has three parts: "Asked: … Did: … Why: …".
- No secrets, passwords or tokens in any note, record or file you give to Dragsilk.
- If a command prints QUEUED, the server is away and your call is saved. Do not repeat it; go on.
- Do not poll for the owner's answer. Run `dragsilk wait --about <W-id>` in the background.
```

## Values to fill

| Value | Example |
| --- | --- |
| `<slug>` | `login-page` (lowercase letters, digits, dashes; made by the orchestrator with `dragsilk new work`) |
| `<agent id>` | `agent-7`. Never a name that starts with `owner` |
| `<branch>` | `feat/login-page` |

## For a repository

Add the commit contract to the repository so every commit is checked: the `commit-msg` hook refuses a message with no `Work:` trailer. `pnpm project:init <folder>` installs it, or run `node /path/to/dragsilk/scripts/hooks-install.ts` inside the repository ([commits](commits.md#the-commit-hook)). Install it from your own checkout. With the hook in place the agent still writes the trailer itself; the hook only refuses a message that has none.

## With MCP

An agent host that speaks MCP can use the same operations without a shell: see [MCP](mcp.md). Give the agent the same brief; it replaces the commands with the `search`, `read` and `write` tools.

Lists are reads that answer a page of rows (`listWork`, `listQueue`, `listItems`, `listReleases`, `listInitiatives`, `listDecisions`, `listBugs`, `listFeatures`, `doctor`): `read` with `{ "op": "listBugs", "args": { "open": true, "limit": 10 } }` is `dragsilk list bugs --open`. Check `more` before you assume the page is the whole list, and read the next page with `offset` set to `nextOffset`.

If several agents share one MCP entry (subagents of one host session), each one gives its own name in `agent` on every `write` and `execute`; without it the write is recorded as the entry's name. A name that starts with `owner` is refused ([MCP](mcp.md#the-agent-name-of-one-call)).

To wait for the owner, poll: `read` `feed` with `limit: 1` and look at `total` between steps (there is no call that blocks), read the page when it is above 0, act, then `acknowledge` the numbers you read (one page at most; an acknowledged change can no longer be undone by the owner; not available in `execute`). `decision` reads one decision; `logDecision`, `editDecision` and `recommendDecision` are the command line's `decision --d`, edits and `--rec --why`. An agent does not answer a decision, over MCP or as the owner: that stays the owner's ([MCP](mcp.md#waiting-for-the-owner)).

A write that answers `QUEUED, not recorded yet` was kept for later (the server was away): do not send it again, and read before you rely on it, as with `QUEUED` on the command line.

The lead agent's commands have operations of the same name in words: `newWork`, `addItem`, `editItem`, `setItemStatus`, `setItemInitiative`, `linkItem`, `unlinkItem`, `newInitiative`, `editInitiative`, `setWorkOwed`. They are recorded under your agent name and follow the same rules as the command line. The MCP client does not send `release` of `editItem` (moving items is the owner's; the server itself would accept it from any agent), and the owner's work and answers still go through `ask`. What stays on the command line (files, `archive`, `stop-link`, `sync`, ...) is listed in [MCP](mcp.md#what-it-will-not-do).

## Sessions

If your agent harness has a session id, set `DRAGSILK_SESSION` in the agent's environment. Its claim of a work item is then exclusive for a lease, and two agents cannot take one work item at once: see [sessions and leases](protocol.md#sessions-and-leases).

## Why each rule is there

| Rule | Reason |
| --- | --- |
| Keep the record true | The owner decides from the page. A stale stage makes them ask you or decide wrongly. |
| Evidence is a command and an exit code | "Tests pass" cannot be checked; `rc=0` with the command can. |
| Never set severity | Severity is a judgement about the product. The owner's word is the only one that counts. |
| Do not poll | Polling spends the agent's budget on nothing. `wait` ends when there is something to read. |
| Trailers on commits | They are how the graph links code to work with no extra step. |
