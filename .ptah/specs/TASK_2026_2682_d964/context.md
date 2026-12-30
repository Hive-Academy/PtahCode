# TASK_2026_2682_d964 - Free provider choice for bots (G27)

Program: Bots (`TASK_2026_2261_63e3`). Sister tasks: `TASK_2026_2661_764f` (G25, bots in the main
chat) and `TASK_2026_2662_9528` (G26, bots as lane targets). This task depends on G26.

## User decision (2026-12-29)

The user chooses the provider of each bot freely, in the main chat and as a lane. The bot editor
already offers "main provider" and "CLI lane" runtimes. A run on such a runtime must either keep
every bot rule, or use a coarser but stricter level, or be refused with a clear reason. Ptah never
ignores a bot rule silently. The editor shows the result when the user picks the runtime.

## Documents

- `implementation-plan.md`: per-session provider choice, CLI lane runtimes (delegated bots first,
  then the chat tab), the enforcement table per runtime, the parts that go into G25-1 and G26-1 now,
  and the PR split.

## Stage

Design only. No product code changes until the user approves the plan.

## Progress

| Step | State |
|---|---|
| Plan | revision 2, waiting for user approval |
| Independent plan review | one round, together with the check of the G25 and G26 changes; findings folded into revision 2 |
