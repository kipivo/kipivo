#!/bin/sh
set -eu

if [ "$(id -u)" = 0 ]; then
  # A mounted volume hides the ownership set in the image. Only initialize the default mount.
  if [ -z "${KIPIVO_STORAGE_BUCKET:-}" ] && [ "${KIPIVO_STORAGE_DIR:-/data}" = /data ]; then
    chown bun:bun /data
  fi
  exec su-exec bun:bun "$@"
fi
exec "$@"
