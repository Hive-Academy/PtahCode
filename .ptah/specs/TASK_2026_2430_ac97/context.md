# TASK_2026_2430_ac97 — Issue #1734

Source: https://github.com/Hive-Academy/PtahCode/issues/1734 (body items 1-6, comment items 7-10).
Worktree: `.claude-worktrees/lane-routing-burn-1734`, branch `feat/lane-routing-burn-1734`, base `aa3f8826ba`.

## User direction
- Orchestrator does little work itself; use Sonnet subagents and CLI lanes (weekly usage at 85%).
- Aim for full success with proper architecture that follows the router work already on main
  (reviewer family, effort floor, usage penalty, Decision Brief, recent usage limits, lane limit
  verdict, spawn routing policy, API-key usage and cost).

## Gate 0.1
- Preference source: current user instruction (use subagents on Sonnet + CLI lanes).
- Lanes: `enabled`. codex AT LIMIT (weekly, resets 2026-12-10). Spawnable: antigravity, grok, kimi, claude.
- Approval mode: `lane-review`.

## Phases
1. research — verify items 1-10 against main (`verification-1-6.md`, `verification-7-10.md`).
2. architecture — plan for the open items.
3. batch / implement — file-disjoint batches.
4. review, completion, PR.
