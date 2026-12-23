#!/usr/bin/env bash
# Prints what is running on the server, for "npm run release:verify", which sends this over SSH after
# a line that sets DEPLOY_PATH. It only reads. Of environment variables it prints the names, never
# the values; the one setting it prints is API_MEMORY_LIMIT.
set -euo pipefail

cd "$DEPLOY_PATH"
if [ ! -f compose.yaml ] && [ -f deploy/compose.yaml ]; then cd deploy; fi

NAMES='[{{range $i, $e := .Config.Env}}{{if $i}},{{end}}{{json (index (split $e "=") 0)}}{{end}}]'
label() { printf '{{json (index .Config.Labels "%s")}}' "$1"; }

CONTAINER='{"project":'$(label com.docker.compose.project)',"service":'$(label com.docker.compose.service)',"configHash":'$(label com.docker.compose.config-hash)
CONTAINER+=',"image":{{json .Image}},"user":{{json .Config.User}},"env":'$NAMES
CONTAINER+=',"status":{{json .State.Status}},"exitCode":{{json .State.ExitCode}},"startedAt":{{json .State.StartedAt}}'
CONTAINER+=',"health":{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}}'
CONTAINER+=',"oomKilled":{{json .State.OOMKilled}},"restarts":{{json .RestartCount}},"restart":{{json .HostConfig.RestartPolicy.Name}}'
CONTAINER+=',"memory":{{json .HostConfig.Memory}},"privileged":{{json .HostConfig.Privileged}},"capAdd":{{json .HostConfig.CapAdd}}'
CONTAINER+=',"pidMode":{{json .HostConfig.PidMode}},"networkMode":{{json .HostConfig.NetworkMode}},"devices":{{json .HostConfig.Devices}}'
CONTAINER+=',"publishedPorts":{{json .HostConfig.PortBindings}},"mounts":[{{range $i, $m := .Mounts}}{{if $i}},{{end}}{{json $m.Destination}}{{end}}]'
CONTAINER+=',"networks":[{{$first := true}}{{range $name, $n := .NetworkSettings.Networks}}{{if not $first}},{{end}}{{$first = false}}{{json $name}}{{end}}]'
CONTAINER+=',"rule":'$(label traefik.http.routers.gross-margin-app.rule)
CONTAINER+=',"entrypoints":'$(label traefik.http.routers.gross-margin-app.entrypoints)
CONTAINER+=',"tls":'$(label traefik.http.routers.gross-margin-app.tls)'}'

echo "commit $(git rev-parse HEAD)"
echo "changed-files $(git status --porcelain --untracked-files=no | wc -l)"
echo "env-file-mode $(stat -c %a .env)"
echo "memory-limit $(sed -n "s/^API_MEMORY_LIMIT=//p" .env | tr -d "'\"\r" | tail -n 1)"
docker compose config --hash '*' | sed 's/^/config-hash /'
if [ -f releases.log ]; then tail -n 20 releases.log | sed 's/^/release /'; fi

# Every container of this project, so one that compose.yaml doesn't have shows too.
for id in $(docker compose ps --all --quiet); do
  echo "container $(docker inspect "$id" --format "$CONTAINER")"
  image=$(docker inspect "$id" --format '{{.Image}}')
  echo "image {\"id\":\"$image\",\"digests\":$(docker image inspect "$image" --format '{{json .RepoDigests}}'),\"env\":$(docker image inspect "$image" --format "$NAMES")}"
done

# Only the two lines that say how it went: the others name the database's address.
migrate=$(docker compose ps --all --quiet migrate)
if [ -n "$migrate" ]; then
  docker logs "$migrate" 2>&1 | grep -E '^([0-9]+ migrations? found|No pending migrations|All migrations have been)' | sed 's/^/migrations /' || true
fi
echo end
