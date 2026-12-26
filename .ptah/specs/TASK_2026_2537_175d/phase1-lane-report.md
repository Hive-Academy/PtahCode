# TASK_2026_2537_175d · Phase 1

## Files written

- Added `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-bars.component.ts`
- Added `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-bars.component.spec.ts`
- Added two mapping cases to `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-presentation.spec.ts`
- Added `.ptah/specs/TASK_2026_2537_175d/phase1-lane-report.md`

## Design

The standalone OnPush component remains unwired. No exports or existing views changed.
The provider header is the single disclosure. Its stable ID reference points to a mounted
detail panel that uses `hidden`. Escape closes the panel and focuses that provider's button.
The expansion key matches the dials and falls back to local state when rendered alone.

Each list item has screen-reader text and four decorative columns. Ten segments use
`filledSegments` directly. Unconfirmed readings outline every segment and retain a 45%
fill on lit segments. The reason line follows the ledger's usage-row deduplication rule.

## Focused checks

- PASS · 3 suites, 77 tests, 0 failures, 0 snapshots
  `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-bars.component.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-presentation.spec.ts`
- PASS · 0 errors
  `npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json`
- FAIL · exit 2, 21 errors in 11 files, 0 in the write set. Repeated to confirm the count.
  `npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.spec.json`
  Unrelated chat-ui specs account for 10 errors across 8 files. Core's mock RPC service
  accounts for 4 type errors. Two shared files account for 7 BigInt target errors.
- PASS · exit 0, 3 files, 0 lint errors, 3 module-boundary skip notices
  `npx eslint libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-bars.component.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-bars.component.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-presentation.spec.ts`

## Uncertainties

- ESLint skipped `@nx/enforce-module-boundaries` because the project graph was uncached.
- No visual run in this phase. Dashed outlines at narrow Electron sidebar widths and
  contrast across themes still need visual review when the component is wired.
