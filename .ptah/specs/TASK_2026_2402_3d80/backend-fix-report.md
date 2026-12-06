# Backend usage fixes

## Results by item

| Item | Root cause and change | Regression coverage |
|---|---|---|
| 1. Grok sidebar | ACP omitted Grok’s cache and tick fields during validation. Per-call input is already uncached, while turn input includes cache reads and creation. Both shapes now produce disjoint buckets. Provider USD survives the lane fold and missing cache metadata no longer invalidates a reported price. The live turn corresponds to 19,254 uncached input + 1,664 cached + 27 output and $0.0391692. | Grok ACP profile, ACP runtime, provider-session lane handle and session stats repository |
| 2. Grok Analytics | Disk reads and ledger rows previously both entered the summary. A workspace-, period- and native-session-scoped ledger query suppresses overlapping runs. Ledger writes, summary reads and disk facts use `grok-4.5`. | Grok disk source, usage summary and session stats repository |
| 3. Kimi chat | ACP forwarded session-level usage without billing it to the completed turn. Current native captures also include context-only notifications. On completion the runtime chooses response usage, the latest complete notification, or a bounded append from the native session’s wire log. A reported USD amount fills a missing cost. Model attribution uses the selected model or observed native model. Analytics and ACP parse the same native records. Deduplication checks when Kimi recorded usage, since the disk completion marker can follow the ledger’s coverage end. | ACP runtime and provider runtime, Kimi disk source, usage summary. Read-only replay of the recorded native turns yielded 68,126 tokens. |
| 4. Cost basis | Capture and SQLite retained cost authority but lost the billing basis. The live and replay paths now persist basis, migration S0011 derives it for old subscription estimates, restored sessions retain it, and summaries group on it. Model costs show “Covered by subscription (API-rate estimate)”. A mixed model row identifies its covered portion. | Provider usage capture, usage cursor, session stats repository, usage summary, KPI strip, model table rows |
| 5. Pricing | Different catalog lookup and valuation paths gave the sidebar and Analytics different answers. For these subscription providers both now use the shared, hydrated pricing table, with bundled rates available offline. Lookup handles model aliases, dated snapshots, effort suffixes and context tiers. A stored known price remains authoritative. Complete historical token rows with no price remain eligible for valuation. | Provider usage ledger, usage pricing service, usage summary |
| 6. Antigravity quota | The reader treated a disabled bucket’s remaining fraction as available capacity. It now propagates `disabled: true` on the specific pool/window, without a fabricated percentage or reset. New readings and restored quota state preserve the distinction. | Antigravity parser and plan-limit ledger |
| 7. Kimi quota | `monthTotal` and `monthCode` can carry the same ratio and reset. The reader collapses matching readings and retains the distinct Code allowance when either differs. A newer full reading clears a stale duplicate from the quota ledger. | Kimi CLI usage reader and plan usage service |

## Verification

**965 tests passed across 21 focused suites, with zero failures in the final runs.**

- `npx jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts libs/backend/acp-runtime/src/lib/profiles/grok-acp-profile.spec.ts libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.spec.ts` — 156 passed, 0 failed.
- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.spec.ts` — 102 passed, 0 failed.
- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/quota/readers/antigravity-usage.parser.spec.ts libs/backend/auth-providers/src/lib/quota/readers/kimi-cli-usage.source.spec.ts` — 64 passed, 0 failed.
- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.service.spec.ts` — 149 passed, 0 failed.
- `npx jest --config libs/frontend/dashboard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-table-rows.spec.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-kpi-strip.component.spec.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-summary.view-model.spec.ts` — 52 passed, 0 failed.
- `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/sources/grok.source.spec.ts libs/backend/usage-analytics/src/lib/sources/kimi.source.spec.ts libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts libs/backend/usage-analytics/src/lib/usage-pricing.service.spec.ts` — 79 passed, 0 failed.
- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.spec.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.spec.ts` — 95 passed, 0 failed.
- `npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts` — 74 passed, 0 failed.
- `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/utils/pricing.utils.spec.ts` — 192 passed, 0 failed.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/usage-reconciliation-composition.spec.ts` — 2 passed, 0 failed.

The initial Analytics run had 78 passes and one failure. The test registered only the qualified key for a hydrated model. It now mirrors OpenRouter, which also registers the native spelling. The full Analytics rerun passed all 79 tests. A SQLite rerun temporarily stopped at compilation in the concurrent plan-limit UI barrel (two suites, zero tests executed). Both suites passed after the barrel export was corrected.

The earlier two-spec ACP run passed 98 tests before the native Kimi fallback was added. The initial SDK run passed 94 tests before the dated-model regression was added. Repeated runs are excluded from the total.

- `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json` — passed, 0 diagnostics.
- `npx tsc --noEmit --project libs/backend/acp-runtime/tsconfig.lib.json` — passed, 0 diagnostics.
- Ptah TypeScript diagnostics for the CLI provider-session lane-handle spec — clean, 0 errors and 0 warnings on retry after the initial diagnostics timeout.

- `npx eslint libs/backend/acp-runtime/src/lib/acp-session-helpers.ts libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts libs/backend/acp-runtime/src/lib/acp-session-runtime.ts libs/backend/acp-runtime/src/lib/profiles/grok-acp-profile.spec.ts libs/backend/acp-runtime/src/lib/profiles/grok-acp-profile.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.spec.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.ts libs/backend/agent-sdk/src/lib/session-metadata-store.ts libs/backend/agent-sdk/src/lib/session-stats/session-usage-sink.ts libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.persistence.ts libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.rules.ts libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.service.spec.ts libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.service.ts libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts libs/backend/auth-providers/src/lib/quota/readers/antigravity-usage.parser.spec.ts libs/backend/auth-providers/src/lib/quota/readers/antigravity-usage.parser.ts libs/backend/auth-providers/src/lib/quota/readers/kimi-cli-usage.source.spec.ts libs/backend/auth-providers/src/lib/quota/readers/kimi-cli-usage.source.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts libs/backend/persistence-sqlite/src/lib/session-store/session-store-migrations.ts libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.ts libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.ts libs/backend/platform-core/src/interfaces/session-usage-sink.interface.ts libs/backend/provider-session-contracts/src/index.ts libs/backend/usage-analytics/src/lib/sources/grok.source.spec.ts libs/backend/usage-analytics/src/lib/sources/grok.source.ts libs/backend/usage-analytics/src/lib/sources/kimi.source.ts libs/backend/usage-analytics/src/lib/usage-pricing.service.spec.ts libs/backend/usage-analytics/src/lib/usage-pricing.service.ts libs/backend/usage-analytics/src/lib/usage-source.types.ts libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts libs/backend/usage-analytics/src/lib/usage-summary.service.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-breakdown-table.component.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-kpi-strip.component.spec.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-kpi-strip.component.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-summary-fold.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-summary.view-model.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-table-rows.spec.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-table-rows.ts libs/shared/src/lib/providers/index.ts libs/shared/src/lib/providers/usage-attribution.ts libs/shared/src/lib/types/plan-limit.types.ts libs/shared/src/lib/types/rpc/rpc-analytics.types.ts libs/backend/acp-runtime/src/lib/kimi-native-turn-usage.ts libs/backend/provider-session-contracts/src/lib/kimi-wire-usage.ts libs/shared/src/lib/utils/pricing.utils.spec.ts libs/shared/src/lib/utils/pricing.utils.ts libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.spec.ts` — exit 0, 0 errors and 7 warnings (three file-length warnings, two non-null assertions, one unused variable and one unused assignment). Earlier lint runs covered the Grok subset (0 errors, 0 warnings) and the then-changed file set (0 errors, 9 warnings).


## Changed files

- `.ptah/specs/TASK_2026_2402_3d80/backend-fix-report.md` (1–7)
- `libs/backend/acp-runtime/src/lib/acp-session-helpers.ts` (1)
- `libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts` (1, 3)
- `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts` (1, 3)
- `libs/backend/acp-runtime/src/lib/kimi-native-turn-usage.ts` (3)
- `libs/backend/acp-runtime/src/lib/profiles/grok-acp-profile.spec.ts` (1)
- `libs/backend/acp-runtime/src/lib/profiles/grok-acp-profile.ts` (1)
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.spec.ts` (4)
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.ts` (4)
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.spec.ts` (4, 5)
- `libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.ts` (4, 5)
- `libs/backend/agent-sdk/src/lib/session-metadata-store.ts` (4)
- `libs/backend/agent-sdk/src/lib/session-stats/session-usage-sink.ts` (4)
- `libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.persistence.ts` (6, 7)
- `libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.rules.ts` (6, 7)
- `libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.service.spec.ts` (6, 7)
- `libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.service.ts` (6, 7)
- `libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts` (7)
- `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts` (7)
- `libs/backend/auth-providers/src/lib/quota/readers/antigravity-usage.parser.spec.ts` (6)
- `libs/backend/auth-providers/src/lib/quota/readers/antigravity-usage.parser.ts` (6)
- `libs/backend/auth-providers/src/lib/quota/readers/kimi-cli-usage.source.spec.ts` (7)
- `libs/backend/auth-providers/src/lib/quota/readers/kimi-cli-usage.source.ts` (7)
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/provider-session-lane-handle.spec.ts` (1)
- `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts` (1–5)
- `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts` (1–5)
- `libs/backend/persistence-sqlite/src/lib/session-store/session-store-migrations.ts` (4)
- `libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.ts` (4)
- `libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts` (4)
- `libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.ts` (4)
- `libs/backend/platform-core/src/interfaces/session-usage-sink.interface.ts` (4)
- `libs/backend/provider-session-contracts/src/index.ts` (3)
- `libs/backend/provider-session-contracts/src/lib/kimi-wire-usage.ts` (3)
- `libs/backend/usage-analytics/src/lib/sources/grok.source.spec.ts` (2)
- `libs/backend/usage-analytics/src/lib/sources/grok.source.ts` (2)
- `libs/backend/usage-analytics/src/lib/sources/kimi.source.ts` (3)
- `libs/backend/usage-analytics/src/lib/usage-pricing.service.spec.ts` (5)
- `libs/backend/usage-analytics/src/lib/usage-pricing.service.ts` (5)
- `libs/backend/usage-analytics/src/lib/usage-source.types.ts` (3)
- `libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts` (2–5)
- `libs/backend/usage-analytics/src/lib/usage-summary.service.ts` (2–5)
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-breakdown-table.component.ts` (4)
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-kpi-strip.component.spec.ts` (4)
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-kpi-strip.component.ts` (4)
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-summary-fold.ts` (4)
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-summary.view-model.ts` (4)
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-table-rows.spec.ts` (4)
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-table-rows.ts` (4)
- `libs/shared/src/lib/providers/index.ts` (2)
- `libs/shared/src/lib/providers/usage-attribution.ts` (2)
- `libs/shared/src/lib/types/plan-limit.types.ts` (6)
- `libs/shared/src/lib/types/rpc/rpc-analytics.types.ts` (4)
- `libs/shared/src/lib/utils/pricing.utils.spec.ts` (5)
- `libs/shared/src/lib/utils/pricing.utils.ts` (5)

## Scope and limits

Kimi’s native fallback accepts one completed turn in the matching native session and reads at most 4 MiB of newly appended wire data. Ambiguous, incomplete or oversized appends leave usage unavailable.

No fresh Electron run or rendered screenshot was taken. The task prohibited building or launching the dev app. No commit, push or PR. The parallel plan-limits UI changes belong to the other lane. Kimi session resume, the Settings model list and Analytics session labels are outside scope.
