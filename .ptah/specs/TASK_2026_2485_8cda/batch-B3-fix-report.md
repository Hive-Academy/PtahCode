# Batch B3 fix report

## Fixes

Paths in this section are relative to `libs/frontend/chat/src/lib/`.

| Item | Change | Regression coverage |
| --- | --- | --- |
| 1. Delivered prompt | Automatic advisory settlement uses the composer queue's bubble helper for admission by submit reply, receipt, state push, or consumed prompt. The helper uses the client message ID, checks the active session binding, and skips duplicate IDs. A consumed prompt supplies its timestamp and skips recording a second boundary. `services/chat-store/follow-up-queue.service.ts:551`, `:686`, `:1209`. | Checks one bubble and boundary after repeated delivery pushes, a consumed timestamp without a new boundary, delivery after the tab changes sessions, and delivery by reply or receipt. `services/chat-store/follow-up-queue.service.spec.ts:190`, `:213`, `:226`, `:306`, `:344`. |
| 2. Stop | A Stop withdrawal push or abort snapshot settles the advisory as `stopped`. The coordinator cancels automatic handoff for that session. Composer recovery still restores the user's text. `services/chat-store/follow-up-queue.service.ts:635`, `:852`, `services/session-auto-handoff-coordinator.service.ts:370`. | Covers Stop with and without a push, composer recovery, and no second advisory when the stopped session returns to idle. `services/chat-store/follow-up-queue.service.spec.ts:326`, `services/session-auto-handoff-coordinator.service.spec.ts:553`. |
| 3. Withdrawal push | A confirmed withdrawal push makes the request resolve true even when the queued-withdraw RPC reports failure, declines withdrawal, or rejects. `services/chat-store/follow-up-queue.service.ts:275`, `:635`. | Exercises a push paired with all three RPC outcomes and checks a single withdrawal settlement. `services/chat-store/follow-up-queue.service.spec.ts:268`. |
| 4. Cancel during submission | The in-flight advisory keeps a shared pending withdrawal. When submission is confirmed queued, the service withdraws it and uses the outcome. Admission resolves false. Definite send failure and withdrawal resolve true. The existing receipt path resolves uncertain submissions. `services/chat-store/follow-up-queue.service.ts:256`, `:455`, `:460`, `:487`, `:551`. | Covers repeated cancellation while sending, both RPC results after a queued reply, direct admission, refusal, and cancelled submission. `services/chat-store/follow-up-queue.service.spec.ts:283`, `:306`. |
| 5. Cancel ordering | The queue runs the Cancel action's confirmation callback synchronously before it calls the coordinator's settlement callback. This sets the cancellation state before claim release and preserves delivery if admission wins. `services/session-budget-actions.service.ts:244`, `services/chat-store/follow-up-queue.service.ts:551`, `services/session-auto-handoff-coordinator.service.ts:358`. | Attempts a synchronous release and re-claim during settlement, then checks that an admission racing Cancel retains the delivered state. Also checks that Cancel remains available while the reply is pending. `services/session-budget-actions.auto-handoff.spec.ts:110`, `:146`, `services/session-budget-actions.service.spec.ts:217`. |
| 6. Settings help | Uses the requested wording for the automatic handoff help. `settings/ptah-ai/session-budget-settings.component.ts:146`. | The rendered settings copy assertion checks the exact sentence. `settings/ptah-ai/session-budget-settings.component.spec.ts:744`. |

## Checks

- Focused Jest passed all five changed suites and 216 tests. Log at `.ptah/tmp/b3-fix-jest.log`.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` exited successfully. Log at `.ptah/tmp/b3-fix-tsc.log`.
- ESLint on the eight changed TypeScript files exited successfully with zero errors and 41 existing warnings in the queue files. Log at `.ptah/tmp/b3-fix-eslint.log`.
- The checks ran sequentially under the workspace's verification lock.

## Decisions

- Cancel commits when the queue confirms withdrawal or learns that submission definitively failed. This preserves the original delivery and reconciliation flow if a turn takes the prompt. An unconfirmed withdrawal leaves the queued claim available for confirmation or another Cancel attempt.
- Stop uses the coordinator's existing per-session cancel state. That state still allows manual wrap-up.

## Extra Files Read

- `CLAUDE.md`, `package.json`, and `tsconfig.base.json` for verification and TypeScript constraints. The `AGENTS.md` read reported that the file was absent.
- `.claude/skills/angular-developer/SKILL.md`, `.claude/skills/angular-developer/references/testing-fundamentals.md`, `.claude/skills/angular-frontend-patterns/SKILL.md`, and `.claude/skills/ui-ux-designer/SKILL.md`.
- `.ptah/specs/TASK_2026_2485_8cda/research-report.md` for the next-turn design and Open Question 2.
- `libs/frontend/chat/src/lib/services/session-auto-handoff.service.ts` for claim, release, and cancellation semantics.
- `libs/frontend/chat/src/lib/services/chat-message-handler.service.ts` for consumed-prompt dispatch and `libs/frontend/chat/src/lib/services/chat-store/conversation.service.ts` for Stop reply handling.

## Not Done

- Electron desktop visual review was outside the focused lane checks. The settings component spec asserted the rendered help text.
