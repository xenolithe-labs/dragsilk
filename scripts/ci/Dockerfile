# The clean Linux box of scripts/ci-local.sh: node 26, pnpm, git, curl, and the docker client (the suite starts its own Neo4j).
FROM docker:cli AS dockercli
FROM node:26-bookworm
COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=dockercli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
RUN npm install -g pnpm@11 && git config --system user.name ci && git config --system user.email ci@example.invalid
