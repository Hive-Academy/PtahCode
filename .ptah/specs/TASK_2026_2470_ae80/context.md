# Context — Command Center role hardening and picker log privacy

## Why

The security review of PR #1778 (`security-review.md`, reviewed head `7c3a7b3cf2`, merged)
approved the Command Center orchestrator-only role with follow-ups. This task closes the four
cheap or Moderate findings and one privacy leak that the user reported separately. The other
findings stay open in `follow-ups.md`.

## What changed

| Finding | File | Change |
|---|---|---|
| S-1 | `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts` | `startHandoffSession` reads the source session's applied role through the new `carriedRole` helper and passes it to `launchSdkSession` as `sessionRole`. The helper tries every id the lifecycle record knows, because the role moves from the tab key to the session key when the SDK resolves the id. It falls back to `recoveryRoles` when the stream already exited, as the watchdog path does, and treats an `unsupported` record as no role. The read happens before the first `await` of the handoff, so a resolution during the preflight cannot make the lookup miss. |
| S-1, renderer | `libs/frontend/chat-state/src/lib/tab-manager.service.ts` | `buildHandoffTab` copies `commandCenterOrigin` and `commandCenterHandsOn` from the source tab. Without them the successor tab rendered as an ordinary chat, so the next turn omitted `sessionRole`, which the backend reads as a switch to Hands-on: the carried restriction was lifted on the first follow-up with no user action. Found by the independent review. |
| S-1, hygiene | `chat-session.service.ts`, `launchSdkSession` | A launch without a role now clears the tab's recovery record as well as its applied role, so a reused tab cannot inherit the role of the session that left it. |
| S-2 | same file, `roleEvidence` | The method now always answers `sessionRoleEnforced: <applied === requested>`. It used to return `{}` when the role was requested and the applied role differed but the runtime router did not report a streamless follow-up, so the renderer showed the role with no warning. |
| S-3 | `libs/backend/agent-sdk/src/lib/helpers/command-center-tools.ts` | `gate` denies every name in `COMMAND_CENTER_DISALLOWED_TOOLS` for all callers through a module-level `Set`, so a subagent call with `agent_id` is denied even if the SDK does not pass `disallowedTools` down. The main-agent browser branch keeps its own reason and runs first. |
| S-8 | same file | `typeof tool !== 'string'` returns no decision instead of throwing inside the hook. |
| Privacy | `libs/backend/rpc-handlers/src/lib/handlers/file-rpc.handlers.ts` | `ImagePickerRpcHandlers` logs `path.basename` instead of the picked absolute path, and logs `loggableErrorName(error)` instead of the raw rejection, whose message quotes the absolute path on a filesystem failure. `FilePickerRpcHandlers` (`file:pick`) gets the same treatment for its failure log, on the parent session's request. The RPC result of `file:pick` still carries the absolute paths, which the renderer needs to attach the files. |

## Decisions

- **S-1 by carrying the role, not by denying the handoff tool.** The review offered both. The
  session-budget banner asks the orchestrator to hand off, so denying `ptah_session_handoff`
  would break the documented path. Carrying the role keeps the successor useful and restricted.
- **An `unsupported` source role is not carried.** `unsupported` means the source runtime never
  enforced the role, so the source session was never restricted and there is nothing to inherit.
  `recordQueryRole` already drops the recovery entry in that case.
- **S-2 is partly closed on `main` already.** Commit `1e39cf0079` (after the reviewed head) added
  the `sessionRolePending` notice for a live, busy Claude query. This task closes the remaining
  path, where no pending notice applies. The spec that documents it is the native-runtime case in
  `chat-continue-slash-before-resume.spec.ts`.
- **The picker reuses `loggableErrorName` from `@ptah-extension/shared`.** The file already
  imports from `shared`. `safeErrorKind` in `cli-agent-runtime` does the same job, but importing
  that barrel into a small handler pulls in `workspace-intelligence` and forces a module stub into
  every spec that touches the file.

## Verification

- `npm run verify -- --related -p rpc-handlers,agent-sdk` — 2 tasks succeeded.
- `npm run verify -- -t lint,typecheck -p rpc-handlers,agent-sdk` — 4 tasks succeeded.
- Focused suites during development: `chat-session-agent-child.spec.ts` and
  `chat-continue-slash-before-resume.spec.ts` (133 tests), the new
  `file-rpc.handlers.image-picker.spec.ts` (4 tests), and `command-center-tools.spec.ts`
  (8 tests, run by the implementation lane).
- No renderer template, style or component changed, so no visual check applies.

## Lanes

| Lane | Vendor | Scope | Result |
|---|---|---|---|
| implementation | codex | S-3, S-8 and the gate specs | Delivered, report in `lane-agent-sdk.md`. |
| implementation | grok | picker log privacy | Failed at start: the vendor's weekly limit was reached. The coordinator did the work. |
| review | antigravity (Gemini) | independent review of the whole change | REQUEST CHANGES, report in `review-independent.md`. Two Major findings, both addressed. |
| review | codex | second independent review of the whole change | REQUEST CHANGES, report in `review-codex.md`. Started because the first lane had produced no output for 14 minutes; it then delivered as well. Its Critical and one Major are addressed; the rest are recorded in `follow-ups.md`. |

## Round 2: the CI review

`PtahCode Review` on head `ddf33bbbf24d` reported one Major: the role snapshot still runs after an
asynchronous host boundary. `ChildChatSessionHostAdapter.startHandoffSession` awaits the renderer
announcement before it calls the service, and a tab close in that window clears both role maps,
so the successor could still start unrestricted.

`carriedRole` now ends with the launch config of the query record
(`SessionRecord.config.sessionRole`). The config is immutable since `register()` and lives as long
as the query, so it answers after both maps are cleared. The alternative that two reviews asked
for — capture the role at admission in `session-handoff.service.ts` and thread it through the
host port — was deferred at this point as a cross-library contract change. Round 3 below
implements it, after the CI review raised it again as a verified Major.

Two tests that earlier attempts could not land are now in place. The cause of those failures was
not the resume-state stubs: `captureLineage` throws `RpcUserError`, which the handoff reports as
`the session launch failed (unknown)`, when the source has no metadata and no pending lineage, or
when the source root does not match the launch root. Seeding `{ workspaceId: ROOT,
workingDirectory: ROOT }` satisfies both conditions. The suite now covers the recovery-record
fallback and the launch-config fallback, each isolated so that only its own source of the role can
answer.

## Round 3: the admission snapshot

`PtahCode Review` on head `cf53492d15` reported the same point again as two verified Majors: the
final admission check validates the predecessor query token, but passes no role to the host, and
the host reads the role only after awaiting the renderer announcement. Query teardown removes the
launch config that round 2 relies on, so the config fallback alone does not close the window.

The snapshot now travels with the launch request:

- `SessionHandoffService.admittedRole` reads `SessionRecord.config.sessionRole` directly after the
  final `admissionWork` check, while the token it validated is still the registry token. An
  unreadable registry yields no snapshot and leaves the host its own lookup.
- `HandoffChatSessionStartInput.sessionRole` carries it across the host port, and
  `ChildChatSessionHostAdapter` forwards it to the service.
- `HandoffSessionStartParams.sessionRole` wins over `carriedRole`, which stays as the fallback for
  callers that pass nothing, such as a handoff started outside the runtime.

## Review outcome

Both reviewers asked for changes, and both named the same root cause from different sides: the
role was carried by the backend, but the identity used to read it and the tab that re-sends it
were not airtight. The blocking findings are fixed:

1. The successor tab keeps its Command Center origin and Hands-on preference, so the next turn
   still sends `sessionRole`.
2. `carriedRole` reads the role before the first `await` and tries every id the lifecycle record
   knows, so neither direction of the tab-to-session migration loses the role.
3. A launch without a role clears the stale recovery record of the tab it reuses.
4. Three spec assertions that would have passed without the source change were repaired: the
   logger serializer now includes `Error` fields, a hostile `error.name` case was added, and the
   tab-reuse test asserts that the handoff actually launched.
