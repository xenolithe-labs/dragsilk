# Command reference

Every `dragsilk` command, with what it does and an example. For when to use which, see [the protocol](protocol.md). For where `dragsilk` runs and what it needs, see [install](install.md#use-the-command-from-a-second-terminal).

`dragsilk help` prints the list of all commands with their flags; `dragsilk help <command>` (or `dragsilk <command> --help`) prints only the lines of that command. A wrong command line always exits 64.

Ids in the examples (`I-003`, `W2`, `BUG-20270105-sign-in-button-dead`, `R-001`) are invented; the ones your installation prints differ. The example project is `acme-app`.

Three things apply everywhere:

- `list`, `show` and `feed` take `--json`.
- A command about a project takes `--project <id>`. Without it `dragsilk` uses `DRAGSILK_PROJECT`, the folder you are in, or `default_project` in the [settings](settings.md#installation-settings). A release name such as `backlog` that exists in more than one project must be written `acme-app@backlog`.
- When the server is not running, a **write** is saved in the outbox and `dragsilk` prints `QUEUED ...` and exits 0. See [protocol](protocol.md#when-the-server-is-not-reachable).

In the tables, **lead agent** marks commands the help lists under "Orchestrator": they are for the agent that plans the work (your lead agent). The tracker records who ran them but does not stop another agent from running them over the command line; see [who may do what](#who-may-do-what).

## Work: an agent doing a work item

| Command | What it does | Example |
| --- | --- | --- |
| `claim <slug> --agent <id> --model <m> --branch <b> --worktree <w> [--lease <minutes>]` | Takes a work item and sets it running. With a session (`DRAGSILK_SESSION`) or `--lease`, the claim is exclusive for that long. | `dragsilk claim login-page --agent agent-7 --model example-model --branch feat/login-page --worktree login` |
| `renew <slug> [--minutes <n>]` | The lease holder extends its lease from now. Any write of its session does too. | `dragsilk renew login-page --minutes 45` |
| `stage <slug> <stage> [--state <s>] [--on owner\|agent\|machine] [--note "..."]` | Moves a work item to a stage. `--state` is `running`, `waiting`, `blocked`, `paused`, `queued`, `done` or `dropped`. | `dragsilk stage login-page build --state running --note "started"` |
| `check <slug> "<name>" pass\|fail\|not-run [--note "..."] [--run <machine/run_id>]` | Records a check. `--run` names the [test run](project-files.md#test-runs) that proves it; refused unless that run is on a commit and agrees with the result. | `dragsilk check login-page tests pass --run local/run-green --note "unit run"` |
| `review <slug> design\|security\|code\|walkthrough "<verdict>" [--file <path>]` | Records a review. | `dragsilk review login-page code "approved with notes"` |
| `note <slug> brief\|plan\|deviation\|next\|report\|log "<text>"` or `--file <path>` | Adds a note to a section of the work item. A note is stored as written: it is not scanned for secrets. | `dragsilk note login-page plan "Form first, then the API call"` |
| `evidence <id> <file>... [--title "..."] [--option <key>] [--before\|--after]` | Copies files into the data home and attaches them to a work item, bug or decision. `--before` and `--after` mark a picture of a bug. | `dragsilk evidence login-page output.txt --title "Run output"` |
| `option-picture <W-id> <option> <file>... [--title "..."]` | Attaches a picture to one option of a decision. | `dragsilk option-picture W2 a sketch.png` |
| `bug <slug> <BUG-id> [--picture <file>]...` | Links a bug file you logged in your branch to the work item. | `dragsilk bug login-page BUG-20270105-sign-in-button-dead` |
| `handback <slug> --summary "..." [--report <file>]` | Hands the work item back to the lead agent. | `dragsilk handback login-page --summary "Form done, API call not started"` |
| `ask "<question>" --summary "..." --option "a=..." --option "b=..." --rec a --about <slug> [--context "..."] [--option-picture a=<file>]...` | Asks the owner a question. Prints the decision's number, `W<n>`. Go on with your recommendation. | `dragsilk ask "Which hash?" --summary "Pick a password hash" --option "a=argon2" --option "b=bcrypt" --rec a --about login-page` |
| `comment <id> "<text>" [--also <id>]...` | Comments on a record. The latest comment decides whose turn it is. | `dragsilk comment login-page "Should the form remember the email?"` |
| `more-owed <slug> --reason "..."` or `--clear` | Says all of a work item's commits are merged and more is still owed on it (a work item in several parts). It lapses when a new commit names the work. | `dragsilk more-owed login-page --reason "API call still owed"` |
| `depends <slug> <on-slug> [--remove]` | Says a work item waits for another to finish. A cycle is refused. | `dragsilk depends cart-page login-page` |
| `depends <slug> [--json]` | Lists what the work item waits for and what waits for it. | `dragsilk depends cart-page` |
| `ready [--json]` | Lists the work that can start now: queued or running, before `merged`, held by nobody, every dependency finished. | `dragsilk ready` |
| `work <slug> --remove-stub` | Removes a work item that a commit made and nobody touched. The slug is not made again. **Lead agent.** | `dragsilk work unknown-thing --remove-stub` |

## Links between records

| Command | What it does | Example |
| --- | --- | --- |
| `also <CM-id> <id> [--remove]` | Makes a comment also about another record. | `dragsilk also CM-37 I-003` |
| `area <I-id> <package\|folder/> [--remove]` | Sets the folder or package an item is expected to touch. | `dragsilk area I-003 src/login/` |
| `recheck <BUG-id> <path>` | Re-checks a bug's file link against git. | `dragsilk recheck BUG-20270105-sign-in-button-dead src/login/form.ts` |
| `code <BUG-id\|I-n\|P-n\|work-slug> [--json]` | Shows what the code says about a record: files, commits, packages. | `dragsilk code login-page` |
| `bug-file <BUG-id> <path> [--repo name] [--lines A-B \| --symbol fn] [--at <sha>] [--confirmed] [--remove]` | Says a bug is about a file. | `dragsilk bug-file BUG-20270105-sign-in-button-dead src/login/form.ts --lines 1-1 --confirmed` |
| `link-merge <commit> <work-slug> --reason "..." [--repo name]` | A merge with no `Work:` line belongs to this work item. The line leaves `dragsilk doctor`. | `dragsilk link-merge b3a24c89 login-page --reason "merge message written by git"` |
| `link-merge <commit> --none --reason "..."` | The merge has no work item, on purpose. | `dragsilk link-merge b3a24c89 --none --reason "plain integration merge"` |
| `feature-doc <feature id> <path> --confirm \| --dismiss \| --remove` | Confirms or dismisses a document found for a feature by text. | `dragsilk feature-doc login.sign-in docs/research/hashing/README.md --confirm` |

## Validity: when a link stopped being true

Three links carry the time they became true: work builds an item, an item covers a bug, a decision is about a work item, item or bug. A link that stops being true is closed, not deleted.

| Command | What it does | Example |
| --- | --- | --- |
| `stop-link <from> <to> --reason "..." [--at <day\|time>]` | Closes a link. **Lead agent.** Over MCP it is refused. | `dragsilk stop-link cart-page I-003 --reason "split out"` |
| `links [<id>] [--as-of <day\|time>] [--stopped] [--json]` | Lists the links as they were at the end of that day (default: now). `--stopped` shows the closed ones. Read only. | `dragsilk links --as-of 2026-12-30` |

## Extracted facts

A fact that your model took from the text of a record. It is marked "extracted", shown on the record's page under "Extracted (not typed)", and counted in nothing typed.

| Command | What it does | Example |
| --- | --- | --- |
| `extracted add <subject id> --statement "..." --source <record id> (--quote "..." \| --lines 12-18) --model <model> [--object <record id>]` | Records a fact. Prints `X-001`. | `dragsilk extracted add login-page --statement "The form needs a rate limit" --source W2 --quote "Pick a password hash" --model example-model` |
| `extracted list [--about <id>] [--state extracted\|confirmed\|dismissed\|all] [--json]` | Lists them. Default: all but the dismissed. | `dragsilk extracted list` |
| `extracted confirm <X-id> [--note "..."]` | The owner only, on the page. An agent is refused. | `dragsilk extracted confirm X-001` |
| `extracted dismiss <X-id> [--note "..."]` | The owner, or the agent that wrote the fact, dismisses it. | `dragsilk extracted dismiss X-002 --note "not needed"` |

## Research

| Command | What it does | Example |
| --- | --- | --- |
| `research check [--json]` | Read only, on this computer: for every file under the research folder of every configured repository, the path, the verdict (`shown`, `withheld`, `denied`, `not a regular file`, `not checked`), the rule and the line. Never any text. | `dragsilk research check` |
| `research <R-id> --also <id> \| --remove <id> \| --superseded-by <R-id\|none>` | Links a research record to another record, or says a newer one replaces it. | `dragsilk research R-001 --also I-003` |
| `research add --title "..." --location <repo-path \| https://... \| vault:<root>/<path>> [--about <id>]... [--summary "..."]` | Records a web address, a vault file, or a file that is not a topic folder of the research folder, and prints its id (`R-001`). A topic folder of the research folder is refused: its record is made from its README by `dragsilk sync`. | `dragsilk research add --title "Login flows" --location https://example.com/login --about I-003` |

## Reading

| Command | What it does | Example |
| --- | --- | --- |
| `show <id>` | Shows one record: a work slug, `I-n` item, `W<n>` decision, `BUG-...`, `E-n` evidence, `P-n` initiative, a release (`acme-app@backlog`), a feature id or `R-001` research. A work item or bug also lists the features it touches. | `dragsilk show login-page` |
| `list work` | Work items. One that is open and has nobody on it shows `idle <time>, nobody on it`. | `dragsilk list work` |
| `list queue` | The queue, and the records whose turn is the agent's. | `dragsilk list queue` |
| `list decisions [--turn owner\|agent]` | Decisions, with whose turn it is. | `dragsilk list decisions --turn owner` |
| `list bugs [--severity S] [--open]` | Bugs. | `dragsilk list bugs --open` |
| `list items [--release R] [--initiative P]` | Items in the roadmap's order. | `dragsilk list items --release acme-app@backlog` |
| `list comments [--about <id>] [--json]` | Comments, newest first. | `dragsilk list comments --about login-page` |
| `list features [--domain X] [--status planned\|in-progress\|shipped] [--edition <name>] [--search text] [--json]` | Features from the [feature list](project-files.md#features). `--edition` filters on the word in the feature's `attributes.edition` (the manifest's own word). | `dragsilk list features --domain login` |
| `list research [--about <id>] [--state current\|superseded] [--kind repo\|web\|vault] [--search text] [--json]` | Research records. | `dragsilk list research` |
| `list registry-initiatives [--json]` | The feature list's initiatives and the tracker initiative each is mapped to. | `dragsilk list registry-initiatives` |
| `list initiatives`, `list releases` | Initiatives; releases with order, kind, status and counts. | `dragsilk list releases` |
| `prime <id> [--budget N] [--json]` | One ranked read about a record, to give an agent context before it starts work. Never longer than the budget in characters (default `prime_budget_chars`, 1500). | `dragsilk prime login-page --budget 400` |
| `find <words...> [--limit N] [--json]` | Records whose id or title holds every word, any status. A whole id typed first, live before archived. | `dragsilk find login --limit 3` |
| `feed [--all]` | What the owner changed since you last acknowledged. **Lead agent.** | `dragsilk feed` |
| `info [--json] [--operations]` | Where the GraphQL API is, how to call it, the schema and the rules; `--operations` lists every operation with an example. | `dragsilk info --operations` |
| `verify` | Checks that the graph answers and every evidence file exists. | `dragsilk verify` |
| `exists <work-slug\|BUG-id> [--json]` | Exit 0 if the tracker knows it, 3 if not. | `dragsilk exists login-page` |

## Lead agent: planning

| Command | What it does | Example |
| --- | --- | --- |
| `new item --title "..." --release R --summary "..." [--body "..."] [--context "..."]` | Makes a roadmap or backlog item. Prints `I-n`. | `dragsilk new item --project acme-app --release backlog --title "Add login page" --summary "Users can sign in with email and password"` |
| `new work <slug> --title "..." --summary "..." --item I-n \| --from BUG-...\|I-...` | Makes a work item. With `--release R` instead of `--item` it builds no item. | `dragsilk new work login-page --project acme-app --item I-003 --title "Login page" --summary "Build the sign-in form"` |
| `new initiative --title "..." --summary "..." [--goal "..."] [--item I-n]...` | Makes an initiative: a project with a goal. Prints `P-n`. | `dragsilk new initiative --title "Accounts" --summary "Everything about accounts" --goal "Users can sign in" --item I-003` |
| `initiative <P-n> [--title T] [--goal G] [--status active\|paused\|done\|dropped] [--repo-slug <slug> \| --no-repo-slug]` | Changes an initiative. | `dragsilk initiative P-001 --status paused` |
| `item <I-id> [--title T] [--description D \| --file P] [--release R] [--initiative P-n\|none] [--status S]` | Changes an item. | `dragsilk item I-003 --description "Email and password sign-in"` |
| `set <id> [--summary "..."] [--context "Where it comes from: ... Why it matters: ..."] [--replace]` | Sets the one-line summary or the context of a release, initiative, item, work item or decision. `--replace` changes a summary a person wrote; the owner can undo it. | `dragsilk set login-page --summary "The sign-in form and its API call"` |
| `link <I-id> <work-slug\|BUG-id\|W-id>`, `unlink ...` | Ties work, a bug or a decision to an item, or takes it away. | `dragsilk link I-003 W2` |
| `archive <id>`, `restore <id>` | Takes a record out of the working lists, or back. | `dragsilk archive cart-page` |
| `decision <W-id> --answer <key> --note "..."` | Records an answer the owner gave outside the page, as "owner, by comment". See [who may do what](#who-may-do-what). | `dragsilk decision W2 --answer a --note "owner, by comment"` |
| `decision <W-id> --d D<number>` | Logs the D-number of a decision. Any agent may. A decision that has one keeps it: an agent's different number is refused with the one that is set; only the owner changes it. | `dragsilk decision W2 --d D100` |
| `decision <W-id> [--question Q] [--option a=...]... [--context C \| --context-file P] [--reopen]` | Edits a decision. An edit never moves the recommendation, and an agent cannot change the text of the recommended option. When an agent changes the title, the context or an option's text, the decision gets a comment that says who, what and the old and new words. | `dragsilk decision W2 --question "Which password hash?"` |
| `decision <W-id> --rec <option> --why "<reason>"` | Changes the recommendation of an open decision. The old one, the day, who and the reason are kept, and the owner gets a comment. | `dragsilk decision W2 --rec b --why "bcrypt is simpler here"` |
| `ack <n>...` or `ack --all` | Acknowledges what `feed` showed. | `dragsilk ack --all` |
| `wait [--for decision\|feed\|comment\|any] [--about <id>]... [--timeout <seconds>] [--json]` | Run it in the background instead of polling: it ends when there is something to read. It never acknowledges. | `dragsilk wait --for decision --about W2 --timeout 600` |

Moving items between releases, creating, ordering and closing releases, the order of steps and initiatives, and a bug's severity belong to the owner, in the page. There is no command: ask with `dragsilk ask`.

## Test runs

Runs come from one `dragsilk-run.json` per run folder in the run inbox: see [project files](project-files.md#test-runs).

| Command | What it does | Example |
| --- | --- | --- |
| `runs [--since 7d\|2026-12-01] [--level L] [--machine M] [--failed] [--unclassified] [--limit N] [--json]` | Lists imported runs and what they cost. `--unclassified` is the work list. | `dragsilk runs --failed` |
| `run <machine/run_id \| run id \| prefix> [--json]` | One run: stages with seconds and queue wait, failures with their signatures, the cause. | `dragsilk run local/2027-01-05T10-00-00-abc1234` |
| `run raw <run> [--file <name>] [--out <folder>]` | Unpacks the raw report files of a run on this computer and prints names and sizes, never content. They are unredacted: local use only. | `dragsilk run raw local/2027-01-05T10-00-00-abc1234 --out ./raw` |
| `run cause <run> <class> [--stage <id>] [--signature <sig>] [--bug BUG-...] [--note "..."]` | Says why a failed run failed. Class: `product`, `test`, `infra-memory`, `infra-port`, `infra-container`, `infra-other`, `operator`, `voided`, `unknown`. `product` needs `--bug`, or "fixed in this branch" in `--note`. | `dragsilk run cause local/2027-01-05T10-00-00-abc1234 test --note "flaky test"` |
| `run cause <run> --remove [--stage <id>] [--signature <sig>]` | Takes a cause away, also one whose run is gone. | `dragsilk run cause local/2027-01-05T10-00-00-abc1234 --remove` |
| `run void <run> --note "..."` | The record does not count (the tree changed after it, or the run was narrowed by mistake). | `dragsilk run void local/run-green --note "wrong tree"` |
| `bugs found-by [--since 2026-12-01] [--json]` | Bugs by who found them (source, severity, kind) and the ones that escaped every tier. | `dragsilk bugs found-by` |
| `tests report [--since 7d\|2026-12-01] [--json]` | What the runs, the bug files and git say about the test system, and what it cannot answer yet. | `dragsilk tests report` |
| `tests import` | Reads the run inbox now. The server does it with every sync. | `dragsilk tests import` |
| `tests archive-raw --missing` | Adds the raw report to archived runs that have none, when the run is still in the inbox. It only adds. | `dragsilk tests archive-raw --missing` |
| `tests import --rebuild --owner-word "..." [--accept-loss machine/folder,...]` | Deletes the run observations and reads the inbox again; causes stay. Needs the owner's word. Never kept in the outbox. | |

## Files and the graph

| Command | What it does | Example |
| --- | --- | --- |
| `sync [--repo <path>] [--since <sha>] [--quiet]` | Reads your repositories, bug files, feature list, research and the run inbox now. The server does it every `sync_interval_seconds`. `--quiet` returns at once with `requested` and exits 0 whatever is wrong. | `dragsilk sync` |
| `doctor [--json]` | Lists what is inconsistent. See [health lists](doctor.md). Exit 5 when anything needs action. | `dragsilk doctor` |
| `outbox [--replay \| --resend]` | Lists the writes kept while the server was away and the ones set aside, with the reason; `--replay` sends them now; `--resend` queues again the writes set aside only because they were saved in the folder this data home had before a move (`pnpm db:adopt --moved-from`). | `dragsilk outbox --resend` |
| `snapshot` | Writes one HTML page of the records into `data/snapshots/` of the data home. | `dragsilk snapshot` |
| `export [--allow-shrink]` | Writes the graph to `export/graph.jsonl` and commits it in the data home. The server does it by itself after changes and when it stops. It refuses a database whose mark is not this data home's, and a fall of the records of more than `export_shrink_max_percent` since the last export unless `--allow-shrink` says it is meant. | |
| `backup [--require-copy] [--claim]` | Copies the export and the evidence files to `backup_dir` at once. The server does it by itself after changes. The folder's `.data-home.json` names the data home it belongs to; another data home that still exists is refused. A folder that already holds backups and has no owner file (written before owner files) is claimed only with `--claim`, once, with the database up. | `dragsilk backup --claim` |
| `restore-graph <file> --into <bolt url> --yes-this-database [--password-file <path>] [--live-database]` | Loads an exported graph file (`export/graph.jsonl`) into the database at that address. `--yes-this-database` says you mean that one. | |
| `mcp [--agent <name>] [--session <id>]` | The [MCP server](mcp.md) for agents, on stdio. Writes are recorded as `--agent`, else `DRAGSILK_BY`. | `dragsilk mcp --agent agent-7` |

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success. For `sync`, `exists` and `doctor`: ok, known, nothing listed. |
| 1 | The command failed. |
| 2 | `wait`: `--timeout` passed with nothing to read. |
| 3 | `exists`: not known. |
| 4 | The server is not reachable (`sync`, `doctor`, `wait`). |
| 5 | `doctor` lists something to act on. |
| 64 | A wrong command line, for every command. |
| 130, 143 | `wait` was stopped by SIGINT or SIGTERM. |

`sync --quiet` exits 0 on everything but a wrong command line.

## Who may do what

The tracker tells the owner's page from every other caller. The rules below are what the code does.

- **Only the page is the owner.** An agent name is 1 to 120 printable ASCII characters (U+0020 to U+007E) with no space at the start or the end, for `DRAGSILK_BY`, `--agent`, `--agent` of `dragsilk mcp`, a claim and every `caller.by` the server gets, and a name that starts with `owner` is refused (`an agent name must not start with "owner": that name is the owner's own`). Any other character is refused with the rule named; the server applies it, so no caller can use a look-alike of the owner's name. Answering a decision, setting a bug's severity, moving items between releases, closing a release and undoing a change are the owner's.
- **One exception, by design.** `dragsilk decision <W-id> --answer` records the answer as "owner, by comment", so your lead agent can write down what you told it in a comment. The tracker cannot tell who ran the command. **An agent that runs it answers the decision as you.** It is a known limit: see [security](security.md#known-limits).
- **The commands of the lead agent are not role-checked.** `dragsilk new work`, `dragsilk stage <slug> merged`, `dragsilk decision --rec` and the others under "Orchestrator" work for any name. The rule that an agent does not set `merged` or later is a rule of your brief ([agents](agents.md)), not something the tracker enforces.
- **Over MCP, a little less is offered.** An agent on `dragsilk mcp` cannot call these operations; the server says `<name> is not offered over MCP (<reason>)`: `answerDecision` (owner only: `decision --answer` is refused over MCP, and so is accepting a recommendation); `confirmExtractedFact` (owner only); `archive`, `restore`, `removeStub`, `linkMerge`, `stopLink`, `setExpectedArea`, `removeExpectedArea`, `setFeatureDocument`, `researchRemove`, `researchSupersede`, `commentAlsoRemove` (the lead agent, command line only); and the machine's own `syncNow`, `importLegacy`, `importRuns`, `setRunCause`, `addEvidence`, `linkBugFile`, `unlinkBugFile`, `recheckBugFile`. `feed` and `ack`, `decision --d`, `--rec` and the edits, and the other lead-agent commands (`new work`, `new item`, `new initiative`, `item`, `initiative`, `link`, `unlink`, `more-owed`) have an operation with the same rules as the command; three arguments are not offered: `item --release` (moving an item to another release is the owner's), `decision --reopen`, and `ack --all` (the feed over MCP is a bounded page). `wait` has no operation: a call that blocks does not belong in a tool call; poll `feed`. See [MCP](mcp.md#what-it-will-not-do).
