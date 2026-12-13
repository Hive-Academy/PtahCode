# G9d · TASK_2026_2443_4054 · GitHub #1732

Nothing is committed or pushed.

## Changed files

All paths are under `libs/frontend/chat/src/lib/`.

| File | Change |
|---|---|
| `components/templates/chat-view.component.ts` | A native API id (`gemini-api`) no longer reads the provider-session status row. Before, `providerSessionRow('gemini-api')` resolved to the `antigravity` profile. The auth banner then showed the agy sign-in hint, and an agy sign-in could clear the banner (D-12). Now the banner shows its own message, and its action opens Settings. |
| `settings/providers/providers-settings.component.ts` | D-55: new "API key usage" section that reads `planAccounts()`. One row for each `gemini-api` or `codex-api` owner: "In use" or "Not active", Today / 7 days / 30 days (requests, tokens, cost, "≥" lower bound, "Not priced"), unavailable with "Retry usage", "No spend recorded yet", Codex home note, and "Open <name>" by `providerId`. It shows no owner key, account field or key prefix. |
| `settings/providers/providers-settings.component.spec.ts` | `StateStub.planAccounts`. Cases for the usage rows (sentinel check included). One case for plan :168: the pinned curator stays on `gemini-api`, and only the main agent and its follower move. |

## Write-set files with no change

- `services/message-sender.service.ts`: `sessionProviderDiffers` and the auth-required path already use the exact stored, active and result ids. `sameStoredProvider` does not join a native pair.
- `overview-tab.component.ts` and its spec: the rows already separate follow-main, pinned, named and system consumers. Card and drawer read one `usage()` projection. Loading, error with Retry and confirmed zero are separate.

## Checks

| Check | Result |
|---|---|
| `npx jest` (chat config, `--runTestsByPath`): page, overview, chat-view and message-sender specs | exit 0, 4 suites, 425 tests passed |
| `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` | exit 0 |
| `npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json` | exit 2, 395 errors (the known count) |
| `npx eslint` on the three changed files | 0 errors, 2 `max-lines` warnings (chat-view, page component; both files were already over the limit) |

`npm run verify`, `nx`, `typecheck-templates` and the Electron visual review did not run.

## Open issues for the coordinator

1. **Banner label (necessary fix, outside the write set).** `components/molecules/notifications/auth-required-banner.component.ts:127-133` still shows "Check again" for `gemini-api`, but the button now opens Settings. Add `!isNativeApiProviderId(providerId)` to the provider-session condition, so the label is "Open Settings". Add a spec case.
2. **Spec coverage.** `chat-view.component.spec.ts` is not in the write set. Add a `gemini-api` banner case: no CLI hint, and the action opens Settings.
3. **Reuse of `apiKeyUsageOnly` (plan :166).** The function is private to the `dashboard` library. The page has a second, smaller mapping with the same rules. To share one view, move the mapping to a library that `chat` and `dashboard` can import.
4. **Load and error state.** `ProvidersSettingsStateService` exposes no load state or error state for `planAccounts()`. A failed first read gives no rows, so the section does not show. A row with an unreadable record shows "Usage data unavailable" with Retry.
5. **Bundle size.** The new section is in the eager settings component, which is near its initial-bundle budget. Read the CI `build` result. If it fails, move the section to its own deferred component.
6. **Templates and visual review.** Run `typecheck-templates`. In Electron, check the usage section (dark, light, narrow width).
7. **Shell.** During this batch, two shell commands returned "Account admission pending" and did not run. I applied those edits with the Edit tool. Later shell commands ran.
