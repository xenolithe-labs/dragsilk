# Dragsilk

A local tracker for people who work with coding agents: what the agents did, what waits on you, and what was decided, on one page.

- Agents write the record with one command, `dragsilk`. You read it, and answer questions, in a local web page.
- The record is a graph (Neo4j) behind one GraphQL API: roadmap, work in flight, bugs, decisions, evidence, test runs.
- Git is read, not asked: commits that name a work item link themselves to it.
- It runs on your computer. Nothing is sent anywhere.
- Status: early. There is no stability promise before 1.0 (see [Status](#status)).

![The first page of Dragsilk: the roadmap, here with the made-up sample project](docs/images/page.png)

## Quick start

You need Node 26 or newer, [pnpm](https://pnpm.io), git and Docker with Compose. Details and checks: [install](docs/install.md).

```sh
git clone https://github.com/xenolithe-labs/dragsilk.git dragsilk
cd dragsilk
pnpm install
pnpm start
```

`pnpm start` makes your data home (`~/.dragsilk`), starts the database container, then the server. Open `http://127.0.0.1:4600`.

**Port in use?** Then `pnpm start` stops with `port N is not free` (or `no free port from 4600 to 4610`), says what holds the port (another server of this tool, and whether it serves your data folder, or another program) and what to set: `DRAGSILK_PORT=4650 pnpm start` (1024 to 65535; then `dragsilk` needs `DRAGSILK_URL=http://127.0.0.1:4650`) or `"port"` in `dragsilk.config.json` (4600 to 4610). More: [install](docs/install.md#port-in-use).

In a second terminal, in the same folder, look around with a made-up project, then put your own in:

```sh
pnpm sample:load
pnpm project:init /path/to/your/git/repository --name acme-app --title "Acme App"
```

Restart `pnpm start` after `project:init`, then write a first record:

```sh
pnpm dragsilk new item --project acme-app --release backlog --title "Add login page" --summary "Users can sign in with email and password"
pnpm dragsilk list items --release acme-app@backlog
```

The new item shows on the page. Next steps:

1. Read [the concepts](docs/concepts.md) (ten minutes).
2. Describe your project: [the project profile](docs/project-profile.md), [commits](docs/commits.md), [project files](docs/project-files.md) and [settings](docs/settings.md).
3. Brief your coding agent: [agents](docs/agents.md), or [MCP](docs/mcp.md) if its host speaks it.

## Documentation

| Page | For |
| --- | --- |
| [Install](docs/install.md) | Requirements, setup, the data home, two installations on one machine, stopping, updating |
| [Concepts](docs/concepts.md) | What the parts are and which you can configure |
| [Settings](docs/settings.md) | The installation's settings and environment variables |
| [The project profile](docs/project-profile.md) | Every key of `projects/<id>/project.json` |
| [Renaming a project](docs/project-rename.md) | `pnpm project:rename`: a new id for a project, its releases and its profile |
| [Commits](docs/commits.md) | The commit contract, `rule_start`, and the commit hook |
| [Project files](docs/project-files.md) | The fixed formats for bugs, features, test runs and research |
| [Protocol](docs/protocol.md) | How agents and people use the commands, step by step |
| [Command reference](docs/cli.md) | Every command, with an example |
| [Health lists](docs/doctor.md) | What `dragsilk doctor` lists and which lists fail it |
| [Agents](docs/agents.md) | The text to paste into an agent's brief |
| [MCP](docs/mcp.md) | Using Dragsilk from an MCP client |
| [Security](docs/security.md) | What it protects, and the known limits |
| [Known issues](docs/known-issues.md) | What is broken or untested in 0.1.0 |
| [Known limits](docs/known-limits.md) | What Dragsilk does not protect you from: copies and moves of the data folder, passwords, roles |

## Status

Version 0.1.0 (unreleased). It works for one person on one computer. Expect rough edges and changes between 0.x versions without a migration path. There is no stability promise before 1.0. Browser end-to-end tests are not part of this release ([known issues](docs/known-issues.md)).

Teams, a hosted server and installing from a package manager are not supported. See [support](SUPPORT.md).

## Contributing and conduct

Issues and discussion are open. Outside code is not accepted at first: see [CONTRIBUTING](CONTRIBUTING.md). One maintainer decides: see [GOVERNANCE](GOVERNANCE.md). Everyone follows the [code of conduct](CODE_OF_CONDUCT.md). Changes by version: [CHANGELOG](CHANGELOG.md).

## Licence

Apache License 2.0 (see `LICENSE`). Read the [known limits](docs/security.md) before you install. Dragsilk runs a Neo4j Community database in a container; Neo4j has its own licence, which you accept when you pull the image.
