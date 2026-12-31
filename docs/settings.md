# Settings

Every setting of an installation, with its default, and the environment variables. The settings file holds facts about this installation. Facts about a project go in its [profile](project-profile.md).

| File | Holds | Where |
| --- | --- | --- |
| `dragsilk.config.json` (this page) | Port, network, limits, backup, the test-run inbox, the default project | The [data home](install.md#the-data-home) |
| `projects/<id>/project.json` ([profile](project-profile.md)) | Repositories, the commit contract, where bugs, features, runs and research are | `projects/<id>/` in the data home |

The server reads both once, when it starts: change a file, then restart. `DRAGSILK_CONFIG` names another settings file; a file named that way is never made from the example.

## The file

A new installation's file is a copy of `dragsilk.config.example.json`:

```json
{
  "next_w": 1,
  "port": 4600,
  "network_access": false
}
```

Every key is optional: write only what you change. `port` defaults to 4600 and `next_w` to 1.

A file that is not valid stops the start with one message that names the file, the key and what is allowed. **A key the settings do not know is refused**, so a typo cannot change nothing silently: the message names the key and the closest known one (`unknown setting "sync_intervall_seconds", did you mean "sync_interval_seconds"?`). A key that starts with `x-` is yours and is never refused, so you can keep your own notes in the file.

```json
{
  "next_w": 1,
  "port": 4600,
  "network_access": false,
  "default_project": "acme-app",
  "backup_dir": "/home/you/dragsilk-backup",
  "work_idle_hours": 3
}
```

## Installation settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `next_w` | `1` | The number the first decision (W-number) gets when the database is first set up (`pnpm db:up`). Read nowhere else. |
| `port` | `4600` | The server's port, 4600 to 4610 (the command line looks on those ports). `DRAGSILK_PORT` overrides it and may be 1024 to 65535. With network access on, the port stays the first one and the server stops if it is taken. |
| `default_project` | none | The project `dragsilk` uses when nothing else names one. |
| `network_access` | `false` | Let other devices on your home network open the page. See [device access](#device-access). `DRAGSILK_NETWORK=0` or `1` overrides it. |
| `home_networks` | `[]` | Private IPv4 networks (CIDR, for example `192.168.1.0/24`) the page opens to. Empty at the first start with network access on: the networks this computer is on become home networks, except virtual bridges, tunnels and VM networks (Docker's `docker0` and `br-…`, libvirt, VPN tunnels, VMware, VirtualBox; the list is `isVirtualInterface` in `src/server/network.ts`). Such a network is served only when you name it here by hand; the start-up output names each one that is listed. |
| `backup_dir` | none | Folder the server copies the evidence files and the graph export to, after changes. Without it no backup is made, and the page and `dragsilk backup` say so. |
| `sync_interval_seconds` | `30` | Seconds between two reads of your repositories. 5 to 86400. |
| `export_delay_seconds` | `30` | Seconds after the last change before the graph is exported and committed in the data home. 1 to 3600. |
| `export_shrink_max_percent` | `50` | The export refuses when the number of records falls by more than this percent since the last export (a wrong database is far more likely than a cleanup); health shows why. `dragsilk export --allow-shrink` confirms a fall that is meant. 0 to 100. |
| `db_start_wait_seconds` | `30` | The server's start waits this long for the database to answer, then refuses to start. `pnpm start` runs `db:up` first, which waits for the database itself. 1 to 600. |
| `db_watch_seconds` | `5` | Every this many seconds the server proves that the database still carries this data home's mark; a database that came back as another data home's stops it. 1 to 300. |
| `work_idle_hours` | `3` | An open work item with no write by an agent and no commit for this long is shown as idle and listed by `work-idle`. 1 to 8760. |
| `lease_minutes` | `60` | The length of the lease a claim takes when it asks for none. 1 to 10080. See [sessions and leases](protocol.md#sessions-and-leases). |
| `owner_comment_reply_hours` | `24` | `doctor` lists an owner comment that no agent has answered for this long. 1 to 8760. |
| `auto_release` | `true` | The sync marks work `released` when a release tag holds all its commits. |
| `stub_cap` | `20` | The most work items made from commits that are open at once, and made in one sync. 1 to 1000. |
| `bulk_commit_files` | `300` | A commit that changes more files than this gets no file links. 10 to 100000. |
| `runs_inbox` | `<data home>/runs-inbox` | Folder test run records are read from. |
| `machines` | `[]` | Machines that run tests: `[{ "name": "ci-linux", "os": "linux" }]`, at most 10, `os` is `macos` or `linux`. Without the key there is one machine, `local` (this computer). |
| `runs_max_file_mb` | `120` | Largest report file read from a run. 1 to 4096. |
| `runs_max_folder_mb` | `400` | Largest total read from one run folder. 1 to 16384. |
| `runs_raw_max_mb` | `128` | Largest raw report kept whole for one run. 1 to 2000. |
| `runs_backup_raw` | `true` | Copy raw test reports to the backup folder. They are not redacted: set `false` if they may hold secrets. |
| `runs_tick_budget_seconds` | `20` | The run import stops starting new folders after this many seconds in one pass; the rest waits for the next. 1 to 3600. |
| `runs_tick_max_mb` | `1024` | ... or after reading this many MB. 1 to 65536. |
| `research_check_max_files` | `500` | `dragsilk research check` hands at most this many files to the read gate in one call. 1 to 5000. |
| `research_check_max_mb` | `32` | ... and reads at most this many MB. 1 to 1024. |
| `prime_budget_chars` | `1500` | The default length, in characters, of `dragsilk prime`. 200 to 100000. |
| `prime_budget_max_chars` | `12000` | The longest `dragsilk prime` a caller may ask for. |
| `prime_line_chars` | `240` | The longest one line of `dragsilk prime` may be. 40 to 2000. |
| `mcp_enabled` | `true` | `false` makes `dragsilk mcp` refuse to start. |
| `mcp_output_max_chars` | `8000` | The most characters one MCP tool answer holds; a longer one is cut and says so. 500 to 200000. |
| `mcp_list_default` | `30` | The rows of an MCP list read (`listWork`, `listBugs`, ...) when it gives no `limit`. 1 to 1000. |
| `mcp_list_max` | `100` | The most rows of one MCP list read, whatever `limit` asks for. 1 to 1000. |
| `mcp_feed_max` | `20` | The most rows of one MCP `feed` page (the owner's changes you have not acknowledged). 1 to 200. |
| `mcp_execute_enabled` | `false` | `true` offers the MCP `execute` tool (a program run in a sandbox). |
| `sandbox_time_ms` | `5000` | The longest one `execute` program may run. |
| `sandbox_memory_mb` | `32` | The memory one `execute` program may use. |
| `sandbox_output_kb` | `64` | What one `execute` program may print and return. |
| `sandbox_max_calls` | `100` | The tracker calls one `execute` program may make. |
| `sandbox_max_writes` | `20` | The writes one `execute` program may make. The next one stops the program with an error that names this setting; the writes already made stay applied and are counted in the answer. |
| `vault_roots` | `{}` | Names for folders outside repositories, `{ "notes": "/home/you/notes" }`, so records never hold an absolute path. |
| `doctor_strict` | `[]` | The two process lists (`work-merged-stage-behind`, `item-all-work-done`) that count toward the exit code of `doctor`. Without it they are for information. See [health lists](doctor.md#make-a-process-rule-count). |
| `doctor_off` | `[]` | `doctor` list keys that are neither shown nor counted. A key that is not a list stops the server at its start, with the known keys. See [health lists](doctor.md#turn-a-list-off). |

Limits are settings on purpose: nothing that bounds memory or time is fixed in code.

### Backup

With `backup_dir` set, the server copies the graph export and the evidence files there after changes. The folder then holds `graph/graph-<date>.jsonl`, `files/` and `last-backup.json`. `dragsilk backup` does it at once. The folder belongs to one data home: the first backup writes its owner file `.data-home.json`, and only while the database runs (its mark proves which data home it is; a copy of the data home folder can never claim it). A backup into a folder owned by another data home that still exists is refused. A folder that already holds backups (`graph/`, `files/`, `runs/` or `last-backup.json`, written by an older version) and no owner file is not claimed by itself, since nothing proves whose those backups are: run `dragsilk backup --claim` once, with the database up, for a folder that is yours (a data home moved with `pnpm db:adopt --moved-from` takes over its old folder's backup folder by itself). Today's `graph/graph-<date>.jsonl` written before the claim is kept; the next day's backup writes its own. A backup is a copy of your records: keep it somewhere only you read.

### Device access

With `network_access` on, a phone on your home Wi-Fi can open the page after you pair it once.

1. Set `"network_access": true` and restart. The start output prints the address.
2. On the computer, open the page and press **Open on your phone**. The page shows a QR code and six characters (`XXX-XXX`). They are valid for five minutes and work once. A new offer cancels the old one, and five wrong codes cancel the offer.
3. Scan the code, or open the address on the phone and type the six characters.
4. The phone is paired. Forget a phone in the same panel; it stops working at once.

How it works and what it does not protect against:

- The phone gets a cookie of 32 random bytes, valid 400 days. The server keeps only its hash, in `.secrets/devices.json` (mode 600), never in the graph, the export or a log.
- Attempts to redeem a code are limited to 10 a minute per address.
- The page is plain http, for a home network only. Anyone who can watch that network's traffic can copy the cookie, and **a paired device acts as the owner**: it can answer decisions. Pair only on a network where every device is yours.
- On a network that is not a home network the page serves nobody but this computer. A device is served only when both its own address and the address of this computer it dialled are on a home network. The database never listens on the network.
- A container or virtual machine that dials this computer's bridge address (`docker0`, a VM network) is not on your home network: those bridges are never made home networks by themselves, and outside macOS they are not listened on. To open the page to one, add its network to `home_networks`. **A container that reaches this computer's loopback is this computer**: Docker Desktop's `host.docker.internal` arrives from 127.0.0.1 to 127.0.0.1, and so does `--network host` on Linux. It is trusted like any program you run ([security, L2](security.md#known-limits)). An older start may have saved such a network: the start-up output then says `Home network … is a virtual bridge of this computer (…)`; remove it unless you mean it.
- The computer's own requests come in on 127.0.0.1. Requests from the network come in on a separate, restricted listener at the same port: on macOS one on all IPv4 addresses, on every other platform one on each private IPv4 address of the computer (Linux does not let the two share a port otherwise), followed as the addresses change ([known limits](known-limits.md#network-access)). A request is the computer's own only when it came from a loopback address (127.0.0.0/8) to the computer's own listener; one that came in on the network listener never is, whatever its addresses or headers say. Switching network access off closes the network listener; the computer's own connections stay.
- A phone that the home network rules refuse gets no answer (the connection is closed). The self-check cannot show it: it dials from this computer's own home address. The network status (`GET /api/network`, field `lastRefused`) names the network of the last refused device, when and why, and the server prints one line per such network: `a device on 192.168.0.0/24 was refused: its network is not a home network`. Add that network to `home_networks` if it is yours. The page does not show `lastRefused` yet.

See [security](security.md).

## Environment variables

An environment variable wins over the settings file.

| Variable | Used by | Meaning |
| --- | --- | --- |
| `DRAGSILK_HOME` | server, `dragsilk`, `pnpm` scripts | The data home (default `~/.dragsilk`). Set it the same way everywhere. |
| `DRAGSILK_CONFIG` | server, `dragsilk` | The settings file, when it is not `dragsilk.config.json` in the data home. |
| `DRAGSILK_PORT` | server | The server's port, 1024 to 65535, overriding `port`. |
| `DRAGSILK_URL` | `dragsilk`, `dragsilk mcp` | The server's address, `http://127.0.0.1:<port>`. Without it `dragsilk` looks on 4600 to 4610 for the server of its own data home. Needed when `DRAGSILK_PORT` is outside that range. |
| `DRAGSILK_NETWORK` | server | `0` or `1`: overrides `network_access`. |
| `DRAGSILK_PROJECT` | `dragsilk` | The project to use when nothing else names one. |
| `DRAGSILK_BY` | `dragsilk`, `dragsilk mcp` | The name writes are recorded under when no work item names one. The name is 1 to 120 printable ASCII characters, and a name that starts with `owner` is refused. |
| `DRAGSILK_SESSION` | `dragsilk`, `dragsilk mcp` | The agent session writes belong to; claims then take a lease. 1 to 128 letters, digits and `. _ : -`. |
| `DRAGSILK_WAIT_MS` | `dragsilk`, `dragsilk mcp` | How long `dragsilk` and `dragsilk mcp` wait for the server before it saves a write to the outbox. 1000 to 600000, default 5000. Raise it on a busy computer. |
| `DRAGSILK_DATA` | server | The folder for the evidence files and run archive, instead of `<data home>/data`. |
| `DRAGSILK_NEO4J_URI`, `DRAGSILK_NEO4J_AUTH_FILE` | server, scripts | The database address (`bolt://127.0.0.1:<port>`, this computer only) and its password file. Default: the ports and `.secrets/` of the data home. |
| `DRAGSILK_DEVICES_FILE` | server | The paired devices file. Default `.secrets/devices.json`. |
| `DRAGSILK_NO_GIT` | server | `1`: never run git (a copy that is not a repository). |
| `DRAGSILK_DB_CONTAINER`, `DRAGSILK_DB_PROJECT`, `DRAGSILK_DB_BOLT_PORT`, `DRAGSILK_DB_HTTP_PORT` | `pnpm db:up`, `db:down`, the server | Name the database container (must start with `dragsilk-`), its compose project and its two ports. Set all four in one command, and not in a shell profile: see [install](install.md#two-installations-on-one-machine). |
| `DRAGSILK_DB_LOCK_DIR` | `pnpm db:up` | The folder of the locks that let only one `db:up` at a time work on one compose project or one data home. Default `/tmp/dragsilk-db-locks` (one folder for every user of the computer, like Docker). |
| `DRAGSILK_SECRETS_DIR` | `pnpm db:up` | The folder of the password files, instead of `.secrets/` in the data home. |

A variable that starts `TRACKER_` and was read by an early version is refused with a line that names the `DRAGSILK_` variable to use.
