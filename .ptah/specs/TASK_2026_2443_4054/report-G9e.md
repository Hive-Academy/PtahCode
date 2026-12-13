# G9e dashboard usage cards · TASK_2026_2443_4054 · #1732

## Changes

- `libs/frontend/dashboard/src/lib/components/provider-account-card/provider-account-grouping.model.ts`
- `libs/frontend/dashboard/src/lib/components/provider-account-card/provider-account-grouping.model.spec.ts`
- `libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts`
- `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts`
- `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.spec.ts`

Grouped by connection and opaque owner key, preferring current readings on duplicate rows. Selection stays on one account. Same-home Codex spend follows the G7d snapshot discriminator, including openai-codex home refs carrying apiKeyUsage. Stale siblings remain visible. API cards show Recorded by Ptah, the usage-only explanation, Today, 7 days and 30 days with requests, tokens and costs, and the Codex home scope. Empty, unpriced, lower-bound and unavailable readings have separate presentations. The single Plan Limits action opens Settings by connection id or retries discovery on failure while preserving chat selection. Tests include sentinel label exclusion and conflicting Antigravity spend. No credential access or changes to chat or core.

## Focused checks

- Before edits, `npx tsc --noEmit --project libs/frontend/dashboard/tsconfig.spec.json` exited 2 with 12 errors.
- `npx jest --config libs/frontend/dashboard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/dashboard/src/lib/components/provider-account-card/provider-account-grouping.model.spec.ts libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.spec.ts` exited 0. Both suites and all 57 tests passed, 0 snapshots.
- `npx tsc --noEmit --project libs/frontend/dashboard/tsconfig.lib.json` exited 0 with no diagnostics.
- After edits, `npx tsc --noEmit --project libs/frontend/dashboard/tsconfig.spec.json` exited 2. All 12 diagnostics matched the baseline byte for byte. No new errors.
- `npx eslint libs/frontend/dashboard/src/lib/components/provider-account-card/provider-account-grouping.model.ts libs/frontend/dashboard/src/lib/components/provider-account-card/provider-account-grouping.model.spec.ts libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.spec.ts` exited 0 with no diagnostics.

Baseline locations

- `libs/frontend/dashboard/src/lib/components/skill-selection-card/skill-selection-card.spec.ts(377,9)` TS2322
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.spec.ts(230,12)` TS2531
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.spec.ts(234,12)` TS2531
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.spec.ts(634,12)` TS2531
- `libs/frontend/dashboard/src/lib/services/thoth-status.service.spec.ts(33,3)` TS2739
- `libs/shared/src/lib/types/capability-id-codec.ts(289,22)` TS2737
- `libs/shared/src/lib/types/capability-id-codec.ts(290,21)` TS2737
- `libs/shared/src/lib/types/messages/attention-identity.ts(20,14)` TS2737
- `libs/shared/src/lib/types/messages/attention-identity.ts(22,55)` TS2737
- `libs/shared/src/lib/types/messages/attention-identity.ts(24,26)` TS2737
- `libs/shared/src/lib/types/messages/attention-identity.ts(24,32)` TS2737
- `libs/shared/src/lib/types/messages/attention-identity.ts(24,39)` TS2737

## Coordinator follow-up

- F8 pricing gap reported to the coordinator. ApiLaneSpend and LaneSpendPeriod provide aggregate costs and token counts without model-level rates or their historical source. Details show Ptah recording and USD per million token units with individual rates unavailable. Showing exact rates and price source requires upstream data outside this write set.
- Coordinator owns Angular template checking and Electron visual review per the brief. Neither ran in this lane. Check the usage table, Retry, Settings navigation and stale sibling labels in Electron. G9f owns store and settings selection. No commit, push, Nx or verify wrapper run.
