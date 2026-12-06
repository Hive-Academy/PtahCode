# Frontend review fixes for TASK_2026_2406_be15

## F3

`handoff-work-blocker.ts:7` holds explicit running-work refusals and the legacy busy prefix. A failed status read now reaches the caller with its Stop guidance. For an already-held command, `follow-up-queue.service.ts:265` tracks consecutive unknown reads and displays Stop guidance on the first check at or after ten minutes. Covered by `handoff-work-blocker.spec.ts:4` and the unreadable-status case in `follow-up-queue.service.spec.ts`.

## F4

`message-sender.service.ts:1163` withdraws the refused optimistic prompt and its boundary, restores the prior tab status, and forwards the handoff blocker code. The later held send can add its own bubble once. `message-sender.service.spec.ts:518` checks both refusal outcomes, transcript contents, boundary cleanup and restored status.

## F6

`follow-up-queue.service.ts:207` clears observation and timing state on destruction. Lines 237 and 302 replace a pending timer when a new advisory needs an immediate check. Advisory timing uses the session ID, and held handoff timing uses the command ID, each with its own prefix. Line 738 writes a note only when the command stays held. Line 957 schedules the base retry interval when admission sends the command back to held. `follow-up-queue.service.spec.ts:286` exercises pending timer replacement and immediate polling. The neighboring retry case exercises delivery after re-hold.

## F7

`transcript-lane-events.ts:75` compares both agent ID and raw CLI before appending to the previous row. `transcript-turns.inbound-peer.spec.ts:265` checks adjacent subagent and budget-monitor reports from the same agent produce distinct rows with the correct headers.

## Check results

- Focused Jest passed all 217 tests across five suites. Log in `.ptah/tmp/F1fe-jest.log`.
- Chat library TypeScript check exited 0. Log in `.ptah/tmp/F1fe-tsc.log`.
- ESLint on the eight changed TypeScript files exited 0. Log in `.ptah/tmp/F1fe-eslint.log`.

## Extra reads

Workspace verification guidance in `CLAUDE.md`, the local `angular-frontend-patterns/SKILL.md`, and the Ptah worktree diff summary.

## Open items

No outstanding frontend findings in the assigned scope.

Supplemental Ptah diagnostics exceeded its 45-second window twice and returned eight unchecked files. The requested standalone checks completed.
