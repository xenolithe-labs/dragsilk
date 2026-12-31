# Move an installation into a data home

Before data homes an installation kept its own files inside the code folder: `dragsilk.config.json`, `.secrets/`, `data/`, `export/`,
`outbox/`, `legacy/`, `seed/`, and the export was committed into the code repository. Now they live in the **data home** (`DRAGSILK_HOME`,
default `~/.dragsilk`), and the export is committed in the data home's own git repository. This page moves an existing installation, step
by step: each step gives the command, what it must print, how to check nothing was lost, what a power loss right after it leaves, and the
way back. Nothing here deletes a record, and no step deletes the only copy of anything: a deletion comes only after a listed check proved a
second copy.

Names used below (replace them with yours):

| Placeholder | What it is |
|---|---|
| `<CODE>` | the code folder of the installation (today it also holds the files above). An installation of the code from before the rename keeps them under the old names `renamed.json` lists (its old settings file and password file names): the move copies them into `<HOME>` under the new names, and a way back puts them back under the old ones |
| `<NEW>` | a separate checkout of the code that has data homes (a `git worktree`). It stays until the end: going back and going forward again run its scripts |
| `<HOME>` | the data home. A NAMED folder (for example `~/dragsilk-live`) is recommended on a machine with more than one checkout: a checkout started without `DRAGSILK_HOME` then gets its own empty `~/.dragsilk` and never reaches your records. With the default `~/.dragsilk` you set nothing, and skip step 5a. |
| `<BRANCH>` | the branch or commit with the new code |
| `<container>`, `<project>`, `<volume>` | your database container, its compose project, its volume (made by the old code; often `dragsilk-neo4j`, `dragsilk`, `dragsilk-neo4j-data`) |
| `<port>` | your server's port (default 4600) |

What does **not** move: the database (its Docker volume keeps the records), the folder `backup_dir` names, the run inbox, and the other
repositories the tracker reads. Never export `DRAGSILK_DB_CONTAINER`, `DRAGSILK_DB_PROJECT` or the ports in a shell profile: the data home's
adoption record (step 6) names the database, and the code refuses names that disagree with it ("this data home's database is ...; you
named ...").

What the new code does when a step is forgotten (each refuses and changes nothing):
- a code folder that still holds the files of an installation refuses to start without `DRAGSILK_HOME`;
- a data home that holds records but has no database of its own is refused by `pnpm db:up` and by the server ("already holds records ...
  pnpm db:adopt --container <its name>"); the export never replaces an export of N records by one of none, and refuses a large fall
  (`export_shrink_max_percent`);
- no data home maps onto an existing database by default: every data home's names come from its path, and `db:up` never attaches an
  existing volume that no record or note of the data home names;
- the server refuses to start when the database does not answer within `db_start_wait_seconds`, and refuses (or stops on) a database whose
  data-home mark is not its own; `pnpm start` runs `db:up` first, which waits for the database;
- a settings file that still holds `repos`, `repo`, ... says to run `scripts/profile-split.ts`;
- a second data home cannot adopt, start, stop or recreate a database another one adopted (the database itself names its data home);
- a COPY of the data home (`cp -a`, a rehearsal, a Time Machine restore beside it) made AFTER step 6 is refused by every command in one
  line ("this folder is a copy of it"): its `database.json`, `.db-volume.json`, `.server-port` and lock name the folder they were written
  in, and the database's mark names it too. It can neither start, stop, adopt, attach nor back up the original's database, also while the
  container is gone. A copy made between step 4 and step 6 has no record yet and the database no mark: it CAN adopt the database first
  (see the conditions below);
- a data home that was moved or renamed on purpose after the move is refused the same way until it says so once:
  `pnpm db:adopt --moved-from <old path>` (a change of case only is the same folder and needs nothing).

## Conditions, before step 1

- Make no copy of `<HOME>` between step 4 and step 6 (no `cp -a`, no rehearsal copy beside it, no Time Machine restore of it): until step 6
  has run, a copy can adopt the database first. If one did, run `pnpm db:adopt --undo` with `DRAGSILK_HOME=<that copy>`, then step 6 again.
- Keep a copy of `<CODE>/.secrets/` (later `<HOME>/.secrets/`) OUTSIDE the data home until after step 10: the database opens only with that
  password, and `db:up` restores the password file only from its `.container` copy in the same folder.
- No agent or tool writes from step 2 until the server of step 7 runs (a write then waits in an outbox; step 7 carries it).
- Every checkout of the OLD code is stopped, or sets its own database address variable as well as its own names and ports: old code dials
  the default bolt port whatever container name it is given.
- Nobody runs `docker compose` by hand on this installation's project, and nobody ever adds `-y` or `--yes`: compose's "Recreate (data will
  be lost)?" question answered yes deletes the volume.
- Docker Desktop runs and is healthy, and at least 10 GB of disk are free.

## Steps

0. **The new code, separately.** `git -C <CODE> worktree add <NEW> <BRANCH> && cd <NEW> && CI=true pnpm install` (`CI=true`: no question
   asked; in a terminal you may leave it out). Do not start a server or `pnpm db:*` from it. Power loss: nothing of the installation changed;
   run the step again. Way back: `git -C <CODE> worktree remove <NEW>`.
1. **Numbers before** (server running, the OLD code): `cd <CODE> && node bin/dragsilk.ts verify > ~/before-verify.txt; node bin/dragsilk.ts doctor > ~/before-doctor.txt; head -1 ~/before-verify.txt`
   must print a line starting `ok:`. The new code's `dragsilk` cannot read the old installation. Power loss: nothing changed; take the numbers
   again. Way back: nothing changed.
2. **Stop the server** (Ctrl+C in its terminal, or `kill -TERM <pid>` for one started in the background, which ignores Ctrl+C; it exports once more). `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:<port>/graphql` prints
   `000`; `git -C <CODE> status --short export/ data/ seed/ dragsilk.config.json` prints nothing; note `wc -l < export/graph.jsonl` and
   `find data -type f | wc -l`. From here until step 7 no agent and no tool may write (a `dragsilk` call now waits in `<CODE>/outbox/`; step 7
   carries it). Power loss: the container restarts with Docker; the old code starts as before. Way back: `pnpm start` (old code).
3. **Plan**: `cd <NEW> && node scripts/move-to-data-home.ts --from <CODE> --to <HOME>` lists what it copies (with file counts) and, when
   there are any, the untracked entries it leaves (for example `backups/`); `plan only: nothing was written`. Power loss: nothing written.
   Way back: nothing was written.
4. **Copy and verify**: the same with `--apply; echo rc=$?`: `copy verified ...`, `the data home's git repository holds the export (1
   commit)`, `rc=0`. The commit runs without your global git hooks, signing or identity. Check: `wc -l < <HOME>/export/graph.jsonl` and
   `find <HOME>/data -type f | wc -l` equal step 2's numbers (less lock and half-written files, which are left out on purpose).
   `<CODE>` is only read. Power loss during the copy, or a copy that stopped half way (`delete <HOME> and run again`): `<HOME>` is an
   incomplete second copy and `<CODE>` still holds everything (`node scripts/move-to-data-home.ts --from <CODE> --to <HOME> --verify` lists
   what is missing); delete `<HOME>` and run step 4 again. Way back: the same deletion (the originals are in `<CODE>`), then `pnpm start`
   in `<CODE>`.
   - **4a. Settings.** The new code assumes no installation's values. In `<HOME>/dragsilk.config.json` (not the code folder's) write every
     value your installation relied on as a default: the repositories with their `project`, `backup_dir`, `runs_inbox` (the default is now
     `<HOME>/runs-inbox`), `network_access: true` if a phone opens the tracker (the default is off). Do not set `DRAGSILK_ADOPT_CONTAINER`
     (refused; step 6 replaces it). Power loss: the editor's file is either the old or the new text; check it parses:
     `node -e 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))' <HOME>/dragsilk.config.json`. Way back: copy the file again from `<CODE>`.
   - **4b. Split.** `cp -p <HOME>/dragsilk.config.json <HOME>/dragsilk.config.before-split.json`, then
     `node scripts/profile-split.ts <HOME>/dragsilk.config.json --home <HOME>` (dry run: read the installation settings and each
     `projects/<id>/project.json` it prints), then the same with `--write`, add by hand any project value the split cannot know, and run the
     `mv` it prints. Check: `ls <HOME>/projects` lists your projects and
     `node -e 'process.exit("repos" in require(process.argv[1]) ? 1 : 0)' <HOME>/dragsilk.config.json; echo rc=$?` prints `rc=0` (no `"repos"`
     left). Power loss before the `mv`: the settings file is the one of before the split; run the step again. Way back:
     `mv <HOME>/dragsilk.config.before-split.json <HOME>/dragsilk.config.json && rm -rf <HOME>/projects`.
5. **Update the code folder** (server stopped): `cd <CODE> && git status --short` (nothing tracked modified), `git rev-parse HEAD > ~/before-update.txt`
   (here, not in step 1: the server commits exports until it stops), `git merge <BRANCH>`. Expect `CONFLICT (modify/delete): export/graph.jsonl
   deleted in <BRANCH> and modified in HEAD`. That is the only one when nothing else of the installation was committed after the branch was
   cut; a `dragsilk.config.json`, `data/` or `seed/` file committed since is listed the same way. These files are in `<HOME>` (step 4).
   Resolve with `git rm -q <those files> && git commit --no-edit`, then `CI=true pnpm install`. Any other conflict: `git merge --abort` and
   ask. Check: `git ls-files data export seed dragsilk.config.json` prints nothing (otherwise `git rm -r -q --cached data seed` and commit;
   `--cached` keeps the files on disk). Power loss during the merge: `git merge --abort` (or `git status` to see where it stopped), then the
   step again; the copy in `<HOME>` is untouched. Way back: "Going back".
   - **5a. DRAGSILK_HOME** (named data home only): give `DRAGSILK_HOME=<HOME>` to the commands of this installation, not to the whole
     machine: a shell function for `dragsilk` (`env DRAGSILK_HOME=<HOME> node <CODE>/bin/dragsilk.ts ...`) and one for `pnpm` in the code folder,
     and the environment of a launcher that starts the server. A global export (shell profile, `launchctl setenv`) reaches every other
     checkout and tool started from there, and a checkout that forgets its own `DRAGSILK_HOME` would run as this installation; use it only
     on a machine with no other checkout. Every command below runs with `DRAGSILK_HOME=<HOME>` (through those functions). Check: a new
     terminal's `env | grep DRAGSILK_` prints nothing, and the functions are there. A `dragsilk` with no data home prints one line and saves
     nothing; a `dragsilk` with `DRAGSILK_URL` set saves a call for later only when that address is its own data home's server. Power loss:
     the functions are files; check them again.
6. **Adopt the database once**: `cd <CODE> && pnpm db:adopt --container <container>`. It checks that `<HOME>`'s password opens the database
   (it starts a stopped container with `docker start`), refuses a database another data home adopted, then writes `<HOME>/database.json`
   (name, project, ports, id) and the data home's mark into the database. Must print `adopted <container> (compose project <project>, bolt ...)`,
   `nothing was stopped or recreated`, and a note that the container still reads its password from `<CODE>/.secrets/` (until step 9). Run it
   once, from `<HOME>` only. A copy of the data home made AFTER this step is refused (the record names `<HOME>` and the database's mark
   too); BEFORE this step a copy is not refused: make no copy of the data folder between step 4 and step 6, and if one adopted first
   (step 6 here then says `belongs to the data home <copy>`), run `DRAGSILK_HOME=<copy> pnpm db:adopt --undo` in it, then this step again. Power loss after the mark was written but before the record: `pnpm db:up` refuses ("no
   adoption record"); run step 6 again. Way back: `pnpm db:adopt --undo` (it proves the database, takes the mark off and renames the record
   to `database.json.undone`; nothing is deleted).
7. **Carry, then start**: first what the old code queued after step 4 (a `dragsilk` call while the server was stopped, a git hook):
   `cd <NEW> && node scripts/move-to-data-home.ts --from <CODE> --to <HOME> --carry --apply` (`carried: ...` or `nothing to carry`; it never
   overwrites and never deletes; it refuses while a server of either folder runs, found by its lock, its port file or its settings port).
   A call the old code queued names no data home; the copy of step 4 and this carry write `<HOME>` into it, and the new server sends it.
   A call with no data home that reached `<HOME>/outbox/` another way is set aside (`refused.jsonl`, code `NO_HOME`), never sent. Then `cd <CODE> && pnpm start`: `docker start` only (`docker inspect -f '{{.Id}}' <container>` equals
   `container_id` in `database.json`), the server prints `tracker: http://127.0.0.1:<port>` and sends the calls that waited in `<HOME>/outbox/`. A `backup_dir` that
   already holds backups and has no owner file (written by the old code) is not claimed by itself: run `dragsilk backup --claim` once
   (it needs the server's database up; its mark proves the data home), then the backups go on as before.
   Power loss while it runs: the container restarts with Docker; `pnpm start` again (it waits for the database). Way back: "Going back".
8. **Compare**: `node bin/dragsilk.ts verify | head -1` equals step 1's line plus what was written since: the calls step 7 replayed from the
   outbox and anything written after step 7. `diff` of a new `doctor` against step 1's shows only lists the new code adds, old lines the new
code words differently (for example the commit-rule lines), and dated lines.
   Power loss: nothing changes; compare again.
9. **Recreate with the data home's password file**: `docker volume inspect -f '{{index .Labels "com.docker.compose.project"}}' <volume>` prints
   `<project>` (else stop and ask). Stop the server, `pnpm db:up --recreate; echo rc=$?`: it proves the password on the running database
   (starting a stopped one first, and stopping it again if the proof fails), checks the database's mark is this data home's and that it keeps
   its records in `<volume>`, removes the container only and makes it again on the same volume with the data home's label (the record's id
   follows). `database ready`, `rc=0`; `pnpm start`, `dragsilk verify` unchanged.
   - If it says `docker compose could not start ... The old container was removed; the volume <volume> keeps the records: run pnpm db:up
     again`, run `pnpm db:up` (without `--recreate`): it remakes the container on the volume and writes its new id into the record.
   - If it says the password file `... which is gone`: put that file back as the line says, then run `pnpm db:up` again.
   - Power loss between the removal and the new container: the volume keeps the records; `pnpm db:up` makes the container again (the record
     names it). Until you do, no other checkout of THIS code can take the volume: a copy of `<HOME>` is refused by its record (it names
     `<HOME>`), and every other data home's `db:up` refuses a volume that no record or note of its own names; a `db:up` whose proof fails
     after compose attached a volume removes the container it made (never the volume). The one exception is a checkout of the OLD code
     started with `<container>` as its name (the old default is the owner's live name): it would make the container again without a label,
     with its own `.secrets`. Then `pnpm db:up` here says `its id changed ... adopt it again`; run step 6 again (`pnpm db:adopt --container
     <container>`: the database's mark is this data home's, so it adopts it), then this step.
10. **Remove the old copies** (optional, any later day; only after step 9 and a matching `verify`; server stopped). First prove that every
    file of `data/`, `legacy/`, `.secrets/` and every queued call of the code folder has its second copy in the data home:
    `cd <NEW> && node scripts/move-to-data-home.ts --from <CODE> --to <HOME> --carry; echo rc=$?` must print `nothing to carry` and `rc=0`
    (otherwise run it with `--apply`, start the server once so it sends the calls, stop it, and check again; a file that differs keeps rc 2
    until you decide it by hand).
    Then delete `.secrets/`, `outbox/`, `legacy/` and the untracked `data/` sub-folders in `<CODE>`; keep `backups/`. Then stop the server,
    `pnpm db:down && pnpm start`, `verify` unchanged. Power loss during the deletion: the data home holds every file (the check above); delete
    the rest. Finally `git -C <CODE> worktree remove <NEW>`.

## Later: the data home is moved or renamed

The data home is its folder. After `mv <HOME> <OTHER>`, every command run with `DRAGSILK_HOME=<OTHER>` is refused with both paths and
the way on. With the server stopped: `DRAGSILK_HOME=<OTHER> pnpm db:adopt --moved-from <HOME>`. It refuses when `<HOME>` still holds a
data home (then `<OTHER>` is a copy), proves that `<OTHER>`'s password opens the database and that its mark names `<HOME>`, says what it
will write, then writes the new path into `database.json` (which also keeps `<HOME>` in `moved_from`), `.db-volume.json`, the calls waiting
in `outbox/` and, last, the database's mark (a stopped container is started for the proof and stopped again; interrupted, run it again).
It prints the undo line: `pnpm db:adopt --undo` in `<OTHER>`, then `--moved-from <HOME>` in the folder you use. The first folder to run it
gets the database: run it straight after each rename, before anything else, and keep no copy of the data folder that anyone may run a
command in (until it has run, a copy from before the rename can claim first; after it, none can). If a copy ran it first, the real folder is
told the copy's path and those two commands (they work also after the copy's `--recreate`; then run `pnpm db:up --recreate` here). Calls a
server set aside as saved in `<HOME>` (`dragsilk outbox` lists them with the reason) are queued again by `dragsilk outbox --resend`. A
`<HOME>` on a drive that is not connected is refused as "not reachable": connect the drive first; if it is gone for good, add `--drive-gone`. When it
prints `NEXT, now`, run `DRAGSILK_HOME=<OTHER> pnpm db:up --recreate` while the database runs: its container reads the password file
from `<HOME>/.secrets/`, which moved. Change `DRAGSILK_HOME` in the functions and the launcher (step 5a). A change of case only
(`~/dragsilk-Live` to `~/dragsilk-live`) on a disk that ignores case is the same folder: nothing to do.

## Going back

The volume is never touched; records written by the new code are in the database and the old server exports them into `<CODE>/export/`
with its next export. Evidence files and queued calls made by the new server live in `<HOME>`: every way back carries them to `<CODE>`
first, and `<HOME>` is set aside, never deleted.

- **Before step 5**: `mv <HOME> <HOME>.unused` (nothing was written into it after the copy), start the old code. Delete `<HOME>.unused`
  any time: everything in it is also in `<CODE>` (`--verify` from `<NEW>` says so).
- **After step 5** (also after step 9): stop the server, then:
  1. `cd <NEW> && env DRAGSILK_HOME=<HOME> node scripts/db-adopt.ts --undo` takes the data home's mark off the database (otherwise the old
     export would commit the data home's path and id into the code repository). Must print `no longer names a data home`.
  2. Remove the functions of step 5a and `DRAGSILK_HOME` from a launcher (the OLD code reads `DRAGSILK_HOME` as the folder of its export and
     outbox) and open a new terminal; `cd <CODE> && git reset --hard $(cat ~/before-update.txt) && CI=true pnpm install` (do not start yet).
  3. Bring back what the new code made, AFTER the reset (so the reset cannot overwrite it):
     `cd <NEW> && node scripts/move-to-data-home.ts --from <HOME> --to <CODE> --carry --apply` (evidence and other files of `data/`,
     `legacy/`, `.secrets/`, the calls the new code queued; `carried: ...` or `nothing to carry`). It never overwrites a file of `<CODE>`;
     a file that differs on the two sides is listed and the command ends with rc 2: decide it by hand.
  4. `cd <CODE> && pnpm start` (old code). After step 9 the old `docker compose up` makes the container again without the label on the
     same volume.
  5. `mv <HOME> <HOME>.went-back` (its record is `database.json.undone` now: it cannot start on the database). Check:
     `node bin/dragsilk.ts verify` prints `ok:` with no missing evidence file. Delete `<HOME>.went-back` only after that check AND
     `cd <NEW> && node scripts/move-to-data-home.ts --from <HOME>.went-back --to <CODE> --carry` prints `nothing to carry` with rc 0 (a
     plan only reads, so it runs while the old server runs; a call it carried counts as copied once that server sent it).
  Power loss after any of these: the volume keeps every record and `<HOME>` (or `<HOME>.went-back`) keeps every file; go on with the next
  one.
- **After step 10**: as "After step 5"; its step 3 also puts back the password files and what step 10 deleted, before the old code starts
  (which would otherwise make a NEW password that the database refuses). Add `<NEW>` again first (step 0) if it was removed.
- **Going forward again** (after a way back): `mv <HOME>.went-back <HOME>`; carry what the old code wrote meanwhile:
  `cd <NEW> && node scripts/move-to-data-home.ts --from <CODE> --to <HOME> --carry --apply`; then steps 5 to 9 (step 6 again: the mark was
  taken off, and after step 9 the container's id changed). The next export of the new server catches up with the records the old code
  wrote (they are in the database).

## Rehearse first

On a scratch copy: a clone of your code without your records (a sparse checkout that leaves out `export/`, `data/`, `seed/` and the settings
file, so they are never written to disk), a container made by the old code's `db:up` under your own names, a few records you can count, a
fake `HOME`, and scratch `backup_dir` and `runs_inbox` in its settings. Run every step literally, then each way back, and count the records
after each.
