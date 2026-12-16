#!/bin/sh
# Install into a new private directory. No Git checkout, sudo or shell profile changes.
set -eu

install_draugh() {
  node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' || {
    echo 'Install Node.js 24 or later first.' >&2
    exit 1
  }
  command -v pnpm >/dev/null || { echo 'Install pnpm first.' >&2; exit 1; }
  dest=${DRAUGH_INSTALL_DIR:-"$HOME/.local/share/draugh"}
  case "$dest" in
    /*) ;;
    *) dest="$PWD/$dest" ;;
  esac
  if [ -e "$dest" ] || [ -L "$dest" ]; then
    echo "Refusing to overwrite $dest. Set DRAUGH_INSTALL_DIR to a new directory." >&2
    exit 1
  fi
  mkdir -p "$(dirname "$dest")"
  stage=$(mktemp -d "$dest.install.XXXXXXXX")
  trap 'rm -rf "$stage"' EXIT
  archive=${DRAUGH_ARCHIVE:-}
  if [ -z "$archive" ]; then
    archive=$stage/draugh.tar.gz
    curl --proto '=https' -fsSL https://codeload.github.com/tridha643/draugh/tar.gz/refs/heads/main -o "$archive"
  fi
  mkdir -m 700 "$stage/app"
  tar -xzf "$archive" --strip-components=1 -C "$stage/app"
  (
    cd "$stage/app"
    pnpm install --frozen-lockfile
    pnpm --dir web install --frozen-lockfile
    pnpm web:build
    mkdir -p bin
    ln -s ../src/main.ts bin/draugh
    bin/draugh help >/dev/null
  ) </dev/null
  mv -n "$stage/app" "$dest"
  [ ! -d "$stage/app" ] || { echo "Destination already exists." >&2; exit 1; }
  echo "Installed Draugh at $dest"
  echo "Run these commands to start the Board with Docker (skip pnpm kyber if DESK_DATABASE_URL is set)"
  printf '  cd "%s"\n  pnpm kyber\n  bin/draugh serve\n' "$dest"
  echo "Open http://127.0.0.1:4242. Use bin/draugh help for CLI commands."
}

install_draugh
