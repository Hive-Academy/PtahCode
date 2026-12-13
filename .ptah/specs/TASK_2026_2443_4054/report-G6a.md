# Report G6a: directional native session restore

## Files changed (`libs/shared/src/lib`)

- `providers/native-session-restore.ts` (new): pure `resolveNativeSessionProvider` and `nativeSessionCredentialKind`.
- `providers/native-session-restore.spec.ts` (new): table tests with sentinel values only.
- `providers/index.ts`: export of the new module.
- `types/session-runtime.types.ts`: `SessionCredentialKind` and optional `ProviderSessionSeed.credentialKind`.
- `types/session-runtime.schemas.ts`: `SessionCredentialKindSchema`.

The strict `SessionRuntimeIdentity`, `sameStoredProvider` and `reconcileStoredProviderId` did not change.

## Checks

| Check | Result |
|---|---|
| `jest` for `native-session-restore.spec.ts` | pass, 22 of 22 |
| `tsc --noEmit` with `libs/shared/tsconfig.lib.json` | pass |
| `tsc --noEmit` with `libs/shared/tsconfig.spec.json` | pass |
| `eslint` on the 5 files | pass |

`prettier --write` ran on the 2 new files before these checks.

## Rules that G6b and G6c must know

- A seed without `billingBasis` is not proof of a CLI session. It gives `missing-evidence`.
- CLI proof is a persisted `credentialKind: 'cli-sign-in'` or recorded `subscription` billing.
- `originalSeed` must be the seed from session creation. Do not pass a seed that the host built again from current settings.
- `openai-codex` and other providers that are not Gemini pass through unchanged. C-RUN adds the Codex rules.
- The resolver does not check workspace, home or credential availability. The existing guards must stay.

## Open issues

- No code persists or sets `credentialKind` yet. The metadata store (G6b) and the seed creation site must do this with `nativeSessionCredentialKind`.
- Until then, a new or old `antigravity-cli` session with no evidence resolves to `missing-evidence`. Thus, G6b must not use the resolver for restore before it persists the kind on creation.
- Sessions from before this change, with totals only, stay unresolved. This follows `implementation-plan.md:117`. The coordinator must confirm that the repair action for these CLI sessions is acceptable, because D-14 says that old `antigravity-cli` selections continue to use the CLI.
