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
  # Rebind private scratch at a short path: Chromium singleton sockets must fit AF_UNIX.
  --bind "$scratch" /tmp
)

# Restore only the host X11 resources needed through the private /tmp mount.
if [[ -d /tmp/.X11-unix ]]; then
  bwrap_args+=(--bind /tmp/.X11-unix /tmp/.X11-unix)
fi
if [[ -n "${XAUTHORITY:-}" && -f "$XAUTHORITY" ]]; then
  resolved=$(realpath -e -- "$XAUTHORITY")
  if [[ "$resolved" == /tmp/* ]]; then
    bwrap_args+=(--ro-bind "$resolved" "$resolved")
  fi
fi

# Mask each target once, by its resolved path: /var/run and /bin are often
# links to /run and /usr/bin, and bwrap fails on a second mount there.
declare -A masked=()

for directory in /run/tailscale /var/run/tailscale; do
  if [[ -d "$directory" ]]; then
    resolved=$(realpath -e -- "$directory")
    if [[ -z "${masked[$resolved]:-}" ]]; then
      masked[$resolved]=1
      bwrap_args+=(--tmpfs "$resolved")
    fi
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
    resolved=$(realpath -e -- "$directory/tailscale")
    if [[ -z "${masked[$resolved]:-}" ]]; then
      masked[$resolved]=1
      bwrap_args+=(--ro-bind /dev/null "$resolved")
    fi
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
  env TMPDIR=/tmp PTAH_MOBILE_GUARD_SANDBOX=1 \
  npx playwright test --config=apps/ptah-electron-e2e/remote-continuity.config.ts "$@"
