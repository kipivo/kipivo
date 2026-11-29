#!/bin/sh
set -eu

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

[ "$#" -eq 2 ] || fail 'Usage: sh install.sh <owner/repository> <cli-vVERSION>'
repository=$1
tag=$2
case "$repository" in
  *[!a-zA-Z0-9_./-]*|/*|*/|*/*/*) fail 'Expected a GitHub owner/repository' ;;
  */*) ;;
  *) fail 'Expected a GitHub owner/repository' ;;
esac
case "/$repository/" in
  */../*|*/./*) fail 'Expected a GitHub owner/repository' ;;
esac
case "$tag" in
  *[!a-zA-Z0-9.+-]*) fail 'Invalid CLI release tag' ;;
  cli-v[0-9]*) ;;
  *) fail 'Expected a cli-vVERSION release tag' ;;
esac

case "$(uname -m)" in
  arm64|aarch64) arch=aarch64 ;;
  x86_64|amd64) arch=x86_64 ;;
  *) fail 'Unsupported CPU architecture' ;;
esac
case "$(uname -s)" in
  Darwin) target=$arch-apple-darwin ;;
  Linux) target=$arch-unknown-linux-musl ;;
  *) fail 'Unsupported operating system' ;;
esac

archive=kipivo-$target.tar.gz
release=https://github.com/$repository/releases/download/$tag
install_dir=${KIPIVO_INSTALL_DIR:-"$HOME/.local/bin"}
work_dir=$(mktemp -d)
staged=
cleanup() {
  rm -rf "$work_dir"
  if [ -n "$staged" ]; then rm -f "$staged"; fi
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

curl --proto '=https' --proto-redir '=https' -fsSL "$release/$archive" -o "$work_dir/$archive"
curl --proto '=https' --proto-redir '=https' -fsSL "$release/SHA256SUMS.txt" -o "$work_dir/SHA256SUMS.txt"
awk -v archive="$archive" '$2 == archive && length($1) == 64 && $1 !~ /[^[:xdigit:]]/ { print $1 "  " archive; matches++ } END { if (matches != 1) exit 1 }' \
  "$work_dir/SHA256SUMS.txt" > "$work_dir/checksum" || fail "No unique SHA-256 checksum for $archive"
(
  cd "$work_dir"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -c checksum
  else
    shasum -a 256 -c checksum
  fi
)
mkdir -p "$install_dir"
staged=$(mktemp "$install_dir/.kipivo.XXXXXX")
tar -xOzf "$work_dir/$archive" kipivo > "$staged"
chmod 755 "$staged"
mv -f "$staged" "$install_dir/kipivo"
printf 'Installed %s\n' "$install_dir/kipivo"
