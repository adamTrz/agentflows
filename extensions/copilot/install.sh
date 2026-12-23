#!/bin/sh
# Installs this extension for the GitHub Copilot app from an installed agentflows package (#494):
#
#   sh "$(npm root -g)/agentflows-studio/extensions/copilot/install.sh" [folder]
#
# Copies this folder to ~/.copilot/extensions/agentflows (or to [folder], such as a repo's
# .github/extensions/agentflows), replacing an earlier copy or link there, then writes config.json with the absolute
# paths of the node on PATH and of this package's CLI, since a Dock-launched app doesn't see the shell's PATH.
# Fields that an earlier copy's config.json set by hand, such as port or root, are kept; a link's config.json, from a
# clone or scripts/copilot-canvas-check.sh, is not. Run it again after updating agentflows.
set -eu

src=$(cd "$(dirname "$0")" && pwd -P)
cli="$(cd "$src/../.." && pwd -P)/dist/src/cli.js"
dest=${1:-"$HOME/.copilot/extensions/agentflows"}
# Without trailing slashes, so a link given as "folder/" is seen as a link and never followed into its target.
while [ "$dest" != "${dest%/}" ] && [ "${dest%/}" != "" ]; do dest=${dest%/}; done

fail() {
  echo "install.sh: $1" >&2
  exit 1
}

[ -f "$cli" ] || fail "$cli was not found. Run this from an installed agentflows-studio package, not a checkout."
node=$(command -v node || true)
[ -n "$node" ] || fail "no node on PATH. Run it in the shell where agentflows works."
"$node" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' ||
  fail "$node is Node $("$node" -p process.versions.node), and agentflows needs 24 or newer. Switch to it (nvm use 24) and run this again."
# The real binary, not a version manager's shim (asdf, mise, volta), which picks a Node per folder when the app runs it.
node=$("$node" -p process.execPath)

# Never this folder itself, or a folder inside it: replacing it would delete the source of the copy.
parent=$(mkdir -p "$(dirname "$dest")" && cd "$(dirname "$dest")" && pwd -P)
case "$parent/$(basename "$dest")/" in
  "$src"/*) fail "$dest is the extension's own folder in the package; name another folder, such as ~/.copilot/extensions/agentflows." ;;
esac
if [ -d "$dest" ] && [ ! -L "$dest" ]; then
  case "$(cd "$dest" && pwd -P)/" in
    "$src"/*) fail "$dest is the extension's own folder in the package; name another folder, such as ~/.copilot/extensions/agentflows." ;;
  esac
fi

# Replace only what an earlier install left: a link, or a folder that holds the extension (whose config.json is kept).
old=""
if [ -L "$dest" ]; then
  if [ -f "$dest/config.json" ]; then
    echo "install.sh: replacing the link $dest. Its config.json, $(cd "$dest" && pwd -P)/config.json, is left where it is: copy any field you set there, such as port or root, into the new one."
  fi
elif [ -e "$dest" ]; then
  [ -f "$dest/extension.mjs" ] || fail "$dest exists and is not an agentflows extension folder; move it away and run this again."
  if [ -f "$dest/config.json" ]; then old=$(cat "$dest/config.json"); fi
fi

# Build the new copy beside dest, and swap it in only once it is complete: a failure before the swap leaves the old
# install, config.json included, as it was.
new="$parent/.$(basename "$dest").new.$$"
trap 'rm -rf "$new"' EXIT
trap 'exit 1' INT TERM
cp -R "$src" "$new"
rm -f "$new/config.json"
# config.json holds this machine's paths: keep it out of git when the folder is in a repo.
printf 'config.json\n' > "$new/.gitignore"
# node writes the JSON, so a path with a quote or a backslash in it stays valid. An old config.json that isn't a JSON
# object is dropped, with a note.
OLD_CONFIG=$old "$node" -e '
  const [file, ...cli] = process.argv.slice(1);
  let kept = {};
  if (process.env.OLD_CONFIG) {
    try {
      const old = JSON.parse(process.env.OLD_CONFIG);
      if (old && typeof old === "object" && !Array.isArray(old)) kept = old;
      else throw new Error("not a JSON object");
    } catch (e) {
      console.error(`install.sh: the old config.json was not kept (${e.message}).`);
    }
  }
  require("fs").writeFileSync(file, JSON.stringify({ ...kept, cli }) + "\n");
' "$new/config.json" "$node" "$cli"
if [ -L "$dest" ]; then rm "$dest"; elif [ -e "$dest" ]; then rm -rf "$dest"; fi
mv "$new" "$dest"
echo "Installed the agentflows extension in $dest, with config.json:"
cat "$dest/config.json"
echo "Restart the GitHub Copilot app, or start a new session, to load it."
