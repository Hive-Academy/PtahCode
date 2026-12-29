# B9 fix round 2 report

Implemented all seven requested items (`CI-1`, `R-1`, `R-2`, `R-4`, `R-5`, `R-6`, `R-7`) within the allowed write set (`libs/frontend/chat/src/lib/settings/**`, `libs/frontend/ui/src/lib/native/**`, `libs/frontend/core/src/lib/services/**` and their specs). No commit, push, PR, build, `nx`, `npm run verify`, or e2e command was run, and `tsconfig.base.json` remains untouched.

## Changes made

- **CI-1 (`provider-consumer-assignments.component.ts`)**: Replaced `mt-auto` with `self-end` on `<ptah-desktop-only-notice>` inside the `.consumer-role` grid item (`0` tokens over baseline in `ui-class-audit`).
- **R-1 (`connection-detail-drawer.component.ts`, `connection-detail-drawer.component.spec.ts`)**: Replaced the non-existent `'codex-cli'` check with the canonical `'openai-codex'` ID so the remote Credentials tab mounts `<ptah-codex-sandbox-setting />`. Updated the drawer spec to use `'openai-codex'` with `isRemoteClient = true` and verified through the mounted sandbox picker that lowering from `'danger-full-access'` to `'workspace-write-network'` sends `agent:setConfig`, while `'danger-full-access'` stays disabled (`aria-disabled="true"`) and sends no escalation write.
- **R-2 (`connection-usage.ts`, `providers-settings.component.ts`, `provider-connection-card.component.ts`, `connection-detail-drawer.component.ts`, `overview-tab.component.ts`, and specs)**: Added `enhancementUnavailable?: boolean` and `partial: boolean` to `connectionUsage()`. When `isRemoteClient` is true, `ProvidersSettingsComponent` passes `enhancementUnavailable: true` and excludes `state.enhancement()` from `usageError`, so `Used by` completes once available sources load without calling `settings:get` and without assuming Enhancement follows the main agent. Cards render `Used by N (partial)` and Overview renders known consumers (`N known route(s)`) with `Partial usage: Enhancement is not shown on a remote client.` (or `No known active routes` when empty).
- **R-4 (`providers-lane-default-operations.ts`, `providers-settings-state.service.ts`, and specs)**: Added an optional `LaneDefaultRemoteGuard` (`isRemoteClient` and fallback `detectedClis`) to `laneDefaultOperations()`. On a remote client, `write()` re-checks the target effective permission against the fresh `previous` row returned by `agent:getConfig` immediately before calling `agent:setConfig`, returning `false` without dispatching when the transition would restore or introduce `'yolo'` (or when inherited permission is unknown). Added unit specs for stale remote reset/undo in `providers-lane-default-operations.spec.ts` and an integration spec in `providers-settings-state.service.spec.ts` where `config:getScopes` lowers the host row mid-commit.
- **R-6 (`providers-settings-state.service.ts`, `providers-settings-state.service.spec.ts`)**: Excluded the four intentionally skipped remote sections (`enhancement`, `intern`, `voiceRefiner`, `cliModels`) from `commitHooks.sectionsReady()` when `isRemoteClient` is true so verified remote saves settle with `refreshFailed: false` and `message: null`. Added a spec covering a verified remote tier save.
- **R-5 (`advanced-tab.component.ts`, `advanced-tab.component.html`, `advanced-tab.component.spec.ts`)**: Scoped the models-path-only action (`Check base URL`), idle copy, and verified announcement/inline status (`Base URL and saved key verified (...); models path not checked.`) so the UI reports only what `auth:verifyDraftConnection` checks, and tells remote users (`!canPersist()`) to `Save in the desktop app to apply.` Updated and expanded `advanced-tab.component.spec.ts`.
- **R-7 (`native-dropdown.component.ts`, `native-dropdown.component.spec.ts`)**: In `revealUnderTrigger()`, when `this.compact()` is true, clamped both `left` and `top` to the viewport with the same `8px` edge padding used by `FloatingUIService` (`shiftPadding = 8`), keeping desktop fallback unchanged. Added specs at `844x390` (trigger bottom `210`, panel `320x320`) for both rejection and `DROPDOWN_POSITION_TIMEOUT_MS` timeout.

## Intentionally not done (follow-ups)

- **Medium 3**: Exposing `Check key` for a draft key at the saved address on remote Credentials / Advanced.
- **Low 8**: Rendered layout-engine modal geometry/scroll verification.
- **Partial item 5**: Stale-host-value write handling outside the remote full-access transition check.
- **Out-of-write-set e2e harness note**: `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-reachability.table.ts` (around line 1235, outside this write set) still asserts `toContainText('Endpoint verified')` after editing `advanced-models-endpoint` on desktop; coordinate updating that assertion if needed.

## Verification

All checks below ran after the final edit to source and spec files:

- **UI class audit**: `npx ts-node --transpile-only tools/ui-class-audit/check-ui-classes.ts` — exited `0`; `0 token count(s) over baseline` (`783` blocked control tokens across `199` files, `469` raw-spacing tokens across `32` files, `0` failed rules).
- **TypeScript (`tsc --noEmit`)**:
  - `npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json` — exited `0`
  - `npx tsc --noEmit --project libs/frontend/ui/tsconfig.lib.json` — exited `0`
  - `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` — exited `0`
- **Prettier**: `npx prettier --check` on all 19 modified files — exited `0` (`All matched files use Prettier code style!`).
- **ESLint**: `npx eslint` on all 19 modified files — exited `0` (`0` errors, `11` pre-existing warnings: `max-lines` on 4 large existing files and `no-non-null-assertion` in 2 existing spec files).
- **Focused Jest** (via `node scripts/verify.mjs --exec --task b9fix2 -- npx jest --config <config> --runInBand --coverage=false --runTestsByPath <specs>`):
  - `core` (`providers-lane-default-operations.spec.ts`, `providers-settings-state.service.spec.ts`): exited `0` (`2` suites passed, `180` tests passed).
  - `ui` (`native-dropdown.component.spec.ts`): exited `0` (`1` suite passed, `36` tests passed).
  - `chat` (`connection-detail-drawer.component.spec.ts`, `connection-usage.spec.ts`, `overview-tab.component.spec.ts`, `advanced-tab.component.spec.ts`, `providers-settings.component.spec.ts`, `provider-consumer-assignments.component.spec.ts`, `provider-connection-card.component.spec.ts`, `cli-lane-defaults.store.spec.ts`): exited `0` (`8` suites passed, `573` tests passed).

Unchecked by design in this headless lane: rendered Electron/mobile screenshots, `ngc` template compilation, and e2e execution. Both requested skills (`ui-ux-designer` at `plugins/ptah-core/skills/ui-ux-designer/SKILL.md` and `angular-frontend-patterns` at `plugins/ptah-angular/skills/angular-frontend-patterns/SKILL.md`) were present and loaded.

## Coordinator note (after the lane report)

- R-5 (models-path-only probe copy) was reverted before the commit. It rewrote the desktop copy
  ("Endpoint verified") and would break a desktop assertion in the e2e harness. It stays a follow-up:
  scope the probe message in a change that updates the desktop copy and its e2e assertion together.
- Follow-ups (not in this pull request): Check key for a draft key at the saved address (review 2,
  item 3); rendered modal layout test (item 8); stale host value at the real write (item 5, partial);
  models-path-only probe message (item R-5).

## Review 3 (57241d3645) triage

- Fixed: a failed refresh of an already loaded tier view now keeps the refresh warning after a
  remote commit (readiness includes tiers when Models and tiers asked for them).
- Decision, not a defect: the Codex sandbox picker blocks only the move to full access. The host
  guard (`permission-transition-guard.ts`) blocks the same move, and the remote policy allows other
  sandbox changes below full access. A stricter reduce-only rule is a policy change for the host
  and the picker together: follow-up.
- Follow-up (Low): stale Reset/Undo with a network-only Codex row can still send a request that the
  host refuses. Result: one failed save, no privilege gain.
