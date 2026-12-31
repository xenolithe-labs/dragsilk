#!/usr/bin/env bash
# Print the changelog section of one version (the lines under "## [1.2.3]" or "## 1.2.3" up to the next "## "). Fails if it is
# missing or empty, so a release without notes does not happen. The changelog is CHANGELOG.md at the root of the public tree; in the private tree that file is public-docs/CHANGELOG.md (the cut
# lays public-docs/ over the root), so the default is whichever of the two exists. Usage: scripts/release-notes.sh <version> [changelog]
set -euo pipefail
version=${1:?usage: release-notes.sh <version> [changelog]}
if [ -n "${2:-}" ]; then file=$2; elif [ -f CHANGELOG.md ]; then file=CHANGELOG.md; else file=public-docs/CHANGELOG.md; fi
notes=$(awk -v v="$version" '
  /^## / { if (on) exit; h=$0; sub(/^## +\[?/, "", h); sub(/\].*$/, "", h); sub(/ .*$/, "", h); on = (h == v); next }
  on { print }' "$file")
if [ -z "$(printf %s "$notes" | tr -d '[:space:]')" ]; then
  echo "release-notes: no notes for ${version} in ${file}" >&2
  exit 1
fi
printf '%s\n' "$notes"
