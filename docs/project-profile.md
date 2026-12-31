# The project profile

One JSON file per project that says where the project's repositories are, how its commits name work, and where its bug files, feature list, test runs and research live. Format 1. The schema is [project.schema.json](../schema/project.schema.json).

You can write the file by hand, or let `pnpm project:init <folder>` write a minimal one and add to it ([install](install.md#put-your-own-project-in)).

## Where it is, and when it is read

`projects/<id>/project.json` in the [data home](install.md#the-data-home). The folder name is the project id, and `id` in the file must be the same. A project id is lower case letters, digits and dashes, at most 40, starting with a letter or digit (`acme-app`).

- **The server** reads every profile once, when it starts. Change a profile, then restart the server. A profile that is not valid stops the start with one message that names the file, the setting and what is allowed.
- **The commit hook** reads the profile each time you commit, so a change of the commit contract applies at once. A profile that does not load never blocks a commit: the hook then uses the defaults ([commits](commits.md#no-profile)).
- A profile names no code to run. Dragsilk loads no project code.

## Profile or settings?

| File | Holds | Where |
| --- | --- | --- |
| `dragsilk.config.json`: [settings](settings.md) | Facts about this installation: port, network, limits, backup folder, the test-run inbox, the default project | The data home |
| `projects/<id>/project.json`: this page | Facts about one project: repositories, the commit contract, where its bugs, features, runs and research are | `projects/<id>/` in the data home |

The settings file refuses project keys. If it holds `repo`, `repos`, `reference_checkouts`, `code_reference`, `release_tag_pattern`, `not_on_screen_areas`, `generated_documents`, `shared_file_features`, `bugs_repo`, `registry_repo` or `runs_repo`, the start stops:

```text
the settings file /home/you/.dragsilk/dragsilk.config.json: "repos" moved to projects/<id>/project.json: run node scripts/profile-split.ts (prints the profiles; --write writes them)
```

`node scripts/profile-split.ts` reads an old settings file and prints the profiles it would write; with `--write` it writes them.

## A complete example

All keys, for the invented project `acme-app`. Every key except `format` and `id` is optional.

```json
{
  "$schema": "https://example.com/dragsilk/project.schema.json",
  "format": 1,
  "id": "acme-app",
  "repos": [
    {
      "name": "acme-app",
      "path": "/home/you/code/acme-app",
      "reference_branch": "main",
      "release_branches": ["main", "release/{version}"],
      "tag_pattern": "v{version}",
      "checkouts": [{ "name": "main", "path": ".", "release": "" }],
      "worktrees_folder": ".worktrees"
    }
  ],
  "commit": {
    "work_trailer": "Work",
    "issue_trailer": "Bug",
    "work_slug_pattern": "^[a-z0-9][a-z0-9-]{0,59}$",
    "issue_id_pattern": "^BUG-[0-9]{8}-[a-z0-9-]{1,80}$",
    "rule_start": "all"
  },
  "sources": {
    "bugs": { "repo": "acme-app", "path": ".dragsilk/bugs", "areas_without_picture": ["api"], "require_pictures": false },
    "features": { "repo": "acme-app", "location": "repo", "path": ".dragsilk/features.json", "generated_documents": ["docs/generated/index.md"], "shared_file_features": 8 },
    "runs": {
      "repo": "acme-app",
      "tiers": [
        { "name": "unit", "level": "slice", "test": true, "paths": ["src/**/*.test.ts"] },
        { "name": "e2e", "level": "merge", "test": true, "paths": ["e2e/**"] }
      ],
      "path_classes": { "test": ["test/helpers/**"], "baseline": ["e2e/**/*.png"], "other": ["notes/**"] }
    },
    "research": { "repo": "acme-app", "path": "docs/research" }
  },
  "owed_checks": { "build": ["typecheck"], "review": ["tests"] }
}
```

On start the server prints one line per profile, here `profile acme-app: 1 repository, sources: bugs, features, runs, research`. The smallest valid profile is `{ "format": 1, "id": "acme-app" }`.

## Every key

### Top level

| Key | Default | Meaning |
| --- | --- | --- |
| `$schema` | none | A string. Ignored. For your editor. |
| `format` | required | Always `1`. |
| `id` | required | The project id. Equals the folder name. |
| `repos` | `[]` | The git repositories the project is built in. At most 10. |
| `commit` | defaults below | The [commit contract](commits.md). |
| `sources` | none | Where the project's bug files, feature list, test runs and research are. |
| `owed_checks` | none | Per stage, the checks a work item owes before it leaves that stage. |

Any other key is refused (`unknown setting "foo"`). A key that starts with `x-` is refused too: unlike the three [file formats](project-files.md), the profile has no room for your own keys. `stages`, `vocab` and `brief` are reserved for later and refused with `"stages" is not supported yet in format 1: remove it`.

### `repos[]`

Dragsilk reads these repositories through git only. It never writes to them and never runs code from them.

| Key | Default | Meaning |
| --- | --- | --- |
| `name` | required | The repository's name: lower case letters, digits, dashes, at most 40. **Unique across all profiles.** |
| `path` | required | The folder of the main checkout. **Absolute**, at most 1000 characters. |
| `reference_branch` | `main` | The branch work is compared with, and the feature list is read at. A valid git branch name. |
| `release_branches` | `["main"]` | Branches that count as release lines: 1 to 10 names. One `{version}` may appear in a name, for example `release/{version}`. |
| `tag_pattern` | `v{version}` | How a release tag is named. `{version}` exactly once, 3 to 60 characters of letters, digits and `. _ - /`. |
| `checkouts` | `[]` | Checkouts of this repository that hold a release. At most 20 of `{ name, path, release }`: `name` is how the graph names the checkout (`main`), `path` is relative to the repository's `path` (`.` is the main checkout), `release` is the release version it holds (may be empty). The bug files are read from every checkout and worktree. |
| `worktrees_folder` | none | A folder, relative to `path`, whose sub-folders are worktrees of the repository. Without it no worktree is listed. |

### `commit`

See [commits](commits.md) for what each does.

| Key | Default | Meaning |
| --- | --- | --- |
| `work_trailer` | `Work` | The trailer that names a work item. A capital letter, then letters and dashes, at most 31. |
| `issue_trailer` | `Bug` | The trailer that names a bug. Same shape. |
| `work_slug_pattern` | `^[a-z0-9][a-z0-9-]{0,99}$` | Pattern of a work slug. May be **narrower** than the default, never wider. |
| `issue_id_pattern` | `^BUG-[A-Za-z0-9-]{1,200}$` | Pattern of a bug id. Must start with `^BUG-`. May be narrower than the default, never wider. |
| `rule_start` | `"all"` | Where the commit rule starts: `"all"`, `{ "marker_file": "<path>" }` or `{ "commit": "<40 hex digits>" }`. |

A pattern that accepts something the default refuses is refused when the profile loads, for example:

```text
.../project.json: commit.work_slug_pattern: is wider than the default: it accepts "", "A", "-a", "a b", ... (allowed: a pattern no wider than ^[a-z0-9][a-z0-9-]{0,99}$)
```

### `sources.bugs`

Where the project's [bug files](project-files.md#bugs) are.

| Key | Default | Meaning |
| --- | --- | --- |
| `repo` | required | The `name` of one of this profile's `repos`. |
| `path` | `.dragsilk/bugs` | The folder, relative to the repository, read in every checkout and worktree. |
| `areas_without_picture` | `[]` | Bug `area` values that are not on screen, so no picture is asked for. At most 100. |
| `require_pictures` | `false` | `true` turns on the `no-picture` [health list](doctor.md): open blocker or major product bugs about something on screen with no picture. |

### `sources.features`

Where the [feature list](project-files.md#features) is.

| Key | Default | Meaning |
| --- | --- | --- |
| `repo` | required | The `name` of one of this profile's `repos`. |
| `location` | `repo` | `repo`: read from git at the reference branch. `profile`: read from the profile's own folder. |
| `path` | `.dragsilk/features.json` (`repo`) or `features.json` (`profile`) | The file, relative to the repository or the profile folder. |
| `generated_documents` | `[]` | Repository paths of generated documents that are not linked as feature documents. At most 500. |
| `shared_file_features` | `8` | A file that more than this many features claim counts as shared. 1 to 1000. |

### `sources.runs`

Where [test run records](project-files.md#test-runs) belong. The records themselves are read from the run inbox (`runs_inbox` in the [settings](settings.md)); this block says what the project's test tiers are.

| Key | Default | Meaning |
| --- | --- | --- |
| `repo` | none | The `name` of one of this profile's `repos`. |
| `tiers` | `[]` | At most 50 of `{ name, level, test, paths }`. `name` is the tier name runs use. `level` is one of `slice`, `merge`, `batch`, `release`, `on-demand`. `test` says whether it counts as a test tier. `paths` (at most 50 globs) are the files that belong to it. A run that names a tier not listed is kept and listed for information. |
| `path_classes` | none | Globs, at most 50 each, that sort files the tiers do not: `test` (tests no tier counts: helpers), `baseline` (picture baselines), `other` (neither tests nor product: notes). |

### `sources.research`

| Key | Default | Meaning |
| --- | --- | --- |
| `repo` | required | The `name` of one of this profile's `repos`. |
| `path` | `docs/research` | The folder of research topics, each `<topic>/README.md`. See [project files](project-files.md#research). |

### `owed_checks`

An object from stage name to a list of check names (at most 50 names of 200 characters per stage). A work item past that stage with no passing check of that name is listed by the `checks-owed` [health list](doctor.md). Stage names are `brief`, `design`, `design-review`, `build`, `review`, `fix`, `merged`, `combined-check`, `proof`, `owner-word`, `released`. The default is none.

## Rules across projects

The loader checks these when the server starts. Each failure is one message that names the file and the setting.

- `id` equals the folder name.
- A repository `name` is unique across all profiles, and a repository `path` is absolute.
- Every `sources.<kind>.repo` is the name of a repository in the **same** profile.
- **At most one project per installation has each source.** If `acme-app` has `sources.bugs`, no other profile may. The same holds for `features`, `runs` and `research`. This is why the sample project's bug is no longer shown after you add a project that reads bugs.
- The data home must not be inside any repository a profile lists.

A folder in `projects/` without a `project.json` is ignored, with a warning.
