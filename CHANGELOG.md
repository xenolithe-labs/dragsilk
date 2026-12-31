# Changelog

All notable changes, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [Semantic Versioning](https://semver.org/) except that anything may change before 1.0.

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
