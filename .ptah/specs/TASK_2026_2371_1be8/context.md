# TASK_2026_2371_1be8 — context

Type: BUGFIX. Depth: Partial (three known defects, file-disjoint lanes).
Worktree: D:/projects/PtahCode/.claude-worktrees/canvas-pricing-lanes-ui (branch fix/canvas-pricing-lanes-ui)

## Request (user, with screenshots)
1. New command center session: center canvas and animations do not show. Console floods with
   `NG0103: Infinite change detection` (app.config.ts:196) and RendererFrame long frames (~1.3-1.4 s).
2. All pricing / plan-limit stats must be rounded with Angular pipes. Example: session inspector
   PLAN LIMITS shows `Kimi Code · 5-hour 45.540000000000006%`.
3. CLI lanes settings table: user asks why model/provider are not inline dropdowns. If there is a
   reason, fix the model popover (text overlaps/clips, horizontal scrollbar). Move the Model
   column to the first column after Status.

## Gate 0.1 lanes
Preference: user named lanes explicitly (agy = antigravity, codex, kimi = Kimi Code ptah-cli).
Mode: enabled. Approval: lane-review (no document gates for BUGFIX).
ptah_agent_list: codex installed (2% weekly), antigravity installed (69% weekly, aged),
Kimi Code ptah-cli flagged AT LIMIT error-derived but provider API shows 5-hour 0% -> spawn with force.

## Issue 1 root cause (proven in Electron, orchestrator)
- codex lane and a Claude subagent did not reproduce it in jsdom.
- User approved an Electron dev run. CDP CPU profile on "New session": ~80% of samples in the
  scene effect; console showed `TypeError: Illegal invocation at CommandSceneRenderer.invalidate`.
- `CommandSceneRenderer` defaulted `requestFrame = requestAnimationFrame` and called
  `this.requestFrame(this.draw)`, so the native function ran with the renderer as receiver.
  zone.js used to patch rAF and hide this; commit 05e2949266 (2026-11-04) removed zone.js from
  the renderer polyfills, so Chromium throws, the canvas never paints, and the failing view
  effect keeps change detection busy (NG0103 / long frames).
- Runtime check: wrapping rAF/cAF in the live app made the canvas render and dropped `tick`
  samples from 8483 to 127 in the same 8 s window.
- Fix: default params wrap the globals. Regression spec fails without the fix.

## Decisions
- Lanes table: keep the model/effort popover (live per-CLI catalogue, filtering, error/retry,
  saved-but-missing ids, provider/model hint, Effort in the same cell) — answered with evidence
  in report-agy-lanes-table.md. Fixed placement in the cell, not the shared ui overlay (scope).
- Verification: user asked CI to run verification; local inner loop `--related` passed (exit 0),
  local lint/typecheck run was stopped by the user.

## Lane ownership (file-disjoint)
| Lane | Issue | Write set |
| --- | --- | --- |
| codex | 1 NG0103 / canvas | libs/frontend/command-center/** except command-session-stats.component.* ; plus any root cause file it proves outside |
| Kimi Code | 2 rounding pipes | plan-limit / usage / cost display components in chat-ui, dashboard, chat (not settings/ptah-ai), command-center/command-session-stats.component.* |
| antigravity | 3 lanes table | libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table*, lane-model-effort-cell* |
