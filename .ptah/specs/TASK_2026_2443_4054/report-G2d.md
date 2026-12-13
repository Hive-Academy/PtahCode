# Report G2d — G-ID, G-KEY

Status: partial. The `antigravity` blank-key rule needs wiring outside the write set.

## Files changed (`libs/backend/rpc-handlers/src/lib/`)

- `handlers/auth-rpc.schema.ts`
  - New `AuthSetApiKeySchema`: rejects unknown and native ids. It requires a nonblank key for `antigravity` only.
  - `AuthSettingsSchema`: rejects `providerApiKey` (blank also) with an explicit `gemini-api` id.
  - `AuthDeleteStoredKeySchema`: now rejects `gemini-api`. The `antigravity` slot id stays valid.
- `handlers/auth-rpc.schema.spec.ts`: cases for the items above, including an unknown id and sentinel keys.
- `handlers/provider-rpc.handlers.ts`: `provider:listModels` reads no generic key for a native id.
- `handlers/config-rpc.handlers.spec.ts`: model list case for `gemini-api`.
- `bots/bot-catalog-adapter.ts`, `services/lane-model-listing.adapter.ts`: no generic key read for a native id.

Prettier also reformatted some old lines in the edited files.

## Checks

| Check | Result |
|---|---|
| Jest: the 2 brief specs and the `provider-rpc`, `auth-rpc.handlers`, `bot-catalog`, `lane-model-listing` specs | pass: 11 suites, 473 tests, 2 skipped |
| `tsc` `tsconfig.lib.json` and `tsconfig.spec.json` | pass |
| `eslint` on the write set | pass: 0 errors, 1 `max-lines` warning on `provider-rpc.handlers.ts` |

The checks ran with the uncommitted changes of the other lanes in the tree.

## Open issues for the coordinator

1. **`AuthSetApiKeySchema` has no caller.** `handlers/auth/api-key-methods.ts` (`registerSetApiKey`) is not in the write set. Until it parses with this schema, a blank `antigravity` key still deletes the slot. Unknown and native ids are also still accepted there. Use a fixed error text on parse failure. The schema rejects unknown ids, which changes the current contract of `auth:setApiKey`.
2. **Inferred-provider write.** `handlers/auth/connection-settings-methods.ts` can write `providerApiKey` to `gemini-api` when the id comes from settings. The schema sees explicit ids only.
3. **`llm:setApiKey`** (`llm-rpc-app.handlers.ts`) was not checked for native ids.
4. **Frontend.** `AuthStateService.deleteProviderKey(id)` sends `auth:saveSettings` with `providerApiKey: ''`. For `gemini-api` the call now fails. The Gemini card must use `auth:deleteStoredKey({providerId:'antigravity'})`.
5. **No direct specs** for the key guards in `provider:listModels`, the bot catalog and the lane listing. Their spec files are not in the write set.
6. **Model listing** for `gemini-api` uses the `agy` CLI discovery. I did not verify the result for a user who has a key but no CLI sign-in.
