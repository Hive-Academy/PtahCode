# TASK_2026_2456_c97d — Show Command Center header as running while owned work runs

Backlog follow-up, recorded 2026-12-12 by the cc- coordinator session (TASK_2026_2455_1a76).

## Observed (user screenshot, Electron, Command Center page)

- Page header session chip: `Session 88e8e39 · idle`.
- Canvas header: `idle · 11 nodes · 4 running`.
- At the same time the right rail showed `Working · 4 agents` and Ptah was speaking.

## Suspected location (not confirmed)

- cc-canvas traced the status to `shownSessionStatus` in
  `libs/frontend/command-center/src/lib/components/command-center-page.controller.ts` and the header component
  `command-center-header.component.ts`.
- cc-orchestrator-only (TASK_2026_2452_d902) did not change `shownSessionStatus` and did not confirm the trace.

## Question to settle

Should the root session status read "running" while owned children or lanes run, even when the root turn is idle?
The rail already reports owned work as "Working". The header and canvas header should not contradict it.

## Not in scope of

- TASK_2026_2452_d902 (orchestrator-only enforcement): declined, separate defect, already reviewed diff.
- TASK_2026_2454_c4c3 / atmospheric-nodes follow-up (cc-canvas): does not own the header files.
