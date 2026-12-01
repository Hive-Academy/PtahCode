# Context

## Origin
Started by parent session "session 8f6af817-119b-4675-bf2f-9767fd64aa62" as a child session
("Child questions, lane permission"). This session has no `AskUserQuestion` and no plan mode
(child-session restriction). Gates that would normally wait for the user instead: decide from
evidence, record the decision and reasoning in `decisions.md`, and report to the parent via
`ptah_agent_report`. The parent already supplied detailed design points for both gaps, so this
task skips a separate `plan`/`architecture` phase and goes straight to investigate -> implement ->
verify -> review -> commit, run as two batches (one per gap), each with a spec that fails before
the fix.

## Classification
- Type: BUGFIX (two related permission/routing defects).
- Depth: Partial — requirements are already scoped in detail by the parent; two batches of 2-4
  files each inside already-identified files.
- CLI lanes (Gate 0.1): not spawning parallel CLI lanes for this task. The two gaps touch
  overlapping backend files (`cli-agent-runtime`, `agent-sdk`) and must be read and edited by one
  coordinator to keep both branches consistent and to avoid colliding with the unmerged
  `fix/remove-agent-wait-lane-noise` branch. A single in-process implementer (myself) edits;
  one independent code-logic review (different family where available) runs before the final
  push, per lean rule 5.

## Constraints carried over from the parent brief
- Do not duplicate or contradict `fix/remove-agent-wait-lane-noise`
  (`libs/backend/vscode-lm-tools/.../agent-spawn-args.schema.ts`: refuses `plan` + non-empty
  `deliverables`). That branch is not merged; rebase onto `origin/main` if it merges first.
- Verification only via `npm run verify -- --related -p <projects>`, then
  `npm run verify -- -t lint,typecheck -p <projects>`, plus `typecheck-templates` for
  `ptah-extension-webview` after any renderer template change. Never workspace-wide.
- Commit/push/PR authorization already granted by CLAUDE.md "complete the task through PR
  checks and review" — no extra confirmation needed for push/PR, but destructive git ops still
  need confirmation per global safety rules.

## Batches
1. Gap 1 — child `AskUserQuestion`/plan approval routed to the parent tab.
2. Gap 2 — CLI lanes follow the parent's full-auto permission level.
