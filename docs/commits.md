# Commits: the contract and the hook

How a commit names the work it belongs to, so the graph links code to work with no extra step; and the hook that checks the message.

## The rule in one example

```text
feat(login): add the sign-in page

Work: login-page
```

Two parts:

1. A **subject**: `type(scope): summary` or `type: summary`. The type is lower case letters, digits and dashes; the scope is optional.
2. A **`Work: <slug>` line in the last paragraph**, naming one work item.

A commit that fixes a bug adds `Bug:` to the same paragraph:

```text
fix(login): second click works

Work: login-page
Bug: BUG-20270105-sign-in-button-dead
```

or says there is none:

```text
Work: login-page
Bug: none (typo in a comment)
```

Put `Work:`, `Bug:` and any other trailer line (such as `Co-authored-by:`) in **one paragraph with no blank line between them**. The tracker reads only the last paragraph, as git does for trailers. With `git commit` that means one `-m` for the trailers:

```sh
git commit -m "fix(login): second click works" -m "Work: login-page
Bug: BUG-20270105-sign-in-button-dead"
```

Two `-m "Work: ..."` and `-m "Bug: ..."` make two paragraphs, and the commit is refused.

## The rules, exactly

| Part | Rule |
| --- | --- |
| Subject | `type: summary` or `type(scope): summary`; `!` before the colon marks a breaking change. `type` matches `[a-z][a-z0-9-]*`; `scope` matches `[a-z0-9][a-z0-9._/,-]*`. |
| Work trailer | One line `Work: <slug>` in the **last** paragraph. Every line of that paragraph is a trailer line (`Key: value`); a prose line in it makes the commit invalid. The slug matches `work_slug_pattern` (default `^[a-z0-9][a-z0-9-]{0,99}$`). |
| Bug trailer | `Bug: <id>` where the id matches `issue_id_pattern` (default `^BUG-[A-Za-z0-9-]{1,200}$`), or `Bug: none (<reason>)`. The hook does not check it; the sync does. |
| Merge commits | The same rule. Git's own `Merge branch ...` first line is refused; write `merge: <what>` and a `Work:` line: `git merge -m "merge: cart branch" -m "Work: cart-page" feat/cart`. |
| `Revert "..."` | Allowed as a subject. It still needs `Work:`. |
| Exempt | A subject that starts `records:` (the tracker's own export commits), or `fixup! `, `squash! `, `amend! ` (commits git folds away). |

The trailer names are settings of the [project profile](project-profile.md#commit): `commit.work_trailer` (default `Work`) and `commit.issue_trailer` (default `Bug`). A profile may make the two patterns narrower than the defaults, never wider.

## What the tracker learns from commits

`dragsilk sync` (the server also runs it every 30 seconds, `sync_interval_seconds`) reads git for each repository in your profiles and keeps, as a cache:

- every commit that carries a `Work:` or `Bug:` trailer, and the files it changed;
- the link from the commit to its work item, and to its bug;
- merges into the reference branch and the release branches (`release_branches`);
- release tags (`tag_pattern`). When a tag of a release holds every commit of a work item, the sync sets the work item to `released`.

A commit that names a work slug the tracker has never heard of makes a **stub** work item, at stage `brief` and state `queued`, so the commit is not lost. Stubs are listed by the `work-from-commit` [health list](doctor.md) for information. At most `stub_cap` (default 20) are open at once. Link it to an item, claim it, or remove it if the trailer was a typo:

```sh
dragsilk work unknown-thing --remove-stub
```

A `Bug:` line that names a bug the tracker has no file for is listed by `commits-not-seen`. A `Bug:` value that is neither an id nor `none (reason)` is listed by `malformed-trailers` ("`Bug: "nonsense" is not an issue id or none (reason)`").

## Where the rule starts

`commit.rule_start` in the profile says which commits are under the rule. Commits before it are not violations: the health lists that depend on the rule do not count them, and `dragsilk doctor` says `before the rule: <n> commits`.

| Form | Meaning |
| --- | --- |
| `"all"` (default) | Every commit, from the repository's oldest root commit. |
| `{ "marker_file": "docs/structure-start.json" }` | The rule starts at the commit named by `{"commit": "<40 hex digits>"}` inside that JSON file (at most 16 KB, read at the reference branch tip). Without a valid `commit` in it, at the first commit that added the file. |
| `{ "commit": "<40 hex digits>" }` | The rule starts at that commit. |

A commit id the repository does not have, a marker file that is not JSON, or a marker file missing at the tip is listed by the `rule-start-problem` health list; the search by history is used instead where it can be.

## The commit hook

The hook is a `commit-msg` hook. It runs the checker that sits in the Dragsilk checkout that installed it, `scripts/commit-msg-check.ts`, and **never a file of the repository you commit in**. When the message does not follow the rule, git refuses the commit and the checker says what is wrong and the right form:

```text
commit refused: the message does not follow this repository's rule.
  - the first line "add login" is not "type(scope): summary" or "type: summary"
  - there is no "Work: <slug>" line in the last paragraph

The right form (Work: in the LAST paragraph, no blank line between it and the trailer lines after it):

  feat(scope): what the commit does in one line

  Optional longer words.

  Work: <work-slug>
  ...
```

The real output ends with the exemption for `records:` commits and for merges; the line after `Work:` is an example of another trailer.

### Install it

`pnpm project:init <folder>` installs the hook for you ([install](install.md#put-your-own-project-in)). To install it alone, run the script from inside the repository you want to check:

```sh
cd /home/you/code/acme-app
node /path/to/dragsilk/scripts/hooks-install.ts
```

```text
commit-msg hook installed: /home/you/code/acme-app/.git/hooks/commit-msg
```

Run it again and it says `unchanged`. If a different `commit-msg` hook is there, it stops (`already holds a different commit-msg hook; look at it, then run again with --force to replace it`); `--force` replaces it. `--dir <folder>` installs into another hooks folder. Git keeps one hooks folder for a repository and all its worktrees, so one install covers them all.

`pnpm hooks:install` runs the same script in the folder you are in. Inside the Dragsilk checkout that is Dragsilk's own repository; for your project use `project:init` or the `node` form above.

Install from a checkout you have read. The hook runs whatever checker sits at the path of the checkout that installed it. A hook installed by an early version, which ran the checker of the repository being committed in, is replaced by the next install without `--force`.

### What it does when things are missing

| Situation | Result |
| --- | --- |
| The checker file is gone (you moved or deleted the checkout) | The commit goes through, with a note on stderr. Run the install again. |
| `node` is not on the path, or older than 22.18 | The commit goes through, with a note. |
| `DRAGSILK_HOME` is not set when you commit | The hook uses the data home that was current when it was installed. |

### No profile

The hook finds the profile whose repository is the one you commit in. It uses the defaults when:

- no profile names this repository;
- the data home has no profiles at all;
- a profile does not load (it is not valid JSON, for example).

The defaults are `Work` and `Bug`, the default patterns, and the rule from the first commit. The hook never stops a commit because something of Dragsilk is wrong. It does not ask the server, so a server that is down does not matter.

The server reads a repository only when a profile names it (`repos[].path`). Without a profile, nothing of that repository reaches the graph.
