# Follow-ups from the security review of PR #1778

Source: `security-review.md` for PR #1778 (head `7c3a7b3cf2`, merged). This task fixes S-1, S-2,
S-3 and S-8, plus the image-picker log leak. The findings below stay open on purpose.

| ID | Severity | Where | Issue | Suggested fix |
|---|---|---|---|---|
| S-4 | Moderate | `command-center-tools.ts`, `sdk-query-options-builder.ts` | The deny list names built-in tools and `mcp__ptah__ptah_*` tools only. A user MCP server is not covered. In Electron the Ptah gateway serves them as `mcp__ptah__<server>__<tool>` behind the approval gate. On a host without a gateway, or with the `ptah` server off, the CLI loads `mcp__<server>__<tool>` names that only the permission level controls, so full-auto runs them with no prompt. | Add a PreToolUse rule for the main agent that denies `mcp__*` names that are not `mcp__ptah__ptah_*`, or deny gateway names by `isGatewayTool`. Record the decision if the names stay allowed. |
| S-5 | Minor | `gateway-chat-bridge.ts` | A Command Center session attached to a messaging binding is resumed with a `resumeConfig` that has no `sessionRole`. Channel messages then drive an unrestricted session. It needs a user attach action, but a group chat is a prompt-injection source. | Carry the role in the bridge resume config, or refuse to attach a session that holds the role. |
| S-6 | Minor | `worker-runtime/session-driver.ts` | `SessionDriver.continue` calls `chat:continue` without `sessionRole`. Against an idle live Command Center session the role-change path restarts the query without the role. The worker host does not host Command Center tabs today, so the risk is theoretical. | Let an absent `sessionRole` mean "keep the applied role" for callers that are not the renderer, or have the driver send the stored role. |
| S-7 | Minor | `chat-session.service.ts` (design) | The renderer re-sends the role on every turn and an absent field means "no role". The backend keeps no stored role per session, so any `chat:continue` caller that omits the field lifts the restriction. S-5 and S-6 are instances. The renderer is the trust boundary in Electron, so this is acceptable today. | Persist the role in session metadata and change it only through an explicit RPC that the header toggle calls. |
| S-9 | Minor | `command-center-tools.ts` | `ptah_dashboard_propose_spec` is not in the Ptah MCP tool catalog. The hand-maintained list admits a new mutating Ptah tool by default. | Derive the list from the tool classes in `mcp-caller-policy.ts`, or add a spec that fails when a tool of those classes is missing. |

## From the two independent reviews of this change

Fixed in this task: the successor tab lost its Command Center origin (Major), the
`carriedRole` identity race across the tab-to-session migration (Critical and Major), the stale
recovery role on tab reuse (Minor), and three weak or vacuous spec assertions (Minor).

| Severity | Where | Issue | Why it stays open |
|---|---|---|---|
| Major | `chat-session.service.ts`, handoff admission | Bind the handoff to the admitted query token and the role that query actually ran under, instead of reading mutable role state at launch time. The snapshot before the first await closes the known race, but the state is still mutable in principle. | This is S-7 (persist the role on the backend) in another form. It needs a design change across the role lifecycle, not a patch inside the handoff. |
| Major | `chat-session.service.ts`, the handoff `logger.info` line | The pre-existing log fields `workspaceRoot` and `cwd` are absolute paths, which can carry an account name. | Pre-existing behavior that this task did not introduce, and the workspace root is in many other log lines. Removing it needs a decision about log usefulness across the service. |
| Minor | `chat-session.service.ts`, attachment handling | Debug logging of a sent message still writes absolute attachment paths. | The same privacy class as the picker logs, outside the picker scope of this task. Keep the count and drop the path fields. |
| Minor | `file-rpc.handlers.ts` | A basename can itself hold personal details, and `new Error(...)` gives the logger a fresh stack with local installation paths. | A product decision about what a bug-report log may contain. The alternative is to log a size and an extension only. |
| Minor | `chat-session.service.ts`, `roleEvidence` | A stream exit between delivery and the answer can report `sessionRoleEnforced: false` for a turn that did run under the role. | Accepted trade-off: the warning errs toward telling the user that the role may not hold. A snapshot at delivery time would need the role captured inside `continueSessionUnderIntent`. |
| Minor | `command-center-tools.ts` | The deny reason addresses a subagent as the orchestrator and tells it to delegate, and the browser prefix check still runs for the main agent only, so a future `ptah_browser_*` tool missing from the deny list would be denied for the main agent and allowed for a subagent. | Wording and a defensive guard, with no present bypass: every current browser tool is in the deny list. |
| Minor | `chat-session-agent-child.spec.ts` | The `recoveryRoles` fallback and the `unsupported` guard of `carriedRole` have no direct test. | The handoff harness cannot represent a session that already ended. The session-end subscriber throws at `subagentRegistry.isResumeStateHydrated`, which this harness does not stub, and a handoff after that end is refused with `the session launch failed (unknown)`. Seeding the source metadata, which one review suggested, does not change the refusal, so the cause is elsewhere in the post-end state. Two attempts were reverted rather than left passing for the wrong reason. It needs a harness that can end a session: resume-state stubs, and the real cause of the refusal found first. |

| Unverified | `chat-session.service.ts`, `captureLineage` | One review reports that `captureLineage` copies the pending lineage and then awaits root validation, so a session id that resolves inside that await can make the lineage lookup miss. This is about plugin config ancestor roots, not about the session role, which is snapshotted before any await. | Pre-existing, in another feature, and not reproduced here. Worth a look when the lineage code is next touched. |

### Reviewed and deliberately not changed

- **`commandCenterRoleUnenforced` is not copied to the successor tab.** One review asked for it.
  That field is live evidence about the query that just ran, and `projectTabForPersist` and
  `sanitizeRestoredTab` both drop it on purpose. The successor is a new session whose enforcement
  is unknown until its first turn reports it, so copying the predecessor's evidence would assert
  something untrue.

## Found while fixing this task

| Area | Issue | Note |
|---|---|---|
| `file-rpc.handlers.ts`, `FileSystemRpcHandlers` | `RPC: file:save-dialog failed` logs the raw rejection, the same leak class, and also returns `error.message` to the renderer. The returned message may be intentional, because the user needs to know why a save failed, but the log line is not. | Apply `loggableErrorName` to the log line. Decide separately whether the returned message needs the path. |
| `chat-session.service.ts`, `roleEvidence` | Part of S-2 was already closed on `main` after the reviewed head: commit `1e39cf0079` reports `sessionRolePending` when a live, busy Claude query cannot restart. This task closes the rest, where no pending notice applies (a native runtime that accepts a follow-up without a stream). | No action. Recorded so a later reader does not re-open S-2. |
