## Changes

- `libs/frontend/chat/src/lib/services/session-handoff-prompts.ts:29` exports the predicate for `handoff` and `limit`. At lines 33–49, the advisory describes the queue-time measurement in tokens or dollars, including the percentage and limit when available. The rest of the advisory is unchanged.
- `libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.ts:49` updates the trigger documentation. Lines 163, 246 and 405 apply the shared threshold to candidate selection, stale-queue withdrawal and eligibility after the skill probe.
- `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:37` imports the predicate, and line 393 applies it at flush. The idle and quiet-work gate is unchanged for B3.
- `libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.spec.ts:196` covers both triggering stages. Lines 364 and 552 update the pending-claim and live-estimate fixtures. Lines 570 and 623 cover queued retention at `handoff`, withdrawal at `tighten`, and no trigger at `tighten` or `normal`.
- `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.spec.ts:925` covers delivery at `handoff` and withdrawal at `tighten`.
- `libs/frontend/chat/src/lib/services/session-handoff-prompts.spec.ts:18` covers tokens, cost, missing percent, missing limit, null percent, and absent usage.
- `libs/frontend/chat/src/lib/services/session-budget-actions.service.spec.ts:255`, `libs/frontend/chat/src/lib/services/session-budget-actions.queue.spec.ts:81`, `libs/frontend/chat/src/lib/services/session-budget-actions.auto-handoff.spec.ts:15`, and `libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts:3977` check the updated copy. The coordinator spec also updates the copy assertion at line 17.

## Checks

- `ptah_get_diagnostics` scoped to the 10 changed TypeScript files reported 398 errors and 0 warnings across the compiler run. The focused library and spec checks are listed below.
- `npx --no-install jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath <the seven changed spec paths above>` passed. 7 suites, 289 tests, 0 snapshots. Log `.ptah/tmp/b2-chat-jest.log`.
- `npx --no-install tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` passed with 0 diagnostics. Log `.ptah/tmp/b2-chat-tsc-lib.log`.
- `npx --no-install tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json` failed with exit 2 and 401 diagnostics. The reported errors are outside the edited lines. Examples include BigInt literals under the spec config's ES2016 target, chat-view mock and access types, and branded ID errors elsewhere in the queue spec. Log `.ptah/tmp/b2-chat-tsc-spec.log`.
- `npx --no-install eslint <the 10 changed TypeScript paths above>` passed with 0 errors and 44 warnings. The warnings are non-null assertions on unchanged spec lines and the existing queue file length. Log `.ptah/tmp/b2-chat-eslint.log`.
- Ptah text search and `rg -n --fixed-strings 'requested a handoff because' libs/frontend/chat/src` confirmed 0 matches. The native search followed the zero-hit `ptah_inspect` grep.
- The focused verification commands used the repository's memory lock through `node scripts/verify.mjs --exec --task <name> -- <command>`.

## Decisions

- **Predicate location.** The neighboring pure advisory helper is already in the write set. Defining the predicate in the coordinator would make the queue import a service that already imports it. A separate helper would add a file outside the write set. The placement is reversible within the chat library. `ptah_get_dependents` was still building its index, so import inspection supplied the dependency evidence.
- **Display units.** Reused the existing token, USD and percent formatters and selected the unit from `budget.measure`. This handles weighted-token fallback for cost budgets and retains the lower-bound qualifier for partially priced usage. Missing data shortens the sentence at the available level of detail. The wording is reversible without changing the budget contract.
- **Scope.** Applied the assigned `angular-developer` skill from the workspace. Followed the batch's focused-check commands and the repo's CLI-lane verification rules. The batch edits services and tests, with no UI structure or styling decision.

## Extra Files Read

- `CLAUDE.md` for repository and lane rules. A probe for `AGENTS.md` found no file.
- `.claude/skills/angular-developer/SKILL.md` and `.claude/skills/angular-developer/references/{effects,signals-overview,testing-fundamentals}.md` for Angular service and test guidance.
- `.ptah/specs/TASK_2026_2485_8cda/batches.md` and `.ptah/specs/TASK_2026_2485_8cda/context.md` for scope and sequencing. The assigned `research-report.md` supplied the evidence.
- `package.json` for the Angular version range (`~22.2.7`).
- `libs/shared/src/lib/types/session-budget.types.ts` for stage ordering and measurement contracts.
- `libs/frontend/chat/src/lib/components/molecules/notifications/session-budget-format.ts` for the existing value formatters.
- `libs/frontend/chat/tsconfig.spec.json` to confirm the configured target behind the spec type-check failure.
- The focused-check logs listed above were read to collect results.

## Not Done

- The focused spec type-check remains failing. Its reported errors fall outside this batch's edits.
- The quiet-work delivery changes and settings copy belong to other batches. No Angular build or Electron visual review ran. The batch permits focused checks and changes no production templates.
- The initial `ptah_inspect` status showed other writers' changes in `libs/backend/agent-sdk/src/lib/helpers/session-budget/{session-budget-config.provider.spec.ts,session-budget.service.spec.ts,session-budget.service.ts}` and `libs/shared/src/lib/types/{session-budget.types.spec.ts,session-budget.types.ts}`, plus untracked task directories `TASK_2026_2484_b68b` and `TASK_2026_2485_8cda`. A later read-only diff summary also showed `libs/backend/platform-core/src/file-settings-keys.spec.ts` and `libs/backend/platform-core/src/file-settings-keys.ts` from another writer. Their changes were left in place.
