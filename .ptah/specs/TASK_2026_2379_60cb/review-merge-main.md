# Review: merge of origin/main into feat/host-routing-hooks (TASK_2026_2379_60cb)

Verdict: APPROVE (confidence HIGH on the reviewed paths, MEDIUM on untouched auto-merged files).

## Evidence run
- Jest cli-agent-runtime: lane-limit-classifier, lane-limit-lookup.service, agent-process-manager.service: 3 suites, 463 tests passed.
- Jest shared plan-limits: 8 suites, 228 tests passed.
- `tsc --noEmit -p apps/ptah-electron/tsconfig.app.json`: no output (clean).
- `git diff MERGE_HEAD -- apps/ptah-electron/src/services/review` is empty. The review gateway and its model substitution are exactly main's.

## Answers
1. Main behavior survives.
   - The agy pool clear on success is kept. `agent-process-manager.service.ts:4766-4781` passes the model scope, the canonical pool key and the legacy short key to `recordSuccess`. The ledger clears only unknown-reset evidence (`plan-limit-ledger.rules.ts:195`). It matches scopes by set membership, so a sibling pool's key is never included.
   - The guard against owner-wide evidence for an unknown-pool model is kept on both paths. The classified path returns at `:4733`. The stop path requires `!usesPools || pool !== undefined` at `:4753`.
   - Third-party and standalone notices are kept. The standalone matcher in the classifier now also needs a non-empty duration.
   - The eight-day cap in `resolveRelativeReset` is not in the diff against main, so it is untouched.
   - Main's tests are present. Two main tests were replaced on purpose. "RESOURCE_EXHAUSTED without a duration" became "requires quota wording or duration" and still asserts null. "owner evidence without reset" became an `it.each` that covers the legacy providers.
2. Branch behavior survives.
   - The pool-only 15-minute estimated cooldown is `lane-limit-classifier.ts` `ERROR_LIMIT_COOLDOWN_MS`, used only when `usesPools`.
   - Sibling success cannot clear a mark. Pool marks always carry a reset (error, window reading or the 15-minute cooldown), and `clearUnknownResetEvidence` skips any evidence that has a reset. Every success scope derives from the successful model, so a sibling pool's key is never passed.
   - An owner-wide (`ALL_MODELS`) unknown-reset mark is cleared by any success. This is pre-existing behavior, and for pool providers such marks are no longer written (guard above). It only affects legacy persisted data.
   - Legacy providers keep marks without a reset until a success.
   - Owner resolution for providers without a usage meter is kept: `NO_USAGE_SOURCE_CLIS` is `copilot`, `cursor`, `pi`. Main dropped `grok` from it.
3. window-state has one 100% path, `activeWindowExhaustion`. It is evaluated first in `classifyWindow`, as before.
   - The new main rule needs an `available` status, a non-estimated `usedSource`, freshness, no reset passage and a future or absent reset.
   - So the estimated, stale, aged and reset-passage cases (I5 order) still win. The ordering conflict is none.
   - The 90% near-limit check stays after the aged check.
4. model-pools: no collision found.
   - `modelPoolKeyForScope` takes the exact key or the legacy short key (`key.slice(providerId.length + 1)`). Short keys are unique within a provider, and an empty scope matches nothing.
   - Group matching is case-insensitive and the group strings are distinct, so there is no collision.
   - `isModelPoolKey` is global across providers. This is safe only because keys are provider-prefixed.
5. See "Evidence run" above.

## Findings
| Severity | File:line | Finding | Fix |
|---|---|---|---|
| Minor | libs/shared/src/lib/utils/plan-limits/window-state.ts:146-149 | Main's broadened rule makes any fresh, non-estimated 100% window with a future reset `limit-reached` for non-pool providers. This is intended by main. The doc comment on `classifyWindow` (rule 1) does not mention it. | Add one line to the doc comment. Optional. |
| Minor | libs/shared/src/lib/utils/plan-limits/model-pools.ts (`normalizeModelPoolWindow`) | A window whose group maps to pool A but whose declared `modelScope` is pool B is rewritten to A. The group wins silently. | Acceptable. Add a spec if provider data could ever conflict. |
| Minor | libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:4766 | `modelScopes` can be empty for a pool-provider model with no known pool. Only the owner-wide unknown-reset mark and the cooldown clear. | Intended and tested. No change. |

No blocking or serious findings.
