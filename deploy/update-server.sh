#!/usr/bin/env bash
# Puts one release of main on the server: a new one, or an earlier one to go back to. The deploy
# workflow (.github/workflows/deploy.yml) sends this over SSH, preceded by:
#   DEPLOY_PATH     the deploy/ folder of the server's clone (or the clone itself)
#   RELEASE         the release's full commit on main
#   REGISTRY_USER   who ran the workflow
#   REGISTRY_TOKEN  the run's token: it can only read the images, and only while the run lasts
#   DEPLOY_WAIT     how many seconds to wait for a deploy that is still running (600)
# Without a token it pulls without signing in, which works while the images are public.
set -euo pipefail

SOURCE=https://github.com/markhumaigne/gross-margin-app
IMAGES=ghcr.io/markhumaigne/gross-margin-app

fail() {
  echo "$*" >&2
  exit 1
}

# A function, so bash has read all of this before git replaces the file or a command reads stdin.
main() {
  [[ "${RELEASE:-}" =~ ^[0-9a-f]{40}$ ]] || fail 'RELEASE must be the full commit of a release (40 characters).'
  cd "$DEPLOY_PATH"
  if [ ! -f compose.yaml ] && [ -f deploy/compose.yaml ]; then cd deploy; fi

  # One deploy at a time. Cancelling a run on GitHub doesn't stop what it started here, and the
  # commands below hold the lock too, so it is free only when all of them have ended.
  exec 9>"$(git rev-parse --git-dir)/deploy.lock"
  if ! flock --nonblock 9; then
    echo 'Waiting for the deploy that is still running on the server.'
    flock --timeout "${DEPLOY_WAIT:-600}" 9 || fail 'Another deploy is still running. Nothing was changed.'
  fi

  local branch upstream name image digests=()
  branch=$(git symbolic-ref --short HEAD)
  git fetch --quiet
  upstream=$(git rev-parse '@{upstream}')
  git merge-base --is-ancestor HEAD "$upstream" ||
    fail "The server's clone has commits that are not on main. Nothing was changed."
  git merge-base --is-ancestor "$RELEASE" "$upstream" ||
    fail "$RELEASE is not a commit on main. Nothing was changed."

  # All three images first: if one is missing, the site keeps running as it is.
  if [ -n "${REGISTRY_TOKEN:-}" ]; then
    trap 'docker logout ghcr.io >/dev/null 2>&1 || true' EXIT
    printf '%s' "$REGISTRY_TOKEN" | docker login ghcr.io --username "$REGISTRY_USER" --password-stdin >/dev/null
  fi
  for name in migrate api web; do
    docker pull --quiet "$IMAGES-$name:$RELEASE"
  done

  # compose.yaml comes from the same commit as the images, not from whatever main has by now.
  git checkout --quiet -B "$branch" "$RELEASE"
  git log -1 --format='Deploying %h: %s'

  # compose.yaml uses "latest", so a "docker compose up -d" by hand also stays on this release.
  for name in migrate api web; do
    docker tag "$IMAGES-$name:$RELEASE" "$IMAGES-$name:latest"
    digests+=("$name=$(docker image inspect "$IMAGES-$name:$RELEASE" --format '{{range .RepoDigests}}{{println .}}{{end}}' |
      sed -n "s|^$IMAGES-$name@||p" | head -n 1)")
  done

  # Migrations run first and the web container waits for a healthy API, so this fails if either does.
  # Nothing is built here: the server is small, and the images were built on GitHub.
  if ! docker compose up -d --no-build; then
    # Prisma then refuses every release, the earlier one included. Its log names the database's
    # address and this output is public, so it isn't shown here.
    if [[ "$(docker compose logs migrate 2>&1)" =~ P30(09|18) ]]; then
      echo 'A migration failed, which stops every release. See "If a migration failed" in the README.' >&2
    fi
    exit 1
  fi
  docker compose ps

  # Only releases that started. The one before a commit's first line is the one to go back to from
  # that commit. Git ignores *.log, so this file stays on the server.
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $RELEASE ${digests[*]} by=${REGISTRY_USER:-$(id -un)}" >>releases.log

  # Removes this app's replaced images only; other services' images are left alone. The registry
  # keeps every release, so going back pulls the earlier images again.
  for image in $(docker image ls --filter "label=org.opencontainers.image.source=$SOURCE" --format '{{.Repository}}:{{.Tag}}'); do
    if [[ "$image" =~ ^$IMAGES-(migrate|api|web):[0-9a-f]{40}$ && "$image" != *":$RELEASE" ]]; then
      # A container that someone started by hand can still use it. The release itself is fine.
      docker image rm "$image" >/dev/null || echo "Kept $image: it could not be removed."
    fi
  done
  docker image prune -f --filter "label=org.opencontainers.image.source=$SOURCE"
}

main
