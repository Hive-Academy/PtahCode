# Context — task index cold start

User request (2026-12-04, /orchestrate): investigate follow-ups of the agent-stop fixes with CLI lanes.
This item: `TaskIndexService.ensureStarted(root)` takes 30-40 s on a cold start (proven from the app
log in TASK_2026_2397_c4d1; see `.ptah/specs/TASK_2026_2397_c4d1/fix-report.md`). PR #1652 stopped
`ptah_task_create` from waiting on it, but the start is still slow and every other tasks-namespace
path still awaits it. Unconfirmed guess: `captureFingerprints` in
`libs/backend/task-specs/src/lib/task-index.service.ts`.

## Gate 0.1
- Lane preference: user asked explicitly to use CLI lanes. Mode: enabled. Approval mode: lane-review.
- Type RESEARCH, depth Partial. Phases: research (lane) -> review (claude subagent, other family).
</content>
