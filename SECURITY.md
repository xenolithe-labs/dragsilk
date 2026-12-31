# Security policy

## Reporting a vulnerability

Report privately, not in a public issue: use "Report a vulnerability" under the Security tab of this repository.

Include what you did, what you expected, what happened, the version or commit, and your operating system. A short script or a repository that shows it is the most useful.

## What to expect

This is a small project with best-effort support. Security reports are read before anything else; there is no promised response time. You will get an answer when a person has read it. Tell us if you want to be credited.

## In scope

- The server and its API (anything reachable on the ports it opens), the pairing route, the evidence file route.
- The page: script injection from stored text, links, files.
- Reading repositories: command execution or file access through a hostile repository, branch, tag, file name or the fixed-format files (bug files, feature list, run records).
- The database set-up (password, ports, container options) and the backup and export files.
- Dependencies that ship in the install.

## Out of scope

These are known limits, described in [the security page](docs/security.md):

- A program or user already running on your computer using the local API, including one that takes the page's owner cookie or runs `dragsilk decision --answer` to act as the owner. The API has no token in the first versions (known limits L1 and L2).
- A coding agent you pointed at Dragsilk using its normal commands on your records.
- Prompt injection through repository text.
- Secrets that the pattern net does not recognise, and text it does not look at (notes, comments, evidence, run reports).
- Network attackers, when you switched network access on over an untrusted network. A paired device acts as the owner and the page is plain http (L3).
- Denial of service by a huge but valid input on your own machine, unless a small input causes it.
- Vulnerabilities only in development tools (test runner, bundler) that a running install cannot reach.

## Supported versions

Only the latest release and `main`. Fixes are not back-ported.

## Disclosure

Give us a reasonable time to fix before you publish. We publish a note with each fix that matters.
