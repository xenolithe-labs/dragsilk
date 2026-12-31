# Concepts

What Dragsilk is made of, and which parts you can change. Read this once; the other pages assume it.

## The idea

Many agents leave marks in one shared place, and the next agent (or you) follows them. Dragsilk is that place. An agent that starts work says so, reports each stage and check, and hands back. You see it on a page and answer the questions that are yours.

There are three kinds of people in the record:

| Role | Does |
| --- | --- |
| **Owner** | You. Answers decisions, sets bug severity, moves items between releases, closes releases, can undo any change. Acts through the page. |
| **Lead agent** | An agent that plans work: makes items and work items, reads what you changed (`dragsilk feed`) and acts on it. The commands call it the orchestrator. |
| **Agent** | An agent that does one work item and reports on it. |

Only the owner answers a decision, in the page. A name that starts with `owner` cannot be used by an agent: the commands refuse it. Know the limit: the tracker cannot tell the owner's page from a program on your computer that copies what the page sends, and `dragsilk decision --answer` records an answer "by comment" for anyone who runs it. See [security](security.md#known-limits).

## Three tiers

Every part of Dragsilk is in one of three tiers.

| Tier | Meaning | Who changes it |
| --- | --- | --- |
| **Fixed** | The same in every installation. A change is a new version of Dragsilk. | Dragsilk |
| **Configured** | Values in a settings or profile file: names, folders, patterns, limits, switches. No code. | You |
| **Plugged in** | Code that you add to read a source Dragsilk cannot read by configuration. | Not available in 0.1.0 |

Dragsilk loads no project code. Where a source needs reading, it has one fixed file format that your project writes: see [project files](project-files.md).

## The parts

| Part | What it is | Tier |
| --- | --- | --- |
| **Record model** | The types of record: project, release, initiative, item, work item, decision (with options), bug, evidence, research, comment, change. | Fixed |
| **Roles and authority** | The table above. Every change has an author. | Fixed |
| **Protocol** | The `dragsilk` commands, their exit codes, the outbox, `wait` and the feed. See [protocol](protocol.md). | Fixed |
| **Projects and releases** | Several projects in one graph. A release id is `<project>@<version>`, for example `acme-app@1.2.0`. Two shelves hold work with no release yet: `backlog` and `later`. | Fixed ids; projects are configured |
| **Data home** | The folder where one installation keeps its settings, secrets, export, outbox and evidence, apart from the code. See [install](install.md#the-data-home). | Fixed layout; location is configured |
| **Project profile** | One folder per project in the data home, with `project.json`. See [the project profile](project-profile.md). | Fixed schema; you write the values |
| **Repositories and lines** | The git repositories a project is built in, which branches are release lines, which is the reference. Read only. | Configured |
| **Commit contract** | How a commit names its work item, so the graph builds itself from git. See [commits](commits.md). | Configured |
| **Stage flow** | The stages of a work item: `brief`, `design`, `design-review`, `build`, `review`, `fix`, `merged`, `combined-check`, `proof`, `owner-word`, `released`. | Fixed in 0.1.0 |
| **Vocabularies** | Lists of words (bug severity, work states). | Fixed in 0.1.0 |
| **Sources** | Readers of your project's bug files, feature list, test run records and research notes. | Fixed formats |
| **Checks** | `dragsilk doctor` lists what is inconsistent and the command that clears each item. See [health lists](doctor.md). | Fixed; thresholds configured |
| **Hook** | A `commit-msg` hook that checks the message of each commit in your repository. | Fixed script |
| **Sessions and leases** | An agent's claim of a work item can be exclusive for a time. | Fixed; the length is configured |
| **MCP server** | The same operations for an agent host that speaks MCP. See [MCP](mcp.md). | Fixed |
| **Device access** | Opening the page to your phone on a home network, by pairing. Off by default. | Configured |

"Fixed in 0.1.0" means you cannot change it yet. A project that needs another record type, stage or severity word should open an issue.

## Commits are facts

The commit contract is the one rule your repository follows. Put a trailer on each commit:

```text
feat(login): add the sign-in page

Work: login-page
```

A fix names a bug, in the same paragraph, or says there is none:

```text
Work: login-page
Bug: BUG-20270105-sign-in-button-dead
```

```text
Work: login-page
Bug: none (typo in a comment)
```

From the trailers Dragsilk learns which commits belong to which work item, which files they changed, and (from release tags) when the work shipped. You never type that by hand. The exact rules, the hook and the settings are in [commits](commits.md).

## Three kinds of data

| Kind | Examples | If you lose it |
| --- | --- | --- |
| **Records** | Decisions, work items, comments, evidence | Restore from the export or a backup |
| **Cache** | Commits, files, links read from git and project files | Rebuilt by `dragsilk sync` |
| **Observations** | Test runs, mechanical facts that git does not hold | Not rebuildable from git: back them up |

The server writes the whole graph to a text export after changes and commits it in the data home's own git repository.

## What is not here

No accounts, no hosted server, no team features. Two people at once are not designed for. Nothing leaves your computer.
