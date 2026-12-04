# CR1-A review fixes

## C4 — Fixed

- Evidence. Before the fix, `libs/backend/agent-sdk/src/lib/background-run/background-model-router.ts:88-104` disarmed the SDK Enhancement and curator deadline before `assertTargetDispatchable` and `decideCell`. Both checks run through the abort-aware `whileActive` helper, but the owner could no longer time out. `background-run-owner.ts:89-98` shows what disarm and restart do.
- Change. In `background-model-router.ts:90-118`, the original deadline covers both dispatch checks. Inside the final abort-aware dispatch callback, Enhancement gets its full execution timer and the Claude SDK curator hands over to its existing queue and turn budgets. Extending the original timer across curator startup and execution would restore the 120-second cut.
- Regression coverage in `background-model-router.spec.ts:153` exercises a stuck dispatchability check for the curator and a stuck eligibility check for Enhancement. The existing long-running curator, caller and host cancellation, and Enhancement execution-budget tests passed.

## C5 — Fixed

- Evidence. `libs/backend/agent-sdk/src/lib/background-run/sdk-background-runner.ts:75` formerly forwarded only endpoint availability. `helpers/sdk-query-runner.service.ts:729-742` and `:885-896` use that availability to wire Ptah MCP for default tool access. The curator at `curator-llm-adapter/sdk-internal-query.curator-llm.ts:153-167` is the SDK caller that can send `off`. It already pairs `off` with a stopped endpoint. Enhancement explicitly uses `optional` at `libs/backend/skill-synthesis/src/lib/skill-enhancer.service.ts:1075-1088`. Other production `off` sites were on native-only paths. Enhanced guidance checks the runtime at `libs/backend/agent-generation/src/lib/services/enhanced-prompts/enhanced-prompts.service.ts:1130`. Skill drafts and judging require a native Setup launch at `libs/backend/rpc-handlers/src/lib/skills-sh/services/skill-draft-generation.service.ts:176` and `skills-sh/services/skill-judge.service.ts:693`. Direct one-shot SDK callers bypass the background runner.
- Change. Gate `mcpServerRunning` on the explicit `off` value in `sdk-background-runner.ts:75`. Port forwarding and the behavior for optional, required, or omitted policy values stay as before.
- Regression coverage in `sdk-background-runner.spec.ts:130` exercises default tool access, `off`, and a running endpoint together. The existing SDK wiring fixtures now use the production callers' optional policy to exercise the enabled path.

## C6 — Fixed

- Evidence. `libs/backend/cli-agent-runtime/src/lib/background-run/background-json.ts:19-28` already parses the native JSON. The adapter formerly discarded it at `sdk-internal-query.curator-llm.ts:197-219`. The adapter's text brace scanner counts a closing brace inside quoted content as structural. The Claude SDK curator path disables structured output in `dispatch` at `:241-244`.
- Change. `libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.ts:217-224` prefers native parsed JSON, including JSON-only results, and passes it to the existing extraction and resolution schemas at `:326-356`. Claude SDK still takes the legacy text parsing path.
- Regression coverage in `sdk-internal-query.curator-llm.provider-session.spec.ts:153` checks literal braces in a native extraction and a JSON-only merge resolution. The existing Claude SDK curator tests passed.

## C7 — Fixed

- Evidence. `sdk-internal-query.curator-llm.ts:326-336` parsed the envelope and filtered its items, but previously returned an empty array even when a nonempty array contained only invalid drafts. The adapter maps `null` to `no-output` at `:105-108`. The window runner abandons the pass on `no-output` and increments completed windows for `extracted` at `libs/backend/memory-curator/src/lib/curator-llm/curator-window-runner.ts:218-240`. `memory-curator.service.ts:784-793` records `no-output` separately from a completed empty run.
- Change. For native results, return `null` when a nonempty array yields no valid drafts. Explicitly empty arrays and mixed arrays still succeed. The Claude SDK extraction semantics are preserved under the lane's compatibility rule.
- Regression coverage in `sdk-internal-query.curator-llm.provider-session.spec.ts:176` checks all-invalid, empty, and mixed native arrays.

## C8 — Fixed

- Evidence. `libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts:140-168` returns `null` for an explicitly requested provider that is already active. `background-target-resolver.ts:91-111` carries that ambient-auth choice forward. `libs/backend/agent-sdk/src/lib/internal-query/internal-query.service.ts:115-145` waits for a slot before starting the SDK. `helpers/sdk-query-runner.service.ts:455-475` then awaits SDK and policy startup, and `:699-705` and `:772-781` show where ambient auth and process environment are read. Before the fix, the only provider receipt came just before SDK invocation at `:506-519` and did not enforce the admitted pin. The Setup SDK snapshot already uses explicit auth at `background-target-resolver.ts:177-198`.
- Change. `background-target-resolver.ts:100-108` attaches a synchronous guard when a pinned SDK target gets ambient auth. `background-run.types.ts`, `sdk-background-runner.ts`, and the internal query service and types carry it to `sdk-query-runner.service.ts:465`. The guard runs after the slot and asynchronous SDK startup, before building launch options or invoking the SDK. It re-reads the same active provider source used at admission and throws a typed `BackgroundRunError` with cause `auth` and code `active-provider-changed` if the provider differs. The code is declared in `background-run.errors.ts:40`. The curator at `sdk-internal-query.curator-llm.ts:179-184` treats this refusal as a stall without trying a different provider. Existing fallback for ordinary auth failures remains available. The guard is excluded from result targets.
- Regression coverage in `background-target-resolver.spec.ts:99` changes the foreground provider after resolution. `sdk-background-runner.spec.ts:138` exercises a real concurrency slot and typed refusal. `sdk-query-runner.service.spec.ts:229` changes state during async SDK loading and checks that the SDK query is never invoked. `sdk-internal-query.curator-llm.provider-session.spec.ts:193` checks that the curator does not fall back on this refusal.

## Focused verification

All commands ran in the assigned worktree. The PowerShell `npx.ps1` launcher was blocked by execution policy, so the checks used the equivalent Windows `npx.cmd` launcher.

```powershell
npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/background-run/background-model-router.spec.ts libs/backend/agent-sdk/src/lib/background-run/sdk-background-runner.spec.ts libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.provider-session.spec.ts libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.spec.ts
```

PowerShell blocked the launcher before Jest ran.

```powershell
npx.cmd jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/background-run/background-model-router.spec.ts libs/backend/agent-sdk/src/lib/background-run/sdk-background-runner.spec.ts libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.provider-session.spec.ts libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.spec.ts
```

First iteration. Two fixture issues surfaced: the MCP policy fixture needed to preserve the request's discriminated union and the new curator assertions needed to allow schema defaults. Both were corrected.

```powershell
npx.cmd jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/background-target-resolver.spec.ts
```

Passed all 29 tests in one suite.

```powershell
npx.cmd jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/background-run/background-model-router.spec.ts libs/backend/agent-sdk/src/lib/background-run/sdk-background-runner.spec.ts libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.provider-session.spec.ts libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.spec.ts libs/backend/agent-sdk/src/lib/internal-query/internal-query.service.spec.ts
```

First iteration exposed a missing pinned provider ID in the direct-runner test fixture. After correcting the fixture, the same command passed all 241 tests in six suites.

```powershell
npx.cmd eslint libs/backend/agent-sdk/src/lib/background-run/background-model-router.spec.ts libs/backend/agent-sdk/src/lib/background-run/background-model-router.ts libs/backend/agent-sdk/src/lib/background-run/background-run.errors.ts libs/backend/agent-sdk/src/lib/background-run/background-run.types.ts libs/backend/agent-sdk/src/lib/background-run/sdk-background-runner.spec.ts libs/backend/agent-sdk/src/lib/background-run/sdk-background-runner.ts libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.provider-session.spec.ts libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts libs/backend/agent-sdk/src/lib/internal-query/internal-query.service.ts libs/backend/agent-sdk/src/lib/internal-query/internal-query.types.ts libs/backend/auth-providers/src/lib/auth/background-target-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/background-target-resolver.ts
```

Passed for all 14 changed TypeScript files.

The foreground-switch behavior was verified with resolver, concurrency, and SDK invocation unit tests. Live provider sessions and whole-project standalone type checks were outside this verification run. Other worktree changes belong to parallel lanes.
