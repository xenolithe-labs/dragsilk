# Contributing

Issues and discussion are open. Outside code is not accepted yet.

## What helps now

- **Bug reports.** Say what you did, what you expected and what happened. Include the version (`git rev-parse --short HEAD`), your Node version, your OS, and the output of `dragsilk doctor`. Remove secrets and private paths first.
- **Questions and ideas.** Open a discussion or an issue. A short description of the job you are trying to do is more useful than a design.
- **Docs.** A page that confused you is a bug. Say which page and where you got stuck.

A security problem is not an issue: see [SUPPORT](SUPPORT.md) first.

## Why no pull requests

There is one maintainer ([governance](GOVERNANCE.md)), the design is still moving, and reviewing code well takes time that is better spent on the next release. A pull request opened now will be closed with thanks and without review, so do not spend your time on one.

This is a decision for the first versions, not a rule for ever. When it changes, this page changes first and the [changelog](CHANGELOG.md) says so.

## What happens to an issue

The maintainer reads every issue. Replies are best effort (see [SUPPORT](SUPPORT.md)). An issue is labelled, and then fixed, kept for later, or closed with a reason.

## The check before a push

Every push to this repository passes `node scripts/publish-check.ts` first. It reads the tree being pushed, every file the pushed commits add or change, and each commit's message and identity, and refuses machine paths, secrets, e-mail addresses that are not no-reply addresses, session lines, and paths that only a private fork keeps (`FORK_PATHS` in the script). A maintainer also gives it a private word list (`--words`, never committed) and the private fork (`--fork`). `node scripts/publish-check.ts --install-hook` installs it as the clone's `pre-push` hook. A hook can be skipped (`git push --no-verify`), so it is a safety net, not a guarantee: read what you push.

## Conduct

Everyone follows the [code of conduct](CODE_OF_CONDUCT.md).
