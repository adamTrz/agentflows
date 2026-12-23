#!/bin/sh
# Installs this extension for the GitHub Copilot app from an installed agentflows package (#494):
#
#   sh "$(npm root -g)/agentflows-studio/extensions/copilot/install.sh" [folder]
#
# Copies this folder to ~/.copilot/extensions/agentflows (or to [folder], such as a repo's
# .github/extensions/agentflows), replacing an earlier copy or link there, then writes config.json with the absolute
# paths of the node on PATH and of this package's CLI, since a Dock-launched app doesn't see the shell's PATH.
# Run it again after updating agentflows. It writes config.json afresh, so a port or root set by hand must be set again.
set -eu

src=$(cd "$(dirname "$0")" && pwd -P)
cli="$(cd "$src/../.." && pwd -P)/dist/src/cli.js"
dest=${1:-"$HOME/.copilot/extensions/agentflows"}

if [ ! -f "$cli" ]; then
  echo "install.sh: $cli was not found. Run this from an installed agentflows-studio package, not a checkout." >&2
  exit 1
fi
node=$(command -v node || true)
if [ -z "$node" ]; then
  echo "install.sh: no node on PATH. Run it in the shell where agentflows works." >&2
  exit 1
fi
# Replace only what an earlier install left: a link, or a folder that holds the extension.
if [ -L "$dest" ]; then
  rm "$dest"
elif [ -e "$dest" ]; then
  if [ ! -f "$dest/extension.mjs" ]; then
    echo "install.sh: $dest exists and is not an agentflows extension folder; move it away and run this again." >&2
    exit 1
  fi
  rm -rf "$dest"
fi

mkdir -p "$(dirname "$dest")"
cp -R "$src" "$dest"
# node writes the JSON, so a path with a quote or a backslash in it stays valid.
"$node" -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ cli: process.argv.slice(2) }) + "\n")' "$dest/config.json" "$node" "$cli"
echo "Installed the agentflows extension in $dest, with config.json:"
cat "$dest/config.json"
echo "Restart the GitHub Copilot app, or start a new session, to load it."
