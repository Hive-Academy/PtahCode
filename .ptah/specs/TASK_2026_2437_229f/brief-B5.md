# Brief B5 — renderer and apps

Read first: `lane-rules.md`, `implementation-plan.md` sections 1, 4, 5, 8, 9; `survey-B-consumers.md` (sections 0, 4, 5, 7). B1 added `libs/shared/src/lib/providers/claude-connection-ids.ts` (`CLAUDE_CLI_PROVIDER_ID`, `toCatalogueProviderId`, `isClaudeConnectionProviderId`, `claudeConnectionProviderId`, `sameStoredProvider`, `reconcileStoredProviderId`; from `@ptah-extension/shared`). `planOwnerProviderId('claude-cli')` now returns `anthropic`. Do not edit libs/shared. The host `ActiveProviderResolver` will return `claude-cli` for the Claude CLI login (so `auth:getAuthStatus.anthropicProviderId` carries it).
Report path: `.ptah/specs/TASK_2026_2437_229f/report-B5.md`.

Write set: `libs/frontend/**`, `apps/**`. Electron renderer first (`apps/ptah-extension-webview`, `libs/frontend/*`). Read-only: libs/backend, libs/shared.

## Do
1. `AuthStateService` (`libs/frontend/core/.../auth-state.service.ts` ~:389-393, 517, 710): `activeProviderId` / `effectiveProviderId` return `CLAUDE_CLI_PROVIDER_ID` for `claudeCli` and `anthropic` for `apiKey` (via `claudeConnectionProviderId`). Check ~:1282 (`_selectedProviderId` seed from `anthropicProviderId`) and ~:1329 (plan-limit load with `providerId: activeProviderId()`): plan-limit views already group through `planOwnerProviderId`; verify and add a test that a CLI login still matches `anthropic` quota owners.
2. `message-sender.service.ts` (~:385-398) `sessionProviderDiffers`: use `sameStoredProvider(tab.providerId, activeProviderId())` (old tabs carry `anthropic`, new CLI sessions carry `claude-cli`). Any other renderer test of "stored/tab provider vs active provider" (search `providerId` comparisons in `libs/frontend/chat`, `tab-persistence`, carry-over UI) uses the same helper; live-pin checks stay strict.
3. `providers-settings-state.service.ts` (~:157-165 `setupModelData` collapses both old spellings; ~:302 `activeProviderId` from `driverProviderId`; ~:725-752 `connections()`): make the two active-provider signals agree for the CLI login (`claude-cli`); remove the dead `NATIVE_ANTHROPIC_IDS` entry in `providers-connection-setup.service.ts` (~:634) only if truly dead. Keep recovery of old stored values working.
4. Default-account label and branding: `session-list-row.component.ts` (~:52, 397-403) Claude-family check (`isClaudeConnectionProviderId`) for the "Default" label; `command-center-start.component.ts` (~:252-257, ~:150), `command-center-projection.source.ts` (~:144) subagent branding follows the parent connection when known, `claude-cli` otherwise. Tests for both row formats (`anthropic` and `claude-cli`).
5. Raw display of `ModelPair.provider` (`onboarding-run-pill.service.ts` ~:20, `skill-review-summary.component.ts` ~:135, `stack-coverage.ts` ~:425): CLI users now see `claude-cli`; use an existing display-name helper if one exists, else leave the raw id and report it.
6. Update every renderer spec that pins `anthropic` for a CLI login. If you change an Angular template, say so in the report (the coordinator runs `typecheck-templates`).

## Checks (lane-only)
`npx jest --config <lib>/jest.config.ts --runInBand --coverage=false --runTestsByPath <spec files>` per lib; `npx tsc --noEmit --project <lib>/tsconfig.lib.json` and `tsconfig.spec.json`; `npx eslint <changed files>`.
