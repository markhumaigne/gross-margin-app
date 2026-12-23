#!/usr/bin/env bash
# Rehearses a deploy and going back to the release before it, with update-server.sh itself and the
# released images, away from production: a new clone, a throwaway database and made-up settings.
# Run it on a computer with Docker or in the "Rollback drill" workflow, never on the server.
#
#   bash deploy/rollback-drill.sh                           the two newest releases on main
#   bash deploy/rollback-drill.sh <earlier> <later>         two releases, as full commits
#
# SNAPSHOT=<file> also saves what release-snapshot.sh prints after going back.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
REPOSITORY=https://github.com/markhumaigne/gross-margin-app
IMAGES=ghcr.io/markhumaigne/gross-margin-app
export COMPOSE_PROJECT_NAME=gross-margin-drill
# Made-up names: an image that a container still uses, and a migration that fails.
LEFTOVER=1111111111111111111111111111111111111111
BROKEN=29990101000000_drill

fail() {
  echo "DRILL FAILED: $*" >&2
  exit 1
}

if [ -n "$(docker ps -aq --filter label=com.docker.compose.project=gross-margin-app)" ]; then
  fail 'the app itself is set up on this computer. Run the drill somewhere else.'
fi

WORK=$(mktemp -d)
export COMPOSE_PATH_SEPARATOR=: COMPOSE_FILE="compose.yaml:$WORK/drill.yaml"
cleanup() {
  status=$?
  if [ -f "$WORK/app/deploy/.env" ]; then
    cd "$WORK/app/deploy"
    if [ "$status" -ne 0 ]; then docker compose logs --tail 30 || true; fi
    docker compose down --volumes >/dev/null 2>&1 || true
  fi
  docker rm --force gross-margin-drill-leftover >/dev/null 2>&1 || true
  docker image rm "$IMAGES-api:$LEFTOVER" >/dev/null 2>&1 || true
  docker image ls --filter "reference=gross-margin-drill/*" --format '{{.Repository}}:{{.Tag}}' |
    xargs -r docker image rm >/dev/null 2>&1 || true
  docker network rm gross-margin-drill >/dev/null 2>&1 || true
  cd /
  rm -rf "$WORK"
}
trap cleanup EXIT

git clone --quiet --branch main "$REPOSITORY" "$WORK/app"
cd "$WORK/app/deploy"

EARLIER=${1:-}
LATER=${2:-}
if [ -z "$LATER" ]; then
  released=()
  for commit in $(git log --first-parent -20 --format=%H); do
    already=$(bash "$HERE/is-released.sh" "$commit")
    if [ "$already" = true ]; then released+=("$commit"); fi
    if [ "${#released[@]}" -eq 2 ]; then break; fi
  done
  [ "${#released[@]}" -eq 2 ] || fail 'the registry has fewer than two releases.'
  LATER=${released[0]}
  EARLIER=${released[1]}
fi

# Both releases are downloaded once, side by side. The second name keeps their layers here when
# update-server.sh removes a replaced release, so going back asks the registry but downloads little.
KEPT=gross-margin-drill
downloads=()
for commit in "$EARLIER" "$LATER"; do
  for name in migrate api web; do
    { docker pull --quiet "$IMAGES-$name:$commit" && docker tag "$IMAGES-$name:$commit" "$KEPT/$name:$commit"; } >/dev/null &
    downloads+=($!)
  done
done
for download in "${downloads[@]}"; do
  wait "$download" || fail 'the registry does not have all the images of both releases.'
done

secret() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
database_password=$(secret)
admin_password=$(secret)
cat >.env <<ENV
APP_DOMAIN='drill.invalid'
TRAEFIK_NETWORK='gross-margin-drill'
DATABASE_URL='postgresql://postgres:$database_password@db:5432/postgres'
DIRECT_URL='postgresql://postgres:$database_password@db:5432/postgres'
AUTH_SECRET='$(secret)'
ENV
chmod 600 .env
cat >"$WORK/drill.yaml" <<YAML
services:
  db:
    image: postgres:17-alpine
    environment: { POSTGRES_PASSWORD: '$database_password' }
    healthcheck:
      test: [CMD, pg_isready, -U, postgres, -h, 127.0.0.1]
      interval: 1s
      retries: 60
  migrate:
    depends_on:
      db: { condition: service_healthy }
  # Shorter waits than on the server: until the first health check, and for the old API to stop.
  api:
    healthcheck: { start_interval: 1s }
    stop_grace_period: 1s
YAML
docker network create gross-margin-drill >/dev/null

deploy() {
  echo "--- $1: ${2:0:7}"
  DEPLOY_PATH="$PWD" RELEASE="$2" bash -s <"$HERE/update-server.sh" >"$WORK/deploy.txt" 2>&1 || {
    cat "$WORK/deploy.txt"
    fail "$1 did not finish."
  }
}

# Whether update-server.sh refuses a release. What it said is in deploy.txt.
refused() {
  ! DEPLOY_PATH="$PWD" RELEASE="$1" bash -s <"$HERE/update-server.sh" >"$WORK/deploy.txt" 2>&1
}

# Through nginx, as a visitor would.
sign_in() {
  docker compose exec -T web wget -qO /dev/null --header 'Content-Type: application/json' \
    --post-data "{\"username\":\"drill\",\"password\":\"$admin_password\"}" http://127.0.0.1/api/auth/login
}

digest_of() { docker inspect "$(docker compose ps --all --quiet "$1")" --format '{{.Image}}'; }

check() {
  local name expected
  [ "$(git rev-parse HEAD)" = "$1" ] || fail "compose.yaml is not from ${1:0:7}."
  for name in migrate api web; do
    expected=$(docker image inspect "$IMAGES-$name:$1" --format '{{.Id}}')
    [ "$(digest_of "$name")" = "$expected" ] || fail "$name does not run the image of ${1:0:7}."
  done
  [ "$(docker inspect "$(docker compose ps --all --quiet migrate)" --format '{{.State.ExitCode}}')" = 0 ] || fail 'migrate failed.'
  docker compose exec -T web wget -qO- http://127.0.0.1/api/health | grep -q '"ok"' || fail 'the health check failed.'
  tail -n 1 releases.log | grep -q " $1 migrate=sha256:[0-9a-f]* api=sha256:[0-9a-f]* web=sha256:[0-9a-f]* " || fail 'releases.log does not have this release.'
  echo "    ${1:0:7}: images, compose.yaml, migrations, health and release record are right."
}

deploy 'Deploy the earlier release' "$EARLIER"
check "$EARLIER"
printf '%s\n' "$admin_password" | docker compose exec -T api node dist/backend/src/setup.js \
  --username drill --name 'Rollback Drill' --password-stdin >/dev/null
sign_in || fail 'could not sign in on the earlier release.'
before=$(cut -d' ' -f3-5 releases.log | tail -n 1)

# A container that someone started by hand: its image can't be removed, which must not matter.
printf 'FROM postgres:17-alpine\nLABEL org.opencontainers.image.source=%s\n' "$REPOSITORY" |
  docker build --quiet --tag "$IMAGES-api:$LEFTOVER" - >/dev/null
docker create --name gross-margin-drill-leftover "$IMAGES-api:$LEFTOVER" >/dev/null

deploy 'Deploy the later release' "$LATER"
check "$LATER"
sign_in || fail 'could not sign in on the later release.'
for name in migrate api web; do
  [ -z "$(docker image ls --quiet "$IMAGES-$name:$EARLIER")" ] || fail "the replaced $name image was not removed."
done

# A commit that isn't on main, or that has no images (a pull request's own), must change nothing.
for wrong in 0000000000000000000000000000000000000000 $(git rev-parse --quiet --verify "$LATER^2" || true); do
  [ "$(bash "$HERE/is-released.sh" "$wrong")" = false ] || fail "${wrong:0:7} has no images, but counts as built."
  refused "$wrong" || fail "${wrong:0:7} is not a release, but was accepted."
  echo "--- Refused, as it should be: ${wrong:0:7}"
done
[ "$(bash "$HERE/is-released.sh" "$LATER")" = true ] || fail "${LATER:0:7} would be built again."

# A deploy that was cancelled on GitHub can still be running on the server: the next one waits.
exec 8>"$(git rev-parse --git-dir)/deploy.lock"
flock 8
DEPLOY_WAIT=1 refused "$EARLIER" || fail 'two deploys can run at the same time.'
grep -q 'Another deploy is still running' "$WORK/deploy.txt" || fail 'a second deploy was refused for another reason.'
exec 8>&-
echo '--- Refused, as it should be: a second deploy while one is running'
check "$LATER"

# A release whose migration fails. Prisma then refuses the earlier release too, until the README's
# command ("If a migration failed").
docker build --quiet --tag "$KEPT/migrate:broken" - >/dev/null <<DOCKERFILE
FROM $IMAGES-migrate:$LATER
USER root
RUN mkdir prisma/migrations/$BROKEN && echo 'SELECT 1/0;' >prisma/migrations/$BROKEN/migration.sql
USER node
DOCKERFILE
if docker run --rm --network "${COMPOSE_PROJECT_NAME}_default" \
  --env "DIRECT_URL=postgresql://postgres:$database_password@db:5432/postgres" "$KEPT/migrate:broken" >/dev/null 2>&1; then
  fail 'the broken migration did not fail.'
fi
refused "$EARLIER" || fail 'a failed migration did not stop the earlier release.'
grep -q 'If a migration failed' "$WORK/deploy.txt" || fail 'a failed migration is not explained.'
docker compose run --rm --no-deps -T migrate \
  ../node_modules/.bin/prisma migrate resolve --rolled-back "$BROKEN" >/dev/null 2>&1 || fail 'the failed migration could not be cleared.'
echo '--- A failed migration stopped the earlier release, and was cleared'

# This time the deploy that is still running ends, and going back goes on.
flock "$(git rev-parse --git-dir)/deploy.lock" sleep 5 &
sleep 1
deploy 'Go back to the earlier release' "$EARLIER"
grep -q 'Waiting for the deploy' "$WORK/deploy.txt" || fail 'going back did not wait for the running deploy.'
check "$EARLIER"
sign_in || fail 'could not sign in after going back.'
[ "$(cut -d' ' -f3-5 releases.log | tail -n 1)" = "$before" ] || fail 'going back gave different images.'
echo "    Same image digests as before, and the account made before the later release still signs in."

if [ -n "${SNAPSHOT:-}" ]; then
  DEPLOY_PATH="$PWD" bash -s <"$HERE/release-snapshot.sh" >"$SNAPSHOT"
fi
echo "Drill passed: ${EARLIER:0:7}, then ${LATER:0:7}, then back to ${EARLIER:0:7}."
