# PR #1718 frontend review fixes (CI run 47904737980 / 47904738165, head 6e4cf0d152)

## A. CI `checks` — ui-class-audit [raw-spacing]

The CI log listed 14 tokens in `cli-setup-guide.component.ts` and also 14 `mt-2` lines in
`provider-setup-wizard.component.ts`. The wizard has 14 `mt-2` against main's baseline of 11. This branch added 3 of them, at lines 865, 874 and 883.

- `cli-setup-guide.component.ts`: the tokens were replaced as follows.
  - `gap-3` → `gap-[var(--ptah-space-3)]`
  - `gap-2` → `gap-[var(--ptah-gap-controls)]`
  - `p-2` → `p-[var(--ptah-gap-controls)]`
  - `mt-1` → `mt-[var(--ptah-gap-label)]`
  - `space-y-1` → `space-y-[var(--ptah-gap-label)]`
  - `pl-5` → `pl-[var(--ptah-space-6)]`

  Every value maps 1:1 onto the `--ptah-space-*` scale (0.25/0.5/0.75rem) except `pl-5`. It changes from 1.25rem to 1.5rem, because the scale has no 1.25rem step. That still leaves room for the list markers.
- `provider-setup-wizard.component.ts`: the 3 `mt-2` this branch added became `mt-[var(--ptah-gap-controls)]` (0.5rem, the same as before). The count is now 11, which matches main's baseline. **Ownership note:** this file was not on my list. I fixed it anyway: it is frontend, outside the backend agents' scope, and CI fails without the fix. No baseline file was touched.
- Check: `npx ts-node --transpile-only tools/ui-class-audit/check-ui-classes.ts` → exit 0. Output: "TOTAL 472 blocked token(s) across 33 file(s); 0 token count(s) over baseline".

## B. CI `webview-e2e` — Get ready captures

The artifacts were not available: `gh run download` reported "No valid artifacts found". The diagnosis below comes from the code.

**Busy element:** the `ready-kimi-panel` provider-session card (`provider-panel.component.ts:100`, `aria-busy` while `checking`).

Evidence chain:
1. `ProviderReadinessStore.refresh('mount')` runs `recheckProviderSessions('mount')`, which awaits `AuthStateService.refreshAuthStatus()`.
2. `refreshAuthStatus` → `readAuthStatus` awaits `auth:getAuthStatus` and then **`auth:getScope`** (`fetchAndPopulateScope`).
3. No fixture answers `auth:getScope`, and `installRpcAutoResponder` never answers an unfixtured method. The read therefore waits out `DEFAULT_RPC_TIMEOUT_MS` = 30 s.
4. While the mount read runs, the store reports `reading`. `deriveProviderSessionReadiness` returns `checking` for a card **without a row** while reading. A card with a row keeps its row's state.
5. The previous run had no rows at all, so 3 cards (antigravity, copilot, kimi) were busy. Commit 6e4cf0d152 kept the rows for copilot and antigravity, so only kimi, which has no row, remained. That accounts for 3 → 1.

Main never hit this. There, the mount read did not count as `reading`, and Get ready had no Kimi/Copilot cards.

Fix in `onboarding-ready.fixtures.ts`:
- Answer `auth:getScope` with `{ authMethodScope: 'global', providerScope: 'global', activePath: null }`. This is the real root cause.
- Add a realistic `kimi` provider-session row (installed: false). The Electron host always returns rows for antigravity, copilot and kimi.
- Answer `agent:getCliInstallState` with `{ state: null }`. The guide reads it when a CLI is missing. It sets no busy marker, but now nothing in the guide stays pending.

E2E was not run locally (forbidden); CI must confirm.

## C. Review comments

| id | verdict | change |
| --- | --- | --- |
| #4831359392 | **fixed** (claim confirmed: `signIn()` had no guard, and two clicks sent two `openSignIn` calls) | A `signInPending` signal is set synchronously before the await and cleared in `finally`. While it is set, `signIn()` returns early and both sign-in buttons are `[disabled]`; the primary button also shows `[busy]`. A retry works once the request settles. |
| #4831359406 | **fixed** (claim confirmed: the destroy hook only stops a watch that already exists) | The `DestroyRef` hook sets `destroyed = true`. After the `openSignIn` await, `signIn()` returns if the guide was destroyed, before it changes state or starts the watch. The success path is unchanged. |
| #4831359422 | **fixed** (claim confirmed: a silent poll did `++externalAuthGeneration`, so an in-flight visible check threw "Superseded sign-in" and published an error) | `performExternalAuth`: a silent poll returns at once when `externalAuthStore.visibleInFlight > 0`. It joins that check, and the wizard waiter settles on the visible result. A silent poll otherwise only reads the generation and never bumps it, so a visible check started later still owns its result. Standalone silent polling is unchanged. |
| #4831359431 | **fixed** (claim confirmed: the `sessionReads` counter was decremented by each read's own `finally`, so an older mount still awaiting its RPC held the count above 0) | The counter is replaced by a `sessionReading` flag. Every non-silent read sets it, and only the newest read (`seq === sessionReadSeq`) clears it. The existing design is kept: latest-wins `sessionReadSeq`, silent polls never bump it, a non-silent read cancels follow-up timers, silent polls write no flags while a non-silent read runs, and a failed silent poll keeps the last verdict while a row is known. |
| #4831359447 | **fixed** (claim confirmed: `ClaudeAmbientStatusService.read` and `CodexReadinessService.read` publish `checking` immediately. A silent Claude/Codex poll therefore turned the card into `checking`, unmounted the signed-out guide, and its destroy hook stopped the watch.) | The fix stays in the store, so the core readers are not touched. A silent `start()` snapshots the verdict on screen into `heldViews`. `claude`/`codex` return the held view until the poll's cycle ends, then publish the result. A silent poll joins an active cycle instead of superseding it. A visible start (mount/Re-check) releases the hold at once. Visible rechecks are unchanged. |

## Files changed

- MODIFIED `libs/frontend/chat/src/lib/settings/providers/cli-setup/cli-setup-guide.component.ts` — spacing tokens; pending guard; destroyed guard
- MODIFIED `libs/frontend/chat/src/lib/settings/providers/cli-setup/cli-setup-guide.component.spec.ts` — 2 tests (double-click blocked then retry; no watch after destroy mid-launch)
- MODIFIED `libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.ts` — 3 `mt-2` → token (audit only)
- MODIFIED `libs/frontend/core/src/lib/services/providers-connection-setup.service.ts` — silent poll joins a visible check and never takes ownership
- MODIFIED `libs/frontend/core/src/lib/services/providers-connection-setup.service.spec.ts` — 1 test (silent during visible; silent before visible)
- MODIFIED `libs/frontend/onboarding/src/lib/ready/provider-readiness.store.ts` — `sessionReading` newest-read flag; held verdict during silent Claude/Codex polls
- MODIFIED `libs/frontend/onboarding/src/lib/ready/provider-readiness.store.spec.ts` — 3 tests (held verdict + join; visible Re-check shows checking at once; superseded read does not hold cards)
- MODIFIED `libs/frontend/webview-e2e-harness/src/lib/scenarios/onboarding/onboarding-ready.fixtures.ts` — `auth:getScope`, kimi row, `agent:getCliInstallState`

## Checks run (focused only)

- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath .../cli-setup-guide.component.spec.ts` → 14 passed
- `npx jest --config libs/frontend/core/jest.config.ts ... providers-connection-setup.service.spec.ts` → 94 passed
- `npx jest --config libs/frontend/onboarding/jest.config.ts ... provider-readiness.store.spec.ts ready-connection-step.page.spec.ts provider-panel.component.spec.ts` → 3 suites, 122 passed
- `npx tsc --noEmit --project libs/frontend/{chat,core,onboarding,webview-e2e-harness}/tsconfig.lib.json` → all exit 0
- `npx eslint <8 changed files>` → 0 errors, 21 warnings (existing accessibility-modifier and `no-useless-assignment` warnings)
- ui-class-audit via npx → exit 0
- Not run: Angular template compile (`typecheck-templates`) and e2e, which the coordinator owns. Without `typecheck-templates`, the new `[busy]`/`[disabled]` bindings on the sign-in buttons are not template-checked. The same bindings are already used on the Install button in the same template.
