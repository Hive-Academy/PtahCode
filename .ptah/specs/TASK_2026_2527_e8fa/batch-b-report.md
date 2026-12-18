# Batch B Report — Gemini Decision Settings UI (`TASK_2026_2527_e8fa`)

## Scope & Skills

- Write set kept strictly to `libs/frontend` (no edits to `libs/shared` or `libs/backend`).
- Loaded repo skills `.claude/skills/ui-ux-designer/SKILL.md` and `.claude/skills/angular-frontend-patterns/SKILL.md`. Followed existing Angular standalone/signal patterns and existing styles without introducing a new design system.
- Shared contract (`GEMINI_DECISION_MODEL`, `'gemini-decision'` in `DecisionModelSelectionDto` / `DecisionModelSelectionInputDto`, and `'gemini-decision'` in `DECISION_MODEL_CATALOG_SOURCES`) was already present in `libs/shared` from parallel Batch A and compiled cleanly.

## Files Changed

### Implementation (`libs/frontend/chat`)

1. `libs/frontend/chat/src/lib/settings/providers/decision-model-row.view.ts`
   - Added `{ value: 'gemini-decision', label: 'Gemini Decision' }` to `DECISION_KIND_OPTIONS` next to Ollama Cloud.
   - Added `'Gemini Decision model'` label, fixed model hint (`GEMINI_DECISION_MODEL` = `'gemini-decision-2'`), served-by `'Google Gemini API'`, remote-data disclosure (`The request text and lane data leave this machine and are sent to Google Gemini API.`), missing-key copy (`No Gemini API key is stored. Set up Google Gemini API to use Gemini Decision.`), and setup target connection `'gemini-api'`.
   - Updated `decisionDraftForKind`, `decisionModelInput`, `sameDecisionSelection`, and `parseSelection` (consumed by both `parseDecisionModelStatus` and `parseDecisionModelRowStatus`) to default to and strictly validate the fixed `'gemini-decision-2'` model while keeping writable key logic scoped to `jev` and `custom`.
2. `libs/frontend/chat/src/lib/settings/providers/decision-model-suggestions.ts`
   - Mapped `'gemini-decision'` to the `'gemini-decision'` catalog source in `catalogSourceOf`.
   - Added explicit Gemini Decision help text in `decisionModelHelp` and explicit `ollama` / `ollama-cloud` branches so Ollama Cloud text never serves as a fallback.
3. `libs/frontend/chat/src/lib/settings/providers/decision-model-row.component.ts`
   - Reused the Gemini API provider mark (`pairMarkProviderId('gemini-api')` -> `'antigravity-cli'`) in `markProviderId` and imported `ProviderMarkComponent`.
   - Added `setUpGeminiDecision()` to close the editor and emit `'gemini-api'`.
   - Kept the inline key editor hidden (`keyedKind` remains `'jev' | 'custom'` only) so the native Gemini API key editor in the connection drawer remains the sole writer.
   - Added a reactive `effect()` observing `ProvidersSettingsStateService.connections()` refreshes so a saved Gemini Decision row reloads status (`agent:getConfig`) after Gemini API key save/rotation/removal completes.
4. `libs/frontend/chat/src/lib/settings/providers/decision-model-row.component.html`
   - Rendered `<ptah-provider-mark>` in the row trigger button when `markProviderId()` is set.
   - Added the `draft().kind === 'gemini-decision'` editor block with remote-data disclosure, shared Gemini API key copy, `Set up Google Gemini API` button (`data-testid="decision-gemini-setup"`), and read-only fixed model display (`data-testid="decision-fixed-model"`), while hiding the free-text model input.
5. `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts`
   - Extended `ProvidersSettingsDrawerRequest` with `{ readonly providerId: 'gemini-api'; readonly tab: 'credentials' }`.
   - Scoped the missing-Codex banner (`isMissingCodexDrawerRequest`) to `openai-codex` only so a Gemini drawer request never shows "Connect Codex".
   - Kept the Electron host guard (`accountsAvailable`), opened the `gemini-api` connection drawer on the Credentials tab and consumed the request immediately after opening, and fell back to focusing `[data-focus="connections"]` (and consuming) if the `gemini-api` connection is absent.
   - Emitted `focusTargetConsumed` when focusing `connections` so repeated non-Electron fallbacks re-trigger cleanly.
6. `libs/frontend/chat/src/lib/settings/settings.component.ts`
   - Routed `providerId === 'gemini-api'` in `applyPendingTab()` to the Providers tab with `requestedDrawer = { providerId: 'gemini-api', tab: 'credentials' }` on Electron (without setting `requestedProviderId` / generic wizard), and with a `providersTarget = 'connections'` fallback on non-Electron hosts.

### Unit Tests (`libs/frontend/chat`)

1. `libs/frontend/chat/src/lib/settings/providers/decision-model-row.view.spec.ts`
   - Updated `DECISION_KIND_OPTIONS` assertion and `endpointFieldError` silent-kinds list.
   - Added tests for Gemini Decision labels, fixed model hint, served-by, remote disclosure, missing-key copy, setup target `'gemini-api'`, draft defaults, fixed input, selection equality, strict parser acceptance/rejection in both `parseDecisionModelStatus` and `parseDecisionModelRowStatus`, and `decision-model-suggestions` catalog mapping & help text.
2. `libs/frontend/chat/src/lib/settings/providers/decision-model-row.component.spec.ts`
   - Updated kind-picker option list assertion.
   - Added end-to-end row test verifying Gemini API mark reuse (`antigravity-cli`), hidden key/free-text inputs, fixed model display, draft & saved setup routing (`'gemini-api'`), and status reload across missing -> saved -> removed key states on connection refresh.
3. `libs/frontend/chat/src/lib/settings/providers/decision-model-row.endpoint.spec.ts`
   - Added Gemini Decision editor tests covering remote disclosure, fixed model, catalog request (`{ source: 'gemini-decision' }`), non-Cloud help text, draft setup emission, selection-only save with Undo, and dropping stale keys typed for other kinds.
4. `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts`
   - Added `requestedDrawer` tests for `gemini-api` on Credentials in Electron (opening, consuming after open, no Connect Codex button), Connections fallback when `gemini-api` is absent, and Electron host guard on non-Electron hosts.
5. `libs/frontend/chat/src/lib/settings/settings.component.spec.ts`
   - Added tests verifying `providerId: 'gemini-api'` routes to the Credentials drawer on Electron (never generic wizard, clears on tab departure) and falls back to `providersTarget: 'connections'` on non-Electron hosts.
6. `libs/frontend/chat/src/lib/settings/ptah-ai/host-routing-setting.component.spec.ts`
   - Added test verifying `HostRoutingSettingComponent` parses a saved `gemini-decision` status and displays its `Configured` routing badge.

## Verification Results

All focused checks were run sequentially:

| Check | Command | Result |
| --- | --- | --- |
| Focused Jest specs | `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/decision-model-row.view.spec.ts libs/frontend/chat/src/lib/settings/providers/decision-model-row.component.spec.ts libs/frontend/chat/src/lib/settings/providers/decision-model-row.endpoint.spec.ts libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts libs/frontend/chat/src/lib/settings/settings.component.spec.ts libs/frontend/chat/src/lib/settings/ptah-ai/host-routing-setting.component.spec.ts` | **PASS** — 6/6 suites, 420/420 tests passed |
| TypeScript (`tsconfig.lib.json`) | `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` | **PASS** — 0 errors |
| Angular templates (`ngc`) | `npx ngc --noEmit --project libs/frontend/chat/tsconfig.lib.json` | **PASS** — exit 0, 0 errors/warnings in changed files |
| ESLint (12 changed files) | `npx eslint <12 changed files>` | **PASS** — 0 errors (1 pre-existing `max-lines` warning on `providers-settings.component.ts`) |

## Unmet Requirements / Handoff Notes

- Visual Electron review of the settings row (both light and dark themes) is owned by the coordinator per `context.md` (CLI lanes do not run builds or e2e).
- No Electron design-preview fixtures required edits (`apps/ptah-electron-e2e/src/design-preview/settings-lanes.fixtures.ts` stays valid with its `unset` baseline).
