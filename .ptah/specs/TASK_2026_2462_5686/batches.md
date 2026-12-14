# Batches — TASK_2026_2462_5686

Source: `research-report.md`, verified by the orchestrator (see "Orchestrator verification").

## Surface correction

The panel in the screenshot is the **session inspector rail**, not the dashboard panel.
`libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.ts:15-16`
holds the literal heading `PLAN LIMITS` and the `N providers` count. The dashboard panel uses
the heading `Plan limits` and no provider count. `context.md` named the wrong renderer; the
research lane corrected it with evidence and the orchestrator confirmed it.

## Orchestrator verification of the three root causes

1. **R1** — `stats-limit-view-model.ts:100` builds provider rows with
   `for (const run of input.laneRuns)`. `session-stats-source.ts:300-301` already passes
   `owners: limitsSnapshot.owners`, which the view model never enumerates. Discovery adds
   `ollama-cloud` only through `ptahCliLanes()`
   (`plan-limit-owner-discovery.service.ts:810-812`, `agent.enabled && providerId === 'ollama-cloud'`)
   or as the **selected** provider. No source lists a configured provider key or the decision
   model. Both omissions must be fixed for the card to appear with no CLI.
2. **R2** — Grok's account quota is a **deliberate documented gap**. Commit `6f2dad4c4e`
   ("official CLI usage for Antigravity/Grok") deleted the `cli-chat-proxy.grok.com/v1/billing`
   reader because it used `~/.grok/auth.json` and a hardcoded OIDC client key. The official
   Grok CLI `usage` command requires the interactive `/usage` flow and exits 1 when it is not
   interactive. Grok therefore lands in `NO_USAGE_SOURCE_PROVIDERS`
   (`plan-usage.service.ts:93`). Discovery still lists Grok when the CLI is installed
   (`plan-limit-owner-discovery.service.ts:561`), and the dashboard renders it
   (`provider-limit-card.view-model.ts:448-455`). The inspector drops it because it has no
   lane run. The fix is the same renderer supplement as R1.
3. **R3** — `anthropic` is absent from `SLOW_LIMIT_PROVIDERS`
   (`evidence-precedence.ts:27-33`), so `limitLookupDeadlineMs` gives it `3_000` ms, while
   `CLAUDE_IDLE_USAGE_PROBE_TIMEOUT_MS = 9_000`. `plan-limits-snapshot.service.ts:349-375`
   aborts the read at 3 s, and `unreadSnapshot` (lines 396-406) returns `service-unavailable`
   with the ledger's old windows and **no `statusReason`, no `unavailableReason` and no
   `retryAfter`**. The store schedules a retry only for a reason it can recognise
   (`plan-limits.store.ts:420-454`), so nothing retries, the stale window age keeps growing
   ("Updated 49m ago") and `limits-view.ts:358` renders the generic `No reading`.

## Contract — pinned, no wire change

`libs/shared/src/lib/types/plan-limit.types.ts` already carries every field the fix needs:

```ts
export type PlanLimitUnavailableReason = 'no-open-session';
export type PlanLimitStatusReason =
  | 'cli-unavailable' | 'cli-not-found' | 'cli-timeout' | 'cli-not-signed-in'
  | 'cli-exit-error' | 'cli-parse-failed' | 'cli-backoff'
  | 'usage-budget-exhausted' | 'account-unverified'
  | 'api-key-no-subscription-quota' | 'balance-unavailable'
  | 'prepaid-balance-unavailable' | 'balance-auth-rejected'
  | 'usage-auth-rejected' | 'no-usage-windows';
export interface PlanLimitOwnerSnapshot {
  readonly status: ProviderAccountUsageStatus;
  readonly unavailableReason?: PlanLimitUnavailableReason;
  readonly statusReason?: PlanLimitStatusReason;
  readonly retryAfter?: number;          // epoch ms a backed-off source may run again
  readonly unknownReason?: 'missing-account-email' | 'codex-not-read'
    | 'unrouted-daemon' | 'missing-api-key' | 'unresolved-route';
  // ...
}
```

Do not add a field, a status or a reason value. Do not change
`libs/shared/src/lib/types/rpc/rpc-providers.types.ts` or any RPC contract spec. Do not move
`anthropic` into the shared `SLOW_LIMIT_PROVIDERS` set: that would fail
`evidence-precedence.spec.ts:189`. Give the stored-profile Claude target a targeted budget at
the call site instead.

## Batches

Batches are file-disjoint. Lane 1 runs A and C. Lane 2 runs B and D. They share no file.

| Batch | Lane | Layer | Fixes | Write set | State |
| ----- | ---- | ----- | ----- | --------- | ----- |
| A | 1 | backend | R1 | `plan-limit-owner-discovery.service.ts` + its spec | pending |
| C | 1 | backend | R3 | `plan-limits-snapshot.service.ts`, `plan-usage.service.ts` + their specs | pending |
| B | 2 | renderer | R1, R2 | `stats-limit-view-model.ts`, `provider-limit-card-vm.ts` + their specs | pending |
| D | 2 | renderer | R3 | `plan-limit-tiles.ts`, `plan-limits.store.spec.ts`, new `plan-limit-tiles.reasons.spec.ts` | pending |

### Batch A — configured Ollama Cloud discovery (backend, R1)

Write: `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts`
and `...-discovery.service.spec.ts`.

Add one bounded discovery source that lists `ollama-cloud` when either condition holds, with no
Ptah CLI agent and no system CLI:

1. A stored `ollama-cloud` provider key exists: `ownerForProviderKey('ollama-cloud')` returns
   an owner with `identityKind === 'credential'`.
2. `ollama-cloud` is the decision model: the decision-model selection reports
   `kind === 'ollama-cloud'`.

Read the selection through a **narrow optional injected port** that exposes only `getSelection`,
wired at composition, to avoid a runtime import cycle with `lane-routing`. Never call readiness
and never probe the local Ollama daemon. A decision-only selection with no key yields a `known`
entry with `unsupported-config` and `unknownReason: 'missing-api-key'`; it must never reach the
network.

### Batch C — stored Claude account read budget and typed cause (backend, R3)

Write: `libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts`,
`libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts` and their specs.

- In `readOwner`, give an `anthropic` target that carries `claudeUsageDir` the slow allowance
  (`SLOW_LIMIT_LOOKUP_DEADLINE_MS`, 12 s), still capped by the remaining snapshot time. Keep
  the 24 s total budget and the existing reservation.
- When the deadline truly runs out, keep the ledger evidence and set
  `statusReason: 'cli-timeout'` for an interrupted probe, or
  `statusReason: 'usage-budget-exhausted'` when no time remained to start. Mark such a snapshot
  non-cacheable.
- In `plan-usage.service.ts`, expose the computed `retryAfter` on a retryable probe failure,
  including a memo hit, aligned with the existing cooldown. Never retry an identity failure
  automatically.

### Batch B — list unrepresented owners in the inspector (renderer, R1 and R2)

Write: `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts`,
`.../provider-limit-card-vm.ts` and their specs.

- After the lane-run rows, append a row for each eligible owner in `input.owners` that no
  session row and no run row already represents, matched by owner key.
- Scope the supplement to the providers this task names: `ollama-cloud` and `grok`. Do not turn
  the session rail into a full ledger dump.
- In `provider-limit-card-vm.ts`, use `planLimitReasonLabel` for `unavailableReason` when
  `statusReason` is absent, so a specific cause replaces the generic fallback.
- Never manufacture a lane, a spend figure or a percentage. An installed CLI alone supplies no
  percentage.

### Batch D — keep the specific cause visible (renderer, R3)

Write: `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts`,
`libs/frontend/core/src/lib/services/plan-limits.store.spec.ts`, and the new
`libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.reasons.spec.ts`.

`plan-limit-tiles.ts:266-310` returns `[]` when `snapshot.status === 'available' || windowCount > 0`,
which hides every failure cause for an owner that still holds old windows. Keep the specific
cause visible for a stale or unavailable owner that has windows, through `planLimitReasonLabel`,
and distinguish the age of previous evidence from a successful refresh.

## Verification per batch (lanes: focused checks only)

```
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath <spec>
npx tsc --noEmit --project <project>/tsconfig.lib.json
npx eslint <changed files>
```

Lanes never run `npm run verify` or `nx`. The orchestrator runs the inner loop
(`npm run verify -- --related -p ...`), commits, pushes and reads CI.

## Out of scope — recorded, not done

- Reviving any private Grok billing endpoint or credential scraping. Commit `6f2dad4c4e`
  removed it for security reasons and the user requires official surfaces only.
- Changing the shared `SLOW_LIMIT_PROVIDERS` set.
- Any new RPC field, status or reason value.
