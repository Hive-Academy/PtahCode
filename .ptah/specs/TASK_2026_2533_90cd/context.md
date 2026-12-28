# Context — TASK_2026_2533_90cd

Program: TASK_2026_2517_aee2 (router "second brain"). This task is epic PR3 (C1–C4, C6).

## User request (2026-12-19)

"continue please remaining parts with our cli lanes" — after PR1, PR2, PR4 and the two Gemini
child PRs merged. Full-auto mode is still active (merge with admin when reviewed and green, then
clean the worktree and branches).

## Source of truth

- Plan: `.ptah/specs/TASK_2026_2517_aee2/implementation-plan.md` sections "PR3 — Base knowledge
  and decision settings" (lines 116–178), "Path and check key" (265–300) and "PR3 ownership"
  (326–340). Line ranges in the plan refer to the old starting worktree; locate code again.
- Gate 2 (content): APPROVED, curated option A, local JSON import (epic context.md).
- Gate 1.7 (UI design): the design spec is produced in this task (`design-spec.md`) before the
  Source section F batch starts.

## Batches

| Batch | Components | Executor | State |
| --- | --- | --- | --- |
| B1 | Source contracts S, Settings P, Identity R | codex lane | running |
| D1 | Design spec for the benchmark source section | antigravity lane | running |
| B2 | Snapshot R (curated pipeline), Matrix R | - | planned |
| B3 | Model input R, Settings RPC H | - | planned |
| B4 | Source section F (UI) + Electron visual check | - | planned |
