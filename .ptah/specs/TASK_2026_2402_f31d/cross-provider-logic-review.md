# Cross-Provider Logic Review (TASK_2026_2402_f31d)

## Verdict

**REVISE.**

The gating logic for native Codex and ACP main chats is correct. The ACP catalog wait handles timeout, abort and provider exit correctly. Four items block approval:

1. The apps profile silently loses its "prefer Ptah over shell" guidance (Finding 1).
2. The server-name sentence joins the last row of the lane tool table (Finding 5).
3. The changed `rpc-handlers` specs have no recorded test run (T6).
4. The ACP catalog gate runs for every ACP vendor, but the vendor timing is unknown (Finding 2).

## Scope and method

- Diff base: commit `710df9d97d`. Working tree changes in 6 source and spec files, plus the new file `libs/backend/rpc-handlers/src/lib/chat/ptah-native-tool-policy.ts`.
- Read only. No production code, tests, task files (other than this report) or git history were changed.
- No build, lint, typecheck or Jest run was made by this review. Test evidence comes from `test-report.md` (cli-agent-runtime 227/227, vscode-lm-tools 93/93). It does not cover the `rpc-handlers` specs.
- Line numbers refer to the working tree.

## Answers to the focus questions

### Q1. Do native Codex and ACP main chats get the policy only when host Ptah MCP is attached?

**Yes, by code path. Both gates test the attachment itself, not a flag or a profile.**

- Codex: the policy is added only when `mcpServers.get('ptah')?.url === ptahSessionUrl` (`codex-chat-host-ports.ts:468`). The entry is set only when a session URL exists (`:316-329`). A failed credential issue deletes the entry in the `catch` (`:389-393`), so the policy is not added in that case. A user server named `ptah` is ignored when the host URL exists (`:331-334`).
- ACP main chat: the hint and policy are added only when the attachment list contains a server named `ptah` (`provider-session-open-request.ts:227-229`, `:233-238`). That list is empty unless `context.mcpToken` exists and `deps.mcpServerRunning()` is true (`:146`). The instructions are built from the same list (`:274-275`), so they cannot disagree.
- Caveat: both gates test a **configured** entry. Neither checks a live connection at build time. The Codex code says so (`codex-chat-host-ports.ts:280`). The policy text is conditional ("retry discovery once"), so the risk is low. See Residual unknown R3.

### Q2. Does the ACP lane wait separate initialize from a usable `tools/list`, and does it handle timeout, abort and exit?

**Yes for the separation and for the exit and abort paths. Stale records remain a risk (Finding 3).**

- Separation: when the probe exposes `waitForCatalog`, the wait uses it (`provider-session-lane-handle.ts:332-333`). The observer records `tools/list` only for a successful response that lists `ptah_grep` (`http-server.handler.ts:638-656`). `initialize` alone does not release that wait (`mcp-attachment-observer.ts:66-69`).
- Timeout with no `initialize`: the handshake-timeout branch runs (`provider-session-lane-handle.ts:373-389`). The info text says the MCP did not connect, and `mcpTimedOut` is set.
- Timeout with `initialize` seen: the catalog-timeout branch runs (`:354-372`). It emits a notice, logs `cause: 'catalog-timeout'` and returns `true`. The messaging token is kept (`:506`).
- Abort: the race has an abort listener (`:344-351`), and the timeout check is skipped after abort (`:354`). `runFirstTurn` returns 1 after abort (`:492`). The wait is cleaned up with `attachmentWait.abort()` (`:353`).
- Provider exit: the race includes `session.exited` (`:343`). The check `!session.isClosed()` (`:354`) avoids a false status. The ordering holds. The exit handler sets `closed` (`acp-session-runtime.ts:841-846`). It is registered at spawn, before the lane registers its own `.then`. `transport.exited` is a stored promise (`acp-process-transport.ts:83`), so the order is fixed. I found no false "did not connect" status on exit.
- Race at timeout: the observer resolves on timeout or abort with `undefined` (`mcp-attachment-observer.ts:106-121`). The lane then reads `probe.get` after the wait (`provider-session-lane-handle.ts:355`). This read can return a stale record (Finding 3).

### Q3. Test coverage and requirement gaps

See Findings 1, 2, 5 and the test gaps T1 to T7 below.

## Numbered findings

### 1. Medium. The apps profile loses the "prefer Ptah over shell" guidance

- Before the diff, one hint served every profile. It said: "Prefer ... for workspace analysis, file and symbol search, diagnostics and memory over shell equivalents."
- After the diff, the apps branch says only: "Use only ${names} listed for this session." (`libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.ts:77-79`).
- The spec changed from `providerSessionPtahMcpHint()` to `providerSessionPtahMcpHint(undefined, undefined, 'apps')` (`provider-session-open-request.spec.ts:162`). That edit keeps the test green and hides the text change.
- Required action: keep a prefer-over-shell sentence for apps, or record the removal as a decision in `decisions.md` with its reason.

### 2. Medium. The ACP catalog gate applies to every ACP vendor, and vendor timing is unknown

- The probe is bound for every lane spawned by the process manager (`agent-process-manager.service.ts:1602`). Each ACP first turn therefore waits for `tools/list` for up to 15 s (`provider-session-lane-handle.ts:335-352`).
- If a vendor lists tools only after its first prompt, or never before it, the lane waits the full 15 s. It then emits "tool catalog was not confirmed" (`:366-371`) and continues.
- The inventory records this cost as "Adds up to 15 s per ACP lane" and marks vendor timing as **Unknown** (`cli-lane-inventory.md:109`, U3 at `:148`). No evidence in `test-report.md` resolves U3.
- Required action: obtain vendor evidence for Copilot, Grok, Kimi and Antigravity, or narrow the gate to vendors with proven early `tools/list`, or document the accepted latency and warning.

### 3. Medium. A stale observer record can release a new ACP lane early

- `recordCatalog` and `record` keep entries for one hour, keyed by port and agent id (`mcp-attachment-observer.ts:25-27`, `:82-93`).
- `waitForCatalog` returns an existing catalog at once (`:102-104`). `record` ignores a new `initialize` when an entry exists (`:71`).
- A lane that reuses an agent id after a respawn or resume may pass the wait before its own process lists tools. The catalog-timeout branch uses the same stale data (`provider-session-lane-handle.ts:355`).
- This risk is already listed as F4 in `cli-lane-inventory.md`. The diff extends it to ACP lanes. Whether agent ids are reused is open (R2).
- Required action: confirm agent id lifetime, or clear the per-agent record when a process starts.

### 4. Low. The catalog sentinel is a hard-coded tool name

- `http-server.handler.ts:647` accepts a catalog only when it lists `ptah_grep`. If that tool is renamed or removed, every catalog wait times out. Each first turn then stalls 15 s and shows the warning.
- Required action: define the sentinel in one shared constant, or check a set of tools. Add a test that breaks on a rename.

### 5. Low. The server-name sentence joins the last row of the lane tool table

- `renderLaneToolTable()` returns text with no trailing newline (`libs/shared/src/lib/tool-guidance/tool-guidance.render.ts:128-140`). The policy ends with it (`ptah-native-tool-policy.ts:8`).
- `providerSessionPtahMcpHint` appends "Ptah's server for this session is `<name>`." with a plain space (`provider-session-open-request.ts:83-84`). The sentence therefore joins the last table row.
- The spec checks only `toContain` (`provider-session-open-request.spec.ts:236-241`), so it does not catch this.
- Required action: add a newline before the sentence, and assert the line break in the spec.

### 6. Low. The info text hard-codes "15s"

- `provider-session-lane-handle.ts:369` says "within 15s". The timeout is the constant `MCP_ATTACHMENT_TIMEOUT_MS` (`mcp-attachment-probe.port.ts:41`).
- Required action: build the text from the constant.

### 7. Low. Style defects in the changed files

- `codex-chat-host-ports.ts:467-472` uses 7-space indentation. Other lines in the block use 6 spaces.
- `provider-session-open-request.ts:236` has an extra indent on the new argument.
- These do not change behavior. Fix them with the other changes.

## Test gaps and requirement gaps

- **T1.** No lane-handle test for provider exit during the catalog wait. The expected result is no "did not connect" notice, and `runFirstTurn` returns 1 (`provider-session-lane-handle.ts:492`).
- **T2.** No test for abort during the catalog wait. The expected result is no prompt sent, and return 1.
- **T3.** No test for catalog mode with no `initialize` seen. The expected result is the handshake-timeout notice and the `onMcpAttachmentTimeout` callback. The existing test at `provider-session-lane-handle.spec.ts:479` covers only the `waitFor` path.
- **T4.** No Codex test that the policy is absent when credential issue fails (`codex-chat-host-ports.ts:389-394`). The negative test at `codex-chat-host-ports.spec.ts:984` covers only the no-session-URL case.
- **T5.** No unit spec for `ptah-native-tool-policy.ts`. Its text is checked only by substring in `codex-chat-host-ports.spec.ts:678-679` and `provider-session-open-request.spec.ts:195-196`.
- **T6.** `test-report.md` records no run of `codex-chat-host-ports.spec.ts` or `provider-session-open-request.spec.ts`. Both changed specs need a recorded focused run.
- **T7.** The apps hint change (Finding 1) has no requirement or decision entry.
- The lane-handle tests at `provider-session-lane-handle.spec.ts:417-478` cover the catalog-ready path and the catalog-timeout-with-initialize path. These two paths are tested and correct.

## Residual unknowns

- **R1.** Whether Copilot, Grok, Kimi and Antigravity send `tools/list` before the first prompt (U3). This decides the cost of Finding 2.
- **R2.** Whether the process manager reuses an agent id across respawn or resume. This decides Finding 3.
- **R3.** Whether the Codex `mcpServerRunning` input reflects live readiness end to end. The trace stops at `chat-session.service.ts:1243-1262`. The Codex profile input was not traced further.
- **R4.** Whether the Codex `gateway` consumer (`gateway-chat-bridge.ts:859`, `:881`) should receive the policy. The diff applies it to every consumer that has a session URL (`codex-chat-host-ports.ts:246`, `:468`). No document states the intent.
- **R5.** Whether instructions are sent again on a resumed ACP session. The comment at `provider-session-open-request.ts:287-288` defers this to each runtime.
- **R6.** The byte size of the policy with the table. It was not measured. Argv delivery limits apply if instructions travel as argv. The lane policy limit is 3,400 bytes (`cli-adapter.utils.ts:475`).
- **R7.** Outside the diff, an ACP lane without a bound probe drops its messaging token (`provider-session-lane-handle.ts:324-327`, `:506`). This is pre-existing (inventory F3).
- **R8.** Outside the diff, the Codex CLI lane catalog wait has no provider-exit race (`codex-app-server-lane.adapter.ts:881-895`). A process that exits during the wait keeps the lane until the 15 s timeout.
- **R9.** I did not run the tests. The results above depend on the author's `test-report.md`.
