# Batch 13 — C5 CLI phase derivation

## Files changed

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts` uses the Batch 8 `phaseKindForTaskKind` barrel export for completion outcomes and usage contributions.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts` verifies persisted phases with the real recorder and in-memory store, and checks the phase on the corresponding usage contribution.

## Acceptance mapping

| Criterion | Evidence |
| --- | --- |
| 1. Map a known task kind when the agent has no phase | The persisted row for `taskKind: 'implement'` contains `phaseKind: 'implement'`. |
| 2. Prefer the agent phase | The persisted row for `taskKind: 'review'` and `phaseKind: 'visual-review'` contains `visual-review`. |
| 3. Store null without a known task kind or agent phase | The test with both absent persists null. The shared mapper also returns null for an unrecognized value. The row schema validates task kinds. |
| 4. Derive the same phase on both paths | All three cases check the usage contribution alongside the persisted row. The contribution uses the agent ID when the native CLI session ID is absent. |
| 5. Keep declared skills out of PR 1a | The change introduces no declared-skills producer, field, or column. The row assertions cover field absence. |
| 6. Preserve completion fields | The change updates only phase attribution in the payloads. The row tests assert the delivered verdict and null failure class. The existing stopped test still checks failed, stopped, and user-stop. |

## Checks

| Command | Result |
| --- | --- |
| `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts` | Passed, 17 tests. The initial run found a test table typing error that was corrected. The passing run emitted a Node module-loader warning for the Jest config. |
| `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` | Passed. |
| `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json` | Passed. |
| `npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts` | Passed. |

## Decisions

- The batch calls the code at line 196 a fallback recorder path. That code writes a session usage contribution. Both paths now call the same local phase helper, using their existing payload and recorder contracts. The usage contribution omits the optional phase when derivation returns null. This is a reversible caller-side change.
- The missing-ID case refers to the native CLI session ID. The usage path already falls back to the agent ID, and the completion notifier supplies an event key to the row recorder. The row schema requires a nonempty run ID.

## Deviations and open questions

- Both Ptah diagnostics requests timed out. Both direct project type checks passed.
- No open questions.
