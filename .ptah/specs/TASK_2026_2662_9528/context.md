# TASK_2026_2662_9528 - Bots as lane targets and sub-agent migration (G26)

Program: Bots (`TASK_2026_2261_63e3`). Sister task: `TASK_2026_2661_764f` (G25, bots in the main
chat). Delegation was planned as PR 3 of `TASK_2026_2642_0d0c` and is not built.

## User decisions (2026-12-29)

1. The main agent can call a bot like a CLI lane. Bots replace the old sub-agent system.
2. Each UI phase needs a design that the user approves before it is built.
3. Program rule kept: user-written agent files stay outside the conversion unless the user
   decides otherwise (U-D13 in `TASK_2026_2261_63e3/task-description.md:138`). See question Q4.

## Documents

- `subagent-system-map.md`: every way a sub-agent is defined, listed, started, shown and learned
  from today, and what a bot can replace.
- `implementation-plan.md`: bots as lane targets, limits, the migration steps and the PR split.

## Stage

Design only. No product code changes until the user approves the plan.
