# Live check after round 8 (2026-12-04)

Dev build of the uncommitted round-8 tree; `sessions-dev.sqlite` temporarily replaced by a
`VACUUM INTO` snapshot of production `sessions.sqlite` (integrity ok), restored from backup
afterwards (`cmp` identical). Analytics, 30 days, workspace `C:\projects\PtahCode`.

## Fixed (confirmed live)
- Antigravity priced: total $6.70 — `gemini-4-neon` $4.24 (6.3M), `Opus 5.5 (medium)` $2.07 (3.2M),
  `gemini-4-hydrogen-high` $0.40 (1.2M). (G1, G3)
- Codex attributed and priced **after one Refresh**: `gpt-6.2-sol` $4.29 (17.1M),
  `gpt-6-luna` $0.0052 (183.2K); no "Unattributed model" row; total known cost has no
  lower-bound marker. (G2)
- Kimi estimate unchanged and not doubled: `kimi-code/kimi-for-coding` $4.54,
  `-high` $0.04.
- "Fable 5.2" named; Claude plan card shows "Claude identity unavailable · No recent reading",
  not "Unknown"/"Selected". (G4, G5)
- Repository card shows recorded tokens and known cost ($2,083.78, partial) with no mixed-scope
  share/denominator/progress bar.
- Partial banner now names the skipped step.

## Remaining
- R9-1 (Medium): On the **first** Analytics load the banner reads "Stored usage valuation is
  partial (Codex model lookup time budget)" and Codex stays "Unattributed model" / unpriced.
  A Refresh resolves it (warm file cache). The 1.5 s legacy Codex lookup budget is too small for a
  cold rollout scan on real history (14 native ids, ~10 of them in rollouts outside the workspace
  cwd). Suggested: index rollout files by native id from filenames first (no body parse) and parse
  only matching files; keep a per-process cache of id -> model; consider a larger budget bounded by
  the 24 s RPC budget minus source reads.

## Re-check after round 9 (cold first load, fresh process, no Refresh)
- R9-1 fixed: first load shows no valuation-partial reason; Codex `gpt-6.2-sol` $4.29 (17.1M),
  `gpt-6-luna` $0.0052; no "Unattributed model"; known cost $1,775.44 with no lower-bound marker.
- Antigravity $6.70, Kimi $4.59 unchanged. Remaining partial reasons are source-level and expected
  (Codex disk spend scan time-budget, OpenCode WAL read, Grok timestamps, no backfill before
  2026-11-26). Dev DB restored from backup (`cmp` identical).
