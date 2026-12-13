#!/bin/bash
# Run from a clean checkout. Builds a local release; never uploads to a distribution channel.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ "$(uname -s)" == Darwin && "$(node -p 'process.versions.node.split(".")[0]')" == 24 ]]
: "${APPLE_SIGNING_IDENTITY:?Set the Developer ID Application identity}"
: "${KIPIVO_NOTARY_PROFILE:?Set the notarytool keychain profile}"
[[ "$APPLE_SIGNING_IDENTITY" == "Developer ID Application: "* ]]
security find-identity -v -p codesigning | grep -F -- "\"$APPLE_SIGNING_IDENTITY\"" >/dev/null
if [[ -n "$(git status --porcelain)" ]]; then echo 'Release requires a clean checkout' >&2; exit 1; fi
export VITE_KIPIVO_LOCAL=0
pnpm check
pnpm check:ga
KIPIVO_BROWSER_TEST=1 pnpm --filter desktop test
pnpm --filter desktop build:bundle --no-sign
native=apps/desktop/src-tauri
app="$native/target/release/bundle/macos/Kipivo.app"
bin="$app/Contents/MacOS"
test -x "$bin/node" && test -x "$bin/kipivod" || exit 1
test -f "$app/Contents/Resources/cli/dist/index.js"
arch="$(uname -m)"
for exe in node kipivod kipivo-desktop; do lipo "$bin/$exe" -verify_arch "$arch"; done
sign() { codesign --force --timestamp --options runtime --sign "$APPLE_SIGNING_IDENTITY" "$@"; }
while IFS= read -r -d '' lib; do sign "$lib"; done < <(find "$app/Contents/Resources" -type f \( -name '*.node' -o -name '*.dylib' \) -print0)
sign "$bin/kipivod"
sign --entitlements "$native/entitlements.plist" "$bin/node"
sign --entitlements "$native/entitlements.plist" "$app"
codesign --verify --deep --strict "$app"
"$bin/node" "$app/Contents/Resources/cli/dist/index.js" --help >/dev/null
temp="$(mktemp -d)"
trap 'rm -rf "$temp"' EXIT
ditto -c -k --keepParent "$app" "$temp/notary.zip"
xcrun notarytool submit "$temp/notary.zip" --keychain-profile "$KIPIVO_NOTARY_PROFILE" --wait
xcrun stapler staple "$app"
xcrun stapler validate "$app"
spctl --assess --type execute "$app"
file="Kipivo-$(git rev-parse --short=12 HEAD)-$arch.zip"
dest="$native/target/distribution"
mkdir -p "$dest"
ditto -c -k --keepParent "$app" "$temp/$file"
(cd "$temp"; ditto -x -k "$file" verify; codesign --verify --deep --strict verify/Kipivo.app; xcrun stapler validate verify/Kipivo.app; shasum -a 256 "$file" > "$file.sha256")
mv "$temp/$file" "$temp/$file.sha256" "$dest/"
echo "$dest/$file"
if [[ "${1:-}" == "--stage-web" ]]; then
  mkdir -p apps/web/public/releases apps/web/src/releases
  cp "$dest/$file" "$dest/$file.sha256" apps/web/public/releases/
  hash="$(cut -d' ' -f1 "$dest/$file.sha256")"
  printf '{"file":"%s","sha256":"%s"}\n' "$file" "$hash" > "apps/web/src/releases/$arch.json"
  pnpm --filter web build
fi
