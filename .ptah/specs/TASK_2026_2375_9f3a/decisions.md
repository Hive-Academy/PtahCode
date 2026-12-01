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

## Cross-family review (Codex), fix round on PR #1601

A Codex CLI lane reviewed the full diff `origin/main...HEAD` independently of the earlier
in-process (Claude) review; full text in `review-crossfamily.md`. Verdict REVISE, 0 blocking,
2 serious. Both serious findings were verified against the code (not taken on trust) and fixed:

1. **A YOLO child's `ExitPlanMode` bypassed the live-parent routing entirely.**
   `sdk-permission-handler.ts`'s YOLO unattended-auto-approve shortcut excluded `AskUserQuestion`
   and `EnterPlanMode` but not `ExitPlanMode`, so a child whose inherited level resolved to
   `yolo` had its plan exit silently auto-approved before ever reaching
   `decideUnattendedToolCall` — contradicting this task's own stated rule that a child's plan
   approval always goes to a live parent, YOLO or not (see the method's own doc comment, and the
   updated `agent-lanes` SKILL.md text: "A child CAN call AskUserQuestion and enter plan mode...
   shown in your tab"). Fixed by adding `ExitPlanMode` to that exclusion list, so it always falls
   through to the routing/fallback logic like the other two tools. New tests: "ExitPlanMode still
   routes to the live parent, instead of auto-approving" and a sibling no-live-parent regression
   test, in the existing `YOLO level` describe block
   (`sdk-permission-handler.unattended.spec.ts`).
2. **A delivered `AskUserQuestion` with an empty `questions` array never set an idle timer**, so
   it could park forever once routed to a live parent (previously a child's `AskUserQuestion` was
   denied immediately with no parent-tab routing, so this path was unreachable for a child; the
   same gap was always latent for a main-chat question too). Fixed in
   `ask-user-question.service.ts` by removing the `questions.length > 0` guard on the idle timer,
   so every delivered request is bounded regardless of its question count; an empty array
   resolves with `{}` answers at the timeout instead of never resolving. New test: "settles a
   delivered request with an empty questions array once the idle timeout elapses"
   (`ask-user-question.service.spec.ts`).

A third claim, filed as **moderate** by the reviewer but confirmed as an actual broken test by
running it (not by severity label): the PR's changed `tool-description.builder.ts` text changes
`ptah_agent_spawn`'s serialized MCP schema hash, and
`vscode-lm-tools/.../effective-tool-list.spec.ts` snapshot-tests that hash. The project list
previously used for `npm run verify -- --related` never included `@ptah-extension/vscode-lm-tools`
even though this PR touches a file in it — a real scoping gap in every verify run so far on this
task. Running the spec directly confirmed 3 snapshot failures (`ptah_agent_spawn`'s hash only);
updated the 3 stored snapshots (`jest -u`) to the new, intended hash. `vscode-lm-tools` is now
included in this task's lint/typecheck/test re-run and must be included in any future verify
command for this branch.

Remaining moderate/minor findings (SDK's `ExitPlanMode` input contract allowing an omitted `plan`
field, a network-only lane-resume snapshot falling to the host's Ask default under a YOLO parent,
the stale-description wording in the tool/skill text about inheritance outside YOLO, and the
resume-path refusal code being replaced by a generic one) are left open per the "fix
blocking/serious only, do not add scope" instruction for this review round. None of them is a
hang, a silent security bypass, or a CI-breaking failure; each is a real, narrow follow-up worth a
separate task, not a reason to hold this PR.

## PR #1601 CI results on the pre-fix-round head, and the follow-up fix

CI ran on `40adaab19d` (before the two serious-issue fixes above were committed) and failed on
three independent grounds, all re-checked against the code rather than assumed:

1. The `vscode-lm-tools` snapshot failure above (`test (shard 2/4)`) — already fixed by the
   snapshot update.
2. `checks / degradation-audit (swallowed-failure ratchet + self-test)` flagged two NEW
   `catch-return-sentinel` sites, `apps/ptah-electron/src/di/phase-2-libraries.ts:912` and
   `libs/backend/cli-engine/src/lib/container.ts:906` (both baselines were `0`), for the
   `sessionLiveness.isSessionLive` `catch { return false }` added by this PR's Gap 1 DI wiring.
   The swallow is intentional (see the function's own doc comment: a resolution failure before
   the adapter is bound means "no live session", the only truthful default) but was not
   suppressed per the tool's convention. Fixed by adding a `// degradation-audit:
   optional-capability - ...` comment inside each `catch` block (the tool's own suppression
   zones require a `//` comment adjacent to the construct, not a `/** */` doc comment several
   lines above it).
3. `electron-e2e (shard 3/4)` failed on `lifecycle.spec.ts` "default-mode launch shuts down
   promptly" with `Renderer did not load ... ERR_FAILED (-2) loading
   .../dist/apps/ptah-electron/renderer/index.html`. Confirmed this is pre-existing CI flake, not
   caused by this PR, by checking `gh run list --workflow "Electron E2E"`:
   - `main`'s own last 5 runs all FAIL too, every time on the unrelated `electron-e2e-perf` job,
     never on `lifecycle.spec.ts` — so `main` itself is not green right now, independent of this
     branch.
   - Two other, unrelated open branches (`fix/cdk-overlay-first-frame-position`,
     `feat/worker-allow-autopilot`) each failed `electron-e2e` on a DIFFERENT spec
     (`auto-updater.spec.ts`, shard 1/4) around the same time window, confirming the suite flakes
     on different specs/shards for unrelated diffs, not specifically on this PR's files.
   - Nothing in this PR's diff touches the renderer build, bootstrap ordering, or
     `lifecycle.spec.ts`; the DI changes only add a new container registration behind existing
     tokens, and the electron boot log shows every step up to window creation succeeding before
     the `ERR_FAILED` load error, which is a Chromium-level load/timing fault, not a DI fault.
   Re-confirmed, not re-run locally, per CLAUDE.md ("never run e2e locally unless asked" /
   "report a failed check, do not silently retry it").

## Local `npm run verify -- --related -p ...` (now including `vscode-lm-tools`)

16/17 tasks succeeded, 3 cached. The one local failure,
`vscode-lm-tools/code-namespace.nav.spec.ts` "searches the canonical path it checked, not the
symlink", is `EPERM: operation not permitted, symlink ...` — this Windows account cannot create
filesystem symlinks (no Developer Mode / admin), a pre-existing local-machine limitation, not a
code defect: the spec file has zero diff against `main` on this branch, and CI's Linux runners
create symlinks without elevation. Not a reason to hold the PR; CI is the real gate for this
project per CLAUDE.md's two-level check.

Also removed a leftover temporary file from the previous session,
`apps/ptah-electron-e2e/src/specs/harness/_visual-check-child-label.spec.ts` — it was explicitly
a scratch spec for one manual visual check ("not part of the suite — deleted after the manual
visual review") and was never run (the companion `screenshots/` directory was empty). Running it
would require the Electron e2e harness, which this task's verification rules do not permit
without a direct user request; it is not needed for the behavior it was checking (the
`childLabel` badge), which is already covered by `question-card.component.spec.ts`.
