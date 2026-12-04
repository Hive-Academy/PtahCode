# Cross-family Code Logic Review — PR #1601 (TASK_2026_2375_9f3a)

Review family: Codex (implementer family: Claude)

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 5/10 |
| Assessment | REVISE |
| Blocking | 0 |
| Serious | 2 |
| Moderate | 4 |
| Minor | 2 |

I reviewed the full 32-file diff from `origin/main` to `40adaab19d44ab81c8a19b166060535890f72927`, the task records, and the surrounding host, SDK, renderer, and lane resume paths. This was static verification. I did not run source, build, or test commands. The existing test changes cover successful routing, abort, fallback, an unanswered plan approval, and explicit and manifest-derived lane refusals. The score reflects two defects in the core guarantees, with working routing and policy machinery on the covered paths.

## Five logic questions

1. **How does this fail silently?** An unattended YOLO child exits plan mode through the generic YOLO allow before the live-parent approval branch. The child receives approval and the parent sees no card. See `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:894` and the inherited permission at `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:1249`.
2. **What user action produces unexpected behaviour?** A user can leave a full-auto parent running, tell its child to enter plan mode, and expect the promised approval card. The inherited YOLO path skips it. A user who hands off a parent while a card is pending can also lose that card when the old parent is torn down.
3. **What input data produces a wrong answer?** A delivered `{ questions: [] }` passes the backend guard, then enters a wait with no timer. On resume, a network-only `{ network: 'allow' }` policy can pass validation and use the host's default Ask behavior despite a live YOLO parent.
4. **What happens when a dependency fails?** Missing DI, false or throwing liveness, and failed tab parsing all select the no-live-parent rule: deny the question and allow plan exit. Both host bindings catch adapter resolution and ID conversion errors. For a successfully routed question, a rejected send denies and a send resolving false auto-picks recommendations. A nonempty delivered question also auto-picks at idle timeout. A routed plan prompt takes the positive override through `requestUserPermission` to `awaitResponse` and denies when unanswered. See `apps/ptah-electron/src/di/phase-2-libraries.ts:904`, `libs/backend/cli-engine/src/lib/container.ts:902`, `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1332`, `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1501`, and `libs/backend/agent-sdk/src/lib/permission/ask-user-question.service.ts:101`.
5. **What is missing that the requirements never mentioned?** Backend liveness and renderer attachment are separate checks. When the parent record is active but its tab is unbound, the existing router can fall back to the child's session or surfaces, or leave the prompt without a target. The request may reach another tile of the same conversation for permission prompts. A host-to-renderer test with the child's session ID distinct from the parent's tab ID would pin the intended target and fallback. See `libs/frontend/chat-routing/src/lib/stream-router.service.ts:429`, `libs/frontend/chat-routing/src/lib/stream-router.service.ts:506`, and `libs/frontend/chat-routing/src/lib/stream-router.service.ts:666`.

## Agreement with the existing (Claude) review

- I agree that the positive window on a routed plan approval reaches the actual wait and that a supplied abort signal can settle it. I also agree that the routed approval suppresses the global plan-mode change and that the resolver rejects both explicit and manifest-selected `ask` on fresh spawn. See `libs/backend/agent-sdk/src/lib/permission/exit-plan-mode.service.ts:81`, `libs/backend/agent-sdk/src/lib/permission/exit-plan-mode.service.ts:95`, `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1908`, and `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts:159` and `:186`.
- I disagree that a live parent always receives plan approval or that all routed questions are bounded. The unattended YOLO branch precedes plan approval, and the question timer depends on a nonempty array. See `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:894` and `libs/backend/agent-sdk/src/lib/permission/ask-user-question.service.ts:197`.
- I agree that handoff is a real, documented gap with the existing teardown and fallback behavior. I disagree with the assertion that resume requires a permission value. The resolver rejects the snapshot only when both fields are missing, and validation accepts a supported network-only allow snapshot. See `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts:136` and `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.ts:97`.

## Failure modes

- **Attribution and isolation.** The session namespace overwrites the caller ID with transport context. The spawner derives the display label from the child's label and branch and the registry stores it per child. Both requests carry their own label and generated request ID. Responses settle by request ID, so simultaneous children on one parent tab have separate pending entries. Caller-selected display text can resemble another label and is not a unique identity. Angular uses text interpolation and an attribute binding for the tooltip on both cards, so markup in the label stays text. See `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/session-namespace.builder.ts:133`, `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:3207`, `libs/backend/agent-sdk/src/lib/permission/ask-user-question.service.ts:284`, `libs/frontend/chat-ui/src/lib/molecules/question-card.component.ts:77`, and `libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts:90`.
- **Plan approval timeout.** The request records the deadline and the wait gets its own timer. A missing renderer target cannot suspend this wait indefinitely. Existing child-stop abort and parent teardown can settle it earlier. See `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1501`, `:1584`, and `:1857`.
- **Branch disjointness.** I compared the local branches to `origin/main` without checking out the other branch. Their only shared changed path at the compared tips is `tool-description.builder.ts`. The wait-noise branch changes the spawn description at base line 817 and this PR changes the permission property's description at base line 883. The resolver has no diff on the wait-noise branch. Its separate schema guard for plan with deliverables is outside this PR's hunks.

## Blocking issues

None.

## Serious issues

1. **A YOLO child bypasses the live parent's plan approval.** `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:894` excludes AskUserQuestion and EnterPlanMode from unattended YOLO auto-approval, then returns allow for ExitPlanMode before the route at `:1228`. The spawner reads the caller's level at `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:562` and passes it into the child at `:1249`. Thus a child started by a YOLO parent has a normal path to exit plan mode without human approval even when the parent is live. The skill mentions YOLO is prompt-free except for questions, while the task brief and child contract promise live-parent plan approval. Apply the approval branch before the YOLO shortcut and cover live and absent parents with a YOLO child.
2. **A delivered empty question can park the child indefinitely.** `libs/shared/src/lib/type-guards/guards/exec.ts:250` validates only that questions is an array, and `exec.spec.ts:148` explicitly accepts an empty one. With a live parent, the child reaches `libs/backend/agent-sdk/src/lib/permission/ask-user-question.service.ts:74` with `timeoutAt: 0`. The timer at `:197` is conditional on questions length, but the pending wait registers at `:236` regardless. Successful delivery offers no automatic settlement, so the callback can remain pending until a response, abort, or teardown. Reject an empty or structurally invalid payload before dispatch, or explicitly settle it without parking.

## Moderate and minor issues

- **Moderate — plan approval assumes an SDK field that the input contract does not require.** The installed Claude Agent SDK 0.3.329 declares `ExitPlanModeInput` with optional `allowedPrompts` and no required `plan` at `node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts:842`. `libs/backend/agent-sdk/src/lib/permission/exit-plan-mode.service.ts:62` denies a valid-by-type payload such as `{}` before creating any approval card. The new routed tests supply a string plan. The runtime frequency of this payload was not established by static review. Verify the real callback payload and handle the no-inline-plan case using the authoritative plan source if the SDK can emit it.
- **Moderate — network-only resume can still resolve to prompting behavior.** Given a PTah CLI snapshot containing only `network: 'allow'`, the checks at `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts:136` admit it. YOLO is the highest ceiling, so the missing permission passes through. The manifest supports allow and the validator permits it without permission at `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.ts:84`. The PTah SDK route takes the absent value at `libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts:960`, causing `libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-options.ts:316` to use the permission handler's global level. A host default of Ask with a per-session YOLO parent makes the resumed lane prompt. I found no fresh spawn that emits this partial snapshot, so this is a resume-input compatibility gap. Resolve an unset snapshot permission explicitly under YOLO or refuse a partial snapshot.
- **Moderate — the MCP schema snapshot is stale.** `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts:880` changes the permission property's input schema description. The effective list uses that builder at `effective-tool-list.ts:189`, and its spec hashes the entire input schema, including property descriptions, at `effective-tool-list.spec.ts:36` and checks three saved snapshots at `:141`. The diff leaves the stored spawn hashes at `__snapshots__/effective-tool-list.spec.ts.snap:45`, `:128`, and `:210` unchanged. The snapshot mismatch follows from the serialized schema change. The test was not executed in this lane.
- **Moderate — parent handoff can strand routing on a retired ID.** Parent teardown cleans pending permissions by tab at `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-control.service.ts:448`. The successor policy carries the original parent ID at `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:3567`. During a handoff the pending card can be denied, and subsequent requests can fall back instead of reaching the live successor. This is the documented deferral, with bounded behavior for well-formed requests.
- **Minor — omitted permission is described as inherited outside YOLO too.** `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts:883` and `.claude/skills/agent-lanes/SKILL.md:142` promise inheritance generally. For non-YOLO parents the resolver still uses saved/default permission and a ceiling, so an auto-edit parent with saved Ask starts an Ask lane. Qualify the guidance and account for manifest fallback.
- **Minor — ordinary lane resume drops the named refusal code.** The resolver throws the named code, but the system resume wrapper replaces it with `policy-refused` and the PTah CLI wrapper replaces it with `spawn-failed`. Both retain the human-readable reason. See `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/lane-resumers/system-cli-lane-resumer.ts:66` and `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/lane-resumers/ptah-cli-lane-resumer.ts:192`. Direct spawn error serialization does not prove preservation through these resume paths.

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Missing or throwing liveness port, malformed routing ID | Yes | No route, immediate fallback | ExitPlanMode allows by design |
| Valid routing UUID with live SDK record but unbound parent tab | Partial | Existing renderer target fallback, backend deadline for well-formed prompts | Card can miss the parent |
| YOLO child exits plan mode | No | Generic auto-allow returns before routing | Parent approval bypassed |
| Delivered empty question | No | Registers a wait without an idle timer | Pending indefinitely without external settlement |
| Nonempty routed question unanswered | Yes | Idle timer selects recommended answers | Auto-selected answer reaches the child |
| Valid routed plan unanswered | Yes | Positive deny override and backend timer | Plan stays unapproved |
| Concurrent children under one parent | Yes | Per-request IDs, labels and pending entries | Identical display labels remain possible |
| YOLO parent, explicit or default-resolved Ask | Yes | Named refusal before launch | Manifest may support explicit Plan |
| YOLO parent, resumed Ask snapshot | Yes | Refusal before launch | Resume wrappers replace the code |
| YOLO parent, network-only resume snapshot | Partial | Snapshot validates without a permission and falls to host | Host Ask default can prompt |

## Decisions

- I used the task brief's live-parent approval rule for both Ask and YOLO children. The alternative is to exempt YOLO explicitly, as the edited skill implies. The brief and child contract promise approval without that exception, and the code change to reconcile them is reversible.
- I treated the other branch's local tip as the hunk comparison target. The file list and base-line ranges support disjointness at the two inspected tips.

## Verdict

- Recommendation: REVISE
- Confidence: HIGH for the static bypass and timer findings. SDK callback payload frequency remains unverified.
- Top risk: a child that inherits YOLO can leave plan mode and begin execution without the parent approval the child contract promises.

