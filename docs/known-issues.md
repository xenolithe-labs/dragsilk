# Known issues in 0.1.0

What is broken, missing or untested in this version, so you do not lose time on it. Each item says what you see and what to do. For security limits see [security](security.md#known-limits); for the limits of data homes, moves and passwords see [known limits](known-limits.md). Checked on 30 Dec 2026 against the code of this version.

## Not in this release

- **Browser end-to-end tests.** The tests that drive the page in a real browser (`pnpm e2e`) are not part of 0.1.0: their harness fills the database with a command that is not in this repository. The page is covered by unit and component tests, and the server by tests against a real database. Expect rough edges in the page.
- **Plug-ins, configurable stages and word lists, a package install, a container image, team features.** See the [changelog](../CHANGELOG.md).

## Things that do not work as they should

| What you see | What to do |
| --- | --- |
| `dragsilk decision <W-id> --answer` answers as the owner for whoever runs it. | See L2 in [security](security.md#known-limits). |
| `stage <slug> merged` and the other lead-agent commands work for any agent name. | The rule is in the brief ([agents](agents.md)), not enforced. |
| The settings key `port` must be 4600 to 4610, so `"port": 4687` stops the start. | Leave `port` and set `DRAGSILK_PORT` (1024 to 65535), and `DRAGSILK_URL` for `dragsilk`. |

If something here has changed, or you find another, open an issue ([CONTRIBUTING](../CONTRIBUTING.md)).
