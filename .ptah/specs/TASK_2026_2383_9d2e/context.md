# Context — TASK_2026_2383_9d2e

## Request (verbatim summary)
Elevate the review panel's stats and description UI in the Electron app.
- Redesign stats/description using shared UI building blocks (charts, stat cards, icons, badges, callouts) instead of plain text.
- Make the panel larger and responsive.
- Surface hidden failure causes: lane failures + failure class, usage-limit stops + reset time,
  quota/model-pool state (e.g. Antigravity gemini vs claude-gpt), timeouts, model fallbacks/substitutions,
  GitHub status-sync failures (bot auth / timeout), per-lane duration and verdict.
- Use only data already persisted/emitted (review_attempts, lane_outcome_records, lane stop reasons/resets,
  status-sync results). Add the smallest RPC/contract field where missing.
- Workflow: Full depth; ui-ux-designer spec; codex implementation lanes; kimi code review (claude at weekly
  limit, antigravity unreliable); visual review in Electron only (empty/running/failed/partial).
- Delivery: commit scopes review-runs-ui, webview, review-core, review-contracts, electron; PR with screenshots;
  watch CI; do not merge.

## Setup
- Worktree: /home/horus/projects/PtahCode/.claude-worktrees/review-panel-insights (branch feat/review-panel-insights, base 81cc24f29d0 = origin/main)
- node_modules -> /home/horus/projects/PtahCode/node_modules (symlink, verified)
- Related PR #1614 (OPEN, not merged): pool-scoped usage-limit stops, lane-limit-classifier, antigravity-pool.
  Its data is NOT on main; treat as reference only.

## Gate 0.1
- Preference source: memory search returned nothing; explicit user instruction wins.
- Lanes: enabled. Approval mode: lane-review.
- User pins: implement -> codex; code review -> kimi; claude CLI excluded (weekly limit); antigravity excluded (unreliable).
- ptah_agent_list (2026-12-02): codex installed (limit unknown), kimi installed (no usage source),
  claude installed (user says at weekly limit), antigravity installed (Claude/GPT weekly 100%),
  copilot/grok disabled, cursor/opencode/pi not installed, Ollama Code credential missing.

## Key files
- UI: libs/frontend/review-runs-ui/src/lib/components/review-run-detail.component.ts (166 lines),
  review-runs-page.component.ts, review-stage-lane.ts, review-usage-format.ts, review-runs.store.ts
- Contracts: libs/shared/review-contracts
- Backend: libs/backend/review-core (persistence, lanes, status, usage), apps/ptah-electron/src/services/review
- Shared UI: @ptah-extension/ui (PtahBadgeDirective, PtahButtonDirective, PtahMeterComponent, ...)
