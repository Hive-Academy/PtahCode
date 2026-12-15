#!/usr/bin/env bash
# Runs the full Stage A pilot dataset pipeline in order. Safe to re-run: every step
# overwrites its own output files under ~/.ptah/intern-datasets/stage-a-pilot/.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

for step in 01_extract_segments.py 02_select_filter.py 03_intern_pairs.py \
            04_redact_cap.py 05_validate.py 06_split_render.py; do
  echo "=== $step ==="
  python3 "$step"
done
