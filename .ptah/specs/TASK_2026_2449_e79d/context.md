# TASK_2026_2449_e79d — Session rail two-level tree

## Request (user, 2026-12-12, relayed by parent session 58074372-7f41-47bc-b89a-05cb754b7367)

> "convert our status based session sidebar and add some recursion so that we have a parent tree
> and child trees; each tree is grouped as it is now, but rather than showing everything in one
> level we should have a 2-level tree, and give the sidebar about 80 px more width to show a
> proper tree grouping."

Current state (user screenshot): groups "Background work" and "Finished", "Recent" sort,
"2 / 9 running" header, Background/Done counters. Child sessions started with
`ptah_session_start` show a "↳" prefix but sit flat in the group, mixed with other sessions; the
parent orchestrator session is not shown as their head. Cards show title, status badge, task id,
agent/CLI/percent chips, diff counters and a kebab menu.

## Requirements from the parent brief

- Exactly 2 levels: root session + direct child sessions. Children collapsible under the parent,
  with a count and a roll-up of child states ("3 running · 2 done").
- Keep the status groups. Proposed rule (validate in design): a tree goes to the group of its most
  attention-worthy member (needs attention > running/background > done). Each child keeps its own
  status badge. A child whose parent is not visible shows as a root with a "parent: <name>" hint.
- Sorting, keyboard navigation (WAI-ARIA tree: role=tree/treeitem, aria-level, aria-expanded,
  Right/Left expand/collapse), drag/move within a group, FLIP motion and "Recent" sort keep working.
- Widen the rail by about 80 px (geometry, persisted width, min/max, canvas layout).
- Dark and light themes.

## Process

parity-inventory.md (from OLD code) -> design (design-spec.md + prototype/ + Electron screenshots
dark/light) -> cross-side document review -> Gate 1.7 -> architecture -> Gate 2 -> batches ->
implementation -> review -> tests -> Electron visual review (before/after) -> PR.
Approval mode: lane-review. Escalate removals and user-reserved decisions to the parent with
ptah_agent_report. Do NOT merge.

## Code entry points

- `libs/frontend/canvas/src/lib/canvas-rail/` (grouping util, rail, board, card, keyboard,
  flip/motion, geometry).
- Parent link: `TabState.agentOrigin.parentTabId` (`libs/frontend/chat-types/src/lib/chat-types.ts:552`),
  set in `TabManagerService.buildAgentSessionTab` (`libs/frontend/chat-state/src/lib/tab-manager.service.ts:1404`),
  restored after restart by `restoredAgentOrigin` (`libs/frontend/chat-state/src/lib/tab-persistence.ts:307`).
- Related existing child UI: `compact-rail-card.component.ts` (`childOf`, `childCount`),
  `compact-session-card.component.ts` (`relation().childOf`).

## Gate 0.1

- Preference source: parent session brief ("codex has room; claude and grok available; omit
  permission"). `ptah_memory_search` returned no stored preference.
- Lane mode: `enabled`. Approval mode: `lane-review`.
- `ptah_agent_list` (2026-12-12 16:47 UTC): codex installed, confirmed room (weekly 4%); claude
  installed (limits not tracked); grok installed (no usage source); kimi AT LIMIT (monthly, resets
  2026-12-25); antigravity Claude/GPT AT LIMIT (resets 2026-12-14), Gemini unconfirmed;
  copilot/cursor/opencode/pi not installed.
- Route `2eb703a7-4926-490b-8a86-7379550a46c0`: plan + architecture -> claude opus xhigh;
  design -> subagent (ui-ux-designer, opus); design-review + arch-review -> codex xhigh;
  implement -> codex max; review + visual-review -> grok xhigh; tests -> codex high.
