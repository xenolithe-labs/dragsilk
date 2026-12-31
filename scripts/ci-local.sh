#!/usr/bin/env bash
# Run the CI job without GitHub: the same steps (scripts/ci-steps.sh) in a clean Linux container, from a `git archive` of a
# ref (default HEAD; uncommitted changes are NOT included), next to its own Docker daemon so that the suite's throwaway Neo4j
# never touches the host's containers. Own containers are named oss-ci-*, and are removed at the end (also on failure).
# Needs docker and the image neo4j:5-community (pulled by the suite otherwise). Usage: scripts/ci-local.sh [ref]
# Exit 0 only if every step that ran passed. Steps whose script does not exist yet are listed as SKIPPED.
set -uo pipefail

# Docker Desktop's credential helper lives here and is often not on the PATH of a non-login shell.
[ -d /Applications/Docker.app/Contents/Resources/bin ] && PATH=$PATH:/Applications/Docker.app/Contents/Resources/bin
ref=${1:-HEAD}
root=$(git rev-parse --show-toplevel)
tag=$(printf %s "$$-$(date +%s)" | tr -c 'a-z0-9\n-' '-')
dind=oss-ci-dind-$tag
runner=oss-ci-run-$tag
vol=oss-ci-tmp-$tag
work=$(mktemp -d "${TMPDIR:-/tmp}/oss-ci-src.XXXXXX")
log=$work/log.txt
rc=1

cleanup() {
  docker rm -f -v "$runner" "$dind" >/dev/null 2>&1
  docker volume rm "$vol" >/dev/null 2>&1
  rm -rf "$work"
}
trap cleanup EXIT

[ -z "$(git -C "$root" status --porcelain)" ] || echo "ci-local: warning: the working tree has uncommitted changes; only $ref is tested" >&2

echo "ci-local: building the runner image (oss-ci-runner:local)"
docker build -q -t oss-ci-runner:local -f "$root/scripts/ci/Dockerfile" "$root/scripts/ci" >/dev/null || { echo "ci-local: image build failed" >&2; exit 1; }

mkdir -p "$work/src"
git -C "$root" archive "$ref" | tar -x -C "$work/src" || exit 1
echo "ci-local: testing $(git -C "$root" rev-parse --short "$ref") from a git archive"

# Own Docker daemon (docker:dind). /tmp is one volume shared with the runner: compose bind-mounts the suite's secret file by
# its path, and the daemon must see the same path as the client.
docker volume create "$vol" >/dev/null
docker run -d --name "$dind" --privileged -e DOCKER_TLS_CERTDIR= -v "$vol":/tmp docker:dind >/dev/null || exit 1
for _ in $(seq 1 60); do docker exec "$dind" docker info >/dev/null 2>&1 && break; sleep 1; done
docker exec "$dind" docker info >/dev/null 2>&1 || { echo "ci-local: the inner docker did not start" >&2; exit 1; }
if docker image inspect neo4j:5-community >/dev/null 2>&1; then
  docker save neo4j:5-community | docker exec -i "$dind" docker load >/dev/null
fi

# CI_LOCAL_STEPS and CI_LOCAL_TEST_ARGS narrow a run while debugging (a full run is the default, and the acceptance run).
read -r -a steps <<<"${CI_LOCAL_STEPS:-install typecheck build test neutral licences secrets audit}"
docker run --name "$runner" --network "container:$dind" -v "$vol":/tmp -v "$work/src":/src:ro \
  -e DOCKER_HOST=tcp://127.0.0.1:2375 -e CI=true -e CI_LOCAL_TEST_ARGS="${CI_LOCAL_TEST_ARGS:-}" -e RUNNER_TEMP=/tmp -e HOME=/tmp/home \
  oss-ci-runner:local bash -c '
    set -uo pipefail
    mkdir -p /tmp/home /tmp/work && tar -C /src -cf - . | tar -C /tmp/work -xf - && cd /tmp/work || exit 1
    fail=0
    for s in "$@"; do
      echo "::group::$s"
      if [ "$s" = test ]; then scripts/ci-steps.sh test $CI_LOCAL_TEST_ARGS; else scripts/ci-steps.sh "$s"; fi; r=$?
      echo "::endgroup::"
      echo "STEP $s rc=$r"
      [ "$r" = 0 ] || fail=1
    done
    exit $fail
  ' _ "${steps[@]}" 2>&1 | tee "$log"
rc=${PIPESTATUS[0]}

echo
echo "ci-local: summary"
grep -E '^STEP ' "$log" | sed 's/^/  /'
grep -E '^SKIPPED: ' "$log" | sed 's/^/  /' || true
echo "ci-local: rc=$rc"
exit "$rc"
