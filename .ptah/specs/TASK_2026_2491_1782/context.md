# Context — TASK_2026_2491_1782 (issue #1782)

## Goal

The usage ledger stores aggregate costs only, so the Pricing row in Settings can
show the price source and units but not the per-model rate that applied at the
time of use (D-52 in #1732). Record the applied per-model input/output/cache
rates (with their source and version) on new usage rows, keep old rows valid
with unknown rates, and show the applied rates per model in the Pricing row.

## Where the work lives

- **Ledger (SQLite)**: `libs/backend/persistence-sqlite/src/lib/session-store/`
  (`session_usage_turns` in `sessions.sqlite`, migrations in
  `session-store-migrations.ts`, sink in `sqlite-session-usage-sink.ts`,
  repository in `session-stats-repository.ts`, analytics reads in
  `workspace-usage-queries.ts`).
- **Contract**: `libs/backend/platform-core/src/interfaces/session-usage-sink.interface.ts`
  (`SessionUsageModelDelta`), mirrored by the zod boundary in
  `libs/backend/agent-sdk/src/lib/session-stats/session-usage-sink.ts`.
- **Producers with rate evidence**: `session-stats-owner.service.ts` (SDK owner),
  `provider-session-usage-capture.ts` (provider session),
  `lane-completion-outcome.ts` (CLI lane).
- **Valuation/recompute**: `libs/backend/usage-analytics/src/lib/usage-summary-status.ts`
  (`valueLedgerRows`), rate resolution in `usage-pricing.service.ts`.
- **Spend ledger + Pricing row**: `libs/backend/vscode-core/src/services/lane-spend-ledger.service.ts`
  and its schema, `libs/shared/src/lib/types/rpc-lane-spend.types.ts` (`ApiLaneSpend`),
  `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts`.

## Non-goals

- No visual redesign of the Pricing row; the same details list gains per-model
  lines.
- No change to which rows are billable, to the aggregate cost columns, or to
  provider-reported costs.
- Import/replay collectors have no rate evidence; their rows stay "rates
  unknown", which is the old-row behaviour.
