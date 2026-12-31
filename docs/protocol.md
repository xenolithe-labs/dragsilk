# The protocol

How agents and people use `dragsilk` while work happens: which command, when, and what it does when the server is away. For the text to paste into an agent's brief, see [agents](agents.md). For every flag, see the [command reference](cli.md).

Every command goes through the server, so the server must be running (`pnpm start`). When it is not, a write is saved and sent later: see [When the server is not reachable](#when-the-server-is-not-reachable). In this page `dragsilk` is the command; see [install](install.md#use-the-command-from-a-second-terminal) for how to run it.

## Rules

- Keep the record true while you work. The owner reads it instead of asking.
- Stages, in order: `brief`, `design`, `design-review`, `build`, `review`, `fix`, `merged`, `combined-check`, `proof`, `owner-word`, `released`. An agent does not set `merged` or later: your lead agent does. This is a rule of the brief ([agents](agents.md)); the tracker does not enforce it. The flow of stages is fixed in 0.1.0.
- Only the owner sets or lowers a bug's severity, answers a decision, moves items between releases and closes a release, in the page. There is no command for severity, releases or the order of items; ask with `dragsilk ask`. `dragsilk decision --answer` exists so your lead agent can write down an answer you gave in a comment: it records "owner, by comment" for whoever runs it (see [security](security.md#known-limits), L2).
- A deviation is three short parts: `Asked: … Did: … Why: …`.
- Plain words. No secrets, passwords or tokens in any record or evidence file.
- A work slug is lowercase letters, digits and dashes, at most 100 characters.
- Never use an agent name that starts with `owner`; the command refuses it.
- Who you are: `dragsilk` records a write under the agent named on the work item (`dragsilk claim <slug> --agent <your id>`), or under `DRAGSILK_BY` when you set it. Say your id in `claim`.
- Bug files stay in your branch, at the bug source of the [project profile](project-profile.md) (`.dragsilk/bugs/<id>.md` by default); Dragsilk reads them in every checkout and worktree. Link one to your work with `dragsilk bug <slug> <BUG-id>`.
- There are no record files to edit by hand: every record goes through `dragsilk` (or, for the owner, the page). `dragsilk verify` checks that the graph answers and every evidence file exists.
- Put the trailers of the commit contract on every commit (`Work: <slug>`, and `Bug: <id>` on a fix). See [concepts](concepts.md).

Work belongs to an item, and an item to at most one initiative (a project with a goal). A work item's release is the release of its item. A released release takes no new work (`<release> is released and takes no new work.`).

## For an agent doing a work item

Your work item is `<slug>`, named in your brief.

| When | Command |
| --- | --- |
| You start a work item of your own | `dragsilk new work <slug> --title "…" --summary "<one line>" --item I-n` |
| You start | `dragsilk claim <slug> --agent <your id> --model <model> --branch <branch> --worktree <name>` |
| You move to another stage | `dragsilk stage <slug> <stage> [--state running\|waiting\|blocked\|paused\|queued\|done\|dropped] [--on owner\|agent\|machine] [--note "…"]` |
| You ran a check | `dragsilk check <slug> "<name>" pass\|fail --note "rc=0, 2839 passed"`, or `... --run <machine/run_id>` when a [test run](project-files.md#test-runs) on a commit proves it |
| A check applies and you did not run it | `dragsilk check <slug> "<name>" not-run --note "why"` |
| A review came back | `dragsilk review <slug> design\|security\|code\|walkthrough "<verdict>" [--file <path>]` |
| You have a plan, a deviation, a next step, a report | `dragsilk note <slug> brief\|plan\|deviation\|next\|report\|log "<text>"` or `--file <path>` |
| You have a picture, a recording, a report file | `dragsilk evidence <slug> <file>… [--title "…"]` (copies the file into the data home) |
| You logged a bug file in your branch | `dragsilk bug <slug> <BUG-id>` |
| The owner must decide something | `dragsilk ask "<question>" --summary "<one line>" --option "a=…" --option "b=…" --rec a --about <slug> [--context "<text>"]`, then `dragsilk stage <slug> <stage> --state waiting --on owner --note "W<n>"` |
| You hand back | `dragsilk handback <slug> --summary "<what is done, what is not>" [--report <file>]` |

`dragsilk ask` prints the decision's number, `W<n>`. Do not write a number you were not given.

A work item that exists but has nobody on it is `--state queued`, not `paused`. `paused` means someone stopped it on purpose. A claim sets it running.

Text you give `note`, `handback`, `ask --context` or a comment is stored as it is. `note --file` takes at most 1 MB; a larger file belongs in `evidence`.

### Summary and context

Every decision, item, work item, release and initiative has a `summary`: one line of at most 240 characters that says more than the title. Creating one without it is refused. A `context` says why a record exists, in two parts, at most 900 characters: `Where it comes from: … Why it matters: …`. Set it with `dragsilk set <id> --summary "…" --context "…"`. A summary a person wrote is not overwritten by an agent unless you add `--replace`; the owner can undo the change.

## Sessions and leases

Two agents must not work on one work item at once. A claim can be **exclusive for a time**, a lease:

- With `DRAGSILK_SESSION` set (your agent harness's session id) or `--lease <minutes>`, `dragsilk claim` takes a lease. The length defaults to `lease_minutes` (60). `--lease 0` takes none.
- While the lease is live, another claim is refused and changes nothing: `dragsilk: cart-page is claimed by docs-agent (session sess-1) until 2026-12-30T23:28:09Z (lease; 45 minutes left). Nothing was changed. Wait for the lease to lapse, or ask the holder to hand back (dragsilk handback cart-page).`
- The holder extends it with `dragsilk renew <slug> [--minutes <n>]`. Any write of the same session extends it too. `dragsilk handback` ends it.
- A lease that has run out is *lapsed*: anyone may claim. Nothing is deleted, and the earlier claim stays in the history.
- A claim without a lease works as it always did: not exclusive.

```sh
DRAGSILK_SESSION=sess-1 dragsilk claim cart-page --agent agent-7 --model example-model --branch feat/cart --worktree cart --lease 30
dragsilk renew cart-page --minutes 45
```

## Dependencies and what is ready

`dragsilk depends <slug> <on-slug>` says a work item waits for another. A cycle is refused. `dragsilk ready` lists the work that can start now: queued or running, before `merged`, held by nobody, every dependency finished (`done`, `dropped`, `merged` or later).

## Validity: when a link stopped being true

Three links carry the time they became true: work builds an item, an item covers a bug, a decision is about a work item, item or bug. `dragsilk stop-link <from> <to> --reason "..."` closes one; it is not deleted, and `dragsilk links --stopped` shows it. `dragsilk links [<id>] --as-of <day>` shows the links as they were at the end of that day. `stop-link` is for your lead agent and has no undo.

## Reading

| Command | Shows |
| --- | --- |
| `dragsilk show <id>` | One record: a work slug, `I-n` item, `W<n>` decision, `BUG-…`, `E-n` evidence, `P-n` initiative, a release (`acme-app@1.2.0`), a feature id or `R-001` research |
| `dragsilk list work\|queue\|decisions` | Lists. `queue` also shows the records whose turn is the agent's |
| `dragsilk list bugs [--severity S] [--open]` | Bugs |
| `dragsilk list items [--release R] [--initiative P-n\|none]` | Items in roadmap order |
| `dragsilk list initiatives`, `dragsilk list releases` | Initiatives; releases with order, status and counts |
| `dragsilk info [--operations]` | Where the GraphQL API is, how to authenticate, the schema, every operation with an example |
| `dragsilk prime <id> [--budget N]` | One ranked read about a record, to give an agent context before it starts: never longer than the budget in characters (default 1500) |
| `dragsilk find <words...>` | Records whose id or title holds every word |
| `dragsilk depends <slug>`, `dragsilk ready` | What a work item waits for; the work that can start now |
| `dragsilk links [<id>]` | The links that carry [validity](#validity-when-a-link-stopped-being-true) |

`list`, `show` and `feed` take `--json`.

### Projects and release names

A release id is `<project>@<version>`, for example `acme-app@1.2.0` or `acme-app@backlog`. A bare version works where one project has it or where `dragsilk` knows the project: from `--project <id>`, `DRAGSILK_PROJECT`, the folder you run in, or `default_project` in the [settings](settings.md). The command says which on stderr. Ids of items, work, decisions and bugs share one global number space.

## Whose turn it is

A comment moves the turn; nobody types it. The latest comment decides.

| State of the record | Turn |
| --- | --- |
| Open decision, no comment since it was asked | owner |
| Latest comment by the owner | agent: reply with `dragsilk comment <id> "…"` |
| Latest comment by an agent | owner |
| Answered decision | none |
| Work waiting on the owner | the typed value, unless a later comment says otherwise; when every decision the work waits on is answered, it is the agent's |

Read it with `dragsilk list decisions` (a turn column, `--turn owner|agent`), `dragsilk show <id>` and `dragsilk list queue`. Start work from the top of the queue.

## For the orchestrator

| When | Command |
| --- | --- |
| New work item | `dragsilk new work <slug> --title "…" --summary "…" --item I-n` or `--from BUG-…\|I-…` |
| New roadmap or backlog item | `dragsilk new item --title "…" --summary "…" --release <version>\|backlog\|later [--project <id>]` |
| New initiative | `dragsilk new initiative --title "…" --summary "…" [--goal "…"] [--item I-…]…` |
| An initiative's words or status | `dragsilk initiative P-n [--title "…"] [--goal "…"] [--status active\|paused\|done\|dropped]` |
| An item's words, place or status | `dragsilk item I-n [--title "…"] [--description "…"] [--release …] [--initiative P-n\|none] [--status planned\|in-progress\|done\|dropped]` |
| Tie work, a bug or a decision to an item | `dragsilk link I-n <work-slug\|BUG-id\|W-id>`, `dragsilk unlink …` |
| Out of the working lists, or back | `dragsilk archive <id>`, `dragsilk restore <id>` |
| Read what the owner changed | `dragsilk feed [--all]` |
| You acted on a change | `dragsilk ack <n>…` or `dragsilk ack --all` |
| Wait for the owner | `dragsilk wait [--for decision\|feed\|comment\|any] [--about <id>]… [--timeout <seconds>]`, in the background |
| A decision was logged | `dragsilk decision W<n> --d D<number>`; given outside the page: `--answer a --note "owner, by comment"` |
| A decision's words changed | `dragsilk decision W<n> [--question "…"] [--option a="…"]… [--context "…"] [--reopen]` |
| The recommendation of an open decision changed | `dragsilk decision W<n> --rec <option> --why "<reason>"` (`--why` is required; the old one and the reason are kept) |

Do not poll `dragsilk feed` in a loop. Run `dragsilk wait` in the background: it ends (exit 0) when there is something to read. Then run `dragsilk feed` and `dragsilk ack`. `wait` never acknowledges. `--for decision` ends on entries about a decision; `--for comment` on an owner comment; `--for feed` on any feed entry; `any` (the default) on decisions and the feed.

What the owner can change in the page, and what you then do (each arrives in `dragsilk feed`):

| Owner change | You |
| --- | --- |
| Undo of a pending change | The feed lists it marked `UNDONE by the owner`. If you have not acted on it, acknowledge both. If you have, revert what you did, then `ack` |
| Evidence added in the page | Look at it, `ack` |
| Severity of a bug | Write it into the bug file in the right branch, with who decided and why under notes; `ack` |
| A bug or item pulled into the queue, or the queue reordered | Start work from the top of `dragsilk list queue` |
| Roadmap, initiative or release changed | Update your project's own plan files in the next slice that touches the plan |
| A release marked released | Set work at `merged` and later for it to `released`, unless the sync already did |
| A decision answered | Log the number, act, `dragsilk decision W<n> --d D<number>`, `ack` |
| A comment on a work item | Read it, pass it to the agent, `ack` |

## Code in the graph

Dragsilk reads git for the repositories in your [project profile](settings.md). It keeps what git says as a cache: commits with a `Work:` or `Bug:` trailer, merges into the release branches, tagged commits, the files they changed, and links to your work item and to bugs.

| When | Command |
| --- | --- |
| A commit was made and you want the graph to see it now (a post-commit hook of your own can run this) | `dragsilk sync --quiet [--repo <worktree folder>]`. It returns at once and exits 0 whatever is wrong; only a wrong command line is 64 |
| Read the project files and git now | `dragsilk sync [--repo <folder>] [--since <sha>]` (the server also does it every 30 seconds) |
| Is this work item or bug known | `dragsilk exists <work-slug\|BUG-id> [--json]` |
| What is inconsistent | `dragsilk doctor [--json]`. Each line names the one command that clears it |
| What the code says about a record | `dragsilk code <BUG-id\|I-n\|P-n\|work-slug>` |
| A bug is about this file | `dragsilk bug-file <BUG-id> <path> [--lines A-B \| --symbol fn] [--confirmed]` |
| A merge has no `Work:` line and history cannot change | `dragsilk link-merge <commit> <work-slug> --reason "…"`, or `--none --reason "…"` for an integration merge |
| All of a work item's commits are merged and more is owed | `dragsilk more-owed <slug> --reason "…"` (`--clear` takes it away) |

The graph shows what git and the log prove next to the stage you typed: merged into which release branch and when, commits not merged yet, and "idle 2 d, nobody on it" for work with no write and no commit for `work_idle_hours`. When every commit of a work item is held by a release tag, the sync sets it to `released` (switch off with `auto_release: false`). No command closes a release for an agent.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success. For `sync`, `exists`, `doctor`: ok, known, nothing listed |
| 1 | The command failed |
| 2 | `wait`: `--timeout` passed with nothing to read |
| 3 | `exists`: not known |
| 4 | The server is not reachable (`sync`, `doctor`, `wait`) |
| 5 | `doctor` lists something to act on |
| 64 | A wrong command line, for every command |
| 130, 143 | `wait` was stopped by SIGINT or SIGTERM |

## When the server is not reachable

If the server is not running, the database is down, or nothing answers within 5 seconds, a **write** does not fail and does not hang. It saves the call in `outbox/calls.jsonl` in the data home, says so on stderr, prints one line on stdout that starts with `QUEUED`, and exits 0:

```text
QUEUED stage login-page review (outbox: 1 waiting, not sent yet; the server is not reachable)
```

Go on with your work; do not repeat the command. The saved calls are sent, in order, by the next `dragsilk` command that reaches the server, by `dragsilk outbox --replay`, and when the server starts. Each call carries its own key, so a call is applied once even if it is sent twice. A call the server refuses for its content moves to `outbox/refused.jsonl` with the reason.

What differs while the server is away:

- A **read** (`show`, `list`, `feed`, `verify`) cannot be answered: exit 1 with a plain message.
- `dragsilk ask` prints `QUEUED …` instead of the `W<n>`. The number is given when the call is sent. The same holds for `dragsilk new item`.
- `dragsilk sync` and `dragsilk wait` say the server is not reachable (exit 4). `dragsilk sync --quiet` still exits 0.
- `dragsilk outbox` lists what waits and what was set aside.
- A write over [MCP](mcp.md#a-write-while-the-server-is-down) is kept in the same outbox, with the same key and data home, and answers `QUEUED, not recorded yet`.
