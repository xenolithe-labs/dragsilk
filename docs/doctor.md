# Health lists (`dragsilk doctor`)

`dragsilk doctor` lists what is inconsistent in your records, in lists. Each line names the one command that clears it. This page says what every list means and which ones make the command exit 5.

```sh
dragsilk doctor            # text
dragsilk doctor --json     # { exitCode, total, lists: [ { key, title, information, count, why, lines } ] }
```

Every list is printed, with `none` when it is empty. On a new installation some lists marked *for information* show lines, for example `no-summary` for a project's two shelves, and `runs-inbox-stale` until a run is imported; they do not change the exit code. The last line is `doctor: <n> to act on`.

## Exit code

| Code | Meaning |
| --- | --- |
| 0 | Nothing to act on. |
| 5 | At least one list that is **not** "for information" has a line. `total` counts those lines only. |
| 4 | The server is not reachable. |

A list marked *for information* is printed, with `(for information)` in its title, and never changes the exit code. In the tables below, **Fails** says whether a line in the list makes the exit code 5.

A list may only be able to fire after the project's commit rule has started ([commits](commits.md#where-the-rule-starts)). The command says so instead of printing a green `none`, and prints `before the rule: <n> commits` for the commits the rule does not cover.

## Turn a list off

Put its key in `doctor_off` in the [settings](settings.md). The list is then neither shown nor counted. An unknown key is an error that lists the known ones.

```json
{ "doctor_off": ["no-summary", "work-from-commit"] }
```

## Make a process rule count

Two lists encode how a team moves its work, not a fault in your records: `work-merged-stage-behind` and `item-all-work-done`. They are for information. If your team wants them to fail the exit code, name them in `doctor_strict` in the [settings](settings.md). Any other key there is an error at the server's start that lists the two allowed ones.

```json
{ "doctor_strict": ["work-merged-stage-behind", "item-all-work-done"] }
```

## The lists

### Commits and git

| Key | What it means | Fails |
| --- | --- | --- |
| `work-no-commits` | A work item at a stage where commits are expected, claimed after the commit rule started, has no commit that names it. Commit with `Work: <slug>`. | Yes |
| `merged-no-work` | A branch was merged into a release line and the merge has no `Work:` line. Name its work item with `dragsilk link-merge <commit> <slug> --reason "..."`, or say there is none with `--none`. | Yes |
| `commits-not-seen` | A commit names a bug the tracker has no file for (or work it does not know). Fix the trailer, or run `dragsilk sync` once the bug file is in a checkout. | Yes |
| `malformed-trailers` | A commit after the rule started has a `Work:` or `Bug:` trailer that is not valid. History is not rewritten: the line stays and the next commit is written right. | Yes |
| `rule-start-problem` | The tracker could not read where the commit rule starts (the marker file or commit the profile names). The lists that need it cannot be trusted. | Yes |
| `work-slug-invalid` | A commit's `Work:` names a slug that cannot be a work item. Nothing is made from text the tracker cannot trust. | Yes |
| `refused-paths` | Paths or branch names the sync refused to link (absolute, with `..`, inside `.git`, or with a control character). | No |
| `commit-date-out-of-range` | A commit has a date that cannot be stored. It is kept without a date. | No |
| `work-from-commit` | A work item was made from a commit that named it ("stub"), and nobody claimed or linked it. Link it to an item, claim it, or `dragsilk work <slug> --remove-stub` for a typo. | No |
| `stubs-over-cap` | Commits named work that was not made as a stub because `stub_cap` open stubs already exist. | No |

### Bugs

| Key | What it means | Fails |
| --- | --- | --- |
| `fixed-no-fix-commit` | A bug file says `fixed` and no commit carries `Bug: <id>`. The fix commit is how the fixed files are found. | Yes |
| `no-picture` | An open blocker or major product bug about something on screen has no picture (`dragsilk evidence <id> <file> --before`). Only when `sources.bugs.require_pictures` is `true`. | Yes |
| `bulk-fix` | A fix commit changed too many files (`bulk_commit_files`, default 300) to link them to the bug. Name the files: `dragsilk bug-file <id> <path> --confirmed`. | Yes |
| `bugs-folder-missing` | The bug folder (`sources.bugs.path`) is in no checkout. Fix the path, or add the folder with a bug file. | No |
| `fix-other-files` | A fix commit changed none of the files its bug names (maybe the trailer names the wrong bug). | No |
| `bulk-bug-import` | Bugs first committed in one bulk commit may have an "observed at" commit newer than the bug. | No |

### Work

| Key | What it means | Fails |
| --- | --- | --- |
| `work-merged-stage-behind` | Every commit of a work item is merged, and its stage still says it is not. Set the stage (`dragsilk stage <slug> merged --state done`), or say more is owed: `dragsilk more-owed <slug> --reason "..."`. A process rule: for information unless `doctor_strict` names it. | Only with `doctor_strict` |
| `work-idle` | A running work item, or one waiting on an agent, has had no write by an agent and no commit for `work_idle_hours` (default 3). Nobody is on it. | Yes |
| `work-stale-words` | A `next` or waiting note names a decision that was answered, or an item or work item that is done, since the note was written. A new note clears it. | Yes |
| `release-tag-not-closed` | A release's tag exists in the repository and the release is not closed. Only the owner closes a release. | Yes |
| `item-all-work-done` | Every work item of an item is done and the item is still planned or in progress. Set it by hand: `dragsilk item <id> --status done` (an item may need more work). A process rule: for information unless `doctor_strict` names it. | Only with `doctor_strict` |
| `work-will-release` | The sync will set this work to `released` at its next run, because a release tag holds every commit that names it. Switch off with `auto_release: false`. | No |
| `owner-comment-unanswered` | The owner commented on a decision, a work item waiting on them or an open bug, and no agent replied for `owner_comment_reply_hours` (default 24). A reply clears it. | No |
| `check-proof-lost` | A check names the run that proved it, and that run no longer does: it is gone, its result changed, or the work has a newer commit than the run. Run the check again on the newest commit and record it with `--run`. | Yes |
| `checks-owed` | The profile's `owed_checks` says a stage owes a check, the work is past that stage, and no passing check of that name is recorded. | Yes |
| `owed-check-claimed` | An owed check on merged work was typed as passed with no run that proves it. It is claimed, not proved. | No |

### Records

| Key | What it means | Fails |
| --- | --- | --- |
| `model-unknown` | Something in the database is not in the model the server declares (a hand edit, an old version). | Yes |
| `project-rules` | A record has no project, or breaks the rules that give every record exactly one project. | Yes |
| `summary-rules` | A summary or context breaks the rules: a summary is one line of at most 240 characters that says more than the title; a context has two parts and at most 900 characters. | Yes |
| `summary-replaced` | An agent replaced a summary a person wrote, on purpose (`--replace`). The owner can undo it. | Yes |
| `no-summary` | A record has no summary, so its neighbours show its title. | No |
| `decision-context-parts` | A decision written before contexts had two parts keeps its text. | No |
| `judgement-repo-missing` | A judgement (a confirmed bug-to-file link, say) belongs to a repository that is no longer configured. Configure it again, or remove the judgement. | Yes |
| `judgement-target-missing` | A judgement's target could not be found after a rebuild. Re-point or remove it. | Yes |

### Features and research

| Key | What it means | Fails |
| --- | --- | --- |
| `features-manifest-invalid` | The feature list could not be read. The last good import is kept; the line says where, never the file text. | Yes |
| `features-manifest-stale` | The feature list was generated from another commit than the reference branch's tip. | No |
| `feature-docs-unmapped` | A shipped feature's help file is not in the repository. | Yes |
| `feature-pattern-no-file` | A feature's `files` pattern matches no file. | Yes |
| `feature-no-help-page` | A feature has no help page. | No |
| `domain-one-feature` | A domain has only one feature. Domain names are read as written. | No |
| `research-location-gone` | A research file is not where the tracker last saw it. Restore the folder, or mark the note replaced. | Yes |
| `research-front-matter-ids` | A research note's front matter names an id the tracker does not know. | Yes |
| `research-location-unreadable` | A research record points to a file outside the research folder, or one whose name is on the deny list. | No |
| `research-not-shown` | The import kept the record but not the text of its README (it looks like it holds a secret, or its name is on the deny list). `dragsilk research check` says the rule and line. | No |
| `research-unattached` | A research note is about nothing, or has suggested links nobody looked at. | No |

### Test runs

| Key | What it means | Fails |
| --- | --- | --- |
| `runs-folder-unread` | A run folder in the inbox has files but no `dragsilk-run.json`. | Yes |
| `run-files-refused` | A run folder was refused whole (too large, not valid). Fix or remove it; it is read again when it changes, or at once with `dragsilk tests import`. | Yes |
| `run-cause-orphan` | A cause is kept for a run that is no longer in the graph. Remove it, or import the run again. | Yes |
| `runs-rebuild-unfinished` | A rebuild of the run observations stopped part way, so the runs shown are incomplete. Run the rebuild again. | Yes |
| `run-archive-damaged` | A file of the run archive is missing or damaged. | Yes |
| `runs-unknown-tier` | A run names a tier the profile's `sources.runs.tiers` does not list. | No |
| `run-cause-missing` | A failed run at level `merge` or above has no cause after 3 days. Reports count it as "not classified". | No |
| `run-commit-unknown` | A run names a commit the tracker has not read from git. A later sync links it. | No |
| `runs-inbox-stale` | The run inbox does not exist, never held a run, or its newest run is more than 3 days old. | No |
| `run-project-missing` | A run's project has no project record. | No |
| `runs-rebuild-loss` | A rebuild gave up run folders the archive no longer had. | No |
| `run-raw-damaged` | The raw report of an archived run is damaged. | No |
| `run-raw-missing` | The archive lists a raw report file that is not there. | No |
| `run-raw-over-limit` | A run was archived without its raw report because it was larger than `runs_raw_max_mb`. | No |
| `run-raw-none` | Runs archived before raw reports were kept have none. `dragsilk tests archive-raw --missing` adds one where the run is still in the inbox. | No |

Some lists appear only when they apply: the `features-*`, `feature-*` and `research-*` lists when the project has that source, and the `judgement-*` lists when a judgement is affected.
