# Cross-Provider Logic Review, Final (TASK_2026_2402_f31d)

## Verdict

**APPROVED** for the remaining production diff (native Codex and ACP main-chat policy, and the ACP lane catalog wait). No blocking code-logic defect found. Four non-blocking items should be recorded before merge (see Test and live retest gaps).

## Scope and method

- Read only. No source, test or git history changed. No build, lint or Jest run by this review.
- Current uncommitted diff against `710df9d97d`: 10 modified files and one new file. The guidance-root change is gone (no `vscode-lm-tools` entries in the diff). Production files: `provider-session-lane-handle.ts`, `codex-chat-host-ports.ts`, `provider-session-open-request.ts`, and new `ptah-native-tool-policy.ts`.
- Blob hashes of the three production files match the state I reviewed in the follow-up (`8032b0280e`, `d529e48c0b`, `7c252d7c1e`). The only change since then is the removal of the guidance experiment.
- Read: `decisions.md`, `cross-provider-plan.md`, `test-report.md`, and the prior reports.

## Blocking defects

None found.

Checks that passed:

1. **Codex policy gate.** The policy is added only when `ptahSessionUrl && mcpServers.get('ptah')?.url === ptahSessionUrl` (`codex-chat-host-ports.ts:468`). The `catch` at `:389-393` removes the `ptah` entry, so no policy is added after a failed credential issue. A user `ptah` server cannot replace the host entry (`:331-334`).
2. **ACP main-chat policy gate.** The hint and policy are added only when the attachment list has a `ptah` entry (`provider-session-open-request.ts:227-229`, `:233-238`). That list is empty without `mcpToken` or with `mcpServerRunning()` false (`:146`). Instructions and attachments come from the same list (`:274-275`).
3. **Apps profile.** The apps branch keeps a prefer sentence and has no policy table (`provider-session-open-request.ts:79-80`). The Codex path rejects `apps` (`codex-chat-profile-options.ts:53`), so it never gets the apps hint.
4. **Hint composition.** The server-name sentence follows a blank line (`provider-session-open-request.ts:84`). It no longer joins the table row. The spec asserts the prefix (`provider-session-open-request.spec.ts:240`).
5. **ACP exit ordering.** The exit handler sets `closed` and `retired` (`acp-session-runtime.ts:841-846`). It is registered at spawn. The lane registers its race `.then` later (`provider-session-lane-handle.ts:343`). `transport.exited` is a stored promise (`acp-process-transport.ts:83`). So `isClosed()` is true when the race resolves, and no false "did not connect" notice is emitted (`:354`).
6. **ACP abort.** The abort listener resolves the race (`:344-351`). `:354` skips the notice. `runFirstTurn` returns 1 after abort (`:492`). The wait is cleaned up by `attachmentWait.abort()` (`:353`).
7. **ACP catalog versus initialize.** When `waitForCatalog` is present, the wait uses it (`:332-333`). A timeout with `initialize` seen returns `true` and keeps the messaging token (`:354-371`, `:506`). A timeout without `initialize` sets `mcpTimedOut` (`:373-389`). The observer counts only a successful `tools/list` that lists `ptah_grep` (`http-server.handler.ts:638-656`).
8. **Process-manager consumer.** The process manager uses `onMcpAttachmentTimeout` for the handshake warning only (`agent-process-manager.service.ts:2155-2167`). The catalog-timeout branch does not call it, so the lane is not marked unattached. The late `clearWarning` path still clears any warning once the record appears (`:2144-2150`). This matches the intended distinction.
9. **Timeout text.** The message is built from `MCP_ATTACHMENT_TIMEOUT_MS / 1000` (`provider-session-lane-handle.ts:369`). The spec expects "within 15s" (`provider-session-lane-handle.spec.ts:451` onward), which still matches.

## Residual items (not regressions in this diff)

- **R-vendor timing (accepted by decision).** For ACP lanes, a vendor that initializes but lists tools only after its first prompt waits the full 15 s, then gets the "not confirmed" notice and continues (`provider-session-lane-handle.ts:335-371`). `decisions.md` records this choice and that the timing is unverified for some vendors. This is latency and user-visible noise, not a correctness fault. Measure per vendor before a live claim.
- **R-stale record (low likelihood for lanes).** The observer keys records by `(port, agentId)` for one hour (`mcp-attachment-observer.ts:25-27`, `:102-104`). Each spawn creates a new agent id (`agent-process-manager.service.ts:789`), and a resume also gets a new id (`:1391`, `:1834` records only `resumedFromAgentId`). The wait runs once before the first prompt, so respawn inside one handle does not reach it. A stale record is therefore unlikely for ACP lanes. It would need an admission ticket that reuses an id, which the code does not show.
- **R-diagnostics state (plan gate 2, not done).** A catalog timeout with `initialize` seen does not add a warning to lane `info` (`agent-process-manager.service.ts:2155-2167`). It appears only as a chat segment (`provider-session-lane-handle.ts:366-371`). The plan asks for separate typed states (configured, initialized, catalog confirmed, tool call observed). This is an open plan item, not a defect in this diff.
- **R-policy wording.** `PTAH_NATIVE_TOOL_POLICY` says "A deferred tool is available after discovery" (`ptah-native-tool-policy.ts:4`). The Codex and ACP runtimes may not expose a discovery step for deferred tools. This is a vendor-specific accuracy question for the live retest.
- **R-empty developer prompt (nit).** If `developerPrompt` is `''` rather than `undefined`, the Codex join gives a leading blank line (`codex-chat-host-ports.ts:468-471`). Harmless.
- **R-gateway consumer.** The Codex policy also applies to the `gateway` consumer (`codex-chat-host-ports.ts:246`). This is accurate when Ptah is attached. Intent is not stated in a decision.

## Test and live retest gaps

These are verification gaps, not code defects. Record them before merge.

- **T1 to T3.** `provider-session-lane-handle.spec.ts` still has only the two catalog tests (`:417`, `:451`). Missing: provider exit during the catalog wait, abort during the catalog wait, and catalog mode with no `initialize` seen.
- **T4.** No Codex test that the policy is absent after a credential-issue failure (`codex-chat-host-ports.ts:389-393`). The negative assertion at `codex-chat-host-ports.spec.ts:984` covers only the no-session-URL case.
- **T5.** No unit spec for `ptah-native-tool-policy.ts`. Text is checked only by substring.
- **Live.** `test-report.md` states that no new Ptah Dev instance was launched and that vendor behavior on this build is untested live. The first-turn outcome for Codex, ACP lanes and main chats needs a live check after an intentional restart from this worktree. The plan's acceptance boundary says the same.
- **Test record.** `test-report.md` now records the focused runs (rpc-handlers 101/101, lane handle 104/104, final lint and typecheck 6/6). I did not re-run them.

## Residual unknowns

- **U1.** Whether Copilot, Grok, Kimi and Antigravity call `tools/list` before the first prompt (U3 in `cli-lane-inventory.md`). This decides whether the ACP stall occurs in practice.
- **U2.** Whether Codex and ACP runtimes expose any discovery step for deferred tools (R-policy wording).
- **U3.** Whether `mcpServerRunning` reflects live readiness end to end for Codex (traced only to `chat-session.service.ts:1243-1262`).
- **U4.** Outside this diff: the Codex CLI lane catalog wait has no provider-exit race (`codex-app-server-lane.adapter.ts:881-895`). Pre-existing.
- **U5.** Outside this diff: system CLI guidance still resolves from the chat workspace, which the decision defers (`decisions.md`, last entry). This is consistent with the removal of the guidance experiment.
