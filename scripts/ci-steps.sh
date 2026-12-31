#!/usr/bin/env bash
# The CI steps, one command each. .github/workflows/ci.yml calls them one per workflow step and scripts/ci-local.sh calls
# them all in a clean container, so the two cannot drift. Usage: scripts/ci-steps.sh <step>
#   install | typecheck | build | test | neutral | secrets | licences | audit
set -euo pipefail

GITLEAKS_VERSION=8.30.1
GITLEAKS_SHA256=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb  # gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz

has_script() { node -e 'process.exit(require("./package.json").scripts?.[process.argv[1]] ? 0 : 1)' "$1"; }

# A step that needs a script another slice adds: run it if it is there, say so by name if it is not.
optional() {
  local name=$1
  if has_script "$name"; then
    pnpm run "$name"
  else
    echo "SKIPPED: ${name} (no \`${name}\` script in package.json yet)"
    echo "::notice title=skipped::${name} has no script in package.json yet"
  fi
}

case "${1:-}" in
  install) pnpm install --frozen-lockfile ;;
  typecheck) pnpm typecheck ;;
  build) pnpm build ;;
  test) shift; pnpm test "$@" ;; # starts its own throwaway Neo4j through docker (test/global-setup.ts); no secret is needed
  neutral) optional neutral ;;
  licences) optional licences ;;
  secrets)
    bin=${RUNNER_TEMP:-/tmp}/gitleaks-bin
    mkdir -p "$bin"
    curl -sSfL -o "$bin/gitleaks.tgz" "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz"
    echo "${GITLEAKS_SHA256}  $bin/gitleaks.tgz" | sha256sum -c -
    tar -xzf "$bin/gitleaks.tgz" -C "$bin" gitleaks
    if [ -d .git ]; then "$bin/gitleaks" git --no-banner --redact --verbose . # the history
    else "$bin/gitleaks" dir --no-banner --redact --verbose . # a git archive has no history
    fi
    ;;
  audit)
    # Warns, never fails: a new advisory must not block an unrelated change. Read the output.
    if ! pnpm audit --prod --audit-level=high; then
      echo "::warning title=dependency audit::pnpm audit --prod reports advisories of level high or above (see the step log)"
    fi
    ;;
  *) echo "usage: $0 install|typecheck|build|test|neutral|secrets|licences|audit" >&2; exit 2 ;;
esac
