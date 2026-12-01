# Batches

One batch. See `context.md` for the full root-cause analysis and design; this is the executor
brief.

## Batch 1 — Kimi plan-usage reader + lane-router wiring

**Executor:** `kimi` CLI lane (backend-developer role, per `ptah_route_decide` routeId
`b2d47634-56d4-45c5-b8f0-636e8b08ee1e`, phase `implement`).

**Write set:**
- `libs/backend/auth-providers/src/lib/quota/readers/kimi-cli-usage.source.ts` (new)
- `libs/backend/auth-providers/src/lib/quota/readers/kimi-cli-usage.source.spec.ts` (new)
- `libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts` (add
  `kimiCliStoreOwnerKey()`)
- `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts` (register the reader,
  `READER_SOURCE_LABELS.kimi`)
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-owner-read.ts` (remove the
  hardcoded `case 'kimi'`, add `'kimi'` to `KEYLESS_READ_PROVIDERS`)
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts`
  (remove `'kimi'` from `NO_USAGE_SOURCE_CLIS`)
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.spec.ts`
  (update the now-wrong "before a run" test)
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts`
  (update the TASK_2026_2350_e21a test)
- `libs/shared/src/lib/utils/plan-limits/evidence-precedence.ts` (add `'kimi'` to
  `SLOW_LIMIT_PROVIDERS`)
- Optionally `libs/backend/auth-providers/src/lib/quota/plan-usage.service.spec.ts` (add a
  registration test mirroring the existing `antigravity` one, ~line 1577)
- Optionally `libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.spec.ts` (mirror
  any existing `antigravityCliStoreOwnerKey` coverage for `kimiCliStoreOwnerKey`)

**Read set (reference, do not write):**
- `libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts` (pattern —
  env allowlist, candidates, guarded spawn; ignore its billing-circuit-breaker logic, not needed)
- `libs/backend/auth-providers/src/lib/quota/readers/fallback-usage.runner.ts` (reuse
  `runFallbackUsage`/`createNodeFallbackExecutor` contracts — `FallbackExecutor`/`FallbackProcess`)
- `libs/backend/auth-providers/src/lib/quota/readers/fallback-usage.constants.ts`
- `libs/backend/auth-providers/src/lib/quota/readers/plan-usage-reader.types.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-owner-read.ts` (full file —
  shared by lane lookup and dashboard discovery; doc comment needs a one-line update)
- `libs/shared/src/lib/types/plan-limit.types.ts` (`PlanLimitWindow`, `PlanWindowKind`,
  `UsageSourceLabel`, `PlanLimitSource`)
- `libs/shared/src/lib/utils/plan-limits/evidence-precedence.ts`

**Contract (from context.md, do not re-derive):**
- Spawn `kimi web --json --port <free-port>` (argument array, no shell, `windowsHide: true`,
  stdin ignored, fresh private temp cwd, allow-listed env with no provider keys).
- Ready line on stdout: `{origin, ws_url, token, kimi_agent_protocol_version}`.
- `GET {origin}/api/v1/oauth/usage` AND `POST {origin}/api/v1/shutdown` **both** need
  `Authorization: Bearer <token>` (shutdown without it is 401 — live-verified in this session,
  contradicts the docs' implication that shutdown needs no auth).
- Response envelope: `{code, msg, data, request_id}` — `data.kind` is `'ok' | 'error'`;
  `data.quota.usages` keyed by whichever of `limit5h`/`limit7d`/`monthTotal`/`monthCode` are
  present, each `{usedRatio: 0..1, resetAt?: RFC3339}`; `data.quota.extraUsage` is `{...}` or
  `null`.
- Window mapping, `usedSource`/`source` labels, and "no billing breaker needed" — see
  context.md § Window mapping / § Design decision.
- Never log, throw-with, or return the token in any string. Always attempt shutdown before
  resolving; `runFallbackUsage`'s own `stopRun()`/`killTree` is the backstop on timeout/cancel.
- Reuse `runFallbackUsage<T>` (do not write a new cache/single-flight/backoff layer) by writing a
  custom `FallbackExecutor` whose `start()` does: spawn → wait for ready line → GET usage → POST
  shutdown → resolve `result` with the usage response body text; `closed` resolves on the child's
  `exit`/`close`.
- Guard, like `createAntigravityCliUsageReader`, against being asked for an owner that is not
  this machine's Kimi CLI-store owner (`target.ownerRef.key !== kimiCliStoreOwnerKey()`) →
  `sourceInvalid: true`.
- `plan-owner-read.ts`: delete the `case 'kimi'` special case; add `'kimi'` to
  `KEYLESS_READ_PROVIDERS` so it falls through to `default:` (same shape Grok/Antigravity/OpenCode
  get: `{ kind: 'read', target: { providerId: owner.providerId, ownerRef: owner } }`).
- `lane-limit-lookup.service.ts`: remove `'kimi'` from `NO_USAGE_SOURCE_CLIS` only. Leave the
  `row.cli === 'grok' || row.cli === 'kimi'` owner-preservation branch (a few lines below)
  unchanged — that is unrelated to the gate and still correct.
- `evidence-precedence.ts`: add `'kimi'` to `SLOW_LIMIT_PROVIDERS` and extend the doc comment
  one line (`kimi web` cold start + two HTTP round trips).

**Tests required (fake process + fake HTTP, no real `kimi` spawn in the suite):**
- Ready line parse: valid line, line preceded by a banner/log line, malformed/missing line
  within timeout → `cli-parse-failed`-shaped failure.
- `data.kind: 'ok'` → windows for each of `limit5h`/`limit7d`/`monthTotal`/`monthCode` present or
  absent independently; `extraUsage: null` does not throw.
- `data.kind: 'error'` → a failure reading (not "available" with empty windows).
- Timeout before the ready line arrives → the process is killed (assert `kill`/`killTree`
  called), not treated as billing evidence (there is none to treat).
- Shutdown is always attempted after a successful usage read, with the bearer token in its
  `Authorization` header.
- Token never appears in a thrown error's `.message`, in any logged field, or in the resolved
  `result` string passed to `parse` beyond what the real usage endpoint itself returns (it does
  not echo the token).
- Single-flight/cache behavior comes from `runFallbackUsage` — a test confirming two concurrent
  reads share one spawn is enough; do not re-test `runFallbackUsage` itself.
- Confirm no code path in the new file or its tests calls `kimi -p` or passes `-p`/`--print` as
  an argument.
- `lane-limit-lookup.service.spec.ts`: new/updated test for `{ cli: 'kimi' }` (no `cliSessionId`)
  asserting `getOwnerSnapshot` **is** called with `{ providerId: 'kimi', ownerRef: KIMI }` (no
  `credentialRef`), mirroring the Grok "real owner" test above it.
- `plan-limit-owner-discovery.service.spec.ts`: update the TASK_2026_2350_e21a test to expect a
  `{ kind: 'read', ... }` discovery entry, not `status: 'no-usage-source'`.

**Verify (CLI lane — focused checks only; never nx/npm run verify/build/serve/e2e):**
```
npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath <changed auth-providers specs>
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath <changed cli-agent-runtime specs>
npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath <changed shared specs>
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx tsc --noEmit --project libs/shared/tsconfig.spec.json
npx eslint <every changed file>
```

**Acceptance (orchestrator runs this after the lane reports, not the lane):**
`npm run verify -- --related -p auth-providers,cli-agent-runtime,shared` then
`npm run verify -- -t lint,typecheck -p auth-providers,cli-agent-runtime,shared`.
