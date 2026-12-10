#!/usr/bin/env bash
# Updates the server to the latest main. The deploy workflow (.github/workflows/deploy.yml) sends this
# over SSH after it has pushed the images, preceded by:
#   DEPLOY_PATH     the deploy/ folder of the server's clone (or the clone itself)
#   REGISTRY_USER   who ran the workflow
#   REGISTRY_TOKEN  the run's token: it can only read the images, and only while the run lasts
set -euo pipefail

cd "$DEPLOY_PATH"
if [ ! -f compose.yaml ] && [ -f deploy/compose.yaml ]; then cd deploy; fi

# compose.yaml and the README come from git; the images come from GitHub's registry.
git pull --ff-only --quiet
git log -1 --format='Deploying %h: %s'

trap 'docker logout ghcr.io >/dev/null 2>&1 || true' EXIT
printf '%s' "$REGISTRY_TOKEN" | docker login ghcr.io --username "$REGISTRY_USER" --password-stdin >/dev/null
for image in $(docker compose config --images); do
  docker pull --quiet "$image"
done

# Migrations run first and the web container waits for a healthy API, so this fails if either does.
# Nothing is built here: the server is small, and the images were built on GitHub.
docker compose up -d --no-build
docker compose ps

# Removes this app's replaced images only; other services' images are left alone.
docker image prune -f --filter "label=org.opencontainers.image.source=https://github.com/markhumaigne/gross-margin-app"
