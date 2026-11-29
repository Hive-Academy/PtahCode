# Logic review: TASK_2026_2355_0c89 (uncommitted diff)

Verdict: REVISE (0 Blocking, 0 Serious, 2 Moderate, 4 Minor). The three fixes work as intended. The findings are label accuracy and small robustness gaps. I ran no checks. Some `ptah_grep` searches stopped early.

## What I verified

A. Codex 403 fix.
- `agent-process-manager.service.ts:1543` binds the token to `workingDirectory`. The same variable is passed to `runSdk` at ~1582 and reaches the adapter as `options.workingDirectory`. Resume goes through the same `doSpawnSdk`/`runSdk` path (`:1439`, `:1475`), so the bound string and the URL string are identical on fresh spawn and resume.
- `codex-app-server-lane.adapter.ts:399` passes `mcpWorkspaceRoot`. Both `codex-lane-profile.ts:168` and `codex-lane-config.builder.ts:146` use `mcpWorkspaceRoot ?? workingDirectory`.
- No other Codex URL builder is left on the canonical path. `ptahMcpServerUrl` callers are copilot, cursor, opencode, `lane-mcp-attachments` and these two; none of them takes the canonical cwd. `buildCodexLaneProfileSettings` has a single production call site (`adapter:382`). `buildCodexLaneConfig` appears only in specs in my search, so its change is currently unexercised in production.
- The fallback to `workingDirectory` is a silent path: any future caller that omits `mcpWorkspaceRoot` brings the 403 back with no signal. See Minor 1.

B. State machine (`agent-process-manager.service.ts:2072-2165`).
- `rejected` cause: `warnUnattached` (:2120) uses `warnMcp('rejected', attempt.reason)` when the probe attempt reason is not `seen`. When `seen`, the fallback is `handshake-timeout` with `seen-but-not-initialize`, or the bare fallback on lane exit. This is correct.
- Late attach after `not-attached`: `lateWait.waitFor(1h).then(clearWarning)` (:2142) removes the warning and sets `attached` only if `probe.get` is truthy. The final state is `attached` with no warning. The warning cannot survive with `attached`, because `clearWarning` drops it in the same spread.
- Exit without attach: `lateWait.abort()` resolves the waiters, `clearWarning` then returns on `!probe.get`, and `warnUnattached` sets `not-attached`. The `warnMcp` guard `if (tracked.info.mcpAttachmentWarning) return` keeps the first cause.
- Ordering: `onMcpLaneExit` (:2164) is registered before the completion handler (:2227), so the final state is set before the notifier reads it.
- Per lane type:
  - codex, cursor, copilot, opencode, grok: token, then probe, then `attached` or `not-attached`. Correct.
  - antigravity: uses `onMcpAttachmentTimeout`. If it never fires and the lane never attaches, exit gives `lane-exited-before-handshake`. Correct. `revokeSubject` on config restore does not affect the state, because the state is driven only by the probe.
  - ptah-cli (Kimi Code, `spawnFromSdkHandle`, :1868): `missingCredential` is not passed, so there is no `no-credential` check on this path (false negative, Minor 2). Probe-driven states work, and the new spec covers `no-request-seen`.
  - no-MCP lane (`expectsMcp` false): `not-configured` (:2110). Correct.
- `missingCredential` false positives: `laneMcpCapability` is non-null only for codex, cursor, copilot, opencode, grok and antigravity. The `no-port` branch is checked first, so a missing port never reports `no-credential`. Resume goes through the same issuance code. A host with no `mcpCredentials` store would warn `no-credential`, which is accurate because the lane would get 403 anyway. No false positive found.

C. Drainer (`parent-delivery-drainer.service.ts:613`).
- `schedule()` keeps the earlier of two timers and clears the one it replaces. `dispose()` clears the timer and `schedule` checks `disposed`, so there is no leak and no post-dispose re-arm.
- `retryTick` clears the timer, then `drain` leads to `waitForParent`, which re-arms at 30 s, then `scheduleNext` leaves the earlier timer alone. There is no busy loop. The cost is one `restore` and `backfillCompletionKeys` pass every 30 s while any parent is offline (Minor 3).
- Double delivery: the recheck only calls `drain`, which goes through the existing pending-to-sending claim and the `drain` guard at :217. I found no new send path.
- Frozen parents are skipped by `waitForParent`.
- Backoff: `markWaiting` already resets `blocked-retryable` to `pending` and clears `nextRetryAt` (existing behaviour). `retryNotBefore` still floors the send, so a failed write cannot become a hot loop.

## Findings

### Moderate 1: `not-configured` is wrong when MCP is configured but there is no probe
`agent-process-manager.service.ts:2115`: `else if (!this.attachmentProbe) tracked.info.mcpAttachment = 'not-configured'`. A lane with `expectsMcp`, a port and a token has MCP configured. It would report "MCP attachment: not configured." and mislead the parent into thinking the lane never had MCP. Fix: leave `mcpAttachment` undefined here so the envelope shows "status unavailable". Alternatively add a distinct value.

### Moderate 2: a lane that finishes before any signal reports "status unavailable" as if it were unknown
In flight, `mcpAttachment` is `undefined` until the probe resolves, and nothing marks a clean exit. A lane that attaches and exits is covered by `clearWarning` at exit. The gap is a lane whose exit handler is skipped: `!this.attachmentProbe`, or `tracked` replaced (`this.agents.get(agentId) !== tracked`). Both end with "status unavailable". This is acceptable but worth stating. Fix: none required, or default the envelope to the unavailable text (already done) and document it.

### Minor 1: silent fallback hides a future regression
`codex-lane-profile.ts:168`, `codex-lane-config.builder.ts:146`. `mcpWorkspaceRoot ?? workingDirectory` reintroduces the canonical-path 403 for any caller that forgets the field. Fix: make `mcpWorkspaceRoot` required in `buildCodexLaneProfileSettings` input (a compile-time guard), or log when the fallback is used.

### Minor 2: ptah-cli path has no `no-credential` detection
`agent-process-manager.service.ts:1868`. `spawnFromSdkHandle` omits `missingCredential`. This is consistent with "Kimi Code gets its token in `ptah-cli-spawn-options.service.ts`", but a failed issuance there will only show up later as a `handshake-timeout` or `rejected`. Fix: pass `missingCredential` from `meta` when the caller has the info, or note it as a known limitation.

### Minor 3: the offline recheck runs forever at 30 s
`parent-delivery-drainer.service.ts:613-620`. A parent that never returns costs a full `retryTick` every 30 s until the entry is cancelled or the 24 h binding wait ends. The cost is small but unbounded. Fix: use a longer interval, or a growing one (30 s, then 2 min, then 10 min).

### Minor 4: duplicated wording in the envelope
`lane-completion-envelope.ts:131`. The warning text already ends in "report in your final message.", so the line reads "MCP attachment: not attached (Ptah MCP did not connect ... report in your final message.)." This is cosmetic. Fix: render only the cause and detail in the envelope.

Also: the `info` object mutated in place at :2110/:2115 (`tracked.info.mcpAttachment = ...`) may be the same object the caller passed in (`infoWithSession`). Other writes replace `tracked.info` with a copy. Use a spread for consistency.

## Callers and consumers
- `buildLaneCompletionEnvelope` has one production caller, `lane-completion-notifier.service.ts:1367`. The notifier's own line was removed, and the envelope now prints exactly one `MCP attachment:` line. I found no duplicate.
- The old `MCP warning:` string has no remaining consumer outside the envelope. No other `mcpAttachmentWarning` reader exists in non-spec code, and I found no frontend or webview reference to it or to `mcpAttachment`. A completed recursive grep for `mcpAttachment` over `libs/backend/cli-agent-runtime`, `libs/frontend` and `apps` returned only the six cli-agent-runtime files (manager, envelope, notifier and their specs), so no renderer or webview consumer exists.
- Existing specs assert the old `MCP warning:` text. `lane-completion-envelope.spec.ts` and the notifier spec were updated. I did not check other text expectations in the harness.

## Tests
- Forward-slash root: `codex-lane-config.builder.spec.ts` and `codex-lane-profile.spec.ts` were changed. I confirmed the diff touches them but did not read the assertions closely. I could not confirm that a forward-slash input is asserted against a backslash `workingDirectory`. Coordinator check: the spec must set `workingDirectory` to `D:\x\y` and `mcpWorkspaceRoot` to `D:/x/y`, and assert the URL encodes the forward-slash form.
- `rejected` cause and late attach: the manager spec covers both, with the `'attached'` signal assertion at the end.
- `no-credential`: covered (`mcpCredentials.issue` returns `undefined` for codex).
- attached/not-configured/not-attached text: the notifier spec has a table. There is no test for the no-probe case from Moderate 1, because it is currently wrong.
- Offline recheck: the drainer spec was changed, and I did not read it. Coordinator check: it should use fake timers, advance 30 s, and assert one delivery after the parent turns active with no event.
