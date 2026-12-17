# TASK_2026_2485_8cda — Phase A: handoff economics

Program: TASK_2026_2484_b68b (evidence and phase table in its `context.md`).
Worktree: `<repo>/.claude-worktrees/fix-session-handoff-economics-539d0ef67ba9`
Branch: `fix/session-handoff-economics` from `main` 9d7898d424.

## Problem

Coordinator sessions keep large contexts (p50 ~220k, up to ~366k) for hours after they
cross the session-budget handoff point. The automatic handoff advisory arrives only at
stage `limit` and only when the session is idle with no live work, which for an
autonomous coordinator is the end of its task.

## Goals

1. The automatic handoff fires at stage `handoff` (handoffPercent or
   handoffAfterCompactions), not only at `limit`, while `autoHandoffAtLimit` (or a
   renamed/added setting) allows it.
2. The advisory reaches a busy session at its next turn boundary when only background
   work (lanes, subagents, shell tasks, CI watches) is live. The handoff skill already
   tells the agent to collect that work first.
3. Decide a default for the auto-compact window at `tighten` (`tightenWindowTokens`), or
   record why not.
4. Explain the difference between the monitor's "used" figure (14.0M) and the transcript
   weighted count (~38M) for session 9bd117e9; fix it if it is a defect.

## Constraints

- Electron first. The renderer is `apps/ptah-extension-webview`; the coordinator lives in
  `libs/frontend/chat`.
- Do not change user settings files. Defaults in code only.
- Keep the user-visible Cancel of a queued handoff.
- If a renderer template changes, a visual check in Electron is required.
