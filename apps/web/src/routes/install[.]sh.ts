import { createFileRoute } from "@tanstack/react-router";

const INSTALL_SCRIPT = `#!/usr/bin/env sh
set -eu

# Kipivo Host Runtime Installer (macOS / Linux / Bare-Metal Hosts)
# https://kipivo.com/install.sh

PREFIX="\${KIPIVO_PREFIX:-$HOME/.local}"
BIN_DIR="$PREFIX/bin"
STATE_DIR="\${KIPIVO_STATE_DIR:-$HOME/.kipivo}"
SRC_DIR="\${KIPIVO_SRC_DIR:-$STATE_DIR/src}"
REPO_URL="\${KIPIVO_REPO_URL:-https://github.com/kipivo/kipivo.git}"
BRANCH="\${KIPIVO_BRANCH:-canary}"

echo "[kipivo] Checking Node.js 24 LTS runtime..."
if ! command -v node >/dev/null 2>&1; then
  echo "[kipivo] Error: node >= 24.0.0 is required (provides built-in node:sqlite + FTS5)." >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 24 ]; then
  echo "[kipivo] Error: detected Node v$NODE_MAJOR; please upgrade to Node 24 LTS." >&2
  exit 1
fi

mkdir -p "$BIN_DIR" "$STATE_DIR/run"
chmod 700 "$STATE_DIR" "$STATE_DIR/run"

if [ ! -d "$SRC_DIR/.git" ]; then
  echo "[kipivo] Cloning Kipivo ($BRANCH) into $SRC_DIR..."
  git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$SRC_DIR"
else
  echo "[kipivo] Updating Kipivo ($BRANCH) in $SRC_DIR..."
  if [ "$(git -C "$SRC_DIR" remote get-url origin)" != "$REPO_URL" ] ||
     [ -n "$(git -C "$SRC_DIR" status --porcelain)" ] ||
     [ "$(git -C "$SRC_DIR" branch --show-current)" != "$BRANCH" ]; then
    echo "Source checkout has changed. Update it manually or choose a new KIPIVO_SRC_DIR." >&2
    exit 1
  fi
  git -C "$SRC_DIR" fetch origin "refs/heads/$BRANCH"
  git -C "$SRC_DIR" merge --ff-only FETCH_HEAD
fi

echo "[kipivo] Installing dependencies & building CLI..."
(cd "$SRC_DIR" && pnpm install --frozen-lockfile && pnpm --filter cli... build)

if command -v cargo >/dev/null 2>&1; then
  echo "[kipivo] Building kipivod (Rust Runner)..."
  (cd "$SRC_DIR" && cargo build --release --bin kipivod)
  cp "$SRC_DIR/target/release/kipivod" "$BIN_DIR/kipivod"
  chmod 755 "$BIN_DIR/kipivod"
fi

cat > "$BIN_DIR/kipivo" <<EOF
#!/usr/bin/env sh
exec node "$SRC_DIR/apps/cli/dist/index.js" "\\$@"
EOF
chmod 755 "$BIN_DIR/kipivo"

echo "[kipivo] Installed into $BIN_DIR:"
echo "  - $BIN_DIR/kipivo"
if [ -x "$BIN_DIR/kipivod" ]; then
  echo "  - $BIN_DIR/kipivod"
fi
echo ""
echo "[kipivo] Next steps:"
echo "  kipivo doctor"
echo "  kipivo auth login"
echo "  kipivo serve"
`;

export const Route = createFileRoute("/install.sh")({
  server: {
    handlers: {
      GET: () =>
        new Response(INSTALL_SCRIPT, {
          status: 200,
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "public, max-age=300",
          },
        }),
    },
  },
});
