# Batch 7 — C4 completion ledger port and precedence

## Tasks done

1. Merged record precedence. The resolver's first branch is verified for `in_review`, `in_progress`, `done`, and `cancelled`.
2. Cancelled and merged. The cancellation test expects `carrier-cancelled-but-merged` with source `close-out-store`.
3. Carrier fallback. Tests for `done` and `cancelled` verify carrier completion with a null note across all three ledger states.
4. Pending fallback. Tests for `in_review`, `in_progress`, and `blocked` verify `close-out-store-unavailable` for both `unavailable` and `not-bound`.
5. Empty ledger. Tests use an empty map in an `ok` read and verify that pending carriers have a null note.
6. Port scope. `TaskCompletionLedger` declares `readMerged` and `requestRescan` as its two methods.
7. Token and exports. `SKILL_SYNTHESIS_TOKENS.TASK_COMPLETION_LEDGER` is available through the public barrel. The token test pins `Symbol.for('PtahTaskCompletionLedger')`. The barrel also exposes the ledger types, the resolver, and its result and state types.
8. Dependency boundary. The production imports added by the batch are relative, type-only imports within skill-synthesis.

## Files changed

- CREATE `C:\projects\PtahCode\.claude-worktrees\harvest-learning-loop\libs\backend\skill-synthesis\src\lib\completion\task-completion-ledger.port.ts`
- CREATE `C:\projects\PtahCode\.claude-worktrees\harvest-learning-loop\libs\backend\skill-synthesis\src\lib\completion\resolve-completion.ts`
- CREATE `C:\projects\PtahCode\.claude-worktrees\harvest-learning-loop\libs\backend\skill-synthesis\src\lib\completion\resolve-completion.spec.ts`
- MODIFY `C:\projects\PtahCode\.claude-worktrees\harvest-learning-loop\libs\backend\skill-synthesis\src\lib\di\tokens.ts`
- MODIFY `C:\projects\PtahCode\.claude-worktrees\harvest-learning-loop\libs\backend\skill-synthesis\src\index.ts`
- CREATE `C:\projects\PtahCode\.claude-worktrees\harvest-learning-loop\.ptah\specs\TASK_2026_2385_27d7\batch-7-report.md`

## Verification

- PASS `npx jest --config libs/backend/skill-synthesis/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/skill-synthesis/src/lib/completion/resolve-completion.spec.ts`
  - `Test Suites: 1 passed, 1 total` and `Tests: 13 passed, 13 total`. Log at `.ptah/tmp/batch-7-jest.log`.
- PASS `npx tsc --noEmit --project libs/backend/skill-synthesis/tsconfig.lib.json`
  - Exit 0 with no diagnostics. Log at `.ptah/tmp/batch-7-tsc.log`.
- PASS `npx eslint libs/backend/skill-synthesis/src/lib/completion/task-completion-ledger.port.ts libs/backend/skill-synthesis/src/lib/completion/resolve-completion.ts libs/backend/skill-synthesis/src/lib/completion/resolve-completion.spec.ts libs/backend/skill-synthesis/src/lib/di/tokens.ts libs/backend/skill-synthesis/src/index.ts`
  - Exit 0. `No cached ProjectGraph is available. The rule will be skipped.` applied to `@nx/enforce-module-boundaries`. Log at `.ptah/tmp/batch-7-eslint.log`.

The scoped Ptah diagnostics tool returned unavailable after its 45-second wait. The exact project TypeScript command above completed successfully.

## Edge cases handled

- `root-unresolved`, `timeout`, and `error` are unavailable read reasons. `not-bound` is a separate resolver input for an absent optional injection.
- A merged record supplies completion regardless of carrier status. The adapter owns PR URL validation.
- A blocked carrier remains pending in the absence of a merged record.

## Extra reads

No additional source files or ranges beyond the batch read set were needed. The new port was read back to verify its two-method interface. The barrel and token were confirmed in the listed write files.

## Risks and open items

- ESLint skipped the Nx module-boundary rule because the ProjectGraph was unavailable. Import review confirmed the additions stay within skill-synthesis.
- Batch 12 owns consumption and Batch 14 owns Electron binding. The focused checks cover this batch's skill-synthesis contract.

## Decisions

- Derive the resolver's `TaskStatus` from `HarvestedSpec['taskStatus']`. The alternatives were importing the underlying status type directly or duplicating the literals. The extractor already exposes the canonical status in the authorized read set. The indexed type preserves that exact union without a new library dependency. This type-only choice is reversible.
- Export the DI token via `SKILL_SYNTHESIS_TOKENS`. The alternative was a separate token export. D2 and C8 name the registry property, and the registry already has a public barrel export. The API addition is reversible before consumers bind it.

## Actual token usage

unavailable
