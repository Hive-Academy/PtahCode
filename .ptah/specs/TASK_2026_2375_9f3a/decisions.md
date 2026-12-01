# Decisions

No `AskUserQuestion`/plan mode is available to this child session, so every open point below was
decided from the code and conventions (decision ladder step 1), not asked. Each is reported to the
parent for audit/override.

## Gap 1 — child AskUserQuestion / plan approval routed to the parent tab

1. **Routing mechanism reused, not rebuilt.** `AskUserQuestionRequest.tabId` is already
   "authoritative over sessionId" for the renderer's tabId-first routing
   (`stream-router.service.ts` `routeQuestionPrompt`). Setting the child's request `tabId` to the
   **parent's** tab id (instead of the child's own) makes the existing renderer route the card to
   the parent's open tab with zero renderer-routing changes. Likewise `ExitPlanModeService`'s
   `handleExitPlanMode` already accepts an arbitrary `tabId` (it is the same generic
   `requestUserPermission` path Bash/Edit prompts use); pointing it at the parent's tab id is
   enough.
2. **New field, not a repurposed one.** `agentId` on `AskUserQuestionRequest` already names a CLI
   lane and routes the renderer to the lane-canvas view (`canvas-lane-view.component.ts` only
   shows `agentId`-less questions in the main chat view). Reusing it for a child would wrongly
   divert the card to the lane canvas. Added a new `childLabel?: string` field instead (shared
   type, Zod schema, wire parser, `AskUserQuestionService.handleAskUserQuestion` param,
   `UnattendedSessionPolicy.childLabel`), rendered by a new `[data-testid="child-label"]` badge in
   `QuestionCardComponent`, separate from the existing lane badge. The card reads it straight off
   `request()`, so the one `<ptah-question-card [request]="questionReq">` binding in
   `chat-view.component.html` needed no change.
3. **Liveness port, mirroring an existing cross-layer pattern.** `agent-sdk` cannot depend on
   `cli-agent-runtime`'s `IAgentAdapter`, so a new optional port `SdkSessionLivenessLookup`
   (`agent-sdk/src/lib/di/tokens.ts`) mirrors the existing `SdkCliAgentOwnerLookup` pattern:
   optional-injected into `SdkPermissionHandler`, bound at the composition root
   (`apps/ptah-electron/src/di/phase-2-libraries.ts`, `libs/backend/cli-engine/.../container.ts`)
   exactly like the pre-existing `GATEWAY_SESSION_ACTIVITY_PROBE` wiring already does:
   `adapter.isSessionActive(SessionId.from(id))` via `TOKENS.AGENT_ADAPTER`, fail-closed to
   `false` on any resolution error. Considered reusing `messaging-gateway`'s
   `ISessionActivityProbe` directly — rejected: wrong bounded context, would make `agent-sdk`
   depend on an unrelated feature library for one boolean check.
4. **Fallback rule when the parent is not live: deny AskUserQuestion, allow ExitPlanMode — not a
   bounded prompt in the child's own tab.** The task's own example fallback ("prompt in the
   child's own tab, bounded by denyWindowMs") was considered and rejected as pure overhead: nobody
   watches the child's own tab either (that is the entire premise of `UnattendedSessionPolicy`), so
   a bounded prompt there only delays reaching the exact same outcome the existing unattended
   policy already produces for `AskUserQuestion` (deny) and `ExitPlanMode` (allow, since plan mode
   was never truly enforced for an unattended session). Falling back to that existing behaviour is
   simpler, already covered by existing tests, and never "hangs" because it never waits.
5. **`EnterPlanMode` is always allowed for a child now** (previously an unconditional deny). It is
   a safe, instant mode toggle, never a prompt that could strand anyone — the task explicitly asked
   for "a child can plan". The global `PLAN_MODE_CHANGED` broadcast that attended sessions send on
   `EnterPlanMode`/`ExitPlanMode` is **not** sent for a child: `AutopilotStateService` on the
   frontend is a single global signal with no per-tab scoping (`providedIn: 'root'`,
   `_agentPlanMode` is one signal for the whole app), so broadcasting it for a background child
   would incorrectly flip the plan-mode indicator on whatever tab the user currently has open.
   Fixing that pre-existing single-session design limitation is out of scope here; recorded as a
   known gap for a future task.
6. **Cancellation on child stop needs no new code.** The same `AbortSignal` that already ties a
   permission/question prompt to the SDK call's lifecycle is passed through unchanged to the
   parent-routed path (same `signal` argument, only the `tabId` argument changes). Stopping the
   child aborts that signal exactly as it already did before this change, resolving the pending
   question/approval the same way a normal interactive prompt teardown does. Verified with a
   dedicated abort test in `sdk-permission-handler.unattended.spec.ts`.
7. **Watchdog / turn-state "not wedged" check already holds for a child, unchanged.**
   `SdkPermissionHandler.isSessionWaitingOnPrompt` and `PendingResponseRegistry.hasSession` both
   match a pending entry by **either** `sessionId` or `tabId`. The parent-routed request still
   carries the child's own session id (`context.sessionId`), only `tabId` moves to the parent, so
   both lookups still find it under the child's id. No watchdog/turn-state code change was needed;
   confirmed by inspection rather than by a new test (the existing mechanism is exercised by many
   pre-existing tests already).
8. **Child contract, `agent-lanes` skill §9 updated**; `PTAH_MCP_TOOL_GUIDANCE` was checked and has
   no AskUserQuestion/plan-mode wording to update.

## Gap 2 — lanes follow the parent's full-auto level

1. **Scope of "full auto".** Treated strictly as `parentLevel === 'yolo'` (the literal permission
   level string), not the Gap-1 "unattended child session" concept — the two are different
   dimensions (a child session happens to run at some permission level; that level, not its
   child-ness, is what Gap 2 reasons about) and the task's own wording centers on "full-auto
   (yolo) parent".
2. **Scope of "prompts a human".** Only `'ask'` is treated as a mode whose entire purpose is to
   park on a human decision. `auto-edit` auto-approves edits but can still prompt for other tools
   under the **existing**, unrelated attended-session policy; that pre-existing behaviour is not
   widened or narrowed here. `plan` never prompts a human — it only restricts the lane to
   read-only tools (`decidePlanLaneToolCall`) — so it is correctly never refused, matching the
   task's explicit "plan stays allowed for read-only work".
3. **No explicit `permission`, full-auto parent: the parent's level becomes the default,
   overriding a stricter saved default too.** `cli-lane-policy-resolver.ts`
   `resolveCliLanePolicy` now skips the saved/legacy-Codex default entirely when
   `parentLevel === 'yolo'` and no explicit `permission` was requested, letting
   `resolveCliLaneDefaultPair` pick the best manifest-supported mode starting from `yolo` (the
   built-in order's first entry) exactly as if no saved default existed. This directly answers the
   "saved default stricter than parent" open question: the parent's live full-auto level wins,
   consistently with "never start lanes in a mode that makes the user answer the lane" — a
   stricter *saved* 'ask' is exactly the mode that would strand the user, same as a stricter
   *explicit* request would. Tagged `permissionSource: 'parent-plan'` (reusing the existing tag
   that already means "the parent's level drove this choice" for the ceiling-clamp case) rather
   than adding a new source tag to the shared schema.
4. **Explicit request (or resumed snapshot) for `ask` under a full-auto parent: refused, not
   silently raised.** Considered both options the task offered. Refusing is chosen because it
   never surprises the caller: an agent that explicitly asked for `ask` gets a clear, named error
   (`PARENT_FULL_AUTO_REFUSES_PROMPT`) and can retry without `permission` (inheriting the safe
   default from rule 3) or after the user leaves full auto. Silently raising `ask` to `yolo` was
   rejected: it is a larger, unannounced permission change than full-auto normally implies for a
   *specific* sub-task the calling agent deliberately chose to restrict, and it is strictly harder
   to reason about in a review than a refusal with a one-line reason. Implemented as a new
   `LaneSpawnPolicyRefusal.code` value (type widened in `agent-process.types.ts`), surfaced
   unchanged through the existing generic `JSON.stringify(err.refusal)` MCP error path in
   `protocol-dispatcher.ts` / `agent-tool.dispatcher.ts` — both already serialize `.refusal`
   generically, so neither (both touched by the unmerged `fix/remove-agent-wait-lane-noise`
   branch) needed any edit.
5. **Resume adds the `ask`-refusal rule.** The pre-existing `UNSUPPORTED_LANE_POLICY` guard already
   requires `resumePolicy.permission` to be set (except when `parentLevel === 'plan'`), so resume
   never has an "unset permission" case for the parent-default rule (item 3) to apply to. Only the
   refusal check is added to the `resumePolicy` branch of `resolveCliLanePolicy`, before its
   existing plan-cap/ceiling logic.
6. **Confirmed, not re-plumbed: `parentLevel` already reflects the live autopilot level of the
   calling session**, on both the spawn path (`vscode-lm-tools`
   `agent-namespace.builder.ts:503-505` → `parent-lane-permission.ts` → shared
   `parentLanePermission` helper → `SDK_SESSION_LIFECYCLE_MANAGER.find(id).permissionLevel`) and
   the resume path (`cli-agent-runtime/src/lib/di/register-agent-messaging.ts:213-249`, same
   shared helper). No plumbing change was needed for this item; verified by reading both call
   sites.
7. **Avoided the unmerged `fix/remove-agent-wait-lane-noise` branch's hunks.** That branch touches
   `agent-spawn-args.schema.ts` (refuses `plan` + non-empty `deliverables`, which this change does
   not duplicate or contradict — `plan` is untouched here), `agent-process-manager.service.ts`,
   `lane-completion-notifier.service.ts`, and the `mcp-core`/`mcp-stdio` dispatcher/schema files.
   This change edits only `cli-lane-policy-resolver.ts`, `cli-lane-policy-resolver.spec.ts`,
   `agent-process.types.ts`, `tool-description.builder.ts` (a different line range from that
   branch's two hunks there), and `.claude/skills/agent-lanes/SKILL.md`.

## Independent review fix round

An in-process `code-logic-reviewer` review of the full working-tree diff found 2 major and several
moderate/minor issues before the first commit. Fixed, each with a new test that failed before the
fix:

1. **Major — routed `ExitPlanMode` approval broadcast the global `PLAN_MODE_CHANGED` event**,
   which could flip the *parent's own* plan-mode indicator on approval of a *child's* plan (the
   broadcast has no per-tab scoping — same reasoning as the existing `EnterPlanMode` decision
   above, just not yet applied to the `ExitPlanMode` side). Fixed:
   `ExitPlanModeService.handleExitPlanMode` now takes an `options.broadcastPlanModeChange` flag
   (default `true`); the unattended routed call passes `false`.
2. **Major — the routed `ExitPlanMode` card never named the asking child.** `childLabel` was wired
   only onto `AskUserQuestionRequest`, not the generic `PermissionRequest` that `ExitPlanMode`
   (and Bash/Edit/etc.) use. Fixed: added `childLabel?: string` to `PermissionRequest`
   (type/schema/parser) and to `requestUserPermission`'s params; `PermissionRequestCardComponent`
   now renders the same `[data-testid="child-label"]` badge as `QuestionCardComponent`, read
   straight off `request()`.
3. **Moderate — a routed `ExitPlanMode` had no deny window**, unlike `AskUserQuestion` (which has
   its own 5-minute `ASK_USER_QUESTION_IDLE_TIMEOUT_MS`). A parent who never answered could strand
   the child forever, contradicting the whole "never hangs" design of the unattended policy. Fixed
   by passing `ASK_USER_QUESTION_IDLE_TIMEOUT_MS` as the routed call's deny window — a timeout
   denies, same as any other unattended prompt; an abort still resolves immediately via the
   existing signal wiring (now covered by a dedicated test, mirroring the existing
   `AskUserQuestion` abort test).
4. **Minor — Gap 2's full-auto default could still resolve to `'ask'`.** The explicit-request
   refusal (`PARENT_FULL_AUTO_REFUSES_PROMPT`) only checked `input.request.permission`, but when no
   permission is requested, the built-in-default walk (`resolveCliLaneDefaultPair`, order
   `['yolo','auto-edit','ask','plan']`) can itself land on `'ask'` for a manifest that supports
   neither `yolo` nor `auto-edit` — silently reintroducing the exact strand-the-user risk Gap 2
   exists to remove. Fixed by refusing whenever the *resolved* permission is `'ask'` under a
   full-auto parent, not only an explicitly requested one.

Two reviewer findings were **not** fixed, recorded here instead of silently dropped:

- **Moderate — stopping/interrupting the parent session denies a child's routed pending question**
  via the parent's own `cleanupPendingPermissions(parentTabId)` teardown path
  (`session-control.service.ts`), even when the parent is only being replaced (handoff), not
  ending for good. Judged acceptable for this task: the task's own fallback rule only promises
  "never hangs forever", and a deny on parent teardown is exactly the existing, tested behaviour
  for every other routed/unattended prompt when its host tab goes away — not a regression this
  task introduced. Narrowing the teardown to skip a still-live successor parent is a real
  improvement but a separate, riskier change to session handoff plumbing; left as a known
  follow-up.
- **Minor — a child of a handed-off child cannot reach the live successor parent**
  (`session-spawner.service.ts`, `successor.parentSessionId` is the original parent tab).
  Acceptable fallback (denies/allows per the existing no-live-parent rule rather than hanging);
  same follow-up as above would also fix this.

## Gate 0.1 (CLI lanes)

Not spawning CLI lanes for this task's implementation: both gaps touch overlapping backend
libraries (`agent-sdk`, `cli-agent-runtime`) and the unmerged sibling branch above, so one
in-process coordinator reading and editing everything keeps the two gaps and the sibling branch
consistent. One independent code-logic review runs on the full diff before the first push (lean
rule 5), rather than per-batch lane reviews.
