# Review B5b (TASK_2026_2379_60cb)

Verdict: APPROVE (no blockers, no majors; 4 minors)

I ran `spawn-bypass-audit.spec.ts` and `http-server.handler.spec.ts` with the focused jest command. Both suites passed (153 tests). I did not run lint or tsc.

## Binding rows

R2-1 nested-lane identity: PASS.
- `laneAttributionSession` (`spawn-bypass-audit.ts:8-14`) returns the agent ID only when the credential binding is `kind:'agent'`, `capability:'privileged'`, and `binding.agentId === getCallerAgentId()`.
- `binding` comes from the registry-issued `accepted.binding` (`http-server.handler.ts:597`). The body-supplied `_caller*` fields are stripped (`:578-584`).
- A lane therefore cannot claim another lane's identity, and the URL alone confers nothing.
- The HTTP dispatcher uses that value (`protocol-dispatcher.ts:1375-1379`) for `callerSessionId`, `parentSessionId` (`:1476`), the route `callerSessionId` (`:1456`) and the audit context (`:1393`).
- It takes precedence over a forged URL `/session/x`, so no ancestor row is possible.
- The test at `http-server.handler.spec.ts:~1293` goes through the real `ptahMcpServerUrl`, the real `McpCallerTokenRegistry.authorize`, HTTP, then `handleMCPRequest`.
  - It asserts `_callerSessionId` is undefined.
  - It asserts one record with `sessionId = laneId`, and the workspace is the deepest open folder, not the ancestor.
- Fixing the lane's own identity for its nested spawns is what the row asks for.

R2-7 refusal identity: PASS.
- `auditSpawnRefusal` (`spawn-bypass-audit.ts:99-114`) uses `refusal:` plus sha256 of `sessionId \0 idempotencyKey` when `!force && idempotencyKey`. Otherwise it uses `randomUUID()`.
- It does not use the JSON-RPC request ID. The hash input also excludes the task text and any secret.
- It records only `policy-unjustified-pin`.
- Both dispatchers call it on the per-request refusal path (`protocol-dispatcher.ts:1609`, `agent-tool.dispatcher.ts:671`), outside the dedupe factory. An unkeyed repeat is therefore a fresh event.
- The report maps both transports to the test "stable refusal IDs across fresh clients, changed request IDs, force and unkeyed calls".

## Other checks

- **Never throws or delays**
  - `record()` wraps everything in try/catch with a nested try on the logger (`spawn-bypass-audit.ts:44-85`).
  - The recorder call is the synchronous enqueue port.
  - The call sits after `spawn` resolves, so the starting-reply race is not affected. It runs inside `pipeline()`, so a late-completing spawn still records once.
- **Exactly once**
  - Start is recorded inside the dedupe factory, only when `spawned.status === 'running'`.
  - A dedupe replay does not re-enter the factory, so there is no double record.
  - A `starting` or failed result is not recorded.
  - `intent: 'resume'` is skipped, and `unpinned` is recorded only when `laneSelectedBy === 'ranking'`.
- **Policy off and no recorder**
  - Policy `off` returns early.
  - A missing recorder is a no-op. The `recordBypass` getter (`route-namespace.builder.ts:206-211`) returns `undefined` when the token is unregistered.
  - `platform-cli` and `cli-engine` register no `ROUTING_BYPASS_RECORDER` token, so they compose unchanged. The `isRegistered(token, true)` guard also does not throw.
  - Electron registers the token with the same `Symbol.for` value (`routing-bypass-composition.ts:10`), and the spec asserts the parity.
- **Credential weakening**
  - The auth path is untouched.
  - The `McpCallerWorkspaceResolver` change is a type narrowing to `Pick<IWorkspaceProvider,'getWorkspaceFolders'>`. It is only used for typing and does not alter the declared-workspace containment check.
  - `route-namespace.builder.ts` only adds a recorder getter.
  - I found nothing that weakens the credential checks.
- **Stdio fallback**
  - The session is the host-provided `callerSessionId`. The workspace is the launch cwd (`spoolRoot()`), mapped to the deepest open folder.
  - A cwd outside every folder gives `undefined`, so the event is skipped. A stdio client cannot choose another session.

## Findings

1. minor: silent audit gaps when the workspace is unresolved. `protocol-dispatcher.ts:1393-1404`.
   - For a session caller whose `getSessionWorkspace` returns nothing, the resolver returns `undefined`.
   - With several folders open and no declared workspace, `refuseAmbiguousAnonymousCall` throws.
   - Both cases drop the event with only a `debug` line (`spawn-bypass-audit.ts:53-57,78`). No lane drop counter fires, so `noteDropped` is not used.
   - Fix: call `recorder.noteDropped?.()` (the port declares it) on the skip and catch paths. Optionally fall back to the sole open folder when exactly one is open.
2. minor: `parentSessionId` for nested lanes. `protocol-dispatcher.ts:1476`.
   - This now equals the lane agent ID. Before, it was undefined and the warning at `:1666` fired.
   - It is intended by R2-1, but a lane agent ID is not a chat session.
   - Confirm the completion-delivery and session-registry consumers tolerate an agent ID as parent. The spec only asserts the value.
3. minor: new public export. `cli-agent-runtime/src/index.ts:6` exports `ptahMcpServerUrl`.
   - Only the spec uses it, and it widens the lib's public API.
   - It is justified as the single URL generator R2-1 requires the test to use. It is acceptable, but a deep test-only import would avoid the surface growth.
4. minor: `spawn-bypass-audit.ts:25-33` calls `isPathWithinRoots(cwd, [folder])` per folder and picks the longest key. If `normalizeWorkspaceRoot` casing or symlink handling differs from the real session workspace key, event workspace and session workspace could diverge. It is covered for the nested case only. Add a case-variant test on Windows.

## Residual risk

- The stdio `getWorkspaceFolders` wiring depends on the optional `PLATFORM_TOKENS.WORKSPACE_PROVIDER` injection.
- I did not rerun the stdio, dispatcher or electron specs. I rely on the implementer's report of 778 passing tests.

## Orchestrator resolution

- **1. Fixed.** The route namespace exposes `noteBypassDropped` from the recorder port. `spawn-bypass-audit.ts` calls it when the workspace is unresolved and when recording fails. A call with no caller session is not counted, because it has no attribution key (plan §4). The new spec is "counts unresolved-workspace and failed audits as dropped, not unattributed calls".
- **2. No change.** The parent consumers look up session metadata by `parentSessionId` and skip when no matching record exists. One example is `host-attention-coordinator.ts:192-201`. Before this change the HTTP nested path passed `undefined`, which was the same no-record result. The stdio nested path already passed the injected lane identity (B4b). The HTTP path now matches it, as R2-1 intends.
- **3. Accepted.** R2-1 requires the real URL generator.
- **4. Follow-up.** The Windows case-variant workspace test is recorded for the PR.

Orchestrator fixes for the inherited B5a fixtures: `diagnostics-cache-invalidator.service.spec.ts` carries `toolUseId`. The vscode-lm-tools spec tsconfig is clean. The Electron, Electron e2e and agent-sdk spec typechecks have no PostToolUse errors.
