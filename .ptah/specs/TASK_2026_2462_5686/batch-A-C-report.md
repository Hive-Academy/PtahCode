# Batch A + C report — TASK_2026_2462_5686

## Status
A: complete. C: complete.

All 191 tests passed across the three focused suites. All three TypeScript checks and ESLint exited 0.

## Files changed
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts` — Discovers configured cloud owners through the bounded source and optional selection port.
- `libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts` — Extends the stored Claude allowance and retains typed fallback causes.
- `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts` — Returns the probe memo expiry as the retry instant on transient failures.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts` — Covers cloud configuration and agent key deduplication.
- `libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts` — Covers scoped pull, push, ledger fallback and immediate retry.
- `libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts` — Covers cooldown timing, identity rejection and independent recovery.
- `.ptah/specs/TASK_2026_2462_5686/batch-A-C-report.md` — Records changes, decisions and verification.

## Batch A — what I did

Added a configured provider source immediately before Ptah CLI discovery with the 3 s limit and shared deadline. Credential owners use the provider-key read. Without a key the cloud decision uses the resolver’s missing-api-key metadata and a known unsupported-config snapshot. The source never calls readiness or the local daemon.

The optional DiscoveryDecisionModel port exposes only getSelection. Its token is `Symbol.for('LaneRoutingDecisionModelConfig')`, identical to `LANE_ROUTING_TOKENS.DECISION_MODEL_CONFIG`. Electron already calls registerLaneRoutingServices in `apps/ptah-electron/src/di/phase-2-libraries.ts`. That binds the symbol in `libs/backend/lane-routing/src/lib/di/register.ts`. The CLI runtime uses useClass registration, so constructor injection completes the wiring.

## Batch C — what I did

Stored Anthropic targets receive up to 12 s, capped by the remaining 24 s budget. The 12 s reservation and shared provider policy are unchanged. The timer rejects before aborting the reader so an abort response cannot win the race. The existing fallback callback prevents caching. Ledger snapshots retain cli-timeout or usage-budget-exhausted only on deadline paths.

A transient Claude probe failure returns the exact memo expiry on fresh and memoized reads. Stored reads preserve the CLI cause. Idle session reads preserve no-open-session. Identity failures receive no retry instant.

## Tests added

`libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts`

- `reads one stored key with decision %s` — provider-key target alone and with a cloud decision. Both failed before implementation.
- `lists a keyless cloud decision without a read` — known missing-key status. Failed before implementation.
- `keeps a selected keyless cloud decision known with one owner lookup` — the selected provider wins without turning the missing key into a read. Failed against the first implementation. After the fix the array matcher still compared attached discovery metadata, so the test checks length and entry separately.
- `omits unconfigured cloud with decision %s` — absent selection and local Ollama stay hidden. Both passed before implementation.
- `deduplicates a shared agent key and keeps a distinct agent key` — provider-key priority and separate agent credentials. Failed before implementation.

`libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts`

- `keeps a four-second stored Claude reading on pull and push when only A refreshes` — distinct windows and scoped refresh. Failed before implementation.
- `times out stored Claude with its own evidence and retries the next pull` — typed timeout and retained windows inside the budget. Failed before implementation.
- `reports exhausted budget without starting a read and retries the next pull` — typed skipped read and cache bypass. Failed before implementation.

`libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts`

- `keeps no-open-session and exposes a retryable idle probe cooldown` — live fallback and memo expiry. Failed before implementation.
- `reports each stored probe retry instant and honors it even on refresh` — exponential delays from 30 s through the 300 s cap. Failed before implementation.
- `never schedules an unverified stored account or substitutes session A` — identity rejection remains isolated through cooldown. Passed before implementation.
- `recovers stored B independently of session A after a thrown probe failure` — B retries on time and returns its own usage. Failed before implementation.

## Checks run

In execution order, including expected failures and reruns.

- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts` — failed (exit 1) · TS2554 before the optional constructor parameter existed
- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts` — failed (exit 1) · 4 failed, 62 passed, 66 total
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts` — failed (exit 1) · 3 failed, 42 passed, 45 total
- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts` — failed (exit 1) · 2 failed, 76 passed, 78 total
- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts` — failed (exit 1) · 3 failed, 76 passed, 79 total
- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts` — passed (exit 0) · 66 passed, 66 total
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts` — passed (exit 0) · 45 passed, 45 total
- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts` — passed (exit 0) · 79 passed, 79 total
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` — passed (exit 0)
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — passed (exit 0)
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json` — passed (exit 0)
- `npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts` — passed (exit 0)
- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts` — failed (exit 1) · 1 failed, 66 passed, 67 total
- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts` — failed (exit 1) · 1 failed, 66 passed, 67 total
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` — passed (exit 0)
- `npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts` — passed (exit 0)
- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts` — passed (exit 0) · 67 passed, 67 total
- `npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts` — passed (exit 0)

The optional `ptah_get_diagnostics` check for all six files ran past 45 s and reported its 1024 MB limit on retry. The separate project-level TypeScript commands above passed, and Jest compiled the specs.

Each ESLint run reported zero errors and two warnings (the existing unused `_error` in plan usage and discovery service file length). The module-boundary rule skipped because the project graph was unavailable. Jest warned about loading the TypeScript configs as ES modules and proceeded.

## Decisions

- Reused the registered global symbol instead of introducing a second alias or importing lane-routing. The Electron composition and singleton registration already match. A host alias could replace the binding later.
- The selected-provider overlap test showed that a keyless decision could still schedule a read. Both aggregate sources now share one lazy owner lookup per call and apply the same missing-key decision rule. This preserves source order and avoids reading the provider slot twice. The standalone provider RPC remains independent.
- Used configured-provider as an internal origin because a stored credential can exist without any lane, CLI store or selected connection. This can be renamed locally without changing the wire contract.
- Used the service’s transient failure predicate and excluded invalid identities. One computed expiry avoids drift between display and enforcement. The retry metadata can be removed independently of the cooldown.
- The initial red discovery run stopped at the missing constructor argument. Temporary reflective construction let the behavior tests run against the original service. The final harness uses direct typed construction.

## Extra reads

No files outside the read set were needed to diagnose a failing check. For planning and fixture typing I also checked CLAUDE.md, the typescript-advanced-types skill, Electron phase-2 composition, CLI runtime registration and the ledger snapshot implementation.

## Left undone / risks

No implementation work remains in A or C. No Electron runtime check, live provider calls, workspace-wide checks or graph generation were run. The optional port relies on the existing symbol spelling. The renderer lane’s plan-limit-tiles, provider-limit-card-vm, stats-limit-view-model and plan-limits.store changes are separate and untouched.

## Clarifications Needed
None
