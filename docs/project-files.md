# Project files

How your project's bugs, features and test runs reach Dragsilk. Each kind has one fixed, versioned file format in a standard place. Dragsilk reads the files; it never writes them and never runs project code. If your own files look different, convert them with your own script, on your side.

| | Bugs | Features | Test runs |
| --- | --- | --- | --- |
| Format | Markdown with front matter, one file per bug | One JSON file | One JSON file per run |
| Standard place | `.dragsilk/bugs/<id>.md` in your repository, read in every checkout and worktree | `.dragsilk/features.json` in your repository, read from git at the reference branch | `<runs_inbox>/<machine>/<run-id>/dragsilk-run.json` |
| Move it with | `sources.bugs.path` | `sources.features.location` and `.path` | the `runs_inbox` setting |
| Schema | [bug.schema.json](../schema/bug.schema.json) | [features.schema.json](../schema/features.schema.json) | [run.schema.json](../schema/run.schema.json) |

The places are set in the [project profile](project-profile.md) (and, for runs, the [settings](settings.md)). The project profile has its own schema, [project.schema.json](../schema/project.schema.json).

## Rules for all three

- **Read only.** Dragsilk never writes into your repository or a run folder.
- **Text is untrusted.** Free text passes the read gate before the page shows it. A bug file that looks like it holds a secret is withheld. See [security](security.md).
- **Bounded.** A bug file is at most 1 MB and its front matter at most 16 KB or 500 lines; a feature list at most 8 MB; a run record at most 16 MB. A file over its limit is refused with one line in `dragsilk doctor`, and the last good copy stays.
- **Versioned.** Each file says `format: 1`. A format number Dragsilk does not know is refused with a line that names the number it reads (`the manifest has format 2: this build reads features format 1`). Before 1.0 a version can change a format; the [changelog](../CHANGELOG.md) says so.
- **Unknown keys.** In bug front matter an unknown key is refused, so typos show. In the two JSON formats an unknown top-level key is refused, and a key that starts with `x-` is ignored anywhere, so you can keep your own data in the file.
- **No links out.** A bug file, or its folder, that is a symbolic link, or that resolves outside the checkout, is not read, and `dragsilk doctor` says so.

## Bugs

**Where:** `.dragsilk/bugs/<id>.md`, in every checkout and worktree of the repository that `sources.bugs` names. The file name without `.md` is the id. **Required keys:** `id`, `title`, `status`, `found`.

The smallest valid file:

```markdown
---
id: BUG-20270105-sign-in-button-dead
title: The sign-in button does nothing on the second click
status: open
found: 2027-01-05
---

What happens, what you expected, how to see it.
```

A fuller one:

```markdown
---
format: 1
id: BUG-20270105-sign-in-button-dead
title: The sign-in button does nothing on the second click
status: open
found: 2027-01-05
severity: unknown
area: login
kind: product
source: agent
fixed_in:
---

The button works once. On the second click nothing happens. Seen in `src/login/form.ts:1-1`.
```

A path in backticks in the body, optionally with lines (`src/login/form.ts:10-20`), marks the bug as being about that file.

| Key | Required | Rule |
| --- | --- | --- |
| `format` | no | `1`. Absent means 1. |
| `id` | yes | Matches the profile's `issue_id_pattern` (default `^BUG-[A-Za-z0-9-]{1,200}$`) and equals the file name. |
| `title` | yes | One line, not empty. |
| `status` | yes | `open`, `fixed` or `wontfix`. |
| `found` | yes | `YYYY-MM-DD`. |
| `severity` | no | `blocker`, `major`, `minor` or `unknown` (default). The value in a file is a proposal; only the owner sets it in Dragsilk. |
| `area` | no | One line. |
| `kind` | no | `product` (default) or `test`. |
| `source` | no | One lower case word, at most 40 characters: who found it, for example `owner`, `user`, `agent`, `review`. |
| `fixed_in` | no | Commit ids or branch names, separated by spaces or commas. |

The body is free Markdown with no required sections. A commit that fixes the bug carries `Bug: <id>` ([commits](commits.md)). When a file has a problem (an unknown key, a bad status), `dragsilk sync` counts it as a malformed file and says what is wrong with the key, never what the file holds.

## Features

**Where:** `.dragsilk/features.json`, read from git at the project's reference branch. **Required keys:** `format` and `features` (which may be empty).

The smallest valid file:

```json
{
  "format": 1,
  "features": [
    {
      "id": "login.sign-in",
      "domain": "login",
      "status": "shipped",
      "description": "Sign in with email and password."
    }
  ]
}
```

A fuller one:

```json
{
  "format": 1,
  "generated_by": "my-export-script",
  "generated_from": { "ref": "main", "commit": "<40 hex digits>" },
  "generated_at": "2027-01-05T12:00:00Z",
  "packages": [{ "name": "@acme/login", "folder": "packages/login" }],
  "features": [
    {
      "id": "login.sign-in",
      "domain": "login",
      "status": "shipped",
      "description": "Sign in with email and password.",
      "since": "0.2.0",
      "attributes": { "edition": "community" },
      "packages": ["packages/login"],
      "files": ["src/login/**"],
      "help": "docs/help/sign-in.md",
      "documents": [{ "path": "docs/design/sign-in.md", "type": "architecture" }]
    }
  ]
}
```

| Field | Required | Rule |
| --- | --- | --- |
| `format` | yes | `1`. |
| `generated_by`, `generated_from`, `generated_at` | no | Where the file came from. `generated_at` is `YYYY-MM-DDTHH:MM:SSZ`. `dragsilk doctor` lists a file made from another commit than the reference branch's tip. |
| `packages[]` | no | `{ name, folder }`, at most 2000. |
| `features[].id` | yes | `<domain>.<kebab-name>`: lower case letters, digits and dashes in at least two parts joined by dots, at most 120 characters. Unique. |
| `.domain`, `.status`, `.description` | yes | Domain at most 60. Status is one lower case word (`planned`, `in-progress`, `shipped`). Description at most 2000. |
| `.since` | no | A version, at most 40 characters. |
| `.attributes` | no | `{ word: word }`. The attribute `edition` can be filtered: `dragsilk list features --edition community`. |
| `.packages` | no | Package folders, at most 20. |
| `.files` | no | Globs of the files that exercise it, at most 200. At most 3000 globs in the whole file. |
| `.help` | no | A repository path to its help page. |
| `.documents[]` | no | `{ path, type, note }`, at most 50. `type` is `help`, `architecture`, `initiative-plan`, `board`, `decision` or `other`. |
| `.initiative`, `.agent`, `.coverage` | no | See [features.schema.json](../schema/features.schema.json). |
| `commands[]`, `tools[]`, `initiatives[]` | no | See the schema. |

At most 8 MB and 5000 features. With the file read, `dragsilk list features`, `dragsilk show <feature id>` and `dragsilk show <work-slug>` show which features, files, documents, bugs and work touch each other. A feature list goes stale when nothing regenerates it: run your export from your own commit step, and watch `features-manifest-stale` in `dragsilk doctor` ([health lists](doctor.md)).

## Test runs

**Where:** one folder per run, written by your test tool or a script of yours: `<runs_inbox>/<machine>/<run-id>/dragsilk-run.json`. `runs_inbox` is a [setting](settings.md) (default `runs-inbox` in the data home). `<machine>` is `local` (the machine of this computer, known when the `machines` setting is empty) or a name from the `machines` setting. `run_id` in the file equals the folder name. Other files in the folder are attachments, kept as raw reports. **Required keys:** `format`, `run_id`, `tool`, `level`, `started_at`, `result`, `stages` (which may be empty).

The smallest valid file:

```json
{
  "format": 1,
  "run_id": "run-minimal",
  "tool": "unit",
  "level": "slice",
  "started_at": "2027-01-05T10:00:00Z",
  "result": "passed",
  "stages": []
}
```

A failed run with a stage, a failure and an attachment:

```json
{
  "format": 1,
  "run_id": "2027-01-05T10-00-00-abc1234",
  "tool": "unit",
  "level": "merge",
  "commit": "<40 hex digits>",
  "started_at": "2027-01-05T10:00:00Z",
  "finished_at": "2027-01-05T10:20:00Z",
  "result": "failed",
  "failed_stage": "unit-ts",
  "stages": [
    { "stage": "unit-ts", "tier": "unit", "status": "failed", "duration_ms": 61000,
      "counts": { "ran": 120, "passed": 119, "failed": 1, "skipped": 0, "flaky": 0 } }
  ],
  "failures": [
    { "stage": "unit-ts", "tier": "unit", "file": "src/login.test.ts", "title": "signs in",
      "outcome": "failed", "error_line": "expected 2, got 3", "attempt": 1 }
  ],
  "attachments": [{ "name": "unit.report.json", "kind": "report" }]
}
```

| Field | Required | Rule |
| --- | --- | --- |
| `format` | yes | `1`. |
| `run_id` | yes | Equals the folder name. Letters, digits and `. _ -`. |
| `tool` | yes | One lower case word, at most 40 characters. |
| `level` | yes | One lower case word. Default levels: `slice`, `merge`, `batch`, `release`, `on-demand`. |
| `started_at` | yes | ISO time. |
| `result` | yes | `running`, `passed`, `failed`, `killed` or `crashed`. |
| `stages[]` | yes (may be empty) | At most 200. Each has `stage`, `tier`, `status` (`planned`, `running`, `passed`, `failed`, `skipped`, `killed`, `not-reached`), and optionally `duration_ms`, `queue_ms`, `counts`. |
| `failures[]` | no | Each has `stage`, `tier`, `file`, `title`, `outcome` (`failed`, `timed-out`, `flaky`, `differs`, `errored`), `error_line` and `attempt` (counts from 1), all required. At most 200 per stage; the rest are counted in `failures_capped`. |
| `commit`, `finished_at`, `duration_ms`, `failed_stage`, `workers`, `load`, `line`, `machine`, and more | no | See [run.schema.json](../schema/run.schema.json). |
| `attachments[]` | no | `{ name, kind }`, kind `report`, `log`, `picture` or `other`; at most 100. |

A tier name should be one of the project's `sources.runs.tiers`; an unknown one is stored and listed for information (`runs-unknown-tier`). A run folder with files but no `dragsilk-run.json` is listed by `runs-folder-unread`. A run that proves a check names its commit: see `dragsilk check ... --run` in the [command reference](cli.md).

Read runs with `dragsilk runs`, `dragsilk run <run>` and `dragsilk tests report`. When a run fails, say why: `dragsilk run cause <run> <class>`, with class `product`, `test`, `infra-memory`, `infra-port`, `infra-container`, `infra-other`, `operator`, `voided` or `unknown`. A failed run with no cause is reported as "not classified" and never counted as a product or test failure.

Run reports are stored unredacted, in the data home and in backups. Keep the run inbox on your own computer, and see `runs_backup_raw` in [settings](settings.md).

## Research

A research note is a Markdown file `<topic>/README.md` in the research folder of a repository (`sources.research.path`, default `docs/research`). Dragsilk reads these:

- the **title** from the first heading and the **date** from a `Date:` line;
- the **summary** from the first paragraph under a heading called `Summary`, `Result` or `What it means`, else the first paragraph;
- optional front matter with `about`, `initiatives`, `bugs` and `superseded_by`;
- the ids the text names.

A README is read up to 512 KB. A file that looks like it holds a secret is withheld: the record is kept without the README text. `dragsilk research check` lists every file, its verdict (`shown`, `withheld`, `denied`, ...) and the rule and line, never the text. `dragsilk list research` lists the records. The records are made from the files when the server reads the repository: `dragsilk research add` is refused (see [known issues](known-issues.md)).
