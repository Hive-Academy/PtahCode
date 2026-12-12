# B1 shared provider-account contracts

## Files changed

| File | Change |
| --- | --- |
| `libs/shared/src/lib/types/provider-account.types.ts` | `PROVIDER_ACCOUNT_PROVIDERS` contains `claude`, `openai-codex`, and `codex-api` in order. `CodexAccountProvider` extracts the two Codex IDs. `CodexCredentialKind` names ChatGPT and API-key credentials. `CODEX_AMBIENT_DEFAULT_LABEL` supplies the initial label. `ProviderAmbientAccountSummary` carries the label, its revision, account state, nullable credential kind, and readiness. The result tuple appends `selection-required`, `home-mismatch`, `named-unavailable`, `preview-stale`, and `stale-revision`. |
| `libs/shared/src/lib/types/provider-account.schemas.ts` | The existing result and provider enums consume the revised tuples. `ProviderAccountsSnapshotSchema` validates the snapshot and its optional ambient summary with strict objects. |
| `libs/shared/src/lib/types/rpc/rpc-provider-accounts.types.ts` | `ProviderAccountsSnapshot.ambient` exposes the summary optionally. `ProviderRenameAmbientAccountParams` carries a label and its expected revision with the workspace target and request ID. `ProviderRenameAmbientAccountResult` uses the committed-write envelope. Sign-in params declare optional `apiKey` and the success shape declares optional `authUrl`. `ProviderAccountPreview` carries the selected reference, label, and expected credential revision. `ProviderReleaseCodexHomeHoldParams` identifies a reservation or lease and requires literal `confirm: true`. |
| `libs/shared/src/lib/types/provider-account.types.spec.ts` | Adds a provider tuple test through the public barrel. |
| `libs/shared/src/lib/types/provider-account.schemas.spec.ts` | Tests all five result codes, snapshot parsing with and without ambient, and rejection of malformed ambient data. The binding fixture uses `openai-codex`. |
| `libs/shared/src/lib/types/rpc/rpc-provider-accounts.spec.ts` | Verifies the sign-in API key type and limits the existing authority-key assertion's exception to sign-in params. |

## Verification

| Command | Outcome |
| --- | --- |
| `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath` with the three changed specs above | 3 suites and 89 tests passed, 0 failed. Node emitted a Jest config module-loading warning. |
| `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` | Passed, 0 errors. |
| `npx tsc --noEmit --project libs/shared/tsconfig.spec.json` | Passed, 0 errors. |
| `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` | Failed, 3 B1 errors. |
| `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json` | Failed, 1 B1 error also present in the RPC handlers check. |
| `npx eslint` with the six changed TypeScript files above | Exit 0. The Nx module-boundaries rule was skipped for all six files because the project graph cache was unavailable. |
| `ptah_get_diagnostics` scoped to the same six files | 0 errors and 0 warnings. |

## Ripple

Each TS2739 diagnostic below reports the same missing keys in an exhaustive result-code map: `selection-required`, `home-mismatch`, `named-unavailable`, `preview-stale`, and `stale-revision`.

- `libs/backend/auth-providers/src/lib/accounts/claude-account-command.ts:22:7` — TS2739, missing entries in the `Record<ProviderAccountResultCode, string>` map. Both backend checks reported it.
- `libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-runner.ts:882:7` — TS2739, missing entries in the readonly refusal map. The RPC handlers check reported it.
- `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.ts:183:7` — TS2739, missing entries in the `Record<RefusalCode, string>` map. The RPC handlers check reported it.

Neither backend check emitted a diagnostic for the legacy fixture literals at `libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.handlers.spec.ts:546,547,550,555,1143` or `libs/backend/auth-providers/src/lib/accounts/provider-account.store.spec.ts:145,168,185`. The separate SQL fixture also still uses the literal at `provider-account.store.spec.ts:184`.

## Decisions

| Decision | Options and evidence | Reversible |
| --- | --- | --- |
| Use `Default Codex account`. | The brief provides the fallback and the approved plan gives the same wording as its example at line 184. | Yes, the shared display constant can be changed in place. |
| Add one shared RPC snapshot validator. | The file already validates the account vocabulary, including the summary and result codes. It had no RPC snapshot validator. A strict snapshot schema supplies the explicit snapshot parsing acceptance cases and reuses the existing account schemas and absent-selection revision sentinel. A fixture-local snapshot schema would only test the fixture's validator. | Yes, the new schema and its tests are self-contained. |
| Keep sign-in and hold-release additions at the type level. | The RPC module identifies backend handlers as the params validation boundary. The shared schema module has neither RPC params schemas nor a sign-in result schema, so the conditional hold-confirmation parsing cases do not apply. | Yes, downstream RPC schema work can consume these contracts. |
| Use existing exports. | The shared root and RPC barrel already expose the types through wildcard exports. The schemas barrel already exposes the provider-account schemas through a wildcard export. | Yes, no barrel edits were needed. |

## Remaining work

- The coordinator owns the three out-of-scope compiler errors and any downstream fixture or runtime follow-up.
- Existing architect handoff stubs and concurrent changes to task `context.md` and `decisions.md` belong to other writers. This batch left them intact.
