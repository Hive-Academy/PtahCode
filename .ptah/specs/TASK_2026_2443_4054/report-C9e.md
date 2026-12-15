# C9e · Electron provider drawer review · #1732 / PR #1791

All renderer edits are under `libs/frontend/chat/src/lib/settings/providers/`. No host, core, global theme or audit baseline edits were needed.

## Findings

1. **M1** — In `connection-drawer/codex-api-key-block.component.ts`, a usable AuthStateService Codex home and key snapshot renders immediately during refresh. The input accepts a draft while command actions wait for refresh. Unknown snapshots remain closed. Failed reads show retry. The editor clears a draft if the refreshed state no longer supports it. The matching spec exercises missing, saved, unknown and failed reads, draft retention and the pending command guard.
2. **M2** — The same block now uses the Gemini editor's positioned span around the eye inside the relative field wrapper. Its spec verifies the wrapper, accessibility label and password visibility changes using DOM assertions.
3. **M3** — `connection-drawer/models-tiers-tab.component.ts` adapts the existing loader only inside this drawer. It formats structured failures and saved-list notices using CONNECTION_DISPLAY_NAMES and the Credentials tab for both native API connections. The loader receives the original ID. No credential or provider fallback was added. The matching spec renders all three tiers for each API connection and checks the text and request IDs.
4. **Used by** — `connection-drawer/overview-tab.component.ts` has no workspace name input. The heading now reads “Used by”. The matching spec checks the rendered heading.
5. **Cross-link spacing** — `sibling-key-hint.component.ts` keeps a space inside the sentence span and adds a token-sized margin for the pointer. The existing sibling hint suite checks exact copy for both families. The Credentials spec also checks the rendered separator and margin.
6. **Link consistency** — `connection-drawer/credentials-tab.component.ts` uses the same unpadded link buttons as the overview and subscription pointers. The Gemini help and sibling actions have a wrapping row. The matching spec checks both link variants, padding, spacing and navigation.
7. **Disabled Save contrast** — Left unchanged under the local-class condition. The primary and ghost controls use the shared ptahButton styling in `libs/frontend/ui/src/lib/button/ptah-button.css`. Neither key editor supplies a local disabled contrast class.

## Coordinator spacing extension

Replaced over-budget spacing with equivalent Ptah token values in `connection-detail-drawer.component.ts`, `connection-drawer/codex-api-key-block.component.ts`, `connection-drawer/codex-sign-in-block.component.ts`, `connection-drawer/overview-tab.component.ts`, `provider-connection-card.component.ts`, `providers-settings.component.ts` and `sibling-key-hint.component.ts`. The new Credentials row also uses the control gap token. No baseline update.

## Final focused checks

- Jest exited 0. All 153 tests in 5 suites passed, 0 snapshots.
- TypeScript exited 0 with no diagnostics.
- ESLint exited 0 with 0 errors and 1 existing max-lines warning in providers-settings.component.ts at 721:1 (1835 lines, limit 700).
- UI class audit exited 0. Raw spacing went from 20 counts over baseline on the first run to 0 over baseline, 469 tokens across 32 files.

```sh
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/models-tiers-tab.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.spec.ts libs/frontend/chat/src/lib/settings/providers/sibling-key-hint.component.spec.ts
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx eslint libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/models-tiers-tab.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/models-tiers-tab.component.spec.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.spec.ts libs/frontend/chat/src/lib/settings/providers/sibling-key-hint.component.ts libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.ts libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts
npx ts-node --transpile-only tools/ui-class-audit/check-ui-classes.ts
```

Inspected the supplied Electron screenshots for findings 1–7, including both overview themes and the settled comparison editors. Post-change verification used Angular rendered DOM tests. No new Electron build, timing measurement, screenshot or contrast measurement was performed under the focused-check rules. No live credentials used. No commit or push.

