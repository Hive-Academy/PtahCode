# Live check on a copy of real usage history (2026-12-04)

Dev build of this branch, `sessions-dev.sqlite` replaced by a copy of the production `sessions.sqlite` (restored afterwards). Analytics, 30 days.

## Fixed (confirmed)
- No "Unknown" provider; Anthropic is one row ($1,726.14, 99.7% of known cost).
- Codex is one row; no `__unattributed__` / `__session_residual__` raw ids. Residual shows as "Session overhead".
- Total "≥ $1,730.96" with an explicit "Unpriced usage is excluded" note; unpriced shows "—", not $0.

## Remaining gaps on real data
| # | Symptom | Rows | Notes |
|---|---|---|---|
| G1 | Antigravity `Opus 5.5 (medium)` shows "—" | 3.2M tokens | The new normaliser prices this id, but stored ledger rows keep their stored null cost; no read-time repricing of unpriced stored facts. |
| G2 | Codex "Unattributed model" shows "—" | 33.6M tokens, all Codex usage | Codex ledger rows have no model id, so no rate applies. Need the model from the Codex session/rollout (or the Codex default model) at write time, and a read-time fallback for old rows. |
| G3 | `gemini-4-neon` (6.3M), `gemini-4-hydrogen-high` (1.2M) "—" | 7.5M tokens | No bundled rate (pricing-coverage lane decides with sourced rates). |
| G4 | `claude-fable-5-2` shown as raw id | 311.8M tokens, priced | Display-name formatter misses Fable; cosmetic. |
| G5 | Plan limits: "Claude identity unavailable (no email) · d525 · Selected · Unknown · No recent reading" | — | Ledger-only Claude owner without auth reading is still the selected card and shows the word "Unknown" as its status. |
| G6 | Cost quality: 99% "Provider reported", 0% "Model priced" | — | Expected for SDK; listed for context. |
