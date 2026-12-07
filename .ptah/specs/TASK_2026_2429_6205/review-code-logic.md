# Code logic review: configureProviderApiKey hotfix (#1715)

Scope read in full: `configureProviderApiKey` and its helpers in `api-key.strategy.ts` (lines ~540-700), the full spec diff, `AuthManager.configureAuthentication` / `doConfigureAuthentication` / `clearAllAuthEnvVars`, `getProviderAuthEnvVar`, `AuthEnv`, and the `authEnv` read sites in `agent-sdk`. I ran nothing; I relied on your reported green runs.

## Findings

### MAJOR-1: a second `configure()` of an env-fallback provider now fails (capability regression)
- Where: `api-key.strategy.ts:594-616` (removed writes) combined with `auth-manager.ts:265-271` and `:404-409`.
- Why: `doConfigureAuthentication` snapshots `process.env`, then `clearAllAuthEnvVars()` deletes `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY` and `ANTHROPIC_BASE_URL` from `process.env` on every call. The removed `process.env[authEnvVar] = trimmed` was the only thing that put the shell value back. So the env fallback now works once per process.
- Trigger: a user with no stored key who exports `ANTHROPIC_AUTH_TOKEN` in the shell. Any later `configureAuthentication` for that provider reads an empty snapshot and returns `configured:false`. Real triggers are `SdkAgentAdapter.reconfigureAuthIfChanged` (`sdk-agent-adapter.ts:663-693`, workspace or provider switch, including switching back), and every sequential `initialize()` / `reset()` (`:746`).
- Old code: the second call succeeded because the first one restored the variable.
- Impact: practical reach is dev-mode and CLI users who rely on shell env only. A packaged Electron app launched from the GUI rarely has the variable. It is the same asymmetry already accepted for the direct-Anthropic path (`auth-manager.spec.ts:756-763`), but this PR widens it to a second path, and no test or user-visible message covers it.
- Fix (optional, small, in `auth-manager.ts`): capture the host env snapshot once, on the first `doConfigureAuthentication`, before any strategy has run, and reuse it. Do not re-read `process.env`, because the proxy and local strategies still write placeholders into it. If you keep it as an accepted limitation, add an `auth-manager`-level test pinning the behaviour and state it in the PR body. Do not describe it as "unchanged".

### MAJOR-2: a real key from a different provider can still reach the third-party host through the snapshot
- Where: `api-key.strategy.ts:605` (`envSnapshot?.[authEnvVar]`) fed by `local-native.strategy.ts:211-212`. This is the Ollama cloud path, which writes `process.env['ANTHROPIC_AUTH_TOKEN'] = apiKey`, a real user key.
- Scenario: Ollama cloud is active, so the real key is in `process.env`. The user then switches to z-ai, which has no stored key. The snapshot is taken before the clear, so `snapshot.ANTHROPIC_AUTH_TOKEN` is the Ollama key. The new code accepts it as z-ai's bearer token, sends it to `api.z.ai`, and logs success. The old code had the same flaw. The PR closes the api-key-strategy source of this (the removed writes were one) but not the Ollama one. The placeholder writes in `configureProxyProvider` (`:431-433`) and `local-proxy.strategy.ts:91-92` produce a bogus "configured" with a placeholder token in the same way, which sends no real secret.
- Why it matters: the method cannot tell "the user's shell" from "a previous Ptah strategy's global write". That is the root cause behind issue point 1, and it is only half fixed.
- Fix: removing `local-native.strategy.ts:211-212` (one or two lines, the real-key write) is in the 1-2 line exception you gave. The audit says nothing reads these. Check `local-native.strategy.spec.ts` for assertions that pin the write. Otherwise list it explicitly in the PR as remaining, with the redesign owning it.

### MINOR-1: `as keyof AuthEnv` is redundant
- `api-key.strategy.ts:620,666`. `ProviderAuthEnvVar` is `'ANTHROPIC_AUTH_TOKEN' | 'ANTHROPIC_API_KEY'`, which is already a subset of `keyof AuthEnv`. The cast can mask a future widening of that union. Drop it. Not a behaviour issue.

### MINOR-2: the `authEnvVar === 'ANTHROPIC_API_KEY'` guard is still ahead of the generic fallback
- `api-key.strategy.ts:578-591`. It is correct and now consistent with the rest of the method. After this change the second branch is only reachable for `ANTHROPIC_AUTH_TOKEN`, so the two branches could be one. A readability point only.

No BLOCKER found.

## 1. Correctness of the new fallback logic

Enumerating `authEnvVar` (the type admits only two values; `getProviderAuthEnvVar` defaults to `ANTHROPIC_AUTH_TOKEN` for an unknown id, though an unknown id returns earlier at `:559-569`):

| authEnvVar | stored key | snapshot | old | new |
| --- | --- | --- | --- | --- |
| API_KEY | none | any | refuse (guard) | refuse (unchanged) |
| AUTH_TOKEN | none | AUTH_TOKEN set (non-blank) | configure with it | same |
| AUTH_TOKEN | none | AUTH_TOKEN unset, API_KEY set | configure with the Anthropic key (the bug) | refuse (the fix) |
| AUTH_TOKEN | none | AUTH_TOKEN `''` or whitespace, API_KEY set | `??` does not skip `''`, so `''` is trimmed to nothing and it refuses | same, refuses |
| AUTH_TOKEN | none | both unset | refuse | refuse |
| any | stored key | any | stored key wins | same |

The old `?? ANTHROPIC_AUTH_TOKEN` term was dead for every provider that reached the branch, as the new comment says. The only behaviour removed is the `ANTHROPIC_API_KEY` to AUTH_TOKEN-provider attribution, which is the security fix. Nothing else is silently removed except what MAJOR-1 describes, which comes from removing the global write rather than from the fallback expression. A user who exported `ANTHROPIC_API_KEY` deliberately for a custom bearer gateway loses that route. The error message points them to Settings, which is the right outcome.

## 2. Blast radius of removing the global writes

I searched production code for `process.env['ANTHROPIC_*']`, `process.env.ANTHROPIC_*`, and for `process.env` passed as an argument or spread.

- Direct readers of the three variables, non-spec, non-`.ptah`:
  - `auth-manager.ts:266-268` is the snapshot, a read for the fallback. Covered in MAJOR-1.
  - `active-provider-resolver.ts:45`, `workspace-provider-profile-resolver.ts:101`, `keyless-api-key-auth-migration.ts:33` read `ANTHROPIC_API_KEY` as a direct-Anthropic probe. They check secret storage first. For an `ANTHROPIC_API_KEY`-keyed custom gateway the removed write was a false positive, so removal is more correct. Fine.
  - `sdk-query-runner.service.ts:402` reads `(options.env ?? process.env)['ANTHROPIC_AUTH_TOKEN']` for the Codex placeholder guard. `options.env` is always set on the paths that reach it, so it never needs the real key. Fine.
- Child-process spawners in `agent-sdk` get the credential from `authEnv`, not from `process.env`:
  - `sdk-query-options-builder.ts:2013-2018` (`...process.env, ...buildTierEnvDefaults(effectiveAuthEnv), ...effectiveAuthEnv`), where `effectiveAuthEnv` is `authEnvOverride ?? this.authEnv` (`:1396-1398`).
  - `sdk-query-runner.service.ts:783-791` spreads `authEnv`.
  - `sdk-model-service.ts:1434` spreads `authEnv` after `process.env` for the models bridge.
  - `build-safe-env.ts` builds from `authEnv` plus a safe allowlist. `claude-sdk-lane-options.ts:44,195` uses `buildSafeEnv(authEnv)`.
  - `session-query-executor.service.ts:1743` and `sdk-query-options-builder.ts:2022` read `{...process.env, ...effectiveAuthEnv}` only for a timeout value.
- CLI lanes (`cli-adapter.utils.ts:328`, `lane-acp-spawn.ts:21`): they spawn from `{...process.env, ...CLI_CLEAN_ENV}`. These are provider-agnostic CLIs (agy, Grok and similar) that previously inherited the leaked key by accident. They must not depend on it. `provider-auth-resolver.ts:517-541` builds lane credentials explicitly from stored keys and blanks the three variables. `ptah-cli-registry.ts` builds its own `AuthEnv` (`:1562-1588`). So each lane gets its credential on an explicit path.
- `provider-rpc.handlers.ts:527,557` read `this.authEnv`, the same singleton.

I found no consumer that is now broken. Not determinable by static reading: whether any user-launched external tool (a terminal the app spawns, an MCP server child) relied on inheriting the provider token. That is the leak itself, so I would not preserve it.

## 3. Type soundness

`ProviderAuthEnvVar` is a literal union of two keys, both declared `?: string` on `AuthEnv` (`auth-env.types.ts:7,9`). The index assignment `authEnv[authEnvVar as keyof AuthEnv] = trimmed` is sound, since `keyof AuthEnv` includes more keys, all of them `string | undefined`, so the write needs `string`, which it is. `tsc` is clean per your run. The credential lands on the property the SDK path reads: the `...effectiveAuthEnv` spread puts `ANTHROPIC_AUTH_TOKEN` or `ANTHROPIC_API_KEY` into the child `env`. `authEnv` passed in is the shared `AuthManager.authEnv` (`auth-manager.ts:308-311`), the same object `SdkQueryOptionsBuilder` receives. The cast is redundant (MINOR-1).

## 4. Test rigour

Would each added or changed test fail against the pre-change code?

- `refuses envSnapshot.ANTHROPIC_API_KEY for a bearer-token provider` (z-ai) and the custom-entry twin: yes. Old code configured with `misplaced-key`, so `configured` would be `true`. They also assert no `switchActiveProvider` call and no `authEnv` write, so they are not vacuous.
- `leaves the global env intact on the stored-key path`: yes. The old code overwrote the seeded `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN` sentinels, so `expectForeignGlobalEnvIntact` fails. Seeding sentinels is what makes this non-tautological, since a plain "is undefined" check would also pass on a machine that never wrote them.
- `leaves the global env intact on the env-fallback path`: yes, same reasoning (the old code wrote `snapshot-zai-token` over the sentinel).
- `leaves the global env intact for an ANTHROPIC_API_KEY-keyed entry`: yes. The old code set `process.env.ANTHROPIC_API_KEY`, and the helper asserts it is undefined.
- Requesty passthrough and gateway edits: `expectNoGlobalAuthEnvWrites()` is meaningful only because `beforeEach` clears the three variables (`:429`). The old `toBe('gw-key')` assertions were inverted, and old code would fail the new ones.
- Hygiene: `beforeEach` saves and clears the three variables, and `afterEach` restores them (or deletes if they were unset). That removes the leak from the earlier blind `delete` and is independent of test order. Strategies that still write `process.env` (proxy provider) are cleaned by the same `afterEach`. I found no cross-test leakage. A minor point: `jest.clearAllMocks()` does not reset implementations, but that was already the case.
- Gaps: no test pins MAJOR-1 (re-entrancy), and no positive test shows an ANTHROPIC_API_KEY-keyed provider is still refused when the snapshot carries `ANTHROPIC_AUTH_TOKEN` (the two variables crossing the other way). Neither is a defect in the added tests.

## 5. Anything still leaking in `configureProviderApiKey`

- Global env: no writes remain in this method. Verified by reading `:540-700`; `switchActiveProvider` was not seen writing a credential variable (it is not in the grep hits for the three variables).
- Logs: keys appear only as `length`, `<set>`, and the prefix format check. The base URL is logged, but it is a routing hint. A user-set override URL could carry userinfo (`https://user:pass@host`), which gets logged at `:612`, `:624` and `:672-676`. That was already true before and is not in scope.
- Via the snapshot: see MAJOR-2.

## 6. Re-entrancy

Worse than before for env-fallback providers (MAJOR-1). Before, the strategy re-published the shell value into `process.env`, so the next `AuthManager` snapshot saw it again, and the second call worked. Now the first call consumes it and `clearAllAuthEnvVars` deletes it, so the second call sees `undefined`. For stored-key providers it is unchanged and fine (the key comes from secret storage each time). It also improves one thing: provider A's stored key no longer sits in `process.env` for provider B's next snapshot to pick up, which closes the A to B hop for api-key-strategy providers. In practice it matters for dev and CLI users with env-only keys; it does not matter for stored-key users.

## Not determined

- Whether `local-native.strategy.spec.ts` pins the Ollama global write (I did not open it).
- Whether any shipped end-user flow depends on the env fallback at all.

## Verdict

CHANGES REQUESTED

The security fix itself is correct and well tested, and I found no BLOCKER. The request is narrow: either fix MAJOR-1 (capture the host env once in `AuthManager`) or record it explicitly as a known regression with a pinning test and in the PR body. For MAJOR-2, remove the one-line real-key write in `local-native.strategy.ts:211-212` if its spec allows, otherwise state the remaining hop in the PR.
