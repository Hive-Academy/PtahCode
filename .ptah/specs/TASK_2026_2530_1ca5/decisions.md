# Decisions — TASK_2026_2530_1ca5

| # | Decision | Evidence / source |
| - | -------- | ----------------- |
| 1 | Type BUGFIX, depth Partial (known symptom, root cause unknown, likely 2-4 files in review-core) | Classifier rules; user says "issue" |
| 2 | Lanes enabled, approval mode lane-review | Current explicit user instruction; codex + llama code confirmed room |
| 3 | Routing per ptah_route_decide 9c8ec81b (ranking, medium confidence) | Route card |
| 5 | Expand Batch A write set to cli-agent-runtime (registry attachMcp option, SDK handle usageWorkspaceRoot) | batch-A-report.md: Electron-only change cannot suppress MCP or attribute usage; runtime files disjoint from Batch B |
| 6 | Mention-trigger research retried on grok after llama code ECONNREFUSED (0 tool calls) | Infrastructure failure, not quality |
| 7 | Mention trigger: does not exist (verified review-run.schema.ts:101 `z.enum(['poll','manual'])`). User chose: separate FEATURE task after this bugfix PR | User answer 2026-12-18; design in research-mention-trigger.md |
| 8 | Review (antigravity gemini-4-neon-medium, after neon-high 404): APPROVED, 2 Moderate + 1 Minor. Fix all three in one round with a typed ReviewLaneSpawnError code | Moderate 1 re-creates the bug class (broken profile re-picked, lens coverage lost) → lane-config impact, fix now; M2 same mechanism; Minor 3 local |
| 4 | Mention trigger answered as research only; implementation of a new trigger is a scope decision for the user | User asked "do we have this capability?" |
