# Report G8b — G-VIEW · TASK_2026_2443_4054

## Result

G8b is implemented in its write set. Nothing is committed.

## Changed files

| File | Change |
|---|---|
| `libs/frontend/core/src/lib/services/providers-settings-state.service.ts` | Both Gemini cards are always emitted, once each. `gemini-api` reads `hasKey`, hint and unreadable from the `antigravity` slot, and native status by its own id. The agy sign-in never makes `gemini-api` configured (D-12). `gemini-api` has `authMode: 'apiKey'`. |
| `libs/frontend/core/src/lib/services/providers-settings.types.ts` | New fields `runtimeInstalled` and `nativeUnavailable` on `ProvidersConnection` (native API ids only). |
| `libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts` | The "hides Antigravity without a status row" case is rewritten to the new result. New join cases with a sentinel key. |
| `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts` | New pure `resolveGeminiApiCardState` (G1-G13) and `siblingKeyHint` (A1). The generic resolver has no logic change. |
| `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts` | Full field fixtures for G1-G11 and G13, G12 overlay cases, A1 cases. |

`prettier --write` also reformatted existing lines in these files. `signInMode` did not change.

## Checks

| Check | Result |
|---|---|
| Jest chat, `provider-connection-card.state.spec.ts` | 101 passed |
| Jest core, `providers-settings-state.service.spec.ts` | 154 passed |
| `tsc` `chat/tsconfig.lib.json`, `core/tsconfig.lib.json` | pass |
| `tsc` `chat/tsconfig.spec.json` | FAIL: 395 errors, none in G8b files (same count as G8a) |
| `tsc` `core/tsconfig.spec.json` | FAIL: 117 errors, none in G8b files (same count as G8a) |
| `eslint` on the five files | 0 errors, 1 warning: `max-lines` on the state service (1209 lines, limit 700) |

`npm run verify`, `nx` and the other chat specs did not run.

## Open issues for the coordinator

1. **G9, "method unsupported".** `ConnectionCheckRecord` has no reason for this case. The resolver shows "Failed: agy did not offer API-key sign-in" only when the caller sets `protocolUnsupported`. No current host source sets it. An `unclassified` failure shows "Failed ... ago: the check did not complete", which is not design text. A host reason code is necessary for the exact design text.
2. **G11.** The service keeps the current behavior: a failed `auth:getApiKeyStatus` fails the whole connections read. G8e/G8f must pass `keyStatus: 'unavailable'` to the resolver when `connections().status === 'error'`. The grid must then still render the `gemini-api` card, if the design needs it.
3. **Resolver inputs (G8c, G8e, G8f).** The caller maps the connection to the input:
   - `hostSupported = !nativeUnavailable`
   - `keyStatus` = `unreadable` when `keyUnreadable`, else `saved` when `hasKey`, else `missing`
   - `runtimeInstalled = runtimeInstalled === true`
   - `usedByCount = null` until Used By is complete
4. **Hint input (G8f).** `connectionUsage()` has no Setup role. G8f must add the effective Setup pin to the `usedBy` list that it gives to `siblingKeyHint` (design §8.1).
5. **Intermediate state until G8f.** On a host with no `antigravity` row, both Gemini entries are now in the connections list. Until G8f passes `includePairs`, the catalog lists them as not set up.
6. **Codex rows.** `siblingKeyHint` answers only for `antigravity-cli`. C-VIEW adds O1.
