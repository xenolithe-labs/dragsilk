# Changelog

All notable changes, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [Semantic Versioning](https://semver.org/) except that anything may change before 1.0.

## Unreleased

### Changed

- An agent name is 1 to 120 printable ASCII characters (U+0020 to U+007E) with no space at the start or the end, and a name that starts with `owner` is refused. The server applies it to every caller (`caller.by` of every write, a claim, a line of the outbox), so the command line is held to it too; a look-alike of the owner's name (a Cyrillic letter, a zero-width space, a direction mark, a control character) is refused with the rule named. A name with other characters that worked before is refused now.

### Fixed

- MCP: two `write` calls at once are done one after the other in the order they came in, so a write that was queued is not overtaken by a later one.
- MCP: `dragsilk mcp` honours `DRAGSILK_WAIT_MS` as the command line does. When a write times out, the answer says it MAY already be recorded: over `write` the key makes sending it from the outbox safe (applied once); in a program the error says to read before repeating, and that a repeat can create a second record.
- MCP: `feed` with `about` matches what `dragsilk wait --about` matches, including the owner's answer to a decision asked about that record (the matching code is shared with `wait`).
- MCP `execute`: a program may make at most `sandbox_max_writes` writes (new setting, default 20); the next stops it with an error that names the setting, and the writes already made stay applied and are counted. `newWork` with `from` (it takes an entry out of the owner's queue) is not available inside a program.
- MCP: every list read and `feed` take `offset` and answer `nextOffset`, so rows past a page can be reached (150 decisions, the newest owner changes). The order of each list is stable and documented.
- MCP: `listWork`, `listItems` and `listReleases` are scoped to a project as `dragsilk list` is (one shared function for the hint and the scope); a bare `release` is qualified with the project, so `backlog` no longer matches every project's backlog. The argument `project` overrides the default (`all`: every project).
- The server's replay of the outbox sets aside a line whose arguments have the wrong type (a refusal of that line, `BAD_REQUEST`, as the HTTP side answers 400) instead of counting it as a fault that holds back every call behind it.
- What an agent puts in an id or a title is cut and stripped of control and escape characters before it is kept in the outbox's `command`, and the server prints a refused outbox line without them (the server's terminal output is guarded as the command line's is).
- The docs of the MCP channel say that three denials (`editItem` `release`, `editDecision` `reopen`, `acknowledge` `all`) are the client's, that an agent's write has no undo by the owner (the `write` tool description said it did), and what `dragsilk mcp` does at start-up with `DRAGSILK_URL` (it checks the address once and stops when nothing answers). The typed client keeps at most 32 per-name clients.
- The typed client's `query()` parses its document and refuses any operation that is not a query (and a document that does not parse), instead of matching the text: a leading comma, a carriage return after a comment or a leading fragment definition hid a mutation from the old check.

### Added

- MCP: the lists of the command line as reads (`listWork`, `listQueue`, `listItems`, `listReleases`, `listInitiatives`, `listDecisions`, `listBugs`, `listFeatures`) and `doctor`, each one page of compact rows with `total` and `more`. The settings `mcp_list_default` and `mcp_list_max` set the size of a page. `listReady` is `dragsilk ready`.
- MCP: `write` and `execute` take an optional `agent`, the name of one call, so that subagents of one host session are told apart. The name follows the one rule of an agent name; a call as another name than the entry's goes into a session of its own under the host's.
- MCP: a write that finds the server away is kept in the data home's outbox, the one `dragsilk` uses, and answers `QUEUED, not recorded yet` (not a success, not an error). Reads stay errors; a program in `execute` fails as a whole and keeps nothing.
- MCP: `feed` (the owner's changes since the last acknowledgement, a bounded page, oldest first) and `acknowledge` (by number, at most one page of `mcp_feed_max` per call, held by the MCP client only; `all` is not offered by the client; not available in `execute`), for an agent host that polls instead of blocking in `dragsilk wait`. The setting `mcp_feed_max` sets the page.
- MCP: decisions: `decision` reads one, `logDecision`, `editDecision` and `recommendDecision` are the command line's. Answering a decision is not offered over MCP; `editDecision` does not take `reopen`.
- Decisions: `logDecision` does not let an agent overwrite a D-number that is set (refused, naming the number that is there; the owner may correct it). Any agent may call it; it is not owner-only, and it is not available inside `execute`.
- Decisions: when an agent changes the title, the context or the text of an option, the server posts a comment on the decision (who, what changed, the old and the new words), as it does for a changed recommendation, and an agent cannot change the text of the recommended option. This holds for the command line too.
- MCP: the writes of the lead agent, with the same rules as the command line: `newWork`, `addItem`, `editItem`, `setItemStatus`, `setItemInitiative`, `linkItem`, `unlinkItem`, `newInitiative`, `editInitiative`, `setInitiativeRepoSlug`, `setWorkOwed`. `editItem` refuses `release`: moving an item to another release stays the owner's.

## 0.1.0 (unreleased)

First public version.

### Added

- The tracker: a local page and the `dragsilk` command over a graph database, with records for projects, releases, initiatives, items, work, decisions, bugs, evidence, research and comments.
- The protocol for agents: claim, stage, check, note, evidence, ask, handback; an outbox that keeps writes while the server is away.
- Git as a source: commits that carry `Work:` and `Bug:` trailers are linked to work items and bugs. A `commit-msg` hook (`pnpm project:init`, `scripts/hooks-install.ts`) checks the message.
- One fixed format each for bugs, features and test runs, read from standard places in your repository.
- A project profile per project (`projects/<id>/project.json`) with a JSON Schema.
- A data home outside the code checkout for settings, secrets, export and evidence, and one database container per data home, so two installations on one machine stay apart. `pnpm db:adopt` adopts an older container.
- `dragsilk mcp`: an MCP server with four tools (`search`, `context`, `read`, `write`).
- Sessions and leases: a claim can be exclusive for a time (`dragsilk renew`).
- `dragsilk prime`, `dragsilk find`, `dragsilk depends`, `dragsilk ready`: context before work, search, and what can start now.
- Validity on links: `dragsilk stop-link` and `dragsilk links --as-of`.
- Extracted facts (`dragsilk extracted`): facts your model took from a record's text, marked as not typed.
- Checks that name the run that proves them (`dragsilk check --run`), and checks a stage owes (`owed_checks`).
- Device access by pairing, off by default.
- A sample project (`pnpm sample:load`).
- `pnpm secrets:scan <folder>`: the secret net's rules, run over a folder.
- Documentation: install, project profile, commits, settings, project files, protocol, command reference, health lists, agent brief, MCP, security, known issues.

### Fixed

- Network access now starts on Linux. The network listener bound 0.0.0.0 at the port the computer's own listener holds on 127.0.0.1; macOS allows that, Linux answers EADDRINUSE, so the start stopped with "Port N is already in use". On every platform but macOS (Linux is the one supported) the network listener now listens on each private IPv4 address of the computer, at the same port, and follows address changes every 3 seconds ([known limits](docs/known-limits.md#network-access)). On macOS the listener stays on 0.0.0.0. One tightening on every platform: a connection that came in on the network listener is never the computer's own, even from a loopback alias such as 127.0.0.2 (macOS used to serve that as the computer). Otherwise who counts as the computer did not change: a connection from a loopback address to a loopback address.
- A device is served only when both its own address and the address it dialled are on a home network (before, only the address dialled was checked, so a device on another network that routed to a home address of the computer got the pairing page). **An installation with a hand-written range narrower than its network may now refuse phones on a neighbouring subnet.** The network status (`lastRefused`) and one line on stderr name the refused network; add it to `home_networks` if it is yours.
- Virtual bridges, tunnels and VM networks (Docker's `docker0` and `br-…`, libvirt, VPN tunnels, VMware, VirtualBox) are no longer adopted as home networks at the first start, and outside macOS they are not listened on, unless you name them in `home_networks`. A home network saved earlier that is one of them is kept, and the start-up output says so. This covers macOS Internet Sharing and Thunderbolt Bridge too. A container that reaches this computer's loopback (Docker Desktop's `host.docker.internal`) is still served as the computer itself ([known limits](docs/known-limits.md#network-access)).
- A failure while the addresses are re-read, or an error a listener reports after its start (such as EMFILE), is one line on stderr instead of ending the server.
- Switching network access off while it is still being switched on now ends with it off.

### Security

- A foreign `Origin` is refused on every request; the page carries an owner cookie. **This does not stop a program on your computer that fetches the page.** That limit is not fixed ([security](docs/security.md#known-limits), L2).
- Evidence of a type that can run script (HTML, SVG, JavaScript) is a download, not a page.
- The secret net runs over bug files and names about forty token formats. Notes, comments, evidence and run reports are not scanned.

### Not in 0.1.0

- Project code (plug-ins) is not loaded.
- Stages, bug severities and other word lists are not configurable.
- No browser end-to-end tests.
- No package manager install, no container image, no team features.
- See [known issues](docs/known-issues.md).
