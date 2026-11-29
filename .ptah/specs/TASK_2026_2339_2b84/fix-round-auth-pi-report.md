# Fix round — auth-pi

## Changes

- `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts:178`, `libs/backend/auth-providers/src/lib/providers/codex/codex-auth.service.ts:43`, and `libs/backend/auth-providers/src/lib/providers/codex/codex-provider.types.ts:65` — removed the private OAuth endpoint, the public endpoint and header accessors, and the private credential resolver. Updated `libs/backend/auth-providers/src/lib/providers/codex/codex-auth.service.spec.ts:138` and `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts:211` to exercise retained status and cache behavior.
- `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts:200` — quota eligibility reads the selected home's config only. Explicit custom provider and base-URL settings return `unsupported-config`. Other results reach the existing App Server quota path. The legacy reader gates at `libs/backend/auth-providers/src/lib/providers/codex/codex-account-usage.service.ts:313` and calls `account/rateLimits/read` at line 585. The shared client gates at `libs/backend/codex-runtime/src/lib/codex-account-usage-client.ts:479` and makes the same RPC at line 527. `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts:155` covers API-key, malformed-token, missing-home and custom-config cases.
- `libs/backend/auth-providers/src/lib/providers/codex/codex-readiness.reader.ts:145` — App Server startup failure reports the existing `unreadable` / `auth-file` outcome. The former fallback reads and parses `auth.json` and checks token presence and staleness at `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts:341`. `libs/backend/auth-providers/src/lib/providers/codex/codex-readiness.reader.spec.ts:143` verifies the local classifier is never called on startup failure.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/pi-cli.adapter.ts:399` and `:431` — catches probe rejection per provider and aggregates ready, environment, and unknown signals before returning false for an all-negative result. The shared helper already maps timeout and spawn-error events to a null exit code. `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/pi-cli.adapter.spec.ts:968` covers all-negative verdicts, mixed results, and an injected spawner throwing through the real helper.

## Caller-search evidence

Before edits, searched `libs apps tools` with `rg -n '\b(getHeaders|getApiEndpoint)\b' libs apps tools` after the Ptah search hit its output limit. The Codex production hits were the two `HomeAuthState` definitions, the `ICodexAuthService` declarations, and the facade definitions and delegations. Other production hits were translation hooks and other providers' auth methods. There were no hits in `apps` or `tools`. The sole external Codex test fixture was `libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.spec.ts:94`, a typed mock with both retired properties. The parent received a request to update that out-of-scope fixture. A follow-up search confirmed the Codex mock properties were removed.

## Decisions

- Used the selected home's top-level `config.toml` fields for the local quota gate. An App Server configuration RPC would require wiring into both usage paths. The local check handles single-line quoted settings and leaves profiles, merged configuration and reads of missing or unreadable config to App Server. The choice is reversible through the existing eligibility seam. [Codex Configuration Reference](https://developers.openai.com/codex/config-reference)
- Reused the readiness DTO's `unreadable` / `auth-file` value, which already represents an unavailable account RPC. A dedicated startup reason would change the shared DTO and its consumers. The existing no-probe compatibility branch and separate status/login callers still use local auth-file classification. Electron readiness supplies the official probe.

## Proposed Removals

- API-key and signed-out homes no longer return `unsupported-auth` from the local eligibility gate. The App Server determines the resulting rate-limit status for homes with default configuration.
- The local quota gate drops overrides stored in `auth.json` or the old Ptah `oauthApiEndpoint` setting. It recognizes provider overrides from the Codex home's `config.toml`.
- Electron readiness loses the local credential-derived sign-in verdict when App Server cannot start. It reports unreadable.
- The removed accessor methods had no production consumers in the repository.

## Verification

The dependency marker appeared before any test, type check, lint, or diagnostics run. Commands wrote their output and exit codes to `.ptah/tmp/authpi-*.log`.

| Check | Result | Log |
| --- | --- | --- |
| Auth providers Jest, 3 changed specs | Pass, 68 tests | `authpi-jest-auth-final.log` |
| Auth providers Jest, 4 focused specs including OAuth proxy integration | Pass, 100 tests | `authpi-jest-auth-integration.log` |
| CLI agent runtime Jest, Pi spec | Pass, 55 tests | `authpi-jest-pi.log` |
| Auth providers library TypeScript | Pass, exit 0 | `authpi-tsc-auth.log` |
| CLI agent runtime library TypeScript | Pass, exit 0 | `authpi-tsc-pi.log` |
| ESLint, all 9 changed TypeScript files | Pass, exit 0 with 8 existing Pi warnings. The Nx module-boundary rule skipped because no cached project graph was available. | `authpi-eslint-final.log` |

The successful Jest runs emitted a Node warning about loading the TypeScript Jest config and completed successfully.

Earlier auth Jest failure tails, resolved by restoring the fixture's import from `@ptah-extension/platform-core/testing`:

```text
authpi-jest-auth.log
TS2304: Cannot find name 'createMockWorkspaceProvider'.
Test Suites: 1 failed, 2 passed, 3 total
Tests:       41 passed, 41 total
Exit code: 1

authpi-jest-auth-rerun.log
TS2305: Module '"@ptah-extension/shared/testing"' has no exported member 'createMockWorkspaceProvider'.
Test Suites: 1 failed, 2 passed, 3 total
Tests:       41 passed, 41 total
Exit code: 1
```

Scoped Ptah diagnostics were unavailable after 45 seconds (9 files unchecked). Tail from `authpi-diagnostics.log` follows.

> TypeScript check still running after 45s. It was not cancelled — retry shortly and the completed result is served from cache.


