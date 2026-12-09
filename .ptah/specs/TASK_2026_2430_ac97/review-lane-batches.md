VERDICT: CHANGES REQUESTED

Scope: B7 (14713e129f), B6a (4d67ba328f), B5, B6b, B6c. Read-only review; no tests run (defects below are traced by reading code).

## Serious

### S1. Cron cap falls back to the raw tier alias when the provider resolves the capped alias to the same model
- File: libs/backend/cron-scheduler/src/lib/job-runner.ts, cap block after `resolveSnapshot(cappedAlias)` (~lines 590-600): `if (cappedSnapshot && cappedSnapshot.model !== originalModel) {...} else { model = cappedAlias; }`
- Defect: the `else` branch also runs when the re-resolve succeeded but returned the same concrete model. It also runs when `resolveForProvider` is absent and the snapshot is undefined. Then `model` becomes the literal `'sonnet'`/`'haiku'`/`'opus'`, and `auth` stays the old one.
- Scenario: a third-party provider (a job with `providerId`, or a workspace on a single-model provider) maps every tier to one model, so `resolveSnapshot('sonnet').model === originalModel`. The model is not above the cap in that provider's terms, but the code sends the bare alias `sonnet` to the provider API. The run fails with "unknown model", or the SDK routes it wrongly. `modelCapNote` then reports a cap that changed nothing.
- Fix: when `cappedSnapshot` exists, always take its `model` and `auth`. Use the raw alias only when the SDK is known to resolve aliases. Otherwise keep the original model and log a warning. The same applies to the `catch` branch, which sets `model = cappedAlias`.

### S2. Child-session cap can be bypassed through the "no candidate" path (host default model)
- File: libs/backend/lane-routing/src/lib/child-session/child-model-tier.ts `childModelCandidates` (TIER_ORDER filtered by `<= maxTier`); child-setting-rule.ts `rankChildSettings`; child-setting-router.service.ts `clampChildSettingDecision` (fallbackModel).
- Defect: `TIER_ORDER` falls back only upward (0:[0,1,2], 1:[1,2], 2:[2,1]). After the `<= maxTier` filter, a catalog with no model in the allowed tiers gives `[]`. Examples: `maxTier: haiku` with only Sonnet/Opus models, or `maxTier: sonnet` with only haiku and opus. `model` is then undefined, `modelSource` is `'default'`, and the spawn uses the host or provider default model. That default is not capped and is often Opus or Sonnet.
- Scenario: a global rule `maxTier: haiku` and a catalog `[claude-sonnet-4-5, claude-opus-4-1]`. The child gets no model, so the host default applies and the cap is silently lost. The clamp's `fallbackModel` has the same hole: `childModelCandidates(...)[0]` is undefined, so `effectiveModel = chosenModel ?? fallbackModel` is undefined.
- Fix: when a cap is set, extend the order downward (for cap 1, try 1 then 0; for cap 2, 2 then 1 then 0). If no allowed model exists, return a refusal or an explicit `modelSource: 'default'` with a reason of `cap-no-model` and a log line, and do not stay silent.

### S3. Prefix marker matching accepts negative or echoed verdicts (B6a)
- File: libs/backend/cron-scheduler/src/lib/job-runner.ts:216-222 `lineMatchesMarker`.
- Defect: `PREP-DONE: 0/13 failed` or `PREP-DONE: FAILED` now satisfies marker `PREP-DONE`. A line that quotes the instructions (`Print PREP-DONE: when finished`) also satisfies it. The prefix-plus-colon rule is intended, but the run is marked successful with no check of the payload. Before the change, only an exact line matched.
- Impact: a failed batch passes `requiredOutputs`. Authors are told the colon is allowed (the schema text says so), so this is a documented trade-off. Rated Serious because the only safeguard is the user writing the exact payload into the marker.
- Fix: leave as is, but add to the tool description that the payload is not inspected and a marker must be a pass-only token such as `PREP-DONE-OK`. Alternatively, support an optional `markerPattern`/payload check later.

## Minor

### M1. `result_summary` redaction order and coverage (B6a)
- File: job-runner.ts:241 `terminalText(text.slice(-SUMMARY_CAP))`; the redaction patterns are in agent-sdk `redact-mcp-url.ts:139`.
- Defect: the 500-character tail is cut first and redacted second. A `Bearer x`, `authorization: ...` or `scheme://user:pass@host` is split at the window start and no longer matches, so a partial secret is stored. `redactMcpErrorText` also masks only keyed or assignment-style secrets. A bare `sk-ant-...`, `ghp_...` or `AKIA...` in model output survives. The full tail of a failed model response now goes to SQLite and the UI.
- Fix: redact the whole text, then take the tail. Add provider-token patterns (or a shared redactor) for this path.

### M2. Kimi `turn-failed` can fail a run that succeeded (B7)
- File: libs/backend/acp-runtime/src/lib/kimi-wire-usage.ts (`finishTurn`, `stepError`), acp-session-runtime.ts ~1998-2004.
- Defect: `stepError` comes from `turn.step.interrupted`. If a mid-turn step interruption was retried and the turn completed (`reason: completed`) but recorded no usage, `parsed.turnError` is set. The turn is then forced to `exitCode = 1` and `emitError`. Usage is normally present, which protects the common path, but a zero-usage completed turn is reclassified as failed.
- Fix: use `stepError` as a fallback only when `turn.ended` has `reason !== 'completed'`.

### M3. `emitError` runs before the stale/abort check (B7)
- File: acp-session-runtime.ts ~1998-2008. For a stale or aborted turn the error line is emitted, and only afterwards does `dropStale` or `signal.aborted` reset `exitCode`. The check on `exitCode === 0` makes the abort case safe, but `dropStale` can still be true here, so a stale turn emits an error to the current lane output. Move the `emitError` after the drop check.

### M4. `usageMatched && !rateLimited` quota default applies to all CLIs (B7)
- File: agent-process-manager.service.ts:~4375-4380. Any lane whose structured text matches `STRUCTURED_EXIT_ZERO_LIMIT_ERROR` and that no wording claims is now `failureKind: 'quota'`, for example `HTTP 429 ... Too Many Requests` when `matchLaneRateLimit` did not fire. Previously it was `undefined`. The change is broader than the Kimi fix. Keep it only if the 429 wording is guaranteed to set `rateLimited`.

### M5. B6c: preview and envelope still plan `interrupt-resume` for deliverable lanes
- File: messaging/agent-delivery-planner.ts:54 and messaging/agent-message-coordinator.service.ts:869 `refusalFor`.
- The router guard is placed correctly: it sits after steer and before the claude/`isRootBusy` refusal, and there is no other interrupt path (the `interruptAndResume` caller is the only one). However, the planner and `refusalFor` do not know about deliverables. A `delivery:'now'` send without `allowPartialTurnLoss` is refused with `confirmation-required` and a "partial work lost" disclosure for a lane that would only be queued. The preview misleads the UI. The stored envelope `mode` is `interrupt-resume` while the receipt says `queue-next-turn`. The new coordinator test passes, so the receipt is correct, but the preview is not. Teach `planAgentDelivery` (or `refusalFor`) the same deliverable predicate so the plan says `queue-next-turn`.
- `hasUndeliveredDeliverable` is true for the whole life of the lane, even after the report is written, so a lane that finished its deliverable and keeps working can never be redirected with `now`. This is conservative and documented.

### M6. Cron cap not enforced in CLI hosts
- `CRON_MODEL_CAP` is bound only in Electron (phase-2-libraries.ts:~950). cli-engine/register-thoth-libraries does not bind it, so scheduled runs there are uncapped. This is acceptable per the plan (the dependency is optional) but should be stated in the PR body.

## Checked, no defect found
- Keyword promotion: off by default. `keywordPromotion` is true only with `settings?.keywordPromotion() === true`, and the setting needs an explicit `true`; a missing router settings argument means off.
- Cap direction: `RoutingRulesModelCap` clamps down only (`currentTier <= capTier` returns unchanged); tier-3 models (fable/astra) are capped to the alias; unranked ids (`default`) pass through. A model in tier 1 with no recognised family token is treated as tier 1 and is capped when the cap is haiku. This matches the plan.
- `read()` is awaited on every path (cron cap, child router, `RoutingRulesModelCap`); rule-read failure fails open with a logged warning (documented).
- Pins: an explicit child `model` pin is not capped. This matches plan item 5 ("explicit pins win"). Cron `job.model` is capped.
- Precedence: `job.providerId` leaves `cron.defaultModel` unused. Otherwise `job.model > cron.defaultModel > workspace default`. This matches the plan.
- DI order: `registerLaneRoutingServices` (phase-2:441) runs before `registerElectronCronModelCap`/`registerCronSchedulerServices` (838). The binding is a lazy factory over a cached singleton, so nothing resolves early.
- New required deps: `ChildSettingRouterService` `rules`/`settings` and `JobRunner` `modelCap`/`workspaceSettings` are optional. cli-engine and platform-cli register `WORKSPACE_PROVIDER`; no new throw path. The CHILD_SETTING_ROUTER factory now resolves `WORKSPACE_PROVIDER` eagerly. It is registered in both hosts.
- Kimi classification: `KIMI_LIMIT_REGEX` needs the `429 ... 5-hour usage limit` wording or `APIProviderQuotaExhaustedError`, so a generic 429 stays unclassified. The turn-failed path only runs when `exitCode === 0` on a Kimi turn with no usage and an error, so exit codes of normal failures and aborts do not change.

## Summary (5 lines)
1. CHANGES REQUESTED: 3 Serious, 6 Minor, no Blocking.
2. S1 (job-runner cap fallback sends a raw alias to providers that map tiers to one model) and S2 (child cap yields no model and falls to the uncapped host default) should be fixed before merge.
3. S3: prefix markers accept `MARKER: FAILED`; document it or tighten it.
4. B6c guard is on the only interrupt path, but the planner and `refusalFor` still preview `interrupt-resume` and demand confirmation (M5).
5. B7 and DI wiring are sound; M1 (redact before slicing, add token patterns) and M2 (`stepError` only on non-completed turns) are small fixes.

## Re-review 1

VERDICT: APPROVED

Read-only; checked fix-FC/fix-FD reports against the diff. No tests run.

| Finding | Status | Evidence |
| --- | --- | --- |
| S1 cron cap raw alias | Fixed | job-runner.ts ~606-660: a resolved capped snapshot always supplies `model` and `auth`. A missing snapshot or a throw keeps the original model and logs a warning. The `[model-cap]` note and info log appear only when `model !== originalModel`. |
| S2 child cap yields no model | Fixed for sparse catalogs; residual noted | child-model-tier.ts `cappedTierOrder` now falls downward (cap 1: 1,0; cap 2: 2,1,0). When no model at or below the cap exists, `cap-no-model` is set as the reason with `modelSource: 'default'` and a warn log (router.service.ts:130). Nothing consumes the reason, so the host default model still applies in that residual case. |
| S3 marker prefix | Fixed (documented) | output-schema.ts and cron.tools.ts now say that text after the marker is not inspected. The matcher is unchanged, as intended. |
| M1 redaction | Fixed | `redactedTail` redacts the whole text, then takes the last 500 characters. `BARE_PROVIDER_TOKEN` covers sk-ant, sk-, gh*_ and AKIA. `terminalText` uses the same redactor. |
| M2 stepError | Fixed | kimi-wire-usage.ts ~212: `stepError` is used only when `active.interrupted === true`. |
| M3 emitError order | Fixed | acp-session-runtime.ts ~2000-2012: `emitError` runs only in the `else` after the abort/stale check. |
| M4 429 quota default | Fixed; no false negative for Kimi | The new `!structuredLimitTexts.some(structured && /\b429\b/)` clause sits after `limit?.failureKind ??`. A real Kimi line ("429 ... 5-hour usage limit" or `APIProviderQuotaExhaustedError`) is classified by `matchKimi`, so it returns `quota` before the default is consulted. That line also does not match `STRUCTURED_EXIT_ZERO_LIMIT_ERROR`, so the clause never applies to it. |
| M5 planner/preview | Fixed | The shared predicate is in `messaging/lane-deliverables.ts`. The planner returns `queue-next-turn` after the steer branch and before the Claude refusal, so `refusalFor` no longer demands confirmation. |

### Remaining (non-blocking)
- Minor, M4: the 429 exclusion tests any occurrence of `429` in a matched text. A 402-shaped quota line that contains an incidental `429` (a request id, for example) falls back to `undefined`. This affects the narrow 402 default only.
- Minor, S1: when capped re-resolution fails (no snapshot or throw), the run proceeds uncapped with only a warning. That is fail-open, consistent with the existing cap-read failure behaviour. Mention it in the PR body.
- Minor, S2: `cap-no-model` (child-setting-rule.ts:57) is only reported and logged, and the host default model still applies. Surface it in the child spawn result, or refuse, if a hard cap is required.
- Minor, M5: the planner's `queue-next-turn` branch is placed before the Claude refusal. For a Claude lane with deliverables, `delivery:'now'` was previously refused with `CLAUDE_INTERRUPT_RESUME_REFUSAL`. It now queues, which is consistent with the router guard.
