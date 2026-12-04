# Batches — TASK_2026_2383_9d2e

Source: implementation-plan.md (Gate 2 APPROVED). Executor for every batch: codex CLI lane (user pin).
Lanes: focused jest/tsc/eslint only, no `npm run verify`/`nx`, no git writes. Max 2 lanes in flight; waves are file-disjoint.
Plan = `.ptah/specs/TASK_2026_2383_9d2e/implementation-plan.md`; Design = `design-spec.md` (same folder).

| Batch | Wave | Project(s) | Plan component | Write set | Depends on | State |
|---|---|---|---|---|---|---|
| A1 | 1 | review-contracts, review-core | 1 + 2 | `libs/backend/review-contracts/src/lib/review-run.schema.ts`, `src/index.ts`, `src/lib/review-contracts.spec.ts`; `libs/backend/review-core/src/lib/lanes/review-stop-cause.ts` (+`.spec.ts`), `lanes/review-lane-selection.ts` | — | LANE DONE (focused checks pass; edits read; inner-loop verify pending, runs with A2) |
| B1 | 1 | review-runs-ui | 5 (metrics, tier) + 7 | `components/detail/review-run-metrics.ts` (+spec), `components/review-pane-tier.ts`, `components/review-runs-page.component.ts` (+spec) | — (existing contract fields only) | LANE DONE after one resume (focused checks pass; edits read; inner-loop verify pending) |
| A2 | 2 | review-core | 3 + 4 | `persistence/review-status-sync-read.ts` (+spec), `persistence/review-query.repository.ts` (+spec), `persistence/sqlite-review.repository.ts` (export only) | A1 | ACCEPTED (coordinator ran reader+classifier specs: 43 pass; SQLite-backed query spec CI-only, O21) |
| B2 | 2 | review-runs-ui | 5 (causes, labels, model note) | `components/detail/review-cause-presentation.ts` (+spec), `detail/review-failure-labels.ts`, `components/review-stage-lane.ts` (+spec), `components/review-failure-display.spec.ts` | A1 | ACCEPTED (O24) |
| B3 | 3 | review-runs-ui | 6 (first half) | `detail/review-run-header.component.ts`, `detail/review-failure-callout.component.ts`, `detail/review-cause-summary.component.ts` (+spec), `detail/review-status-sync.component.ts` (+spec) | B2 | ACCEPTED (O26) |
| B4 | 4 | review-runs-ui | 6 (second half) | `detail/review-run-summary.component.ts`, optional `detail/review-run-charts.component.ts`, `detail/review-stage-card.component.ts`, `detail/review-lane-card.component.ts`, REWRITE `components/review-run-detail.component.ts`, `components/review-run-detail.component.spec.ts` | B1, B3 | ACCEPTED with coordinator fixes (O27) |

Acceptance per batch (orchestrator): read the lane's edited files; after each wave run
`npm run verify -- --related -p <projects>` and `npm run verify -- -t lint,typecheck -p <projects>` (logs in `.ptah/tmp/`);
after B3/B4 also `npm run verify -- -t typecheck-templates -p ptah-extension-webview`.
Then one kimi code-logic review on the combined diff.

Carry into every renderer brief: bind heading levels numerically (`[headingLevel]="3"`), per design-spec-review.md F1.
