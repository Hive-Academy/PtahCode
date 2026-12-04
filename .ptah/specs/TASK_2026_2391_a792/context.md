# Context — TASK_2026_2391_a792

## Request
User (2026-12-03), with two screenshots of the Reviews page in Electron: "despite the review panel
upgrade the ui still looks very bad ... different sections like this one need better visual
component and show proper details and stats elegantly and focus on number stats and proper visual
white spaces for better visibility with icons and bold numbers stats, proper list like the one in
dashboard etc".

Screenshot sections called out: Coverage notes, Stages cards, Lenses cards, Findings summary,
findings filter bar, finding cards, Runs list.

## Classification
- Type: REFACTORING (UI redesign of existing surface) — pre-flight model 0.51, no override.
- Depth: Partial (known requirements, ~7 component files in one lib).
- Flow: design (spec + wireframes, includes parity inventory) -> document-review (codex) ->
  Gate 1.7 -> implement (frontend-developer subagent) -> review (codex, code-logic) ->
  visual-review (Electron) -> completion.

## Gate 0.1
- Preference source: none in memory (`preference unknown`) -> lanes `enabled`.
- Approval mode: `lane-review`.
- ptah_agent_list: codex installed (confirmed room), antigravity installed, kimi installed,
  claude installed, Ollama Code available; copilot/grok disabled; cursor/opencode/pi not installed.

## Worktree
/home/horus/projects/PtahCode/.claude-worktrees/review-detail-visual-stats
branch feat/review-detail-visual-stats
