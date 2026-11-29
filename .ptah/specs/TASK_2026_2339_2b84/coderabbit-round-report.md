# CodeRabbit round for PR #1542

All six findings were confirmed in the provider-surface changes covered by this PR.

| Thread | Verdict | Evidence and change |
| --- | --- | --- |
| PRRT_kwDOPngTds69OUFh | fixed | The previous matcher compared the encoded text of a TOML string with the provider name. `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts:197` parses `config.toml` and inspects the three root settings. `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts:207` covers escaped default and custom providers and TOML literal strings. |
| PRRT_kwDOPngTds69OUFm | fixed | The first error row suppressed a later limit-bearing terminal. `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-lane-events.ts:267` defers the generic row until the terminal selects the single error message. `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-lane-events.spec.ts:495` verifies generic deduplication and that an earlier error still yields one classifier-recognized quota row. |
| PRRT_kwDOPngTds69OUFr | fixed | A reset within the current minute produced the same clock minute, which the classifier could place on the following day. `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-lane-events.ts:338` omits the retry hint in this case. `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-lane-events.spec.ts:562` verifies that quota evidence survives with an unknown reset. |
| PRRT_kwDOPngTds69OUFx | fixed | The lowercased environment variable stem yielded `gemini`. `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/pi-cli.adapter.ts:134` now probes `google`. `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/pi-cli.adapter.spec.ts:1065` pins the exact provider IDs passed to the CLI. [Pi provider documentation](https://upd.dev/badlogic/pi-mono/src/commit/1e334925254b78a74100ec87f9c255cafb4bca99/packages/coding-agent/docs/providers.md#api-keys) |
| PRRT_kwDOPngTds69OUF0 | fixed | Definite negatives covered only the shortlisted providers. `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/pi-cli.adapter.ts:488` records an inconclusive result and returns the existing optimistic boolean for unknown status. `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/pi-cli.adapter.spec.ts:1116` covers a shortlist of entirely definite negatives. |
| PRRT_kwDOPngTds69OUF2 | fixed | The login service cleared only its local auth cache and a refresh could join a preexisting flight. `libs/backend/auth-providers/src/lib/providers/codex/codex-login.service.ts:244` calls the sign-in hook with the child home before reporting success, and `apps/ptah-electron/src/di/codex-login-composition.ts:62` clears the shared probe for that home. `libs/backend/codex-runtime/src/lib/codex-account-probe.ts:176` starts a new flight for explicit refresh and the existing sequence check prevents superseded publication. Specs at `libs/backend/auth-providers/src/lib/providers/codex/codex-login.service.spec.ts:109` and `libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts:306` cover sign-in ordering, refresh and invalidation races. |

## Decisions

- Declared the already locked `smol-toml@1.9.0` as a direct dependency in the root and auth-providers manifests. Parsing Codex's local public configuration handles TOML semantics across the three root settings. Expanding the ad hoc matcher would require duplicating TOML string rules. The dependency and parser call can be replaced at the existing eligibility boundary.
- Deferred generic Codex errors until the terminal so the mapper can select one row using terminal evidence. Immediate emission would require a later update protocol for error rows. The policy can be changed within the mapper.
- Omitted the current-minute retry hint because the existing classifier accepts minute-precision clock text. The text still carries the quota signal, and the classifier can represent an unknown reset.
- Reused Pi's existing optimistic boolean for unknown status. A distinct return value would change the shared adapter contract. The fallback is reversible if an exhaustive official provider check becomes available.
- Wired sign-in invalidation through the existing Electron shared probe. The completion hook passes the child's `CODEX_HOME` and uses the same home resolution as the probe. The hook is optional for hosts without this probe and has no new provider I/O.

## Checks

Logs are under `.ptah/tmp/`. This lane exposed no invocable skill catalog.

| Check | Result | Log |
| --- | --- | --- |
| Auth providers Jest rerun | Pass, 46 tests in 2 suites | `cr-jest-auth-rerun.log` |
| CLI agent runtime Jest | Pass, 91 tests in 2 suites | `cr-jest-cli.log` |
| Codex runtime Jest | Pass, 22 tests in 1 suite | `cr-jest-codex.log` |
| Auth providers library TypeScript | Pass | `cr-tsc-auth-providers.log` |
| CLI agent runtime library TypeScript | Pass | `cr-tsc-cli-agent-runtime.log` |
| Codex runtime library TypeScript | Pass | `cr-tsc-codex-runtime.log` |
| Electron app TypeScript | Pass | `cr-tsc-electron.log` |
| ESLint for changed TypeScript files | Pass, 0 errors and 10 warnings on existing lines | `cr-eslint.log` |
| ESLint for changed manifests | Fail, dependency rule used a pre-edit project graph | `cr-eslint-manifests.log` |
| Scoped Ptah diagnostics, two attempts | Unavailable, 11 files unchecked after each tool deadline. Direct TypeScript and Jest checks passed. | `cr-diagnostics.log`, `cr-diagnostics-rerun.log` |

The manifest lint rule reported the declared dependency as unused. The cached `.nx/workspace-data/project-graph.json` predates the edits and has no `smol-toml` edge from `@ptah-extension/auth-providers`. The service now imports that dependency at `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts:5`. The package manifest retains the declaration for the real import. ESLint had no matching configuration for the two root manifests.

```text
libs/backend/auth-providers/package.json
  19:5  error  The "smol-toml" package is not used by "@ptah-extension/auth-providers" project  @nx/dependency-checks
package-lock.json
  0:0  warning  File ignored because no matching configuration was supplied
package.json
  0:0  warning  File ignored because no matching configuration was supplied
✖ 3 problems (1 error, 2 warnings)
EXIT_CODE=1
```

The initial auth Jest run failed to compile the eligibility suite. The parser annotation now uses the exported `TomlTable` type, and the rerun passed both suites.

```text
TS2322: Type 'TomlTable' is not assignable to type 'TomlTableWithoutBigInt'.
  'string' index signatures are incompatible.
    Type 'TomlValue' is not assignable to type 'TomlValueWithoutBigInt'.
      Type 'bigint' is not assignable to type 'TomlValueWithoutBigInt'.
Test Suites: 1 failed, 1 passed, 2 total
Tests:       16 passed, 16 total
EXIT_CODE=1
```

Ptah diagnostic tail from both attempts

```text
Reason: TypeScript check still running after 45s. It was not cancelled — retry shortly and the completed result is served from cache.
```

