#!/bin/sh
# curl -fsSL https://raw.githubusercontent.com/tridha643/draugh/main/scripts/install.sh | sh
set -eu

fail() { printf 'draugh: %s\n' "$*" >&2; exit 1; }
download() { curl --proto '=https' --proto-redir '=https' --retry 3 -fsSL "$1" -o "$2"; }

ensure_node() {
  if command -v node >/dev/null && node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)'; then
    return
  fi
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64) platform=linux-x64; digest=061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2 ;;
    Linux-aarch64|Linux-arm64) platform=linux-arm64; digest=261af2af250dfd7e9f25cf151d1b2713a0adf8f10a9ad116c4947f68627affe8 ;;
    Darwin-x86_64) platform=darwin-x64; digest=977614af0504c81045e7fd85596dbca0e5f951b96681516dadafedcca8c447f7 ;;
    Darwin-arm64) platform=darwin-arm64; digest=ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd ;;
    *) fail 'Install Node.js 24+ for this platform first.' ;;
  esac
  echo "Installing private Node.js 24.22.3 ($platform)…"
  download "https://nodejs.org/dist/v24.22.3/node-v24.22.3-$platform.tar.gz" "$stage/node.tar.gz"
  (
    cd "$stage"
    printf '%s  node.tar.gz\n' "$digest" > node.sha256
    case "$platform" in
      darwin-*) shasum -a 256 -c node.sha256 ;;
      linux-*) sha256sum -c node.sha256 ;;
    esac
  ) || fail 'Node.js checksum failed.'
  mkdir "$dest/runtime"
  tar -xzf "$stage/node.tar.gz" --strip-components=1 -C "$dest/runtime"
  export PATH="$dest/runtime/bin:$PATH"
  "$dest/runtime/bin/node" --version || fail 'Could not run the bundled runtime. Install Node.js 24+ first.'
}

build_draugh() {
  cd "$dest"
  ensure_node
  if ! command -v pnpm >/dev/null; then
    command -v npm >/dev/null || fail 'Install npm or pnpm first.'
    manager=$(node -p 'require("./package.json").packageManager')
    echo "Installing $manager for this build…"
    npm install --prefix "$stage/tools" --no-audit --no-fund --ignore-scripts "$manager"
    export PATH="$stage/tools/node_modules/.bin:$PATH"
  fi
  pnpm install --frozen-lockfile --reporter=append-only
  pnpm --dir web install --frozen-lockfile --reporter=append-only
  pnpm web:build
  mkdir -p bin
  cp scripts/draugh bin/draugh
  bin/draugh help >/dev/null
}

install_draugh() {
  dest=${DRAUGH_INSTALL_DIR:-"$HOME/.local/share/draugh"}
  bindir=${DRAUGH_BIN_DIR:-"$HOME/.local/bin"}
  case "$dest" in /*) ;; *) dest="$PWD/$dest" ;; esac
  case "$bindir" in /*) ;; *) bindir="$PWD/$bindir" ;; esac
  cli="$bindir/draugh"
  for path in "$dest" "$cli"; do
    if [ -e "$path" ] || [ -L "$path" ]; then
      fail "Refusing to overwrite $path. Choose another DRAUGH_INSTALL_DIR or DRAUGH_BIN_DIR."
    fi
  done
  mkdir -p "$(dirname "$dest")" "$bindir"
  stage=$(mktemp -d "$dest.install.XXXXXXXX")
  trap 'rm -rf "$stage"' EXIT
  trap 'exit 1' HUP INT TERM # dash skips the EXIT trap when a signal kills it.
  archive=${DRAUGH_ARCHIVE:-}
  if [ -z "$archive" ]; then
    ref=${DRAUGH_REF:-refs/heads/main}
    archive=$stage/draugh.tar.gz
    echo "Downloading Draugh ($ref)…"
    download "https://codeload.github.com/tridha643/draugh/tar.gz/$ref" "$archive"
  fi
  mkdir -m 700 "$dest"
  trap 'if [ -f "$stage/build.log" ]; then tail -n 40 "$stage/build.log" >&2; fi; rm -rf "$stage" "$dest"' EXIT
  tar -xzf "$archive" --strip-components=1 -C "$dest"
  echo 'Preparing dependencies and building Draugh…'
  (build_draugh) </dev/null >"$stage/build.log" 2>&1
  ln -s "$dest/bin/draugh" "$cli"
  trap 'rm -rf "$stage"' EXIT
  printf '\nInstalled %s\n' "$cli"
  case ":$PATH:" in
    *":$bindir:"*) ;;
    *) printf 'Add %s to PATH before running draugh.\n' "$bindir" ;;
  esac
  echo 'Run draugh kyber with Docker, then draugh serve. Skip kyber if DESK_DATABASE_URL is set.'
  echo 'Open http://127.0.0.1:4242'
}

install_draugh
