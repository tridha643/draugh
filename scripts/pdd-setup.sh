#!/usr/bin/env bash
set -euo pipefail

version=0.0.18
kit="$HOME/.local/bin/pdd-kit"
if [[ ! -x "$kit" || $("$kit" --version) != "pdd-kit $version" ]]; then
  curl -fsSL "https://raw.githubusercontent.com/githubnext/pdd-kit/$version/scripts/install.sh" |
    bash -s -- --version "$version" --minimal
fi

"$kit" tool lemmascript install
skills="$HOME/.pdd-kit/app/apps/codex/.plugin-root/skills"
local_skills=.agents/skills/pdd-kit
# Keep the checked-in TLA-ts skill in place of the kit's TLC workflow.
for skill in "$skills"/*; do
  name=${skill##*/}
  if [[ "$name" != tla && ! -e "$local_skills/$name" ]]; then
    ln -s "$skill" "$local_skills/$name"
  fi
done
"$kit" tool lemmascript ready
node scripts/model-drift.mjs
