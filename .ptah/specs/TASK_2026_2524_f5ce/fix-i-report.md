# Fix I

Implemented findings 2, 5 and 6. All three permitted checks passed.

## Changes and coverage

- **2** The preview iterates snapshot.owners. CHIP_PROVIDERS contains only grok, which must render a visible provider-limit-chip. Each other fixture provider (codex, anthropic, codex-api, gemini-api) must render a visible plan-limit-card inside its provider-limit-card. Both branches scope by provider.
- **5** cardNotice excludes spend using the existing exported SPEND_TILE_PREFIX. reasonOf reads the notice directly. A hasSpendTile flag prevents the empty-card fallback from claiming limits are untracked when the meter is present. The API dial regression checks the meter, hit, cooldown, absence of spend text and absence of doubled punctuation.
- **6** Missing API keys take priority over route failures even without a supplied notice. Cause deduplication now checks the usage-only body alongside the existing supplied-text and missing-key guards. Tests cover the missing key and usage-only reasons with and without a cooldown.

## Exact checks

The first Jest run had four failures. Three exposed the spend-only fallback and one expected a duplicate usage-only reason. After correcting the fallback and the row expectation, the final results were as follows.

### Jest passed all 153 tests in 4 suites

```sh
npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-presentation.spec.ts
```

Exit code 0.

### Chat UI type-check passed with no diagnostics

```sh
npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json
```

Exit code 0.

### ESLint passed on all seven changed TypeScript files

```sh
npx eslint libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limit-presentation.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/provider-limit-card-vm.spec.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts apps/ptah-electron-e2e/src/design-preview/plan-limits-cards.shot.ts libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.spec.ts
```

Exit code 0.

## Limits

The preview shot was linted. E2E and rendered preview checks were excluded by the task. The requested angular-developer skill was unavailable in the worktree and local CLI skill directories. Consulted angular-frontend-patterns and ui-ux-designer.
