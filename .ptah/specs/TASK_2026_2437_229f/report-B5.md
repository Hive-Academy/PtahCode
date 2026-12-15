# B5 renderer and apps

The renderer now identifies the Claude CLI login as `claude-cli` and the direct Anthropic API (stored key) as `anthropic`. Stored-vs-active tab comparisons use the symmetric `sameStoredProvider` alias. Plan-limit views still find the `anthropic` quota owner through `planOwnerProviderId`. No Angular template was changed. No data migration was added and no capability was removed.

## Files changed (13, all in `libs/frontend`; nothing in `apps/**`)

1. `libs/frontend/core/src/lib/services/auth-state.service.ts`
   - `activeProviderId`, `effectiveProviderId` and `setAuthMethod` (the `_selectedProviderId` seed for a direct method) use `claudeConnectionProviderId(method)`: `apiKey` -> `anthropic`, `claudeCli` -> `claude-cli`. Doc comments updated.
   - `populateFromResponse` (~:1282) is unchanged. It seeds `_selectedProviderId` from `auth:getAuthStatus.anthropicProviderId`, which the host now sends as `claude-cli` for the CLI login, so the two sources agree.
   - The plan-limit load (`planLimits.load({ providerId: activeProviderId() })`) now sends `claude-cli` for a CLI login. The renderer grouping (`groupProviderAccounts`, `injectMainProviderId`) folds it with `planOwnerProviderId`. The backend side is B4 (`plan-limit-owner-discovery.service.ts`).
2. `libs/frontend/core/src/lib/services/auth-state.service.spec.ts`: the re-sync test now expects `claude-cli`. New tests: `effectiveProviderId` for both methods, `activeProviderId` for both methods (with `planOwnerProviderId(cli) === 'anthropic'`), `setAuthMethod` seed.
3. `libs/frontend/chat/src/lib/services/message-sender.service.ts`: `sessionProviderDiffers` uses `sameStoredProvider(stored, active)`.
4. `libs/frontend/chat/src/lib/services/message-sender.service.spec.ts`: new `it.each` for a tab stamped `anthropic` under active `claude-cli` and the reverse. A failed carry-over check then runs the normal `/compact` (no known mismatch). The existing Codex-vs-Claude tests stay strict.
5. `libs/frontend/core/src/lib/services/providers-settings-state.service.ts`: `setupModelData` maps the legacy pin spellings to their connection ids: `apiKey` -> `anthropic`, `claudeCli` -> `claude-cli`. Before, both went to `anthropic`, which now means API key only. A bare `anthropic` or `claude-cli` pin stays as stored. Undo still restores the stored spelling. The unused `ANTHROPIC_DIRECT_PROVIDER_ID` import was removed.
6. `libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts`: new `it.each` over `apiKey`, `claudeCli`, `anthropic`, `claude-cli` for a failed Setup pin (picker row and Undo baseline).
7. `libs/frontend/chat/src/lib/components/molecules/session-list-row/session-list-row.component.ts`: the "Default" account label uses `isClaudeConnectionProviderId`. The local `CLAUDE_PROVIDER_ID = 'anthropic'` constant was removed.
8. `libs/frontend/chat/src/lib/components/molecules/session-list-row/session-list-row.component.spec.ts`: the "Default" test also covers `claude-cli` rows.
9. `libs/frontend/command-center/src/lib/components/command-center-projection.source.ts`: an SDK subagent gets the provider of its parent session's tab (`tabProvider`) when it is known, else `CLAUDE_CLI_PROVIDER_ID`. Before, it was always `anthropic`.
10. `libs/frontend/command-center/src/lib/components/command-center-projection.source.spec.ts`: new tests for parent `anthropic`, parent `claude-cli`, and an unknown parent (falls back to `claude-cli`).
11. `libs/frontend/command-center/src/lib/components/command-center-start.component.spec.ts`: new test. Both `anthropic` and `claude-cli` rows show provider artwork. `command-center-start.component.ts` needed no change because `PROVIDER_BRAND_SLUGS` has both ids.
12. `libs/frontend/dashboard/src/lib/components/provider-account-card/provider-account-grouping.model.spec.ts`: new `it.each`. An `anthropic` or `claude-cli` chat connection selects the `anthropic` quota owner.
13. `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts`: comment only (the active Claude id is `anthropic` or `claude-cli`; both resolve to the Claude SDK).

## Items examined without a change

- `providers-connection-setup.service.ts` `NATIVE_ANTHROPIC_IDS`: NOT dead. It is used at `:480` (no tiers for native Claude auth on save) and `:648` (activation of `claude-cli` without `authMode: 'cli'`). Kept.
- `ProvidersSettingsStateService.activeProviderId` (`:302`) comes from `driverProviderId`, which is already `claude-cli` for the CLI login. It now agrees with `AuthStateService.activeProviderId`. `connections()` is unchanged (`anthropic` = "Claude API" key, `claude-cli` = CLI login).
- Renderer stored-vs-active comparisons: only `message-sender.service.ts` had one. `chat-carry-over.service.ts` and `chat-session.service.ts` are not in `libs/frontend` (B4). Live pin checks are unchanged.
- `command-discovery.facade.ts` sends `activeProviderId()` to `autocomplete:commands`. The host maps it with `providerRuntimeFor`, and `claude-cli` resolves to `claude-sdk`. No change.
- Settings checks that compare `connection.id === 'anthropic'` (`models-tiers-tab`, `credentials-tab`, `add-cli-instance-modal`, `provider-setup-wizard`) mean the API-key connection already. No change.
- Item 5, raw `ModelPair.provider` display (`onboarding-run-pill.service.ts:21`, `skill-review-summary.component.ts:~158`): no shared display-name helper is available to `libs/frontend/onboarding`. The only one, `providerDisplayName` in `libs/frontend/dashboard/.../usage-formatting.ts`, is in another feature lib and folds `claude-cli` into "Anthropic". I left the raw id, so CLI users now see `claude-cli`. `stack-coverage.ts:425` only copies pairs and does not display them.
- Spec mocks with `activeProviderId: 'anthropic'` and no auth method (`follow-up-queue`, `chat-view`, `message-dispatch.command-center-lock`, `canvas-rail-board`, `dashboard-toolbar`) stay valid as API-key values.

## Checks (focused, one at a time)

- Jest `libs/frontend/core` (auth-state, providers-settings-state, providers-connection-setup specs): 3 suites, 359 passed, 0 failed (`.ptah/tmp/B5-jest-core.log`). The first run had 1 failure in my new test (two `TestBed` services in one test). I split the test and the rerun passed.
- Jest `libs/frontend/chat` (message-sender, session-list-row, follow-up-queue specs): 3 suites, 207 passed, 0 failed (`.ptah/tmp/B5-jest-chat.log`).
- Jest `libs/frontend/command-center` (projection source, start component specs): 2 suites, 20 passed, 0 failed (`.ptah/tmp/B5-jest-cc.log`).
- Jest `libs/frontend/dashboard` (provider-account-grouping spec): 1 suite, 18 passed, 0 failed (`.ptah/tmp/B5-jest-dash.log`).
- `tsc --noEmit` `tsconfig.lib.json` for core, chat, command-center and dashboard: 0 errors each.
- `tsc --noEmit` `tsconfig.spec.json`: FAILS with errors that were there before this change (core 117, chat 396, command-center 25, dashboard 12). Examples are `electron-layout.service.spec.ts`, `compaction-lifecycle.service.spec.ts` and `libs/shared/.../attention-identity.ts`. I compared each error line with the diff hunks of my changed specs: 0 errors are on a changed line (`.ptah/tmp/B5-tsc-*-spec.log`).
- ESLint on the 13 changed files: 0 errors, 4 `max-lines` warnings that were there before (`.ptah/tmp/B5-eslint.log`).

## Open issues

- Raw id display (item 5): onboarding shows `claude-cli` (before, it showed `anthropic` or `claudeCli`). A shared, non-folding provider display-name helper in `libs/shared` or `libs/frontend/ui` would fix this. This is a follow-up and was not done here.
- Attention labels (`chat-attention-source.service.ts:180`, `chat-attention-host-message-handler.service.ts:244`) show "Claude" only for `tab.providerId === 'claude-cli'`. CLI tabs now get the label. API-key tabs (`anthropic`) still show no provider label, the same as before. I did not change this because it was not in the brief. A follow-up could use `isClaudeConnectionProviderId` there.
- No Angular template was changed, so `typecheck-templates` is not needed for B5.

## Needs from others

- B4: `plan-limit-owner-discovery.service.ts` must accept `providerId: 'claude-cli'` from `planLimits.load` (plan section 8.6). The renderer now sends it for a CLI login.
- Host (B2/B3): `auth:getAuthStatus.anthropicProviderId` must be `claude-cli` for the CLI login, as the brief says. The renderer `_selectedProviderId` and `activeProviderId` then agree.
- Coordinator: run the inner loop and lint/typecheck for `core`, `chat`, `command-center` and `dashboard`. The `tsconfig.spec.json` errors that were there before are not from this batch.
