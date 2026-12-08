# Decisions — TASK_2026_2427_53c6

| # | Decision | Evidence | Source |
|---|---|---|---|
| D1 | Type FEATURE, depth Partial; flow implement → review → visual-review → completion | Design and batches already approved in TASK_2026_2412_64ac | orchestrator |
| D2 | P2.B4 is only the card badge; store routing already exists | `tasks-store.service.ts` `deltaFolderNames`/`refreshRows`; #1703 | code |
| D3 | P3.B4 ships only the "Fix task files" group | design-spec §3.1 groups; P4 owns retirement | spec |
| D4 | Badge goes in `TaskCardBadgesComponent` (meta row moved out of `task-card.component.ts`) | `board/task-card-badges.component.ts:123` holds the duplicate badge | code |
| D5 | Implementer = `frontend-developer` subagent | Lane quota table in context.md | Gate 0.1 |
| D6 | Phase 1 TaskSource is provider-neutral (GitHub, ClickUp, Jira, Plane, any) | User request | user |
| D8 | Accept write-set extension: `tasks-changed-feed.service.ts` (routes `tasks:hygieneProgress`) and `tasks-view.component.ts` (dialog bindings) | Store cannot subscribe to pushes itself; app.config handler would eager-load the store | implementation-report.md |
| D7 | Visual review in Electron only after user approval | User: "Ask me before any Electron launch" | user |
