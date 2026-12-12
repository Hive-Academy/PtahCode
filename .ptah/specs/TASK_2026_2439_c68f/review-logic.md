# Logic review — Codex sign-in mode label (GitHub #1730)

Reviewer: independent code-logic reviewer (read-only).
Scope: the uncommitted `git diff` plus the new file
`libs/frontend/chat/src/lib/settings/providers/codex-sign-in-mode.ts`.

## Evidence collected

- Focused Jest runs (all passed):
  - `provider-consumer-rows.spec.ts`, `main-agent-section.component.spec.ts`,
    `provider-connection-card.state.spec.ts`, `codex-api-key-block.component.spec.ts`:
    4 suites, 116 tests passed.
  - `providers-settings.component.spec.ts -t "labels the"`: 4 passed.
  - `providers-settings-state.service.spec.ts -t "Codex display mode"` (core config): 4 passed.
- `ptah_get_diagnostics` on `main-agent-options.ts`, `provider-consumer-rows.ts`,
  `provider-consumer-assignments.component.ts` and `providers-settings-state.service.ts`:
  no errors in the requested files. The sibling errors are in old spec files and are not related.
- Backend check: `auth:getApiKeyStatus` (`api-key-methods.ts:369-421`) always adds a row with id
  `codex` (`CODEX_API_KEY_PROVIDER_ID`). A rejected read gives
  `{ hasApiKey: false, keyUnreadable: true }`. If all reads fail, the RPC throws.
  `auth:setApiKey` states that "the stored secret is the source of truth either way"
  (`api-key-methods.ts:205-211`, `:231-235`).

## Review questions

1. **Stale label and races.** `refreshConnections` exists, is public
   (`providers-settings-state.service.ts:634`) and is already called with `void` from other places
   (`providers-settings.component.ts:1538`). It runs a visible `readSection`
   (`providers-settings-sections.ts:116-131`). That read keeps the previous `data` while it loads,
   and a generation counter makes the newest read win. Thus two refreshes that overlap cannot
   publish an old list. The drawer stays open: `drawerConnection` finds the id in the retained data,
   and the close effect (`providers-settings.component.ts:1107-1121`) acts only on a `ready` list
   without the id. The `@if (drawerConnection(); as connection)` block keeps its view when the value
   stays truthy, so `CodexApiKeyBlockComponent` is not destroyed. A switch failure still calls
   refresh, because the key is stored (correct according to the backend contract).
   Side effects: a short skeleton, the count badge is hidden, and `canStartSetup` is false while
   the read runs. A background eligibility refresh also starts. All of these are the same as for
   the existing retry path (see Minor 1).
2. **`inheritedConsumerProvider` / `setupInheritedProvider` / `buildConsumerRows` / `formatResolvedSummary`.**
   The new `connections` parameters are optional and come last. All callers outside the diff
   (`provider-consumer-rows.eligibility.spec.ts:113,140` and the old cases in
   `provider-consumer-rows.spec.ts`) still compile and behave the same. `makeRow` lost its default
   for `workspaceProvider`. All three call sites now pass it (`setupInheritedProvider(...)` for
   Setup, and the shared `mainProvider` for Memory curator and Enhancement). Before the change, each
   row computed `inheritedConsumerProvider(route)` with the same input, so the value is the same.
   With `connections` `undefined` or `[]`, `mode` is `undefined`, `codexSignInLabels` returns
   `null`, and the old `AUTH_MODALITY_LABELS` path runs. Non-Codex providers always get `null`.
3. **Main-agent picker.** `main-agent-options.ts:82-83`: for any id other than `openai-codex`,
   `codexSignInLabels` returns `null`, and the `MODALITY` fallback is not changed. The only
   production caller (`main-agent-reassign-popover.component.ts:194`) passes
   `state.connections().data`, which now carries `signInMode`.
4. **`keyUnreadable` and missing row.** `readConnections` looks up the row by `'codex'`
   (`providers-settings-state.service.ts:673`) and writes the field only on the `openai-codex`
   entry (`:713-715`). This is the correct id mapping. Unreadable gives no field, so the old label
   is kept. A missing row gives `'chatgpt'`. This agrees with `CodexApiKeyBlockComponent.loadStatus`
   ("no row means no key"). The current backend always sends the row, so this case occurs only with
   an older host (see Minor 3).
5. **Test quality.** Each new table has a positive case (`api-key`, `chatgpt`) that fails without
   the production change, and a negative case (unknown mode, other id) that keeps the old label.
   The two `refreshConnections` assertions in the key block spec fail without the new calls.
   The state-service test also checks that no other entry gets `signInMode`. Gaps are in Minor 2.
6. **Other places that show "OAuth" for Codex.** No other place was found:
   - `add-cli-instance-modal.component.ts:153` uses `MODALITY`, but `openai-codex` is in
     `EXCLUDED_PROVIDERS` (`:50-53`).
   - The setup wizard `AUTH_MODE_LABELS` names the setup method that the user selects. It does not
     show the saved state.
   - Onboarding has no "OAuth" text.
   - The connection drawer does not say "OAuth", but it says "Provider sign-in" (see Moderate 1).

## Findings

### Blocking

None.

### Serious

None.

### Moderate

1. **Connection drawer still says "Provider sign-in" after an API key is saved.**
   `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts:20-26,215-218,237-238,248-249`.
   For `openai-codex` (`kind === 'oauth'`), the drawer header subtitle shows "Provider sign-in".
   The Overview "Authentication mode" row also shows "Provider sign-in", and "Credential storage"
   shows "Provider sign-in session". These values do not change with `signInMode`. The drawer is
   where the user saves the key, so after a save the card says "API key" but the drawer header
   next to the key block still says "Provider sign-in". #1730 does not name the drawer, so this is
   not a blocker. It is a visible inconsistency.
   Fix: in `ConnectionDetailDrawerComponent`, compute
   `const signIn = codexSignInLabels(current.id, current.signInMode)`. Use `signIn.label` for
   `authModeRowLabel` and in the `oauth` branch of `subtitle`, for example
   `` `Provider sign-in · ${signIn.label}` `` or only `signIn.label`. Add one drawer spec case for
   `api-key` and one for `chatgpt`. Or record this as an explicit follow-up item under #1732.

### Minor

1. **Short loading flicker after each key save or remove.**
   `codex-api-key-block.component.ts:183,198` → `providers-settings.component.ts:277,429-433,839`.
   During the refresh, the "N configured" badge is hidden, a skeleton shows above the grid, and the
   setup action is disabled. The data and the drawer stay. This is the same as the existing retry
   behavior and does not cause a defect. A silent read for this one call is a possible later
   improvement, but no change is necessary now.
2. **Test gaps (no defect).**
   - `codex-api-key-block.component.spec.ts`: no assertion that refresh also runs on the
     switch-failed path (`result.data.error`). Also no assertion that refresh does NOT run when
     `auth:setApiKey` / `auth:deleteStoredKey` fails. A future reorder could break either case
     without a failing test. Fix: add
     `expect(refreshConnections).toHaveBeenCalledTimes(1)` to the switch-failure test and
     `expect(refreshConnections).not.toHaveBeenCalled()` to the save-failed and delete-failed tests.
   - `provider-consumer-rows.spec.ts:69-80` checks only the Memory curator row. Enhancement uses
     the same `mainProvider`, so this risk is low.
3. **Missing `codex` row gives `chatgpt`, not unknown.**
   `providers-settings-state.service.ts:713-715`. An older host that does not send the `codex` row
   shows "ChatGPT sign-in" even if a key exists. The current backend always sends the row, and the
   key block uses the same rule, so this is acceptable. If you want a strict "unknown keeps the old
   label" rule, use
   `codexKey && !codexKey.keyUnreadable ? { signInMode: codexKey.hasApiKey ? 'api-key' : 'chatgpt' } : {}`.
   The new state-service test case `[null, 'chatgpt']` would then change to `undefined`.
4. **Label follows the stored key, not the active Codex auth.** If a key is stored and the user
   later completes a ChatGPT sign-in, or the switch to the key failed, the label says "API key"
   while Codex can use the ChatGPT session. The backend calls the stored secret the source of
   truth, and the `TODO(#1732, #1758)` documents this interim design. No change is necessary in
   this PR. Keep this case in mind for #1732.

## Verdict

**APPROVED.** The change has no blocking or serious behavioral defects. The label derivation, the
id mapping, the unknown-key fallback, the caller compatibility and the refresh-after-write all work
correctly. The tests fail without the fix. Moderate 1 (drawer text) is a recommended follow-up
item, and it does not block this PR.
