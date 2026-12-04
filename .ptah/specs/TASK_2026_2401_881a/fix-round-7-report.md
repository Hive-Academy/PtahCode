# Round 7 fix report

## Findings

| Severity and finding | Fix | Regression coverage |
| --- | --- | --- |
| High — Kimi disk and ledger double count | The provider-session stream passes the native Kimi session ID to the ledger writer and preserves Ptah's turn ID in its existing field. The ledger owns a disk turn when the stable native session identity and the stored turn coverage agree. Older provider-session rows can use the native ID already stored in session metadata. The CLI-lane fallback uses its native session ID when stored as the ledger session ID. See `libs/backend/agent-sdk/src/lib/provider-session/provider-session-turn-stream.ts:259`, `libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.ts:72`, `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts:846`, and `libs/backend/usage-analytics/src/lib/usage-summary.service.ts:269`. | `libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts:634` reads real wire files and writes a production provider-session contribution via the SQLite sink. Distinct Ptah, native session, native prompt, and turn IDs verify that tokens, cost, and message count appear once. The test covers legacy metadata, a separate prompt in the same session without a wire prompt ID, and a nonbillable marker. `libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.spec.ts:1713` checks the live writer's native ID. |
| Medium — Kimi dedupe ignores the summary window | Both the disk timestamp and the contributing ledger row must be in the half-open summary window. The probe rejects a non-increasing window. See `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts:846` and `libs/backend/usage-analytics/src/lib/usage-summary.service.ts:273`. | The regression at `libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts:634` places the ledger completion exactly at the exclusive upper bound and verifies that disk tokens and cost survive. |
| Medium — Foreign worktree rows consume the workspace valuation budget | Workspace valuation selects only that workspace's rows. Repository totals separately value foreign rows with their own 20,000-row cap per repository. See `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts:808` and `libs/backend/usage-analytics/src/lib/usage-summary.service.ts:116` and `:218`. | `libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts:592` confirms that a newer foreign row is excluded from the workspace candidates and its estimate is still included in the repository total. |
| Medium — Cache creation drops the D11 Kimi estimate | Price input, output, and cache reads at the K2.7 Code rate. Include cache creation in cost when the catalog supplies a rate. Preserve its token count and omit only its cost when the rate is absent. Provider-session pricing records partial coverage and a covered-by-subscription estimate in that case. See `libs/backend/usage-analytics/src/lib/usage-pricing.service.ts:43` and `libs/shared/src/lib/utils/pricing.utils.ts:529`. | `libs/backend/usage-analytics/src/lib/sources/kimi.source.spec.ts:164` and `libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.spec.ts:171` exercise nonzero cache creation for D11 aliases. |
| Low — Unbounded state.json read | Stat the file and cap the stream even if it grows during the read. An oversized state file marks the source partial and permits the session-index fallback. Oversized wire logs continue to mark the source partial. See `libs/backend/usage-analytics/src/lib/sources/kimi.source.ts:173`. | `libs/backend/usage-analytics/src/lib/sources/kimi.source.spec.ts:181` checks partial status for oversized state and wire files. |
| Low — Duplicate pricing lookup arm | Removed the second `gpt-oss-120b` arm in `libs/shared/src/lib/utils/pricing.utils.ts:273`. | Existing focused shared pricing tests cover lookup. |

All six findings were addressed. Older rows with neither a ledger-native ID nor a recoverable native session binding cannot be reconciled safely and retain their disk usage. Grok pricing was outside this round.

## Focused checks

**1. First run failed to compile three suites after the size-cap constant rename. Two suites and 18 tests passed, three suites failed. Corrected the reference and reran.**

```powershell
npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/sources/kimi.source.spec.ts libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts libs/backend/usage-analytics/src/lib/usage-pricing.service.spec.ts libs/backend/usage-analytics/src/lib/repository-usage.spec.ts libs/backend/usage-analytics/src/lib/review-lane-spend.spec.ts
```

**2. Five suites and 73 tests passed, zero failed. The run preceded the addition of the legacy metadata case.**

```powershell
npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/sources/kimi.source.spec.ts libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts libs/backend/usage-analytics/src/lib/usage-pricing.service.spec.ts libs/backend/usage-analytics/src/lib/repository-usage.spec.ts libs/backend/usage-analytics/src/lib/review-lane-spend.spec.ts
```

**3. Three suites and 158 tests passed, zero failed.**

```powershell
npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.spec.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.spec.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.spec.ts
```

**4. One suite and 61 tests passed, zero failed.**

```powershell
npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts
```

**5. Three suites and 349 tests passed, zero failed.**

```powershell
npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/utils/pricing.utils.spec.ts libs/shared/src/lib/utils/pricing-review-regressions.spec.ts libs/shared/src/lib/utils/pricing-coverage.spec.ts
```

**6. Passed with zero errors and two warnings (`max-lines` and `no-useless-assignment`).**

```powershell
npx eslint libs/backend/agent-sdk/src/index.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-turn-stream.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.spec.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts libs/backend/usage-analytics/src/lib/usage-summary.service.ts libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts libs/backend/usage-analytics/src/lib/usage-pricing.service.ts libs/backend/usage-analytics/src/lib/sources/kimi.source.ts libs/backend/usage-analytics/src/lib/sources/kimi.source.spec.ts libs/shared/src/lib/utils/pricing.utils.ts
```

**7. Passed with zero diagnostics.**

```powershell
npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.spec.json
```

**8. Passed with zero diagnostics.**

```powershell
npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.spec.json
```

**9. Passed with zero diagnostics.**

```powershell
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json
```

**10. Passed with zero diagnostics.**

```powershell
npx tsc --noEmit --project libs/shared/tsconfig.spec.json
```

**11. Failed with exit 134 after exhausting the default Node heap. The run ended before reporting TypeScript diagnostics.**

```powershell
npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
```

**12. Passed with zero diagnostics.**

```powershell
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
```

**13. Passed with zero diagnostics.**

```powershell
npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json
```

**14. Passed with zero diagnostics.**

```powershell
npx tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json
```

**15. Five suites and 74 tests passed, zero failed, including the legacy metadata case.**

```powershell
npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/sources/kimi.source.spec.ts libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts libs/backend/usage-analytics/src/lib/usage-pricing.service.spec.ts libs/backend/usage-analytics/src/lib/repository-usage.spec.ts libs/backend/usage-analytics/src/lib/review-lane-spend.spec.ts
```

**16. One suite and 61 tests passed, zero failed.**

```powershell
npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts
```

**17. Passed with zero errors and two warnings (`max-lines` and `no-useless-assignment`).**

```powershell
npx eslint libs/backend/agent-sdk/src/index.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-turn-stream.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.spec.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts libs/backend/usage-analytics/src/lib/usage-summary.service.ts libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts libs/backend/usage-analytics/src/lib/usage-pricing.service.ts libs/backend/usage-analytics/src/lib/sources/kimi.source.ts libs/backend/usage-analytics/src/lib/sources/kimi.source.spec.ts libs/shared/src/lib/utils/pricing.utils.ts
```

**18. Passed with zero diagnostics.**

```powershell
npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.spec.json
```

**19. Passed with zero diagnostics.**

```powershell
npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.spec.json
```

**20. Passed with zero diagnostics after raising the Node heap limit to 4 GB.**

```powershell
$env:NODE_OPTIONS = '--max-old-space-size=4096'
npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
```

**21. Renderer typecheck passed with zero diagnostics.**

```powershell
$env:NODE_OPTIONS = '--max-old-space-size=4096'
npx tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json
```

