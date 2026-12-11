#!/usr/bin/env sh
set -eu

# Kipivo Host Runtime Installer (macOS / Linux / 64-core Bare-Metal Hosts)
# Installs Node 24 verification + kipivod (Rust Runner) + kipivo CLI shim.

PREFIX="${KIPIVO_PREFIX:-$HOME/.local}"
BIN_DIR="$PREFIX/bin"
STATE_DIR="${KIPIVO_STATE_DIR:-$HOME/.kipivo}"

echo "[kipivo] Checking Node.js 24 LTS runtime..."
if ! command -v node >/dev/null 2>&1; then
  echo "[kipivo] Error: node >= 24.0.0 is required (provides built-in node:sqlite + FTS5 + backup())." >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 24 ]; then
  echo "[kipivo] Error: detected Node v$NODE_MAJOR; please upgrade to Node 24 LTS." >&2
  exit 1
fi

mkdir -p "$BIN_DIR" "$STATE_DIR/run"
chmod 700 "$STATE_DIR" "$STATE_DIR/run"

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
REPO_ROOT="$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)"

if [ -x "$REPO_ROOT/target/release/kipivod" ]; then
  cp "$REPO_ROOT/target/release/kipivod" "$BIN_DIR/kipivod"
elif [ -x "$REPO_ROOT/target/debug/kipivod" ]; then
  cp "$REPO_ROOT/target/debug/kipivod" "$BIN_DIR/kipivod"
else
  echo "[kipivo] Building kipivod (Rust Runner)..."
  (cd "$REPO_ROOT" && cargo build --release --bin kipivod)
  cp "$REPO_ROOT/target/release/kipivod" "$BIN_DIR/kipivod"
fi
chmod 755 "$BIN_DIR/kipivod"

cat > "$BIN_DIR/kipivo" <<EOF
#!/usr/bin/env sh
exec node "$REPO_ROOT/apps/cli/dist/index.js" "\$@"
EOF
chmod 755 "$BIN_DIR/kipivo"

echo "[kipivo] Installed binaries into $BIN_DIR:"
echo "  - $BIN_DIR/kipivo"
echo "  - $BIN_DIR/kipivod"
echo "[kipivo] Start local Core daemon with:"
echo "  kipivo serve --state-dir \"$STATE_DIR\" --runner-bin \"$BIN_DIR/kipivod\""
