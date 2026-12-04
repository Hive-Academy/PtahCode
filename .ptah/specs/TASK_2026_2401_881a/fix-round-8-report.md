# Round 8 implementation report

Implemented on uncommitted worktree HEAD `7121259b31`. The Angular template changed. The repository card keeps recorded tokens, known cost and worktree paths. It drops the workspace percentage, denominator and progress bar.

## Fixes and regression coverage

| Fix | Implementation | Regression coverage |
| --- | --- | --- |
| Independent stored valuation and bounded catalog pricing | `libs/backend/usage-analytics/src/lib/usage-summary.service.ts:126` caps candidates once and prices known models first. The legacy Codex lookup gets a separate 1.5-second budget under the parent RPC signal. `libs/backend/usage-analytics/src/lib/usage-pricing.service.ts:24` allows 500 ms for a catalog lookup. A timeout falls back to bundled pricing and skips further catalog waits in that summary. Prompt catalog responses remain eligible throughout a healthy summary. | `libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts:650` verifies known pricing and enrichment while the disk spend scan is pending. `libs/backend/usage-analytics/src/lib/usage-pricing.service.spec.ts:50` uses a stalled catalog to test the bundled result for three Antigravity model spellings with cache reads, and checks that the summary does not start another catalog lookup after the deadline. |
| Legacy Codex attribution | `libs/backend/usage-analytics/src/lib/sources/codex.source.ts:27` searches rollout filenames for selected ledger native IDs and requires an exact `session_meta.payload.id` match before recording model evidence. The metadata path accepts foreign CWDs because the ledger established workspace membership. Conflicting or missing evidence stays unattributed. The separate disk spend path retains the workspace filter and ledger dedupe. | `libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts:613` uses real synthetic rollout files for a matching foreign-CWD ID, a filename with a different metadata ID, a conflicting rollout and a missing rollout. It checks one priced ledger contribution and no added disk spend. |
| Valuation partial reasons | `libs/backend/usage-analytics/src/lib/usage-summary.service.ts:124` tracks the active step and its cap, timeout or error. `libs/backend/usage-analytics/src/lib/usage-summary.service.ts:233` includes the specific reason in ledger status when valuation is incomplete. Disk spend retains its own timeout status. | `libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts:650` checks a partial Codex source alongside completed valuation. The cases at lines 675 and 698 cover a bounded legacy lookup, a workspace cap and a candidate-read error. |
| Repository card scope | `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-summary.view-model.ts:292` keeps repository cost separate from the workspace total. `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.html:179` renders the repository cost and optional valuation reason with no share UI. | `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-summary.view-model.spec.ts:578` and `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.spec.ts:143` use a repository known cost above the workspace known cost. The component test verifies tokens, cost and the reason in the rendered DOM. |
| Foreign worktree partial valuation | `libs/backend/usage-analytics/src/lib/usage-summary.service.ts:249` reports a foreign candidate cap or pricing deadline on the individual repository through optional `valuationPartialReason` in `libs/shared/src/lib/types/rpc/rpc-analytics.types.ts:55`. Workspace valuation still uses its own SQL query and overrides. | `libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts:716` checks both the foreign cap and deadline. It verifies the repository reason, valid workspace pricing and the absence of foreign facts from the workspace summary. |

## Focused checks

| Exact command | Result |
| --- | --- |
| `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts libs/backend/usage-analytics/src/lib/usage-pricing.service.spec.ts libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts` | First implementation pass had 3 suites and 61 tests pass. Final pass had 3 suites and 63 tests pass, with 0 failures. |
| `npx jest --config libs/frontend/dashboard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-summary.view-model.spec.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.spec.ts` | 2 suites and 73 tests passed, with 0 failures. |
| `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.spec.json` | Passed, 0 diagnostics. |
| `npx tsc --noEmit --project libs/frontend/dashboard/tsconfig.spec.json` | Failed, 9 diagnostics outside the changed files. One diagnostic is in `skill-selection-card.spec.ts` for a boolean returned as void, one is in `thoth-status.service.spec.ts` for missing scheduled job fixture fields, and seven are BigInt target diagnostics in `capability-id-codec.ts` and `attention-identity.ts`. |
| `npx eslint libs/backend/usage-analytics/src/lib/sources/codex.source.ts libs/backend/usage-analytics/src/lib/sources/file-facts.ts libs/backend/usage-analytics/src/lib/usage-deadline.ts libs/backend/usage-analytics/src/lib/usage-pricing.service.ts libs/backend/usage-analytics/src/lib/usage-pricing.service.spec.ts libs/backend/usage-analytics/src/lib/usage-summary.service.ts libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.html libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.spec.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-summary.view-model.ts libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-summary.view-model.spec.ts libs/shared/src/lib/types/rpc/rpc-analytics.types.ts` | Passed, exit 0 with 0 errors and 87 warnings. The reported warnings point to unchanged assignments or assertions and existing empty callbacks. |

## Verification limits

All five requested fixes are implemented. The dashboard project-wide spec typecheck remains blocked by the diagnostics above, which are outside this change. The visual reference was the repository card described in the live round-8 report. The Angular component tests checked the rendered DOM. There was no active browser preview, and no Electron build, live snapshot replay or screenshot was run under the focused-check constraint. The external Antigravity history availability message still describes that optional source.

## Files changed

- `libs/backend/usage-analytics/src/lib/sources/codex.source.ts`
- `libs/backend/usage-analytics/src/lib/sources/file-facts.ts`
- `libs/backend/usage-analytics/src/lib/usage-deadline.ts`
- `libs/backend/usage-analytics/src/lib/usage-pricing.service.ts`
- `libs/backend/usage-analytics/src/lib/usage-pricing.service.spec.ts`
- `libs/backend/usage-analytics/src/lib/usage-summary.service.ts`
- `libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts`
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.html`
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.ts`
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.spec.ts`
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-summary.view-model.ts`
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-summary.view-model.spec.ts`
- `libs/shared/src/lib/types/rpc/rpc-analytics.types.ts`
- `.ptah/specs/TASK_2026_2401_881a/fix-round-8-report.md`

The existing untracked diagnosis report was already present when this implementation began.

