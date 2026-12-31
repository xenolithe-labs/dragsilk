# Renaming a project

A project's id (`my-app`) is part of every release id (`my-app@1.2.0`), of the History that names those releases, and of the
profile folder `projects/my-app/` in the data home. `pnpm project:rename` changes all of them at once.

```sh
pnpm project:rename --from my-app --to my-tool --title "My Tool"            # dry run: prints what would change, writes nothing
pnpm project:rename --from my-app --to my-tool --title "My Tool" --apply    # renames
```

Run it in the Dragsilk folder with `DRAGSILK_HOME` set to the data home, while the server is stopped (the command refuses
otherwise). It refuses as well while the outbox holds saved calls, and when the database is not this data home's.

## What changes

- In the graph, in one transaction: the project's id (and its title with `--title`); the id of every release of the project;
  the release ids that History keeps for moves; a History value that is exactly the project id or one of its release ids; the
  release ids inside undo plans, so an undo made before the rename still works; the project of test runs and their judgements.
- In the data home: the profile folder `projects/<old>/` becomes `projects/<new>/`, with `id` inside changed, and
  `default_project` in the settings file when it names the project.

Records stay attached: items, work, bugs and decisions are joined to the release, not to its name.

## What does not change

Text is history and stays as it was written: titles, summaries, notes, comments, decision texts and option texts that mention
the old name, and History rows whose text lists several ids. Repository names (the key of commits and files), worktree names,
work slugs, your repository's own files (bug files, run files, briefs) are not touched. The command writes no History row.

## Refusals

Nothing is written when the new id is taken (a project, a release id, a record with that id, the profile folder), when a
release of the project does not carry the project in its id, or when a value already names the new id in a place the rename
writes (the rename back could not tell the two apart).

## Afterwards

Start the server. `dragsilk verify` shows the same numbers as before; `dragsilk list releases --project <new>` shows the new
ids. Change by hand what lives outside the data home: `DRAGSILK_PROJECT` or `--project <old>` in shells and scripts, texts that
name `<old>@<version>`, copies of the profile you keep elsewhere. A command run inside the project's repository finds the new
project from the profile (`repos[].path`): nothing to change there.

## Back

The rename back gives the same graph again: `pnpm project:rename --from <new> --to <old> --title "<old title>" --apply`.
If a run stopped after the graph was renamed, run the same `--apply` again: it finishes the files.
