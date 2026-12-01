# TASK_2026_2375_c649 — Provider settings bugs + CDK overlay glass styling

## Request
User: address the open GitHub bugs, especially the 3 newest (#1586, #1587, #1588), and fix a
regression after the Angular CDK overlay migration of modals and sidebars:
- sidebars (drawers) take the full width of the page;
- modal backdrop and styling are not applied correctly with the glass theme.

Out of scope (separate backend tasks, reported to the user): #1577, #1580 (offline-parent
delivery races), #1583, #1582, #1579, #1578, #1576, #1574, #1572, #1531, #1503.

## Classification
BUGFIX, depth Partial. Flow: research (inline) -> batch -> implement -> review -> tests -> completion.

## Gate 0.1
- Preference source: none in memory (`ptah_memory_search` returned no lane preference) -> default `enabled`.
- Approval mode: `lane-review`.
- `ptah_agent_list` (2026-12-01): codex installed, confirmed room (weekly 6%); antigravity, opencode,
  grok, kimi installed (limits unknown); claude CLI disabled; copilot/cursor/pi not installed;
  ptah-cli "Anubis Code - CC" available.

## Worktree
`D:\projects\PtahCode\.claude-worktrees\provider-settings-overlay-glass`, branch
`fix/provider-settings-overlay-glass` from main @ 801b825b94. `node_modules` is a junction.

## Batches
- B1 (overlay/glass): `libs/frontend/ui/src/lib/native/{drawer,modal}/**`,
  `apps/ptah-extension-webview/src/styles.css`. Executor: codex CLI lane.
- B2 (provider settings #1586/#1587/#1588): `libs/frontend/chat/src/lib/settings/providers/**`,
  `libs/frontend/ui/src/lib/native/provider-model-picker/**`, onboarding Setup checks, backend
  provider catalog only if required. Executor: frontend-developer subagent (Claude).
- Cross-family review: B1 reviewed by Claude subagent, B2 reviewed by codex lane.

## Runs
- B1 codex lane agentId `dc6d7ef0-2971-4358-bac2-5e06ba71fee5` (spawned 14:29Z).
- B2 frontend-developer subagent runId `subagent:a069d1199592689f3`.
