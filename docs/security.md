# Security

What Dragsilk protects, against whom, and what it does not. Read the known limits before you install. To report a vulnerability, see [SECURITY](../SECURITY.md).

## What runs where

- A server on `127.0.0.1` (this computer only), port 4600 to 4610. It serves the page and the GraphQL API.
- A Neo4j database in a Docker container, published on `127.0.0.1` only, with a random password in a file only you can read.
- The `dragsilk` command and your agents talk to the server. **They send no token: whoever can open a connection to 127.0.0.1 on this computer can use the API.**
- Dragsilk itself sends nothing to the internet.

## What it protects

1. **Your files.** Dragsilk reads the git repositories you name, through git only, and never runs code from them: no hooks, no external diff, no filters, no plug-ins.
2. **Your secrets.** The database password stays in a file with mode 600. Repository text is copied only where it is shown.
3. **Who decided what.** Every change has an author. The owner's page and an agent are told apart by the request: the page's requests carry a cookie and a browser header that a program has to copy (see L2: that stops forged headers and web pages, not a local program).

## Who it defends against

| Adversary | What holds |
| --- | --- |
| A web page you visit (cross-site requests, DNS rebinding) | Refused. The server checks the `Host` name; refuses every request that carries an `Origin` header other than its own address; needs a custom header (`X-Dragsilk`) that a page cannot send without a preflight, and answers no preflight; and gives the page a cookie (`HttpOnly`, `SameSite=Strict`) that owner-only requests must carry. |
| Another device on your network | With network access off (the default) nothing listens outside this computer. With it on, other devices reach only a separate listener (all IPv4 addresses on macOS; each private IPv4 address on every other platform, Linux included, never a public one there), and see only the pairing page until you pair them with a code or QR you started. A request that came in there is never taken for this computer's own. A device is served only when its address and the address it dialled are both on a home network. |
| A container or virtual machine on this computer | It depends on how it reaches the tracker. Dialling this computer's bridge address (`docker0`, a VM network): not a home device. Virtual bridges, tunnels and VM networks are never adopted as home networks, and outside macOS they are not listened on, unless you name their network in `home_networks`. Reaching this computer's loopback (Docker Desktop's `host.docker.internal` on macOS, which arrives from 127.0.0.1 to 127.0.0.1; `--network host` on Linux; likely also OrbStack and rootless Podman): **trusted as this computer**, like any program you run (L2). |
| A hostile repository (its files, commit messages, branch names, bug files) | Git runs without a shell, with hooks, external diff, filters and pager switched off, and refs and paths are checked. Text from the repository is shown as text, never as HTML. A bug file or research note that looks like it holds a secret is withheld. A bug file that is a link out of the checkout is not read. Invisible and direction-control characters are removed from shown text and from bug front matter, and a file name that holds one is refused. A hostile repository can fill its own records with its own text and can slow Dragsilk down (see L9). |
| A hostile file attached as evidence | Evidence of a picture, video, PDF or plain-text type is shown; every other type (`.html`, `.svg`, `.js`, `.css`, unknown) is a download served as `application/octet-stream`, with `nosniff`, and a restrictive content security policy (with `sandbox`, except for PDFs). |
| A coding agent that goes wrong or is tricked | Limited. See L2 and L6. |

## Known limits

Each limit is a fact about the first versions. Some have a fix planned; none is hidden, and none is called fixed that is not.

| Id | Limit |
| --- | --- |
| L1 | **The local API has no token.** Any program that runs as you, or another user on the same computer, can use Dragsilk like your agents do. Do not run it on a shared machine. |
| L2 | **A local program can act as the owner. Not fixed (decision D757).** Two ways, both open to an agent that has a shell. (a) The page's owner cookie is given to anyone who fetches the page: a program that does one extra request (`GET /`) takes the cookie and sends it back with the browser header, and the server then treats the request as the owner's page. The cookie stops a web page and a forged header, not a program that runs as you. (b) `dragsilk decision <W-id> --answer` records an answer as "owner, by comment" for whoever runs it. So an agent can answer decisions and change what only the owner should. Treat agents as trusted with your records. A stronger design (a one-time code you type into the page, and a separate credential for agents) is not built. |
| L3 | **Plain HTTP on the home network** when network access is on, and **a paired device acts as the owner.** Pairing: a code of six characters or a link, valid for five minutes and for one use; five wrong codes cancel the offer; ten attempts a minute per address. The phone then holds a cookie (valid 400 days) whose hash the server keeps. Someone who watches that network's traffic can copy the cookie and act as the owner until you forget the device. The cookie is `HttpOnly` and `SameSite=Strict`, but it is not marked secure, because the page is not served over TLS. Switch network access on only on networks you trust, and pair only devices that are yours. |
| L4 | **Prompt injection.** Text from a repository (bug bodies, notes, file paths, titles) can try to steer your agents. Dragsilk removes hidden characters and shows the host beside every link; it cannot make hostile text safe for a model to read. |
| L5 | **The secret net is small.** It runs on research notes, bug files (body, `title`, `area` and `fixed_in`) and extracted facts. It looks for a private key header, a label such as `password:` or `token =` followed by a value, a URL with a password, a `Bearer` or `Authorization` header, a cookie header, and about forty **named** token formats (listed in `src/lib/read-gate.ts`, `TOKEN_SHAPES`). It misses a secret with no label and no known prefix, one split over lines or encoded, and any format not on the list. **It does not look at** notes, comments, evidence files, test run reports, attachments or commit messages: a note that says `password: ...` is stored and shown as written. Do not put secrets in records. |
| L6 | **An agent can put into your records any file it can read.** `dragsilk evidence <file>`, `dragsilk note --file` and similar commands copy the file into the graph, the page, the exported graph and the backups. |
| L7 | **Run reports are stored unredacted** in the data home and in backups. Test output can contain secrets. Set `runs_backup_raw` to `false` to keep them out of backups; they stay in the data home. |
| L8 | **Links in text** can lead to a phishing page after a click. A link shows its host beside its text, and only `http` and `https` links without a password in them are links. Open files and links from your records as you would from any download. |
| L9 | **Slow input.** A very large but valid input can make Dragsilk slow on your computer. Git calls are limited to 10 seconds and 64 MB each, four at a time; request bodies to 16 MB; uploads to 200 MB; the network listener to 64 connections (all its addresses together); a bug file to 1 MB and its front matter to 16 KB. |
| L10 | **`dragsilk` runs `git rev-parse` in the folder you are in**, with your own git configuration. This is the same exposure as a shell prompt in a hostile checkout. Git's ownership check applies. |
| L11 | **The readers of the fixed formats are new.** The bug, feature, run and profile readers described in [project files](project-files.md) and [the project profile](project-profile.md) have had less review than the rest. Do not point Dragsilk at files you do not trust. |
| L12 | **The commit hook runs the checker of the checkout that installed it.** If you install it from a checkout you have not read, every later commit in every worktree of that repository runs that checkout's checker. Install it from your own checkout ([commits](commits.md#install-it)). A hook installed by an early version is replaced only when you run the install again. |
| L13 | **The MCP channel gives an agent the plan-keeping writes of the command line, with no owner undo, and `doctor` can hold a call for up to three minutes.** An agent that has only the MCP tools can create and edit items, work items and initiatives, and reword decisions (each reword leaves a comment). A program in `execute` is limited to `sandbox_max_writes` writes. The `doctor` read waits up to 180 seconds for the server (it reads git); `execute` ends a program after `sandbox_time_ms`, but the call it had started goes on, so repeated programs can stack long `doctor` reads on the server. See [MCP](mcp.md#what-it-will-not-do). |

Also:

- The exported graph (`export/graph.jsonl` in the data home) and the backups hold **all** your records. The data home is a git repository: do not push it to a public place.
- Dragsilk commits the export in the data home with git's hooks, filters, signing and your global git configuration switched off, so a hostile git configuration cannot run code there. A signing setting of yours is ignored for those commits.
- The scanner `pnpm secrets:scan <folder>` uses the same rules as the secret net, so it has the same gaps. It prints `file:line: rule`, never the text. It does not scan git history, values that are encoded, a symbolic link, `.git` or a top-level `node_modules`. It says what it skipped and exits 1 for a skipped file unless you pass `--allow-skipped`.
- Support is best effort.

## What to do

- Run it on a computer only you use.
- Keep network access off unless you need your phone, and then only on a home network.
- Keep secrets out of notes, comments, evidence and bug files.
- Treat the agents you point at it as able to read and write your records, and to answer your decisions.
- Install the commit hook from your own checkout.
