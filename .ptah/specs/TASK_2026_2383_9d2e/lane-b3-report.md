# Batch B3 report

Implemented under `libs/frontend/review-runs-ui/src/lib/components/detail/`:

- `review-run-header.component.ts`: `ptah-review-run-header`; required `run`, optional boolean `rerunRunning`, `rerunError`, `hasToken`, `publicationPaused`; outputs `back: void`, `rerun: boolean` (true dry, false live). B4 must open the existing confirmation dialog before executing a false rerun and connect the store state inputs.
- `review-failure-callout.component.ts`: `ptah-review-failure-callout`; required `run`.
- `review-cause-summary.component.ts`: `ptah-review-cause-summary`; required `run`.
- `review-status-sync.component.ts`: `ptah-review-status-sync`; required `run`.
- `review-cause-summary.component.spec.ts`, `review-status-sync.component.spec.ts`.

Test IDs: existing `review-detail-state`, `review-detail-rerun`; new `review-cause-summary`, `review-cause-row-{cause}`, `review-status-sync`.

Checks after implementation:

- Focused Jest: 2 suites passed, 8 tests passed. The initial run failed because the test lacked PTAH_CLOCK; supplied a fake and reran successfully.
- `tsc --noEmit --project libs/frontend/review-runs-ui/tsconfig.lib.json`: exit 0, no output.
- ESLint: exit 0, 0 errors, 15 `explicit-member-accessibility` warnings on component properties.
- Scoped Ptah diagnostics: no diagnostics in requested files; five TS2737 BigInt target errors in shared sibling files.

Design/API notes: countdown format is `compact` (the real API does not have `short`); numeric alert heading uses `[headingLevel]="3"`. Countdown requires the shared `PTAH_CLOCK` provider, present in the main webview app configuration. Cause reset future/past selection is computed when the run input changes; a countdown that expires while the same run remains displayed stops ticking but the static reset text will not switch until the run input changes. Design reference checked: design-spec sections 3–9 and 13; no rendered Electron screenshot was inspected, so visual fidelity remains for visual review. Template compilation beyond the requested library tsc was not run under lane restrictions.

## Decisions

- Header rerun output carries a boolean dry-run flag, with live confirmation owned by the shell. Alternative: own confirmation in the header. Evidence: implementation plan section 6 assigns confirmation to the shell and rerun/back outputs to the header. Reversible by B4 composition.
