# Code Logic Review — `TASK_2026_2375_9f3a`

## Summary

| Metric              | Value      |
| ------------------- | ---------- |
| Overall score       | 8/10       |
| Assessment          | APPROVED   |
| Blocking issues     | 0          |
| Serious issues      | 0          |
| Moderate issues     | 2          |
| Failure modes found | 2 (both pre-existing/accepted, documented below) |

## Five logic questions

### 1. How does this fail silently?

None found that mislead the user into believing success. `liveParentTabId` (`sdk-permission-handler.ts:1328-1346`) fails closed on a liveness-check exception (logs a warning, routes nothing), which then correctly falls into the pre-existing deny (`AskUserQuestion`) / allow (`ExitPlanMode`) fallback — the caller gets an honest deny or allow, not a hang or a fabricated "routed" success. `registerElectronSdkSessionLivenessLookup` (`phase-2-libraries.ts`) and the `cli-engine` equivalent both swallow a resolution error into `false`; this is the same fail-closed pattern as the neighbouring `registerElectronSdkLaneOwnerLookup`, so it is not new risk.

### 2. What user action produces unexpected behaviour?

A user who answers a routed `ExitPlanMode`/`AskUserQuestion` card from a child does not see the parent's own `PLAN_MODE_CHANGED`/autopilot indicator move, which is correct and intentional (`exit-plan-mode.service.ts:38-44`, `broadcastPlanModeChange: false` at `sdk-permission-handler.ts` call site). Nothing else stood out: the card is read straight from `request().childLabel`, so no stale binding.

### 3. What input data produces a wrong answer?

If `policy.parentRoutingId` is set but is not a syntactically valid tab/session id, `liveParentTabId` correctly returns `undefined` via `TabId.safeParse(...) ?? undefined` (`sdk-permission-handler.ts:1346`) regardless of what `isSessionLive` said — verified that `SessionId.from`/`SessionId.safeParse` and `TabId.safeParse` apply the same UUID-only validation (`branded.types.ts`, `branded.types.spec.ts:154-160,314-322`), so no realistic input makes one accept a value the other rejects.

### 4. What happens when a dependency fails?

`sessionLiveness` is optional-injected; a host without it (or a container resolution failure for `AGENT_ADAPTER`) always takes the "no live parent" fallback (confirmed by the dedicated throw test, `sdk-permission-handler.unattended.spec.ts` "a liveness check that throws is treated as not live"). The routed `ExitPlanMode` deny-window uses the same `awaitResponse`/`timeoutAt` machinery as every other bounded prompt, confirmed to actually fire via a fake-timers test that advances past `ASK_USER_QUESTION_IDLE_TIMEOUT_MS` and asserts a `deny`. Abort is wired through the same unchanged `signal` argument for both `AskUserQuestion` and `ExitPlanMode`, each with a dedicated abort test.

### 5. What is missing that the requirements never mentioned?

Session handoff interaction with routed prompts (see Failure modes below) — already surfaced and consciously deferred in `decisions.md`, not silently dropped.

## Failure modes

### Parent teardown denies a child's routed pending question even on a live handoff

- Trigger: the parent session is replaced by a successor (handoff) while a child's `AskUserQuestion`/`ExitPlanMode` is routed to the parent's tab and still pending.
- Symptom: the pending prompt is denied by the parent's own `cleanupPendingPermissions(parentTabId)` teardown, even though a live successor exists that could have answered it.
- Evidence: documented and accepted in `decisions.md` ("Independent review fix round", first unfixed item); not something this diff introduces — it is the existing teardown behaviour every other routed/unattended prompt already gets.
- Current handling: deny on teardown, same as any other host-teardown case.
- Recommendation: as already recorded — narrowing teardown to skip a still-live successor parent is a reasonable follow-up, correctly scoped out of this bugfix given the risk/size of touching session-handoff plumbing.

### A grandchild cannot reach a live successor parent

- Trigger: `session-spawner.service.ts:3571`, `successor.parentSessionId` passed to `policyFor` is the *original* parent tab, not the live successor's tab.
- Symptom: a child of a handed-off child routes to a tab that may no longer be the one a human is watching; falls back to the existing deny/allow rule rather than hanging, so it degrades safely.
- Evidence: `session-spawner.service.ts` successor branch (`policyFor(settings, successor.label, successor.worktreePath, successor.parentSessionId, successor.branch)`); acknowledged in `decisions.md` as the same follow-up as the item above.
- Current handling: safe fallback (never hangs), just not optimally routed.
- Recommendation: same follow-up as above.

No blocking or serious failure mode was found in the AskUserQuestion/ExitPlanMode routing path itself, the liveness port, or the lane full-auto default/refusal logic — each was traced end to end (parameter order through `requestUserPermission`, `classifyPermissionRoute`, `awaitResponse`) and matched against a dedicated test for the happy path, timeout, abort, and not-live fallback.

## Blocking issues

None.

## Serious issues

None.

## Moderate and minor issues

- Moderate: the two failure modes above are real, reachable gaps in handoff scenarios, left open by design. Worth a tracked follow-up task so they are not forgotten (the decision to defer is reasonable; the gap itself is not imaginary).
- Minor: `decisions.md` item 5 ("Resume follows the same two rules") is slightly imprecise — the diff only adds the `ask`-refusal check to the resume branch (`cli-lane-policy-resolver.ts:135-137`); the "parent level becomes the default" rule has no separate resume-path implementation because the pre-existing `UNSUPPORTED_LANE_POLICY` guard already requires `resumePolicy.permission` to be set (except when `parentLevel === 'plan'`), so there is never an "unset permission" case left for that rule to apply to on resume. Behaviourally correct, just worth tightening the wording so a future reader doesn't look for code that isn't there.

## Data flow

1. Child's SDK process calls `AskUserQuestion`/`ExitPlanMode` → `SdkPermissionHandler`'s `canUseTool` callback finds `unattendedPolicy` for the child's tab — OK.
2. `decideUnattendedToolCall` branches on tool name, resolves `liveParentTabId(policy)` — fails closed on any error — OK.
3. Live parent found → delegates to `AskUserQuestionService`/`ExitPlanModeService` with the parent's `tabId`, the child's own `sessionId`, and `childLabel` → `requestUserPermission` builds a `PermissionRequest`/`AskUserQuestionRequest` carrying the child's `sessionId` but the parent's `tabId` — OK, matches the documented "tabId routes the UI, sessionId keeps watchdog lookups working" design, confirmed against `PendingResponseRegistry`'s dual-key lookup (unchanged, verified by inspection only, no new test — acceptable, it's pre-existing and heavily covered already).
4. Renderer receives the request, routes by `tabId` to the parent's open tab (`stream-router.service.ts`, unchanged), renders the `childLabel` badge — OK, verified by component tests.
5. User answers in the parent tab → response flows back keyed by `requestId` → resolves the pending child call — OK (verified by the happy-path routing test asserting `behavior: 'allow'`).
6. No live parent / no answer in time / child stop → deny (AskUserQuestion), allow (ExitPlanMode, pre-existing fallback) or deny-on-timeout (routed ExitPlanMode) respectively — each path has a dedicated test.

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| Route child `AskUserQuestion` to parent tab when live | COMPLETE | — |
| Route child `ExitPlanMode` approval to parent tab when live | COMPLETE | — |
| `childLabel` on both `AskUserQuestionRequest` and generic `PermissionRequest` | COMPLETE | — |
| `EnterPlanMode` always allowed for a child | COMPLETE | — |
| No `PLAN_MODE_CHANGED` broadcast for a routed child approval | COMPLETE | — |
| Fallback never hangs when parent not live | COMPLETE | — |
| Lane full-auto parent becomes the default permission | COMPLETE | — |
| Explicit/resumed `ask` under full-auto parent refused with a named code | COMPLETE | — |
| `plan` never refused under full-auto parent | COMPLETE | — |
| Stays disjoint from `fix/remove-agent-wait-lane-noise`'s files | COMPLETE | Verified: no edits to `agent-spawn-args.schema.ts`, `agent-process-manager.service.ts`, `lane-completion-notifier.service.ts`, or the stdio dispatcher/schema files. |

Implicit requirements not addressed: none beyond the two documented, deliberately-deferred handoff gaps above.

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Parent liveness check throws | YES | fail-closed to "not live" | none |
| Parent routing id not a valid UUID | YES | `TabId.safeParse` returns `undefined` | none |
| Routed `ExitPlanMode` never answered | YES | deny after `ASK_USER_QUESTION_IDLE_TIMEOUT_MS` | none |
| Routed `AskUserQuestion`/`ExitPlanMode` aborted by child stop | YES | existing `AbortSignal` wiring, dedicated tests | none |
| Manifest supports neither `yolo` nor `auto-edit` under full-auto parent | YES | resolved-permission check catches `'ask'` even when not explicitly requested | none |
| Resume with a saved `ask` snapshot under full-auto parent | YES | refused with `PARENT_FULL_AUTO_REFUSES_PROMPT` | none |
| Parent handed off mid-prompt to a live successor | NO | teardown denies / routes to stale id | documented, deferred follow-up |

## Verdict

- Recommendation: APPROVE
- Confidence: HIGH
- Top risk: the two documented handoff-interaction gaps (parent teardown during a live handoff, grandchild routing to a stale parent id) are real but narrow, already acknowledged with sound reasoning for deferral, and degrade safely (deny/fallback, never a hang).
- What a robust implementation would add: a follow-up task to make `cleanupPendingPermissions` (or its caller in `session-control.service.ts`) skip a still-live successor parent, and to thread the live successor's tab id through `parentRoutingId` on handoff — both explicitly flagged as out-of-scope follow-ups in `decisions.md` rather than omissions.
