# Report G3d (G-KEY), TASK_2026_2443_4054

## Result

The batch is complete. The focused checks pass. No commit and no push.

## Changed files

All paths are in `libs/backend/rpc-handlers/src/lib/handlers/`.

- `auth/auth-status-probes.ts`
  - New `probeNativeApiKeys(rows)` returns `nativeApiKeyStatus['gemini-api']`.
  - The status is `disabled` without key access, without a provider-session probe, or without an `antigravity` row. Unknown rows do not disable it.
  - `probeSecrets` does not read a generic slot for a provider-session id.
- `auth/auth-status-cache.ts`
  - The response includes `nativeApiKeyStatus`.
  - A saved Gemini key sets `hasAnyProviderKey`. It also sets `hasOpenRouterKey` when the checked provider is `gemini-api`.
- `auth-rpc.handlers.ts`
  - Injects `NativeApiKeyAccess` (optional, last constructor parameter).
  - `readProviderKey` returns `undefined` for provider-session ids.
  - Passes the shared instance to `AuthStatusProbes`, `ConnectionChecker` (G3c) and `ApiKeyMethods` (G3b). Without this wiring, G3b makes a second instance with separate revisions.
- `llm-rpc-app.handlers.ts`
  - `llm:setApiKey` refuses `gemini-api` and the slot name `antigravity` with a fixed error.
  - `llm:removeApiKey` for these two names uses `NativeApiKeyAccess.delete`, so the revision advances. It fails with a fixed error without the access.
  - `llm:getProviderStatus` lists `gemini-api` only on a host with the key access and the probe. `hasApiKey` comes from the native status.
- `background-eligibility-facts.adapter.ts`
  - `gemini-api` reads only the `antigravity` slot (presence only). From the runtime profile it uses only the install state.
  - A saved key without a verified check gives "checked on open", not "authenticated".
- `background-eligibility-facts.adapter.spec.ts`: new cases for `gemini-api`, `antigravity-cli` and `openai-codex`.
- `llm-rpc-app.handlers.spec.ts`: new native cases (D-26). This file is not in the brief write set. The coordinator note asks for a spec case.

## Checks

| Check | Result |
| --- | --- |
| Jest, 7 suites (eligibility adapter, llm handlers, 4 `auth-rpc.handlers*` specs, provider-session probe spec) | 224 passed, 1 skipped, 0 failed |
| `tsc --noEmit` `tsconfig.lib.json` | exit 0 |
| `tsc --noEmit` `tsconfig.spec.json` | exit 0 |
| `eslint` on the changed G3d files | 0 errors, 1 warning |

- The warning is `max-lines` on `llm-rpc-app.handlers.ts` (764, maximum 700). From the size of this change, the file was probably above 700 before. I did not measure the old count.
- The checks ran with the G3b and G3c edits in the worktree at that time. Run them again after all lanes finish.

## `auth:getAuthStatus` shape (G3c relay)

The type is the committed one in `rpc-auth.types.ts`. This batch adds no type.

```ts
nativeApiKeyStatus?: Partial<Record<NativeApiProviderId, NativeApiKeyStatus>>;

type NativeApiKeyStatus =
  | { readonly status: 'saved'; readonly keyHint?: StoredKeyHint }
  | { readonly status: 'missing' | 'unreadable' | 'disabled' };
```

- The handler always sends the `'gemini-api'` entry.
- `keyHint` has the form `•••• ` plus the last 4 characters. It is absent for keys shorter than 12 characters. The key is never sent.
- This agrees with the `statusSchema` that G3c has in `effective-route-method.ts`.
- `ConnectionChecker` receives the shared instance as `nativeApiKeyAccess` in `auth-rpc.handlers.ts`.

## Shared instance (coordinator relay 2)

- `AuthRpcHandlers` receives the DI singleton one time. It passes the same object to `ApiKeyMethods`, `ConnectionChecker` and `AuthStatusProbes`.
- New assertion in `auth-rpc.handlers.delete-stored-key.spec.ts` (not in the brief write set). It reads private fields, because the wiring has no RPC seam.
- Checks after this edit: that spec 21 passed, `tsc` `tsconfig.spec.json` exit 0, `eslint` on the spec exit 0.

## Open items for the coordinator

1. No spec asserts `nativeApiKeyStatus` in `auth:getAuthStatus` (saved, `disabled`, no sentinel in the output). The related spec files are not in the G3d write set.
2. `gemini-api` eligibility uses the recorded connection check. A key save or delete must clear `connectionChecks` for `gemini-api`. Make sure that G3b does this in `auth:setApiKey` and `auth:deleteStoredKey`. `llm:removeApiKey` already does it.
3. `llm:removeApiKey` does not clear the auth status cache. This was also true before this batch. The 15 s TTL applies.
4. The eligibility adapter cannot tell "no native host" from "not probed yet", because `readSession` returns `undefined` for both. A host without a provider-session runner still refuses dispatch through the runner registry. I did not test that path for `gemini-api`.
5. `register-shared-rpc-handlers.ts` needs no change.
6. `codex-api` is not in `NATIVE_API_KEYS` yet. The `llm` refusal applies to it when it is added there. The status probe and the status list are specific to `gemini-api` in `auth-status-probes.ts` and `auth-status-cache.ts`, so the Codex batch must extend them.
