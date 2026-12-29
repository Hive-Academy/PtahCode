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

bwrap_args=(
  --dev-bind / /
  --die-with-parent
)

if [[ -d /run/tailscale ]]; then
  bwrap_args+=(--tmpfs /run/tailscale)
fi

if [[ -e /dev/null && -e /usr/bin/tailscale ]]; then
  bwrap_args+=(--ro-bind /dev/null /usr/bin/tailscale)
fi

if [[ -d "$HOME/.ptah" ]]; then
  bwrap_args+=(--tmpfs "$HOME/.ptah")
fi

if [[ -d "$HOME/.ptah-dev" ]]; then
  bwrap_args+=(--tmpfs "$HOME/.ptah-dev")
fi

exec node scripts/verify.mjs --exec --task remote-continuity -- \
  bwrap "${bwrap_args[@]}" \
  env PTAH_MOBILE_GUARD_SANDBOX=1 \
  npx playwright test --config=apps/ptah-electron-e2e/remote-continuity.config.ts "$@"
