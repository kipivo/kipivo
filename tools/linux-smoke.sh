#!/usr/bin/env bash
# Run from the repository root after a native Linux desktop build.
set -euo pipefail

app="$PWD/apps/desktop/build/linux-$(go env GOARCH)/kipivo"
if [[ ! -x "$app" ]]; then
  echo "Build the Linux desktop first (expected $app)." >&2
  exit 1
fi
if [[ ! -x "${app%/*}/Helpers/pi-worker" ]]; then
  echo "The Linux desktop package is missing the executable Pi helper." >&2
  exit 1
fi

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
go test -c -o "$scratch/" ./internal/provider ./apps/desktop

# Keep the test session independent of the developer's keyring, window and data.
export HOME="$scratch/home" XDG_RUNTIME_DIR="$scratch/run"
export XDG_DATA_HOME="$scratch/data" XDG_CONFIG_HOME="$scratch/config" XDG_CACHE_HOME="$scratch/cache"
mkdir -m 700 "$HOME" "$XDG_RUNTIME_DIR" "$XDG_DATA_HOME" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME"
unset GNOME_KEYRING_CONTROL GNOME_KEYRING_PID WAYLAND_DISPLAY
export GDK_BACKEND=x11 GSK_RENDERER=cairo
export KIPIVO_TEST_LINUX_APP="$app"
cd "$scratch"
xvfb-run -a dbus-run-session -- bash -euo pipefail <<'SESSION'
openssl rand -hex 24 | gnome-keyring-daemon --unlock --components=secrets
gnome-keyring-daemon --start --components=secrets
KIPIVO_TEST_SECRET_SERVICE=unlocked ./provider.test -test.run '^TestSecretServiceRoundTrip$' -test.v
KIPIVO_TEST_SECRET_SERVICE=unlocked ./desktop.test -test.run '^TestLinuxLoginAndReopen$' -test.v
dbus-send --session --print-reply --dest=org.freedesktop.secrets /org/freedesktop/secrets \
  org.freedesktop.Secret.Service.Lock array:objpath:/org/freedesktop/secrets/collection/login
KIPIVO_TEST_SECRET_SERVICE=locked ./provider.test -test.run '^TestSecretServiceLocked$' -test.v
SESSION
