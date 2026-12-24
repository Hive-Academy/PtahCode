# TASK_2026_2537_175d · Phase 3 lane report

## Outcome

Dials and Bars share compact window and account detail rows. All focused checks passed.

## Changed files

- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-presentation.ts`
- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts`
- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.types.ts`
- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-dials.component.ts`
- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-ledger.component.ts`
- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-details.component.ts`
- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-presentation.spec.ts`
- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-ledger.component.spec.ts`
- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts`
- `libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts`
- `apps/ptah-electron-e2e/src/design-preview/plan-limits-cards.fixtures.ts`
- `apps/ptah-electron-e2e/src/design-preview/plan-limits-cards.shot.ts`
- `apps/ptah-electron-e2e/src/design-preview/plan-limits-rail.shot.ts`
- `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts`
- `.ptah/specs/TASK_2026_2537_175d/phase3-lane-report.md`

## Design decisions

- Removed both provider span rules, including the expanded state. Family captions sit above centered dial pairs. Two 30px rings plus one space-1 gap (0.25rem) fit inside the 200px cap by CSS sizing.
- Kept the Dials disclosure target mounted with hidden and scoped the rail visibility assertions to the session panel.
- Used one standalone OnPush component with CSS subgrid for common columns. At 180px of available detail width or less the reset and source move below the reading. At 135px or less a Dials bar uses its own line.
- Dials uses ten segments and the existing fill counts. Five data-state inks include dashed unconfirmed segments with retained fill. Bars keeps its face bar and omits the second bar.
- The visible window name drops only a matching leading family and separator. The face tooltip and accessible name retain their wording, including any family text already in the original name. Each stat row exposes one screen-reader text node.
- Owner rows use the inspector projection to resolve groups and compact reset times. The tile reset line is a fallback for a known reset without a short format. Unknown resets stay blank. Kept notes and filtered only matching window group and label pairs.
- Preserved usage, reason and extra-tile content. Added the unofficial Antigravity subscription preview with two groups and 72/1/0/0 percent. Retained the snapshot helper names for other callers. Both preview readers use PREVIEW_STATE_OWNERS.
- Used the workspace ui-ux-designer and angular-frontend-patterns skills.

## Verification

Final run in order, one check at a time. The same commands also passed on the first run.

Jest passed 7/7 suites and 212/212 tests, 0 snapshots.

```sh
npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-presentation.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-ledger.component.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-view.store.spec.ts
```

Chat UI library type check passed with 0 errors.

```sh
npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json
```

Electron preview project type check passed with 0 errors.

```sh
npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.spec.json
```

ESLint passed for 14 TypeScript files with 0 errors and 0 warnings.

```sh
npx eslint libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-presentation.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.types.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-dials.component.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-ledger.component.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-details.component.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-presentation.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-ledger.component.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.spec.ts apps/ptah-electron-e2e/src/design-preview/plan-limits-cards.fixtures.ts apps/ptah-electron-e2e/src/design-preview/plan-limits-cards.shot.ts apps/ptah-electron-e2e/src/design-preview/plan-limits-rail.shot.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts
```

## UNCERTAIN

The coordinator owns Electron capture. Actual track spacing, text wrapping and segment contrast in both themes remain visually unverified. DOM tests cover family grouping, four window rows, lit segment counts, disclosure targets and accessible structure.
