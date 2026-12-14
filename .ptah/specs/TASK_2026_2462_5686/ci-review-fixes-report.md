# CI review fixes — TASK_2026_2462_5686

## Findings

| Finding | Severity | Status | Files touched |
| --- | --- | --- | --- |
| 1. Cloud lookup timeout cached as complete | Major | Fixed | libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts, libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts, libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts |
| 2. Late stored Claude push dropped | Major | Fixed | libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts, libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts, libs/backend/rpc-handlers/src/lib/handlers/plan-limits-broadcaster.ts, libs/backend/rpc-handlers/src/lib/handlers/plan-limits-broadcaster.spec.ts |
| 3. Ambient cooldown missing its reason | Minor | Fixed | libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts, libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts |
| 4. Parse failure advertised an unused retry | Minor | Fixed | libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts, libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts |
| 5. REST parameter flagged as a home directory | CI blocker | Fixed | scripts/check-home-paths.mjs, scripts/check-home-paths.test.mjs |

## What changed, per finding

1. Discovery retains the configured-provider promise and checks the source outcome. An undefined source marks the roster incomplete and bypasses snapshot caching. A resolved array with no owner stays complete.
2. The broadcaster derives its assembly timeout from the exported snapshot budget. The transport keeps its independent 10-second timeout.
3. The ambient fallback keeps no-open-session and copies the probe reason alongside its retry time on fresh and cached failures.
4. Stored parse failures retain their diagnostic reason and internal cooldown. The service removes any incoming retry timestamp before applying the rule below.
5. The placeholder character class in isPlaceholder now accepts a leading colon. No skill document changed.

## The retryAfter rule

The comment above CLAUDE_RETRY_REASONS in plan-usage.service.ts limits advertised Claude probe cooldowns to reasons the renderer schedules. A transient failure with a valid source must carry cli-backoff, cli-timeout, cli-unavailable, cli-exit-error or cli-not-signed-in. Other cooldowns stay local.

## Tests added

| Path | Test | Assertion |
| --- | --- | --- |
| libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts | retries a timed-out cloud lookup on the next unforced discovery | Timeout flags an incomplete roster. The next discovery includes the saved account and clears the flag. |
| libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts | completes discovery without a configured cloud key | No cloud entry and no incomplete flag. |
| libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts | does not cache incomplete discovery or serve an earlier complete entry after it (extended) | The next unforced pull returns a complete Ollama roster. |
| libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts | broadcasts stored Claude after slow discovery (hung: %s) | The actual broadcaster and snapshot service send the late reading or bounded unavailable result and clear timers. |
| libs/backend/rpc-handlers/src/lib/handlers/plan-limits-broadcaster.spec.ts | clears pushing after the bound when the broadcast never settles, so the next change pushes (updated) | The transport still releases a blocked push at 10 seconds. |
| libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts | keeps no-open-session and exposes a retryable idle probe cooldown (extended) | Both fresh and memoized failures carry cli-unavailable with the timestamp. |
| libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts | keeps stored Claude parse failures on a local cooldown without advertising a retry | The reason survives, the timestamp is absent and refresh reuses the failure. |
| scripts/check-home-paths.test.mjs | allows a route parameter while still flagging a real user segment | The route parameter passes and a real segment still triggers the guard. |

## Checks run

All commands exited 0 on the final run. Jest, TypeScript and ESLint ran sequentially under the repository's verify.mjs --exec lock.

| Command | Result |
| --- | --- |
| `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts` | 70 passed |
| `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts libs/backend/rpc-handlers/src/lib/handlers/plan-limits-broadcaster.spec.ts libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.spec.ts` | 148 passed across three suites |
| `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts` | 80 passed |
| `node --test scripts/check-home-paths.test.mjs` | 8 passed |
| `node scripts/check-home-paths.mjs --all` | Passed, zero hits |
| `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` | Passed |
| `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` | Passed |
| `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json` | Passed |
| `npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts libs/backend/rpc-handlers/src/lib/handlers/plan-limits-broadcaster.ts libs/backend/rpc-handlers/src/lib/handlers/plan-limits-broadcaster.spec.ts libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts scripts/check-home-paths.mjs scripts/check-home-paths.test.mjs` | Passed with 0 errors and 2 warnings |

The supplemental Ptah diagnostics tool exceeded its 1 GB memory limit. The three direct project type checks above passed, and Jest compiled the changed specs.

## Decisions

A 12-second discovery can consume the old 10-second push window before a stored Claude read starts. The new assembly bound is the 24-second snapshot budget plus one second for timer dispatch and assembly. This preserves the full read allowance. A fake-clock ledger change exercised 12 seconds of discovery plus an 11,999 ms read. The renderer transport received the reading at the end of that work. A never-settling owner produced an unavailable result within the same bound. A wedged assembly and a wedged transport have separate safeguards.

## Left undone / risks

A push can now spend up to 25 seconds assembling and 10 seconds broadcasting after debounce. The backend reason list must stay aligned with the store. ESLint retained existing warnings for file length in discovery and an unused _error in plan usage. The pre-existing task.md edit was left untouched. Verification used the requested focused suites and a mocked renderer transport. No application was started.

## Clarifications Needed

None
