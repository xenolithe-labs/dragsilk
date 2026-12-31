# Governance

One maintainer decides. This page says how.

## Who decides

The maintainer owns the repository, the releases and every decision about what goes in. There are no other committers.

## How decisions are made

- Small changes (a fix, a doc edit, a default) are made directly, with the reason in the commit message.
- Larger changes (a format, a command, a stored field) are written down first with the options and the reason for the choice, in an issue or a design note in the repository, so you can see why and argue with it.
- Formats and commands are not stable before 1.0. A change to one is listed under "Changed" or "Removed" in the [changelog](CHANGELOG.md), with no promise of a migration.

## How to influence a decision

Open an issue or a discussion with the job you are trying to do and what is in the way. Evidence (a failing case, a log, a count) counts for more than preference. The maintainer decides, and says why.

## Releases

The maintainer tags a version and writes the changelog entry. Versions before 1.0 may break anything.

## If the maintainer goes away

The licence lets anyone fork. If the project is no longer maintained, the README says so.

## Changing this page

The maintainer changes it. Open an issue if you think it should change.
