# P2 Kimi ACP merge from main

The merge remains in progress with the resolutions staged. The task was handled in the assigned implementation lane.

## Conflict resolutions

| File | Resolution |
| --- | --- |
| `oauth-proxy.strategy.spec.ts` | Removed the incoming Kimi OAuth/API-key proxy tests and kept the surrounding OAuth proxy coverage, including Codex and teardown. |
| `register.ts` | Kept main's clock and Claude idle CLI usage factory at the PlanUsageService boundary. Removed the retired Kimi auth injection. |
| `plan-usage.service.spec.ts` | Kept main's Claude CLI reader fixture and dropped the Kimi credential fixture. The mock now matches the merged service constructor. |
| `plan-usage.service.ts` | Dropped the Kimi label, OAuth dependency, and reader registration. Kept main's Claude CLI reader and Grok's local session usage and no-account-source behavior. Preserved main's credential bypass for Grok and Antigravity. |
| `provider-owner.resolver.spec.ts` | Dropped the Kimi auth status double and constructor argument, retired Kimi provider-slot tests, and Kimi proxy-session tests. Kept the Z.AI provider-slot assertions and Kimi CLI-store coverage alongside main's owner tests. |
| `provider-owner.resolver.ts` | Kept the Ollama import and removed the Kimi placeholder import. Main's Antigravity implementation superseded the code that used the branch's Zod import, so the import was removed. |
| `lane-limit-lookup.service.spec.ts` | Kept main's Grok session and ledger-owner regression alongside P2's Kimi known-owner regression, which verifies that no usage reader is called. |

## Other merged files and leftover search

- Updated `lane-limit-lookup.service.ts` to keep Kimi in `NO_USAGE_SOURCE_CLIS` while resolving the real CLI-store owner for Kimi and Grok. Kimi uses the existing known no-usage planner. Grok still uses its session usage reader and ledger evidence.
- Searched the staged tree with `git grep -inE 'kimi-code|KimiCode|X-Msh-|kimi[_-]oauth|ownerForKimi' -- ':!*.md'` and checked auth, proxy, and rotation terms. Remaining identifiers refer to the CLI install/store path, retired-ID safety coverage, or existing UI audit metadata for an absent component. Existing Z.AI fixtures labeled Kimi predate this merge. No active Kimi OAuth or Anthropic-compatible provider references remained outside the conflict edits.
- Used Git's merge stages and staged-tree search for authoritative conflict and leftover checks. Ptah's worktree search returned the pre-resolution content and capped the output.

## Focused verification


### Check

~~~powershell
npx.cmd tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
~~~

Exit 0.

### Check

~~~powershell
npx.cmd tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
~~~

Exit 0.

### Check

~~~powershell
npx.cmd tsc --noEmit --project libs/backend/acp-runtime/tsconfig.lib.json
~~~

Exit 0.

### Check

~~~powershell
npx.cmd tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
~~~

Exit 0.

### Check

~~~powershell
npx.cmd jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.spec.ts libs/backend/auth-providers/src/lib/providers/register-providers.spec.ts libs/backend/auth-providers/src/lib/quota/plan-usage.accounts.spec.ts libs/backend/auth-providers/src/lib/quota/plan-usage.rejection.spec.ts libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.spec.ts
~~~

Exit 0.

~~~text
Test Suites: 6 passed, 6 total
Tests:       174 passed, 174 total
Snapshots:   0 total
~~~

### Check

~~~powershell
npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.sign-in.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/grok-cli.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/kimi-cli.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/pi-cli.adapter.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-owner-read.accounts.spec.ts
~~~

Exit 0.

~~~text
Test Suites: 11 passed, 11 total
Tests:       433 passed, 433 total
Snapshots:   0 total
~~~

### Check

~~~powershell
npx.cmd jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/profiles/kimi-acp-profile.spec.ts
~~~

Exit 0.

~~~text
Test Suites: 1 passed, 1 total
Tests:       6 passed, 6 total
Snapshots:   0 total
~~~

### Check

~~~powershell
npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/container.smoke.spec.ts apps/ptah-electron/src/di/provider-session-composition.spec.ts
~~~

Exit 134.

~~~text
<--- Last few GCs --->
[17296:000001FFB1CD0000]   249546 ms: Scavenge (during sweeping) 2033.9 (2051.9) -> 2030.5 (2051.9) MB, pooled: 2.5 MB, 4.56 / 0.00 ms (average mu = 0.186, current mu = 0.058) allocation failure; 
[17296:000001FFB1CD0000]   250513 ms: Incremental Mark-Compact (reduce) 2038.0 (2055.9) -> 2035.5 (2050.7) MB, pooled: 0.0 MB, 233.72 / 0.01 ms (+ 590.2 ms in 116 steps since start of marking, biggest step 9.6 ms, walltime since start of marking 967 ms) (
FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory
----- Native stack trace -----
 1: 00007FF733F190B6 node::SetAbortHandler+54
 2: 00007FF733F194D2 node::OnFatalError+978
 3: 00007FF7345D9197 v8::Object::GetCreationContext+567
 4: 00007FF7345D912A v8::Object::GetCreationContext+458
 5: 00007FF7344E8B27 SSL_CTX_set_stateless_cookie_verify_cb+222183
 6: 00007FF732C4F29A v8::base::OS::SNPrintF+51306
 7: 00007FF732C4CDF8 v8::base::OS::SNPrintF+41928
 8: 00007FF732C4CC4D v8::base::OS::SNPrintF+41501
 9: 00007FF732C4C212 v8::base::OS::SNPrintF+38882
10: 00007FF7339CE9FC v8_inspector::String16::String16+63020
11: 000001FFD9C3F43A 
~~~

### Check

~~~powershell
npx.cmd eslint libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.spec.ts libs/backend/auth-providers/src/lib/di/register.ts libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.spec.ts libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts
~~~

Exit 0.

### Electron Jest retry

~~~powershell
$env:NODE_OPTIONS = '--max-old-space-size=4096'
npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/container.smoke.spec.ts apps/ptah-electron/src/di/provider-session-composition.spec.ts
~~~

The heap setting applies only to the retry shell.

Exit 1.

~~~text
FAIL ptah-electron apps/ptah-electron/src/di/provider-session-composition.spec.ts (233.24 s)
  ● Electron provider-session composition › leaves the Antigravity sign-in check to ACP on open
    expect(jest.fn()).not.toHaveBeenCalled()
    Expected number of calls: 0
    Received number of calls: 1
    1: called with 0 arguments
      181 |       authenticationCheckedOnOpen: true,
      182 |     });
    > 183 |     expect(ensureTokensFresh).not.toHaveBeenCalled();
          |                                   ^
      184 |     await binding.dispose();
      185 |     await h.scope.dispose();
      186 |   });
      at Object.<anonymous> (src/di/provider-session-composition.spec.ts:183:35)
  ● Electron provider-session composition › dispose before register closes the pool once and tracks nothing
    expect(received).toBe(expected) // Object.is equality
    Expected: false
    Received: true
      219 |     await Promise.all([binding.dispose(), binding.dispose()]);
      220 |     expect(dispose).toHaveBeenCalledTimes(1);
    > 221 |     expect(hasElectronProviderSessionBindings()).toBe(false);
          |                                                  ^
      222 |     await h.scope.dispose();
      223 |   });
      224 | });
      at Object.<anonymous> (src/di/provider-session-composition.spec.ts:221:50)
ReferenceError: You are trying to `require` a file after the Jest environment has been torn down. From src/di/container.smoke.spec.ts.
      874 |   filePath: string,
      875 | ) => {
    > 876 |   const Database = require('better-sqlite3') as new (
          |                    ^
      877 |     file: string,
      878 |   ) => SqliteDatabase;
      879 |   return new Database(filePath);
      at SessionStoreDatabase.defaultBetterSqlite3Factory [as factory] (../../libs/backend/persistence-sqlite/src/lib/sqlite-connection.service.ts:876:20)
      at SessionStoreDatabase.open (../../libs/backend/persistence-sqlite/src/lib/session-store/session-store-database.ts:60:21)
      at SessionStoreDatabase.ready (../../libs/backend/persistence-sqlite/src/lib/session-store/session-store-database.ts:46:27)
      at SessionStatsRepository.reconcilePage (../../libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts:597:33)
      at SessionStatsRepository.reconcileFinalizations (../../libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts:580:24)
      at ../../libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.ts:186:31
Test Suites: 1 failed, 1 passed, 2 total
Tests:       2 failed, 77 passed, 79 total
Snapshots:   0 total
Time:        320.755 s
Ran all test suites within paths "apps/ptah-electron/src/di/container.smoke.spec.ts", "apps/ptah-electron/src/di/provider-session-composition.spec.ts".
~~~

### Electron fixture follow-up

The merged composition spec reused the Antigravity adapter for both profiles. The Kimi probe invoked the shared mock, so the Antigravity assertion failed before disposal and left a binding registered for the next test. The fixture now resolves distinct adapters by profile. This preserves Antigravity's deferred check and tests Kimi without an auth hook. The earlier retry passed the container smoke suite and emitted a SQLite teardown warning.


~~~powershell
npx.cmd eslint apps/ptah-electron/src/di/provider-session-composition.spec.ts
~~~


Exit 0.
The composition rerun uses `$env:NODE_OPTIONS = '--max-old-space-size=4096'` in its shell.

~~~powershell
npx.cmd jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/provider-session-composition.spec.ts
~~~


Exit 0.

~~~text
Test Suites: 1 passed, 1 total
Tests:       12 passed, 12 total
Snapshots:   0 total
~~~

## Final state

All four typechecks and both scoped ESLint commands passed. The focused suites passed across the runs, including all 12 Electron composition tests after the fixture fix. The Electron container smoke suite emitted a SQLite teardown warning during its passing run.

`git ls-files -u` returned no entries and `git rev-parse --verify MERGE_HEAD` returned `2f687181c70627ae7bd57449545a1cadcd2147aa`. The full staged diff whitespace check flagged incoming task Markdown outside this resolution. The focused check below passed.

~~~powershell
git diff --cached --check -- libs/backend/auth-providers libs/backend/cli-agent-runtime apps/ptah-electron/src/di/provider-session-composition.spec.ts
~~~
