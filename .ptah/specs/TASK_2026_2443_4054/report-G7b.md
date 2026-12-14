# Report G7b — G-COST · TASK_2026_2443_4054

## Result

The resolver side of the batch is complete. No production caller gives the launch-bound Gemini key
to the resolver yet (open issue 1). Nothing was committed.

## Changed files

- `libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts`
  - `normaliseOwnerProviderId` keeps `gemini-api`. It no longer maps it to `antigravity-cli`.
  - `ownerForProviderKey` reads the slot from `nativeApiKeySlotFor`. It reads no slot for
    `antigravity-cli` or `antigravity`, and returns an unknown owner for them.
  - `ownerForSession` returns an unknown owner for a `gemini-api` route and reads no key.
  - The display name of `gemini-api` is `Gemini`.
- `libs/backend/auth-providers/src/lib/quota/plan-credential.source.ts`: a `provider-key` reference
  to `gemini-api` or `antigravity` returns `unsupported-auth` before the store is read.
- `libs/shared/src/lib/providers/usage-attribution.ts`: alias `gemini-api` to `antigravity`.
- `libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.spec.ts`: new tests with
  sentinel keys. They also cover the `PlanCredentialSource` guard, because its spec is not in the
  write set.
- `libs/shared/src/lib/providers/usage-attribution.spec.ts`: new.

No existing expected result was removed or inverted.

## Checks

| Check | Result |
| --- | --- |
| Jest: `provider-owner.resolver`, `plan-credential.source`, `plan-usage.service` specs | 3 suites, 170/170 pass |
| Jest: `usage-attribution.spec.ts` | 7/7 pass |
| Jest: `session-stats-repository.spec.ts` (reader of the alias map) | 124/124 pass |
| `tsc --noEmit`: auth-providers and shared, `lib` and `spec` | 4/4 exit 0 |
| `eslint` on the 5 changed files | exit 0 |

No `nx` command and no `npm run verify` ran.

## Open issues for the coordinator

1. **Launch-bound owner has no caller.** The host must call
   `ownerForCredential('gemini-api', credential.apiKey)` with the value from
   `NativeApiKeyAccess.forLaunch`, and keep that owner for the run. This applies to the
   provider-session composition (G4e) and the background runner. I searched the
   `ownerForCredential` callers and found only `sdk-agent-adapter.ts`. Until a batch adds the call,
   no run files spend under a `gemini-api` credential owner. Check also that no `gemini-api` lane
   gets `ownerForAntigravity()` (the CLI-store owner) from `lane-owner.resolver.ts`.
2. **The usage family mapping also applies at write time.** `SqliteSessionUsageSink.toRows` calls
   `canonicalUsageProviderId`, so ledger rows store `antigravity`, not `gemini-api`. The plan names
   this function, and the mapping gives live and replay rows one identity.
3. **Cost basis risk from issue 2.** `subscriptionUsageProvider('antigravity')` is true. A
   `gemini-api` row with no `costBasis` can show `covered-by-subscription`. See
   `session-stats-repository.ts:349-351` and `usage-pricing.service.ts:17`. Both files are outside
   the write set. Each `gemini-api` writer must stamp `costBasis` and its price. I did not trace
   every writer or run a test of this path.
4. **Discovery.** `ownerForProviderKey('gemini-api')` returns the owner of the key stored now. Use
   it only for discovery, not to attribute a completed run.
