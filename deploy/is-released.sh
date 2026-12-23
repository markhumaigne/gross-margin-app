#!/usr/bin/env bash
# Prints whether the registry has all three images of a commit: true or false. Any other answer from
# the registry is an error, so an outage is never taken for "not built yet".
#
#   bash deploy/is-released.sh <full commit>
set -euo pipefail

IMAGES=ghcr.io/markhumaigne/gross-margin-app

for name in migrate api web; do
  if ! answer=$(docker buildx imagetools inspect "$IMAGES-$name:$1" 2>&1); then
    if [[ "$answer" == *': not found' ]]; then
      echo false
      exit
    fi
    echo "$answer" >&2
    exit 1
  fi
done
echo true
