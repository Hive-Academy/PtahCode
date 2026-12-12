# Lane A backend

Claude SDK Command Center queries receive a tool deny list and a per-query gate. Native runtimes accept the role and report false. Ordinary queries retain their existing options.

## Files changed

- `libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-profile-options.ts` — Strip the Claude-only role from Codex options.
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-chat-options.ts` — Strip the role for provider sessions.
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts` — Forward the role, track applied queries, switch idle sessions and report enforcement.
- `libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.schema.ts` — Validate the optional role on start, continue and resume.
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.service.ts` — Forward the role to slash options and report SDK enforcement.
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-continue-slash-before-resume.spec.ts` — Cover session transitions, ID resolution, cleanup, runtime results and slash delivery.
- `libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.schema.spec.ts` — Pin accepted and rejected roles and schema keys.
- `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts` — Install the role hooks, merge denials and report profile application.
- `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.spec.ts` — Verify profile merging, retained tools, defaults and hook installation.
- `libs/backend/agent-sdk/src/lib/helpers/command-center-tools.ts` — Define SDK denials, background delegation and the per-turn lookup budget.
- `libs/backend/agent-sdk/src/lib/helpers/command-center-tools.spec.ts` — Exercise background flags, exclusions, resets and independent queries.
- `libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.ts` — Validate and forward the role for inactive rewind activation.
- `libs/backend/rpc-handlers/src/lib/handlers/session-rpc-rewind-persona.spec.ts` — Test invalid roles and rewind forwarding.
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session-persona-resume.spec.ts` — Check the resumed rewind config.

## Final role deny list

The SDK receives these exact names in addition to the global built-in and phase denials. The hook also rejects future names beginning with `mcp__ptah__ptah_browser_`.

```text
Edit
Write
NotebookEdit
MultiEdit
Bash
PowerShell
Monitor
Workflow
EnterWorktree
ExitWorktree
DesignSync
CronCreate
CronDelete
RemoteTrigger
mcp__ptah__ptah_run_check
mcp__ptah__ptah_run_check_wait
mcp__ptah__ptah_git_worktree_add
mcp__ptah__ptah_git_worktree_remove
mcp__ptah__ptah_browser_navigate
mcp__ptah__ptah_browser_click
mcp__ptah__ptah_browser_type
mcp__ptah__ptah_browser_evaluate
mcp__ptah__ptah_browser_content
mcp__ptah__ptah_browser_screenshot
mcp__ptah__ptah_browser_network
mcp__ptah__ptah_browser_record_start
mcp__ptah__ptah_browser_record_stop
mcp__ptah__ptah_browser_close
mcp__ptah__ptah_browser_status
mcp__ptah__execute_code
mcp__ptah__ptah_harness_create_skill
mcp__ptah__ptah_harness_install_mcp_server
mcp__ptah__ptah_harness_propose_config
mcp__ptah__ptah_cron_create
mcp__ptah__ptah_cron_update
mcp__ptah__ptah_cron_delete
mcp__ptah__ptah_cron_toggle
mcp__ptah__ptah_cron_run_now
mcp__ptah__ptah_code_reindex
mcp__ptah__ptah_artifact_publish
mcp__ptah__ptah_task_cleanup_completed
mcp__ptah__ptah_dashboard_propose_spec
mcp__ptah__ptah_surface_update
```

## Turn boundary

Each SDK build with the role creates a closure initialized at zero. The main UserPromptSubmit hook resets it. PreToolUse increments it synchronously for Read, Grep, Glob and the specified Ptah code lookups including LSP. Calls six onward receive a denial with delegation instructions. Subagent IDs, status, task, memory and delegation tools consume no budget. Agent and Task require literal boolean true for run_in_background. If the SDK omits a submit event the previous count carries forward until the next event or query replacement. An extra main submit event starts a fresh budget.

## Restart design

ChatSessionService tracks applied Claude roles by tab during startup, moves them to the resolved session ID and deletes them at session end. A plain continue compares the requested role with the live role inside the activation gate. An idle mismatch in either direction awaits interruptSession with stream-exit and resumes through the existing config builder. A failed live teardown stops the send. The query remains attached when the record indicates work, pending input, a generating turn or an open activity hold. A later idle continue retries the switch. Slash relaunches retain their own ordering and SDK busy guard. Cancelled-continuation recovery captures the role before teardown and passes it to the replacement query.

## Decisions

- The coordinator added the shared AISessionConfig field, inherited by AgentSessionStartConfig and AgentSessionResumeConfig. The adapter already spreads config and the lifecycle manager and query executor pass sessionConfig through. No duplicate fields or redundant SDK copies were necessary. Lane A made no shared, renderer or persona edits.
- Followed the coordinator's expanded activating resume and inactive rewind contracts so these entry points also carry the role. History-only resume leaves enforcement absent.
- Track only enforced SDK roles. The native hosts strip the field and have no SDK query to restart. A busy unfiltered query receiving the role reports false until restrictions actually apply. The result flag stays absent on role-free requests. Local commands or failures that never launch a start query have no runtime evidence.
- Kept the existing dead-record cleanup for stale records. Live replacement requires an identifiable idle SDK query. Continuation redelivery handles a cancelled message and does not itself switch a live query's options.
- Used the SDK-qualified MCP names from the repository's subagent tool catalog. Added shell, workflow, worktree, scheduling and mutation tools identified in the built-in and MCP caller policies. The role list is additive and does not relax independent phase or user policy.

## Verification

Ran sequentially in the worktree. Final focused Jest total was 380 passing tests across nine suites.

- Passed 151 tests in two suites — `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.spec.ts libs/backend/agent-sdk/src/lib/helpers/command-center-tools.spec.ts`
- Passed 229 tests in seven suites — `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.schema.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-continue-slash-before-resume.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-continue-codex-resume-once.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-continue.provider-session.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session-persona-resume.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session-resume-activate.spec.ts libs/backend/rpc-handlers/src/lib/handlers/session-rpc-rewind-persona.spec.ts`
- Passed with exit 0 — `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json`
- Passed with exit 0 — `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json`
- Exited 0 with 11 warnings for file size and caught-error causes. The Nx boundary rule skipped because no cached project graph was available — `npx eslint libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-profile-options.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-chat-options.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.schema.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-slash-command-router.service.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-continue-slash-before-resume.spec.ts libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.schema.spec.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.spec.ts libs/backend/agent-sdk/src/lib/helpers/command-center-tools.ts libs/backend/agent-sdk/src/lib/helpers/command-center-tools.spec.ts libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/session-rpc-rewind-persona.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session-persona-resume.spec.ts`

The earlier six-suite RPC command below initially failed on the two pre-existing schema key lists. After updating expectations it passed 221 tests. A later rerun during shared contract edits hit TS2304 in rpc-session.types.ts. The coordinator added the import and the final seven-suite run passed.

```sh
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.schema.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-continue-slash-before-resume.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-continue-codex-resume-once.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-continue.provider-session.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session-persona-resume.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session-resume-activate.spec.ts
```

Ptah diagnostics for the combined file set exceeded the 1024 MB limit after the initial timeout. The narrowed gate and gate spec diagnostics passed. Both project spec type checks above passed independently. The Ptah dependency index stayed in building state. No matching CLI skill loader was listed.

## Limits

No Electron or provider end-to-end session was run under the focused-check rules. The SDK policy is a deny list for named tools, so additional third-party tools are outside this change. Native runtimes remain prompt-only. Independent background activations without an incoming role or a captured cancelled continuation do not reconstruct a role from persona text or stored history.


## Activating resume verification

Rechecked the coordinator's resume update. ChatResumeParamsSchema validates the role. resumeSessionUnderIntent forwards it during activation, autoResumeIfInactive records it on successful Claude resume, and the result reports the applied role. The test “reports enforcement on activating resume only” covers both history-only and activating requests in the passing RPC run.

## Rewind contract follow-up

The rewind handler previously validated the prompt inline. RewindActivationSchema now selects sessionRole and systemPrompt from ChatResumeParamsSchema so both activation paths enforce the same constraints. Invalid roles fail before activation. The inactive path forwards the role through ensureSessionActiveForRewind to the resume config. The active path skips activation.

- Passed 129 tests across three overlapping suites with `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/session-rpc-rewind-persona.spec.ts libs/backend/rpc-handlers/src/lib/chat/session/chat-session-persona-resume.spec.ts libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.schema.spec.ts`.
- Ptah diagnostics for session-rpc.handlers.ts exceeded the 1024 MB limit. The subsequent `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` passed with exit 0.

## Fix round 1

Updated `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.native.spec.ts:721` to assert the Codex runtime while retaining the stream attachment check. Only this spec expected undefined. The start caller uses runtime for enforcement, child launch reads toolProfileApplied and handoff ignores the result. No production change.

Ran `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath <spec>` separately in sequence. All 113 tests passed across chat-session.native (49), chat-session.connection-switch (2) and chat-session-agent-child (62). Ptah diagnostics exceeded 1024 MB. `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` passed.

## Fix round 2

These changes supersede the earlier gate and recovery notes.

1. Done. Restart refuses live or unknown activity-hold work with wakeups excluded. The regression test checks that interruptSession never runs.
2. Done. A second in-memory map keyed by session ID survives query teardown for parent delivery and watchdog recovery. It follows ID resolution and clears on tab closure or successful role-free resume. This keeps recovery local to the host process without changing stored metadata. Both paths test the actual resume config with and without a role.
3. Done. Agent and Task accept an omitted background flag or true. False and malformed values receive delegation guidance.
4. Done. The browser hook exempts subagent calls. SDK tool exclusions remain in place.
5. Done. Confirmed live Claude enforcement returns true. Only unsupported runtimes return false. Skipped role changes, queued follow-ups and failures omit the field.
6. Done. Role-free launches clear the provisional tab entry. End cleanup drops matching live keys while retaining the recovery record.
7. Done. The budget now includes ptah_get_dependencies, ptah_get_symbol_index, ptah_workspace_analyze and ptah_get_diagnostics.
8. Done. Removed only mcp__ptah__ptah_artifact_publish from the denials and asserted its availability in the builder spec.

Ran sequentially with `npx jest --config libs/backend/<project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`. All 432 tests passed across nine suites.
- agent-sdk passed 153 tests in command-center-tools and sdk-query-options-builder.
- rpc-handlers passed 279 tests in chat-session.native, chat-continue-slash-before-resume, session-rpc-rewind-persona, chat-session-persona-resume, chat-rpc.schema, chat-session-watchdog-recovery and chat-session-parent-delivery-activation.
- `npx tsc --noEmit --project libs/backend/<project>/tsconfig.spec.json` passed for both projects, including a final rpc-handlers rerun. Scoped Ptah diagnostics exceeded 1024 MB and checked no files.
- `npx eslint <changed files>` exited 0 with one max-lines warning in chat-session.service.ts. The five files checked were chat-session.service.ts, chat-continue-slash-before-resume.spec.ts, command-center-tools.ts, command-center-tools.spec.ts and sdk-query-options-builder.spec.ts.

## Fix round 3

1. Done. Successful slash queries now clear the role for Hands-on or record native enforcement as unsupported. Settled commands preserve the existing role.
2. Done. After successful live interruption, recovery adopts the requested role before resume. Tests cover failed resumes in both directions.
4. Done. Closing a tab clears all its recovery records, including the provisional tab key. ID resolution without a tab is ignored.

Finding 3 remains deferred as requested. Changed chat-session.service.ts and chat-continue-slash-before-resume.spec.ts.

All 161 tests passed across the five requested suites with `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath <five specs>`. Scoped Ptah diagnostics exceeded 1024 MB. `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` passed. `npx eslint <both changed files>` exited 0 with one max-lines warning in chat-session.service.ts.

## Fix round 4

1. The slash router marks only successful SDK query launches with internal `startedQuery: true`. ChatSessionService uses that marker to update roles and report enforcement, then strips it from the RPC result. Tests cover /clear recovery, live commands without a launch, role-free launches and Claude and native role launches.
2. Closing a tab removes provisional and ended records for that tab while preserving active sessions. A second-tab Hands-on test confirms the idle query still restarts.

All 250 tests passed in the nine requested suites with `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath <nine specs>`. Scoped Ptah diagnostics exceeded 1024 MB. `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` passed. `npx eslint <seven changed files>` exited 0 with one max-lines warning in chat-session.service.ts.
- Corrected the direct router assertion in chat-session.account-binding.spec.ts. Two public chat:continue tests confirm startedQuery is absent with and without a role. The existing service already strips the marker, so production behavior is unchanged.
- All 214 tests passed in the six requested Jest suites. RPC spec tsc and ESLint on the changed spec passed without errors or warnings. Scoped Ptah diagnostics exceeded 1024 MB.
