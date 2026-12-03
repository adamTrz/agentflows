#!/usr/bin/env bash
#
# Walks the owner through the one-time npm and GitHub steps for the first release.
# Run once from any folder: scripts/release-setup.sh
# Each stage re-checks real state first, so re-running skips what is already done.

set -euo pipefail

if [[ -t 1 ]] && command -v tput >/dev/null 2>&1 && [[ "$(tput colors 2>/dev/null || echo 0)" -ge 8 ]]; then
  BOLD=$(tput bold); DIM=$(tput dim); RESET=$(tput sgr0)
  BLUE=$(tput setaf 4); GREEN=$(tput setaf 2); YELLOW=$(tput setaf 3)
else
  BOLD=""; DIM=""; RESET=""; BLUE=""; GREEN=""; YELLOW=""
fi

TOTAL_STAGES=0
_STAGE_INDEX=0
SKIPPED=() # things left for the human to do by hand

_clear() {
  [[ -t 1 ]] || return 0
  if command -v tput >/dev/null 2>&1 && tput clear 2>/dev/null; then return 0; fi
  printf '\033[2J\033[3J\033[H'
}

banner() {
  _clear
  printf '\n%s%s  %s%s\n' "$BOLD" "$BLUE" "$1" "$RESET"
  printf '%s  %s stages%s\n\n' "$DIM" "$TOTAL_STAGES" "$RESET"
  printf '%s  Stop any time with Ctrl-C and re-run later: every stage checks first and\n' "$DIM"
  printf '  skips what is already done.%s\n' "$RESET"
  pause "Ready to start?"
}

stage() {
  _clear
  _STAGE_INDEX=$((_STAGE_INDEX + 1))
  printf '\n%s%s▸ Stage %s/%s · %s%s\n' "$BOLD" "$BLUE" "$_STAGE_INDEX" "$TOTAL_STAGES" "$1" "$RESET"
}

say()  { printf '  %s\n' "$1"; }
step() { printf '  %s•%s %s\n' "$BLUE" "$RESET" "$1"; }
note() { printf '  %s%s%s\n' "$DIM" "$1" "$RESET"; }
warn() { printf '  %s⚠ %s%s\n' "$YELLOW" "$1" "$RESET"; }
fail() { warn "$1"; exit 1; }

open_url() {
  local url="$1"
  printf '  %s↗ opening%s %s\n' "$GREEN" "$RESET" "$url"
  { if   command -v wslview     >/dev/null 2>&1; then wslview "$url"
    elif command -v explorer.exe >/dev/null 2>&1; then explorer.exe "$url"
    elif command -v xdg-open    >/dev/null 2>&1; then xdg-open "$url"
    elif command -v open        >/dev/null 2>&1; then open "$url"
    else false; fi
  } >/dev/null 2>&1 || warn "couldn't open a browser, so visit it manually: $url"
}

pause() {
  printf '  %s%s%s ' "$DIM" "${1:-Press Enter to continue}" "$RESET"
  read -r _ || true
}

confirm() {
  local reply=""
  printf '  %s? %s [y/N] ' "$YELLOW" "$1"
  read -r reply || true
  [[ "$reply" =~ ^[Yy] ]]
}

finish() {
  _clear
  printf '\n%s%s  ✓ Setup complete%s\n' "$BOLD" "$GREEN" "$RESET"
  if (( ${#SKIPPED[@]} )); then
    printf '\n'; warn "still to do by hand:"
    for s in "${SKIPPED[@]}"; do note "  - $s"; done
  fi
  printf '\n'
}

# Keep every stage inside run_wizard and the last line as is: bash then parses
# the whole file before the first prompt, so an edit mid-run can't break it.
run_wizard() {

TOTAL_STAGES=6
REPO="adamTrz/agentflows"
PKG="agentflows-studio"
FIRST="0.1.0"

# published_state prints "missing", "ours", "theirs", or fails on any registry error.
published_state() {
  local out err
  err=$(mktemp)
  if out=$(npm view "$PKG" maintainers --json 2>"$err"); then
    rm -f "$err"
    if node -e 'const m=[].concat(JSON.parse(process.argv[1])).map(x=>typeof x==="string"?x.split(" ")[0]:x.name);process.exit(m.includes(process.argv[2])?0:1)' "$out" "$NPM_USER"; then echo ours; else echo theirs; fi
  elif grep -q E404 "$err"; then rm -f "$err"; echo missing
  else cat "$err" >&2; rm -f "$err"; return 1
  fi
}

stage "Check the starting point"
say "This publishes from a fresh clone of $REPO main, so the publishing PR must be merged first."
command -v gh >/dev/null && gh auth status >/dev/null 2>&1 || fail "gh is missing or not logged in: run gh auth login, then re-run."
[[ "$(gh api "repos/$REPO" --jq .permissions.admin)" == "true" ]] || fail "The gh account $(gh api user --jq .login) is not an admin of $REPO; stage 5 needs that. Switch with gh auth switch."
gh api "repos/$REPO/contents/.github/workflows/release.yml" >/dev/null 2>&1 || fail "release.yml is not on main yet. Merge the publishing PR, then re-run."
node_major=$(node -p 'process.versions.node.split(".")[0]')
[[ "$node_major" -ge 26 ]] || fail "Node $node_major is active; switch to Node 26 and re-run."
npm_ok=$(node -e 'const [a,b]=process.argv[1].split(".").map(Number);console.log(a>11||(a===11&&b>=10))' "$(npm -v)")
[[ "$npm_ok" == true ]] || fail "npm $(npm -v) has no npm trust; it needs 11.10 or newer (npm i -g npm@11)."
say "✓ gh is an admin of $REPO, release.yml is on main, Node $node_major, npm $(npm -v)"
pause

# npm profile get tfa prints nothing: tfa is an object, so read its mode from the JSON.
tfa_mode() {
  local json
  json=$(npm profile get --json 2>/dev/null) || { echo "unknown (npm profile get failed)"; return 0; }
  node -e 'try{console.log(JSON.parse(process.argv[1]).tfa?.mode??"")}catch{console.log("unknown (unreadable npm profile)")}' "$json"
}

stage "npm account, logged in, 2FA on"
if npm whoami >/dev/null 2>&1; then
  say "✓ logged in to npm as $(npm whoami)"
else
  say "Log in (npm opens the browser). Create an account there first if you have none."
  npm login
fi
NPM_USER=$(npm whoami)
tfa=$(tfa_mode)
if [[ "$tfa" != auth* ]]; then
  say "npm trust needs two-factor auth on the account (npm reports: ${tfa:-nothing})."
  open_url "https://www.npmjs.com/settings/$NPM_USER/tfa"
  step "Enable 2FA (a security key or an authenticator app)."
  pause "Press Enter once 2FA shows as enabled"
  tfa=$(tfa_mode)
fi
[[ "$tfa" == auth* ]] || fail "npm still reports 2FA as: ${tfa:-nothing}. Enable it, then re-run."
say "✓ 2FA: $tfa"
pause

stage "Reserve the name with $FIRST"
state=$(published_state) || fail "npm view $PKG failed with the error above (offline or registry trouble); re-run later."
case "$state" in
  ours) say "✓ $PKG is already on npm and $NPM_USER maintains it; skipping." ;;
  theirs) fail "$PKG on npm belongs to someone else ($(npm view "$PKG" maintainers 2>/dev/null)). Pick another name in package.json." ;;
  missing)
    say "This builds main and publishes $PKG@$FIRST from your machine, then tags that commit v$FIRST."
    say "npm only allows unpublishing in the first 72 hours."
    confirm "Publish $PKG@$FIRST now?" || fail "Skipped. Nothing after this works until the package exists."
    work=$(mktemp -d)
    trap 'rm -rf "$work"' EXIT
    git clone -q --depth 1 "https://github.com/$REPO.git" "$work/agentflows"
    name=$(node -p 'require(process.argv[1]).name' "$work/agentflows/package.json")
    [[ "$name" == "$PKG" ]] || fail "main's package.json names the package $name, not $PKG; merge the change that renames it, then re-run."
    version=$(node -p 'require(process.argv[1]).version' "$work/agentflows/package.json")
    [[ "$version" == "$FIRST" ]] || fail "main's package.json says $version, not $FIRST; a release PR may have merged. Stopping before any publish."
    (cd "$work/agentflows" && npm ci && npm run verify && npm publish)
    got=""
    for _ in 1 2 3 4 5 6; do got=$(npm view "$PKG" version 2>/dev/null || true); [[ "$got" == "$FIRST" ]] && break; sleep 5; done
    [[ "$got" == "$FIRST" ]] || fail "npm publish finished but npm view shows '${got:-nothing}'. Check https://www.npmjs.com/package/$PKG before re-running."
    git -C "$work/agentflows" tag "v$FIRST"
    git -C "$work/agentflows" push -q origin "v$FIRST"
    rm -rf "$work"; trap - EXIT
    say "✓ npm has $PKG@$got, and v$FIRST marks the commit it came from"
    ;;
esac
pause

stage "Trust GitHub Actions to publish"
say "Lets .github/workflows/release.yml in $REPO publish $PKG without a token."
trusted=$(npm trust list "$PKG") || fail "npm trust list $PKG failed with the error above. If npm asked you to sign in, finish that, then re-run."
if [[ "$trusted" == *"$REPO"* && "$trusted" == *release.yml* ]]; then
  say "✓ release.yml in $REPO is already a trusted publisher"
else
  [[ -z "$trusted" ]] || { note "npm trust list shows another publisher:"; note "$trusted"; fail "A package has one trusted publisher. Remove it with npm trust revoke $PKG --id <id>, then re-run."; }
  npm trust github "$PKG" --repo "$REPO" --file release.yml --allow-publish --yes
  trusted=$(npm trust list "$PKG")
  [[ "$trusted" == *"$REPO"* && "$trusted" == *release.yml* ]] || fail "npm trust list shows no release.yml publisher for $REPO; check it on npmjs.com."
  say "✓ release.yml in $REPO may publish $PKG"
fi
pause

stage "Let Actions open the release PR"
allowed=$(gh api "repos/$REPO/actions/permissions/workflow" --jq .can_approve_pull_request_reviews)
if [[ "$allowed" == "true" ]]; then
  say "✓ GitHub Actions may already create pull requests"
elif confirm "Turn on 'Allow GitHub Actions to create and approve pull requests' for $REPO?"; then
  current=$(gh api "repos/$REPO/actions/permissions/workflow" --jq .default_workflow_permissions)
  gh api -X PUT "repos/$REPO/actions/permissions/workflow" -f default_workflow_permissions="$current" -F can_approve_pull_request_reviews=true
  [[ "$(gh api "repos/$REPO/actions/permissions/workflow" --jq .can_approve_pull_request_reviews)" == "true" ]] || fail "GitHub still reports the setting as off; turn it on in Settings → Actions → General."
  say "✓ GitHub Actions may now create pull requests"
else
  SKIPPED+=("Settings → Actions → General → Allow GitHub Actions to create and approve pull requests")
  fail "The release PR cannot open without it. Turn it on, then re-run."
fi
pause

stage "Open the first release PR"
say "Runs the Release workflow on main, so release-please opens the release PR."
since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
gh workflow run release.yml --repo "$REPO" --ref main
run=""
for _ in $(seq 12); do
  run=$(gh run list --repo "$REPO" --workflow release.yml --event workflow_dispatch --created ">=$since" --limit 1 --json databaseId --jq '.[0].databaseId // empty')
  [[ -n "$run" ]] && break
  sleep 5
done
[[ -n "$run" ]] || fail "The dispatched Release run did not show up within a minute; look at https://github.com/$REPO/actions/workflows/release.yml"
gh run watch "$run" --repo "$REPO" --exit-status || fail "The Release run failed: gh run view $run --repo $REPO --log-failed"
pr=$(gh pr list --repo "$REPO" --label "autorelease: pending" --json url --jq '.[0].url // empty')
if [[ -z "$pr" ]]; then
  warn "The run passed but no release PR is open."
  note "release-please only opens one for feat: or fix: commits on main since the last release."
  note "Squash-merge a PR with a conventional title (feat: ..., fix: ...), and the next push to main opens it."
  fail "Re-run this wizard after that; stages 1 to 5 will skip."
fi
say "✓ release PR: $pr"
say "Merging that PR publishes the next version from CI. Optional, once it works:"
step "npmjs.com → $PKG → Settings → Publishing access → require 2FA and disallow tokens."
open_url "https://www.npmjs.com/package/$PKG/access"
pause

finish
}

run_wizard "$@"; exit
