# Re-review — TASK_2026_2462_5686

## Verdict
APPROVED

All five fixes are correct. The fix round introduced no Blocking or Serious defect. One Minor
change is recorded below.

Focused check: `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath`
on `provider-limit-card-vm.spec.ts`, `stats-limit-view-model.spec.ts`,
`plan-limit-tiles.reasons.spec.ts` and `inspector-limits-lanes.component.spec.ts`: 4 suites,
107 tests, all pass (exit 0).

## Fix confirmation

| Fix | Verdict | Evidence |
| --- | --- | --- |
| 1 — Grok reason precedence | correct | `provider-limit-card-vm.ts:139-141` sets `reason = null` for `no-usage-source`, so `usageOnlyVm` (`:119-133`) uses "`<title>` does not report plan limits…" and `reasonNotice` (`:156`) is `null`. Other statuses use `planLimitReasonLabel(statusReason ?? unavailableReason)`. This matches the dashboard (`provider-limit-card.view-model.ts:390-394`). `stats-limit-view-model.ts:180-182` takes the row `message` from `card.usageOnly.reason`, which is always set for `no-usage-source`. `plan-limit-tiles.ts:267-286` returns the fixed "No usage source" tile before the `reason` computation at `:287-289`. Real shape (`no-usage-source` + `unavailableReason: 'no-open-session'`, no `statusReason`, no `cliSessionId`) is now the fixture in `provider-limit-card-vm.spec.ts:136-139`, `stats-limit-view-model.spec.ts:1305-1307` and `inspector-limits-lanes.component.spec.ts:200`. `stats-limit-view-model.spec.ts:1348-1361` asserts no `/No open session/` in any row, card or message, with and without a Grok lane, and the session tile value "No usage source". The card test and the stats test now agree on the same sentence. |
| 2 — Unavailable tile and double period | correct | `plan-limit-tiles.ts:318-319`: `!statusReason && unavailableReason === 'no-open-session'` with windows returns `[]`. Test `plan-limit-tiles.reasons.spec.ts:58-71` asserts tile kinds `['window']` and keeps the card notice `NO_OPEN_SESSION_LABEL`. `:334`: `NO_OPEN_SESSION_LABEL` ends with `.` so no period is added. `planStatusSentence` values and provider labels have no final period, so one period is added. A `statusReason` with windows still emits a status tile, which is correct for a real failure. |
| 3 — header comment | correct | `plan-limits-snapshot.service.ts:11-13`: "(3 s, or 12 s for stored Claude accounts and Codex and Antigravity cold starts)". |
| 4 — sibling RPC spec | correct | `provider-rpc.handlers.spec.ts:839-853`: `statusReason: 'cli-timeout'` added to both the Codex and the Ollama Cloud owner inside the existing `toEqual` (full equality). The assertion is tighter, not looser. `provider-rpc.handlers.ts` is unchanged (`git status` lists only the spec). |
| 5 — two discovery paths | correct | `plan-limit-owner-discovery.service.ts:537-539` routes the `ollama-cloud` driver in `discoverSelectedProvider` to `ollamaCloudEntry`, the same helper as the `configured-provider` source (`:366-372`). `ollamaCloudEntry` (`:831-840`) returns `known` `unsupported-config` for a keyless owner with a cloud decision, so no read is scheduled. New spec `plan-limit-owner-discovery.service.spec.ts:207-217` covers `discoverSelectedProvider` and asserts one owner lookup. `:219-228` covers `discoverTargets` with the same result. |

Reorder check: `no-usage-source` and `stale` are different `status` values, so moving the
`no-usage-source` branch above the `stale` branch cannot change the `stale` result. The `stale`
branch body is the same as before the fix round. `available`, `no-open-session` and the
generic failure branches come after both and see the same inputs.

## New defects introduced by the fix round

1. **Minor — a Grok API-key owner loses its specific reason in the inspector.** The backend
   sends `status: 'no-usage-source'` with `statusReason: 'api-key-no-subscription-quota'` for a
   Grok owner with `identityKind === 'credential'`
   (`libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:495-499`). On `main`, the
   chat-ui card showed "No subscription quota for API-key login; local usage only" as its
   reason and its visible notice, and the row message and tile value used it. Now the card,
   the row and the tile show the generic "Grok does not report plan limits…" sentence and
   "No usage source". The new text is still true, and it is the same as the dashboard, as the
   brief asks. The test "prefers the credential reason over no session"
   (`provider-limit-card-vm.spec.ts:156-159`) now uses `service-unavailable`, which is not the
   production shape for this reason, so no test covers the real API-key Grok shape. Optional
   follow-up: if the specific sentence is wanted, keep `statusReason` (not `unavailableReason`)
   for `no-usage-source` in both the chat-ui and the dashboard.

## Residual notes

- The comment at `provider-limit-card-vm.ts:155` still gives "Sign in to the Grok CLI" as its
  example. A Grok `no-usage-source` card no longer shows that reason. The Grok account path
  does not produce `cli-not-signed-in` in production (no Grok account reader sets it), so this
  is only an out-of-date example.
- Finding 3 of the original review (`usage-budget-exhausted` reload) stays a follow-up, as
  agreed.
