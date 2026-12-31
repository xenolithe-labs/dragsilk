# Install

Set up Dragsilk from a checkout, start it, put your first project in, and stop it. Takes about ten minutes plus the first image pull.

## Requirements

| Need | Version | Check |
| --- | --- | --- |
| Node | 26 or newer | `node -v` |
| pnpm | current | `pnpm -v` |
| git | any recent | `git --version` |
| Docker with Compose v2 | a running daemon | `docker info` and `docker compose version` |
| Free port | 4600 (the server; 4601 to 4610 are tried when network access is off) | |

Dragsilk runs on macOS and Linux. It starts its own Neo4j Community container and never touches another database. `pnpm start` checks all of this first, says in plain words what is missing, and starts nothing until everything is there.

## Install and start

```sh
git clone https://github.com/xenolithe-labs/dragsilk.git dragsilk
cd dragsilk
pnpm install
pnpm start
```

`pnpm start` does five things, the first time and every time:

1. Checks the requirements above.
2. Builds the web page, once (`web/dist` does not exist yet).
3. Makes the [data home](#the-data-home) and a settings file in it, `dragsilk.config.json`, copied from `dragsilk.config.example.json`.
4. Starts the database container, with a password it generates into the data home. The password is never printed. It waits until the database answers, and applies its constraints.
5. Starts the server and prints its address.

```text
setup: made the data home /home/you/.dragsilk
setup: made /home/you/.dragsilk/dragsilk.config.json from dragsilk.config.example.json; add a project with pnpm project:init <folder of its git repository>
setup: made the password file /home/you/.dragsilk/.secrets/dragsilk-neo4j-auth (private; not shown)
setup: container <name> is up; waiting for bolt on 127.0.0.1:<port>
setup: database ready: 64 constraints and indexes applied, fixed nodes seeded
tracker: http://127.0.0.1:4600  (database bolt://127.0.0.1:<port>, evidence files in /home/you/.dragsilk/data/evidence/files)
```

The container name and ports are your data home's own (see [two installations](#two-installations-on-one-machine)). Open the address. An empty installation shows empty lists; that is correct. Leave this terminal running.

The first start also makes the data home a git repository of its own (the server prints `made the git repository of the data home`). The server commits its graph export there.

## Use the command from a second terminal

The command line is `dragsilk`. In the checkout, `pnpm dragsilk <command>` works:

```sh
pnpm dragsilk doctor
```

To run it from any folder, define an alias that points at the checkout:

```sh
alias dragsilk='node /path/to/dragsilk/bin/dragsilk.ts'
```

Put it in your shell profile. `dragsilk help` lists every command; the [command reference](cli.md) explains them. If you set `DRAGSILK_HOME` for the server, set it in the same way for every terminal where you run `dragsilk`.

`dragsilk` needs the server to be running. Without a settings file in the data home (you have never run `pnpm start`) it stops with one line, `no installation was found at <data home>: there is no settings file ...`, that says how to make one: run `pnpm start` first.

## Port in use

The server wants port 4600 and, with network access off, tries 4601 to 4610 when it is taken. If nothing in that range is free, or the port you named is not, `pnpm start` stops with one message that says who holds the first port and what to set:

```text
tracker: no free port from 4600 to 4610. Port 4600 is held by another server of this tool that serves a DIFFERENT data folder. Choose another port: set DRAGSILK_PORT (1024 to 65535; then `dragsilk` needs DRAGSILK_URL=http://127.0.0.1:<port>) or "port" in dragsilk.config.json (4600 to 4610).
```

The holder is one of: another server of this tool that serves this data folder (stop it first, or just use it), another server of this tool that serves a different data folder (two installations on one machine: see [below](#two-installations-on-one-machine)), or a program that is not this tool. To choose the port, either set the variable for the server and for every terminal where you run `dragsilk`:

```sh
export DRAGSILK_PORT=4650
export DRAGSILK_URL=http://127.0.0.1:4650
pnpm start
```

or set `"port": 4605` in `dragsilk.config.json` (the setting is 4600 to 4610; the command line then finds it by itself).

## Look around with the sample project

```sh
pnpm sample:load
```

The server must be running. It makes a made-up project called `sample`: a tiny git repository in the data home (`sample-project/`) with three commits and a bug file, two items on the roadmap, two work items, and a decision waiting for you.

```text
sample: made the sample repository /home/you/.dragsilk/sample-project (3 commits, 1 bug file)
sample: profile: the sample reads bugs, features, runs, research (/home/you/.dragsilk/projects/sample/project.json)
sample: work item sample-cart (I-001)
sample: work item sample-checkout (I-002)
sample: a decision waiting for you: W1
sample: done. Open http://127.0.0.1:4600 and choose the project "sample". Remove it all with: pnpm sample:remove
```

The sample has a project profile like yours (`projects/sample/project.json` in the data home), written by the same code as `project:init`, so its bug file is read and shown (`dragsilk list bugs`). The sample project has no features file and no research notes of its own: its profile names those sources, but there is nothing to read. Only one project can name each kind of source in this version (see [the project profile](project-profile.md#rules-across-projects)). When another project already names a kind, `sample:load` says so in one line and does not promise the bug. When you add your own project, it takes the kinds from the sample, never the other way round: `project:init` says so, and the sample's bug is no longer shown. `pnpm sample:remove` deletes every record of the sample, its profile and its folder. It deletes the folder only while every commit in it is by the sample's own author. If you committed to it yourself, it removes the records, prints `... does not look like the sample project made by this tool: not deleted` and exits 1: delete the `sample-project` folder of the data home yourself.

## Put your own project in

You need a git repository of your own. The example is `acme-app`.

```sh
pnpm project:init /home/you/code/acme-app --name acme-app --title "Acme App"
```

The database must be up. The command does three things and prints one line for each:

1. Makes the project in the graph, with its two shelves for work that has no release yet, `acme-app@backlog` and `acme-app@later`.
2. Writes the project profile, `projects/acme-app/project.json` in the data home: the repository and the four kinds of source at their standard places: bug files (`.dragsilk/bugs`), the features file (`.dragsilk/features.json`), research notes (`docs/research`) and run records (the runs inbox of the data home). A file or folder that does not exist yet is simply not read: nothing complains until you add it. See [the project profile](project-profile.md).
3. Installs the commit hook into the repository (`.git/hooks/commit-msg`). From then on a commit message needs a subject like `type(scope): summary` and a `Work: <slug>` line. See [commits](commits.md).

```text
init: project "acme-app" is in the tracker (shelves acme-app@backlog and acme-app@later)
init: profile: repository acme-app added in /home/you/.dragsilk/projects/acme-app/project.json (reads: bugs, features, runs, research)
init: commit hook: installed in /home/you/code/acme-app/.git/hooks
init: done. Restart the server (Ctrl+C, then pnpm start) so it reads the new profile. ...
```

**Restart the server.** It reads the profiles only when it starts.

Only one project can name each kind of source in this version. When you add a second project, `project:init` gives it only the kinds that are still free and says in one line which it could not give and why (`note: not given to this project: bugs (read from project acme-app), ...`).

Options: `--name` (the project id; default: the folder name), `--title`, and `--force` to replace a commit-msg hook of your own that is already there (without it the command stops and says so). The hook points at the checker in this code folder, so keep the folder where it is. A git setting `core.hooksPath` in your global git configuration is never followed or changed; the command says what it did instead.

Then make the first item and work item, and commit with the trailer. The ids it prints are yours:

```sh
pnpm dragsilk new item --project acme-app --release backlog --title "Add login page" --summary "Users can sign in with email and password"
# prints the item id, for example I-003: use the id it printed in the next line
pnpm dragsilk new work login-page --project acme-app --item I-003 --title "Login page" --summary "Build the sign-in form"
cd /home/you/code/acme-app
echo "// sign-in" >> login.js
git add login.js
git commit -m "feat(login): add the sign-in page" -m "Work: login-page"
cd -
pnpm dragsilk sync
pnpm dragsilk show login-page      # the last lines list the commit that names it
pnpm dragsilk stage login-page merged --state done    # git shows it merged: say so
pnpm dragsilk doctor               # exit code 0: nothing to act on
```

`dragsilk doctor` is the health check. A list marked `(for information)` never changes its exit code, and a work item that is running with nobody on it for three hours does: the line names the command that clears it. See [health lists](doctor.md).

## The data home

Everything that is yours lives in one folder outside the code checkout: the data home. The default is `~/.dragsilk`. To put it elsewhere, set `DRAGSILK_HOME` before you start the server, and in every terminal where you run `dragsilk` or a `pnpm` script of this repository:

```sh
export DRAGSILK_HOME=/path/to/your/data-home
```

A data home inside the code checkout, or inside a repository Dragsilk reads, is refused.

| Path in the data home | What it holds | Records or can be made again |
| --- | --- | --- |
| `dragsilk.config.json` | The installation's settings. See [settings](settings.md). | Yours |
| `projects/<id>/project.json` | One profile per project. See [the project profile](project-profile.md). | Yours |
| `export/graph.jsonl` | The whole graph as text, written after changes and committed. | Can be made again from the database |
| `.git/` | The data home's own git repository. The server commits the export there. | |
| `data/evidence/files/` | Files you or an agent attached as evidence. | Yours |
| `data/runs/` | The archive of imported test runs. | Yours (not rebuildable from git) |
| `data/snapshots/` | Pages written by `dragsilk snapshot`. | Can be made again |
| `outbox/` | Writes kept while the server was away. See [protocol](protocol.md#when-the-server-is-not-reachable). | |
| `runs-inbox/` | Where test run records are read from (the `runs_inbox` setting moves it). | Yours |
| `.secrets/` | The database password files (mode 600). Never in the export or a backup. | |
| `database.json` | Written by `pnpm db:adopt` only. | |
| `sample-project/` | The sample project's repository, while it is loaded. | |
| `.server.lock` | Says which process serves this data home. | |

The data home's `.gitignore` keeps `.secrets/`, `outbox/`, `runs-inbox/`, the evidence files, the archive of runs and the snapshots out of its repository. The repository holds your records in text: **never push it anywhere public.**

## Two installations on one machine

Give each its own `DRAGSILK_HOME`. That one variable is enough. Everything else follows from the data home's real path:

- **The database.** Every data home, `~/.dragsilk` included, gets a container, a compose project and a volume named `dragsilk-db-<6 hex digits>` from its path. `pnpm db:up` never attaches an existing volume that it did not make for this data home (no adoption record, no note `.db-volume.json`): `pnpm db:up --adopt-volume <volume>` says once that it is yours, and the container made for it is removed again when this data home's password does not open it. The database ports are 19000 plus twice a number from 0 to 299 (bolt) and the next one up (http), from the same hash. `pnpm db:up` and `pnpm db:down` refuse a container or compose project that belongs to another data home.
- **The server.** One server per data home: a second start prints `a server of this data home (...) already runs: pid ... on port ...` and stops. Two servers on one computer take two ports: the second takes the next free one from 4600 to 4610 when network access is off. To choose a port yourself, set `DRAGSILK_PORT` (1024 to 65535) for the server and `DRAGSILK_URL=http://127.0.0.1:<port>` for the `dragsilk` that talks to it.
- **The command.** `dragsilk` talks only to the server of its own data home. A server of another data home answers on 4600, and `dragsilk` skips it:

```text
dragsilk: the tracker is not reachable (a tracker is running on ports 4600, 4609, but for another data folder, not this one; nothing was sent to it. Start this data folder's own server: pnpm start with the same DRAGSILK_HOME). Start it with: pnpm start
```

Do not export `DRAGSILK_DB_CONTAINER`, `DRAGSILK_DB_PROJECT` or the database ports in a shell profile. Every checkout started from that shell would then share one database, and starting one would replace the container of the other. If you need to name them, set all of `DRAGSILK_DB_PROJECT`, `DRAGSILK_DB_CONTAINER` (must start with `dragsilk-`), `DRAGSILK_DB_BOLT_PORT` and `DRAGSILK_DB_HTTP_PORT` in one command.

### A database that was made before data homes: `db:adopt`

An installation from before data homes has a database container with no `dragsilk.data-home` label. `pnpm db:up` refuses an unlabelled container. A label cannot be added to a container that exists, so you say once that the container is this data home's:

```sh
DRAGSILK_HOME=/path/to/your/data-home pnpm db:adopt --container dragsilk-neo4j
```

```text
db:adopt adopted dragsilk-neo4j (compose project dragsilk, bolt 17687, http 17474) for the data home /path/to/your/data-home: written to /path/to/your/data-home/database.json
db:adopt nothing was started, stopped or recreated; the volume was not touched
```

It writes `database.json` (container, compose project, ports, and the container's id) and changes nothing else. From then on `pnpm db:up`, `pnpm db:down`, `pnpm start` and the server read the names and ports from it. The container name must start with `dragsilk-` and the data home must already have a settings file. To move an old installation into a data home first, follow `docs/move-to-data-home.md` in the checkout.

## Stop, restart

Press Ctrl+C in the terminal that runs `pnpm start`. The server writes the export once more, prints one line and ends:

```text
tracker: stopped (your records are kept in the database; "pnpm start" starts it again)
```

From another terminal, send the stop signal to the server's process. Its id is in the lock file of the data home:

```sh
kill "$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).pid)' ~/.dragsilk/.server.lock)"
```

The database container keeps running when the server stops. To stop it as well:

```sh
pnpm db:down
```

```text
db:down stopping dragsilk-db-1a2b3c
db:down stopped (the data volume is kept)
```

The container's volume (`<container>-data`) keeps your records. **To restart**, run `pnpm start` again: it starts the database when it is stopped, then the server. Restart after anything the server reads only at its start: a new or changed project profile (`pnpm project:init` says so) and the settings file.

While the server is stopped, `dragsilk` keeps a write in the outbox and sends it at the next start (`sent 1 call that waited in the outbox`).

## Start the database alone: `pnpm bootstrap`

`pnpm start` runs `pnpm bootstrap` first. Run it by itself to set everything up without starting the server: it checks the requirements, builds the page when it has never been built, makes the data home, the settings file and the database password file, starts the database container and waits until it answers. It is safe to run again. Scripts that open the database themselves (`pnpm project:init`, `pnpm sample:remove`) tell you to run it when the database does not answer.

## Remove a project

There is no command that deletes a project's records: the graph is a history, and a project that is detached keeps its records. To stop Dragsilk reading a project and checking its commits:

1. Stop the server, delete the profile folder `projects/<id>/` of the data home, and start the server again. The server no longer reads the project's repository; its bug files, features and run records are not read any more.
2. Delete the commit hook of the repository, `.git/hooks/commit-msg`, if it is Dragsilk's (the first lines say so). A commit then needs no `Work:` line.
3. Optional: take finished work out of the working lists with `dragsilk archive <slug>` (`dragsilk restore <slug>` brings it back).

The sample project is the exception: `pnpm sample:remove` deletes its records, its profile and its folder.

Before you copy, move or restore a data home, read [known limits](known-limits.md).

## Restore the records

The database keeps the records in a Docker volume. The server writes them to `export/graph.jsonl` in the data home after every change (and the backup keeps a dated copy of that file). When the volume is lost (a `docker volume rm`, a reset of Docker), the records come back from the export:

1. Stop the server. `pnpm db:up` now refuses to make a new database ("already holds records ... but it has no database of its own"): a new, empty database would hide the records.
2. Make an empty database for the data home, on its own names and ports, on purpose:

   ```sh
   pnpm db:up --no-seed
   ```

   It prints `an empty database for a restore` and the port (`waiting for bolt on 127.0.0.1:<port>`). It puts nothing in the database, not even the data home's mark, so the server refuses to start on it.
3. Load the export into it (use a backup's `graph/graph-<date>.jsonl` instead when the export is older):

   ```sh
   pnpm dragsilk restore-graph ~/.dragsilk/export/graph.jsonl --into bolt://127.0.0.1:<port> --yes-this-database
   ```

4. `pnpm start`. It runs `pnpm db:up` first, which marks the restored database for this data home (run before step 3, it refuses: an empty database for a restore is never marked or seeded); then `pnpm dragsilk verify` shows the counts of before. Evidence files come back from the backup folder's `files/` into `data/evidence/files/`.

**Into a new database beside a running one** (another computer, or a check of a backup next to the installation that runs): make a new data home with the export in it, and restore there. Its names and ports come from its own folder, so it never touches the running database:

```sh
mkdir -p ~/dragsilk-restored/export && cp ~/.dragsilk/export/graph.jsonl ~/dragsilk-restored/export/
DRAGSILK_HOME=~/dragsilk-restored pnpm db:up --no-seed
DRAGSILK_HOME=~/dragsilk-restored pnpm dragsilk restore-graph ~/dragsilk-restored/export/graph.jsonl --into bolt://127.0.0.1:<port> --yes-this-database
DRAGSILK_HOME=~/dragsilk-restored DRAGSILK_PORT=4605 pnpm start
```

A COPY of a data home folder (`cp -a`, a restore of the folder beside the original) is not a second data home: its `database.json` and its database's mark name the original folder, and every command refuses it ("this folder is a copy of it"). To make it a data home of its own, first give it its own `backup_dir`, `runs_inbox` and `port` in its settings file (the copied settings name the original's), then move its `database.json` aside and restore its export as above. A backup folder that already holds backups and has no owner file (one written before backup folders had one) is claimed only when you say so, once: `pnpm dragsilk backup --claim`.

## A data home that was moved or renamed

The data home is its folder: its database carries the folder's path. A folder that was moved or renamed on purpose (`mv ~/dragsilk-live ~/dragsilk-main`) is refused at first with both paths. Say once that it moved, from the new place, with the server stopped:

```sh
DRAGSILK_HOME=~/dragsilk-main pnpm db:adopt --moved-from ~/dragsilk-live
```

It proves that the password opens the database, that the database's mark names the old folder and that nothing is left there (a copy's original is still there: refused), then writes the new path into the database's mark, `database.json` and `.db-volume.json`. When it says `NEXT, now`, run `pnpm db:up --recreate` while the database runs (the container still reads its password from the old folder). A change of case only (`dragsilk-Live` to `dragsilk-live`) on a disk that ignores case is the same folder and needs no step.

## Remove the installation completely

This deletes every record. Take a backup first if you may want them (see `backup_dir` in [settings](settings.md); the backup folder is never deleted by these steps).

1. Stop the server (Ctrl+C) and the database: `pnpm db:down`. Note the container name it prints (`dragsilk-db-<six letters or digits>`). If you lost it, list the containers made for data homes and the data home each one serves:

   ```sh
   docker ps -a --filter "label=dragsilk.data-home" --format '{{.Names}}  {{.Label "dragsilk.data-home"}}'
   ```

2. Remove the container, its volume and its network, by exact name (the volume is `<container>-data`, the network `<container>_default`):

   ```sh
   docker rm -v dragsilk-db-1a2b3c
   docker volume rm dragsilk-db-1a2b3c-data
   docker network rm dragsilk-db-1a2b3c_default
   ```

3. Delete the data home (settings, password file, export, evidence files, the sample): `rm -rf ~/.dragsilk`, or the folder `DRAGSILK_HOME` named.
4. Delete the hook of every project you added, `.git/hooks/commit-msg` (if you delete the code folder first, the hook lets a commit through with a note, because its checker is gone), and the folder you cloned Dragsilk into.

Do not use `docker system prune` or `docker volume prune`: they also remove things that are not Dragsilk's.

## Update

```sh
git pull
pnpm install
pnpm build
```

`pnpm build` is needed because `pnpm start` builds the page only when it has never been built. Read the [changelog](../CHANGELOG.md) first: before 1.0 a version can change a format without a migration.

## Check it works

```sh
pnpm dragsilk verify
pnpm dragsilk doctor
```

`verify` prints how many items, work items and decisions it found and whether every evidence file is present:

```text
ok: 3 items, 5 work, 2 decisions, 1 evidence files present
```

`doctor` lists what is inconsistent, one list at a time, and exits 5 when anything needs action; see [health lists](doctor.md).

## Network access

The page opens only to this computer. To open it to your phone, see "Device access" in [settings](settings.md#device-access) and read the limits in [security](security.md).

## If something goes wrong

| What you see | What it means |
| --- | --- |
| `Dragsilk cannot start yet:` and a list | A requirement is missing. Each line says what to install. Nothing was started. |
| `port <n> on this computer is held by something that is not the container <name>` | Another program uses the database port. Stop it, or use a data home of its own (see above). |
| `the settings file ... is not valid: port: Too big: expected number to be <=4610` | `port` in the settings file is 4600 to 4610. To use another port, set `DRAGSILK_PORT`. |
| `a server of this data home (...) already runs` | One server per data home. Stop the other, or give this one its own `DRAGSILK_HOME`. |
| `the tracker is not reachable (nothing is listening ...)` | The server is not running. Start it with `pnpm start`. A write is kept in the outbox; see [protocol](protocol.md). |
| `dragsilk: unknown release "acme-app@backlog"` | The project does not exist yet: `pnpm project:init <folder>` makes it. If a release name such as `backlog` is in more than one project, the command asks you to say which: `--project acme-app`, or write `acme-app@backlog`. |
| `sample: dragsilk ... failed` | The server was slow. Run `pnpm sample:remove`, then `pnpm sample:load`. |
