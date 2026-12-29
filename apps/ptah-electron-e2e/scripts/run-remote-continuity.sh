#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "Error: run-remote-continuity.sh is supported on Linux only (detected $(uname -s))." >&2
  exit 1
fi

if ! command -v bwrap >/dev/null 2>&1; then
  echo "Error: bubblewrap (bwrap) is required to run the remote continuity measurement safely." >&2
  echo "Install bubblewrap (e.g. sudo apt install bubblewrap) and retry." >&2
  exit 1
fi

cd "$(dirname "$0")/../../.." || exit 1

# After a run, check this directory for leftover scratch homes, repositories
# and browser profiles. Leave cleanup manual and never traverse symlinks.
umask 077
scratch=$(pwd -P)
for component in .ptah tmp TASK_2026_2647_a572 tmp; do
  scratch="$scratch/$component"
  if [[ -L "$scratch" ]]; then
    echo "Refusing symlink in scratch path: $scratch" >&2
    exit 1
  fi
  mkdir -p -- "$scratch"
done
chmod 700 -- "$scratch"

bwrap_args=(
  --dev-bind / /
  --die-with-parent
)

for directory in /run/tailscale /var/run/tailscale; do
  if [[ -d "$directory" ]]; then
    bwrap_args+=(--tmpfs "$directory")
  fi
done

# Include every PATH entry, even shadowed commands and relative directories.
search_path="/usr/bin:/usr/sbin:/usr/local/bin:/usr/local/sbin:/snap/bin:$PATH:"
while [[ -n "$search_path" ]]; do
  directory=${search_path%%:*}
  search_path=${search_path#*:}
  if [[ "$directory" != /* ]]; then
    directory="$PWD/${directory:-.}"
  fi
  if [[ -e "$directory/tailscale" ]]; then
    bwrap_args+=(--ro-bind /dev/null "$directory/tailscale")
  fi
done

if [[ -d "$HOME/.ptah" ]]; then
  bwrap_args+=(--tmpfs "$HOME/.ptah")
fi

if [[ -d "$HOME/.ptah-dev" ]]; then
  bwrap_args+=(--tmpfs "$HOME/.ptah-dev")
fi

exec node scripts/verify.mjs --exec --task remote-continuity -- \
  bwrap "${bwrap_args[@]}" \
  env TMPDIR="$scratch" PTAH_MOBILE_GUARD_SANDBOX=1 \
  npx playwright test --config=apps/ptah-electron-e2e/remote-continuity.config.ts "$@"
