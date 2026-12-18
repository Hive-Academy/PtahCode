# Batches — TASK_2026_2530_1ca5

Source: research-report.md (codex 903dfbbc). Root cause verified by orchestrator:
`review-lane-gateway.ts:239` passes `cli: lane.cli` ('ptah-cli') with ptahCliId → manager
`doSpawn` detects literal CLI `ptah-cli` → "ptah-cli CLI is not installed" (`agent-process-manager.service.ts:940`).

## Batch A — Electron gateway: launch Ptah CLI profiles through the SDK registry (report item 1, 5a)
- Write set: apps/ptah-electron/src/services/review/review-lane-gateway.ts, review-lane-gateway.spec.ts,
  and DI wiring only if needed (apps/ptah-electron/src/di/* registration for the gateway).
- Status: PENDING

## Batch B — review-core: budget refund on non-start, attempt-level exclusion, balanced lens spread, precise stop causes (report items 2-4, 5b)
- Write set: libs/backend/review-core/src/lib/lanes/{review-lane-admission.service.ts, review-lane.runner.ts,
  review-lane-attempt.ts, review-lane-selection.ts, review-stop-cause.ts} + specs,
  libs/backend/review-core/src/lib/stages/lens-stage.runner.spec.ts,
  libs/backend/review-contracts/src/lib/review-run.schema.ts,
  libs/frontend/review-runs-ui/src/lib/components/detail/review-cause-presentation.ts (+ spec).
- Status: PENDING

Disjoint write sets → run in parallel.
