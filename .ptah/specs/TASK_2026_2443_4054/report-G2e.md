# Report G2e — G-ID · TASK_2026_2443_4054

## Files changed

- `libs/backend/settings-core/src/schema/provider-schema.ts`: added `thirdParty.gemini-api` to `KNOWN_PROVIDER_AUTH_KEYS`.
- `libs/backend/platform-core/src/file-settings-keys.ts`: added the same key to `KNOWN_AUTH_KEYS_FOR_FILE_ROUTING`.
- `libs/backend/settings-core/src/repositories/custom-provider-store.spec.ts`: added tests for the reserved id, the hand-edited entry, write failures, the three scopes and the model and effort keys.
- `custom-provider-store.ts`: no change. The guard already uses `isBuiltInProviderId`, which includes `gemini-api`.

## Checks

| Check | Result |
| --- | --- |
| jest `custom-provider-store.spec.ts` + `settings-core.spec.ts` (TC-19 drift guard) | pass, 83/83 |
| jest `file-settings-keys.spec.ts` | pass, 158/158 |
| tsc `platform-core/tsconfig.lib.json` | pass |
| tsc `settings-core/tsconfig.lib.json` | pass |
| tsc `settings-core/tsconfig.spec.json` | **fail**: TS2835 in `migration-edge-cases.spec.ts:161` and `v4-migration.spec.ts:362` (not in the write set, not changed here) |
| eslint on the write set | pass |

## Open issues

- `ANTHROPIC_PROVIDER_ID_DEF` uses `z.string()`, so the settings layer does not reject an unknown provider id. A change is a contract change, so I did not make it. The coordinator must confirm that the RPC or resolver layer rejects unknown ids.
- The `tsconfig.spec.json` errors above need an owner if CI reports them.
- `git status` also shows a change to `decisions.md`. This lane did not make it.
