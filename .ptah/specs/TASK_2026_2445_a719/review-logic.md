# Code Logic Review — `TASK_2026_2445_a719`

Reviewer family: claude (implementer family: codex). Scope: `git diff main` in the worktree (10 files) plus `context.md`, `decisions.md` (D1-D9) and `b1/b2/b3` reports. I ran one focused check: `cli-lane-policy-resolver.spec.ts`, 52 of 52 passed. I did not run the adapter spec because the brief allowed one spec.

## Summary

| Metric              | Value          |
| ------------------- | -------------- |
| Overall score       | 6/10           |
| Assessment          | NEEDS_REVISION |
| Blocking issues     | 0              |
| Serious issues      | 2              |
| Moderate issues     | 5              |
| Failure modes found | 7              |

Part 1 (the yolo raise) is correct and cannot be spoofed. I found no path that grants more than the parent's level. Part 2 (the unattended policy) leaks nothing and keys each lane on its own id. But it gives an `ask` lane more than `ask` allows. It also removes the attended agent-monitor approval path that ownerless lanes had before. The evidence for both points is below. The score is not 7-8 because of these two Serious findings. It is not 3-4 because neither one corrupts data, and part 1 is sound.

## Five logic questions

### 1. How does this fail silently?

- A Claude lane spawned with `permission: 'ask'` and no routable session id now runs writes inside its cwd without any prompt. It also runs allowlisted Bash, including `git add`, `git commit` and `npm run <script>`, without a prompt (`claude-sdk-lane-options.ts:356-358`, `sdk-permission-handler.ts` `decideUnattendedToolCall` AUTO_EDIT_TOOLS/Bash branches, `session-child-settings.ts:78-94`). The lane still reports `ask` as its effective permission (`requested -> effective ask`), so the user sees a strict mode that is not enforced.
- When the lane policy raises a lane, `formatLanePolicyLines` labels it "Parent plan cap" and `agent-effective-capabilities.ts:157` says "Set at spawn from the parent plan mode." That is the label for a cap. Here the lane was raised to full auto (`mcp-response-formatter.ts:1994`), so the status text says the opposite of what happened.

### 2. What user action produces unexpected behaviour?

- A user watches the Electron agent monitor panel while an ownerless Claude `auto-edit` lane runs, for example one spawned from an external MCP client without a session id. Before this change, its Bash and MCP prompts reached that panel (`classifyPermissionRoute` returns `routable: true` with `CLI_AGENT_PERMISSION_TIMEOUT_MS` whenever `cliAgentId` exists, `sdk-permission-handler.ts:1394-1396`). The user could approve them. Now any call that is not allowlisted is denied at once with `denyWindowMs: 0` (`claude-cli.adapter.ts:305-311`). The approval surface is gone without notice.
- Resuming the same ownerless lane brings the old behaviour back. `resumeSessionId` is a valid UUID, so `SessionId.safeParse` succeeds, no policy is registered (`claude-sdk-lane-options.ts:277-279, 354-358`), and prompts go to the monitor again. One lane gets two permission behaviours depending on whether it is fresh or resumed.

### 3. What input data produces a wrong answer?

- A saved `cliLaneDefaults.codex.network: 'deny'`, or a legacy `codexSandboxMode` that maps to deny, gives `policy.network = 'deny'` for an `auto-edit` request. `resolveCliLaneDefaultPair(yolo, deny)` is unsupported for Codex, so the raise is skipped silently and the lane stays `workspace-write` (`cli-lane-policy-resolver.ts:69-76`). Keeping the network intent is defensible, but D9 says "every CLI that supports yolo", and no log line names the skipped raise.
- On a named (certified) Claude route, `options.cwd` is `certified.cwd` (`claude-sdk-lane-options.ts:241`). The policy's `writableRoot` is `input.workingDirectory` (`claude-cli.adapter.ts:307`). If those two differ, writes in the lane's real cwd are denied, or writes are allowed in a directory the lane does not run in.

### 4. What happens when a dependency fails?

- If a host registers the runtime without `SDK_UNATTENDED_SESSION_POLICY_REGISTRY`, the `c.resolve` call (`register.ts:219-222`) throws inside `registerUnattended`. That call runs inside `buildClaudeSdkLaneOptions`, so the whole spawn fails instead of falling back to the previous warn path. Today every host registers the token unconditionally (`agent-sdk/src/lib/di/register.ts:396-400`), so this only matters for future hosts.
- If the runner throws, the adapter cleans up correctly. A synchronous throw from `runner.run` triggers `abort()`, which runs the abort listener's `disposePolicy`, and then `finally` runs it again. The second call is harmless. A throw from `queryFn` calls `disposeCallbacks` and then rethrows (`claude-sdk-lane-runner.ts:300-305`). `finish` calls `disposeCallbacks` (`claude-sdk-lane-runner.ts:679`). A throw in the builder after registration is released by `finally` (`claude-cli.adapter.ts:423-425`). I found no leak.

### 5. What is missing that the requirements never mentioned?

- The case that triggered the bug report is not fixed by part 1. D6(a) says the failing lane's MCP caller context carried no session id. With no `rawSessionId`, `parentLevel` is `undefined` (`agent-namespace.builder.ts:590-592`). The yolo raise therefore never applies, and an explicit `auto-edit` lane from that child orchestrator stays `auto-edit` under part 2's allowlist. That allowlist denies the checks CLAUDE.md requires a lane to run: `npx jest`, `npx tsc --noEmit` and `npx eslint`. Only `npx nx` is on it (`session-child-settings.ts:78-94`). The lane now fails fast instead of stalling, but it still cannot do the work. The root cause is the missing caller session identity, and it is still open.
- The Ptah CLI path (`ptah-cli-registry.ts:965`) calls `buildClaudeSdkLaneOptions` without `registerUnattended`, so part 2 does not cover it, although D4 lists ptah-cli as prompt-capable. That path also resolves through the static `AgentSpawnEnvironment.resolveLanePolicy` (`ptah-cli-registry.ts:809`), so a raise there is never logged. D9 requires that "every raise is logged".

## Failure modes

### `ask` lane auto-allows writes and git commits

- Trigger: a Claude lane with `permission: 'ask'` and no UUID resume or parent id, which is any ownerless spawn where `parentLevel` is undefined, so `ask` is not refused.
- Symptom: Write, Edit and NotebookEdit inside the cwd run without a prompt, and so do `git add`, `git commit`, `npm run *` and `npx nx *`. A lane can write a `package.json` script and then run it with `npm run`, which is arbitrary execution with no human in the loop.
- Evidence: `claude-sdk-lane-options.ts:356` (`level === 'ask' || level === 'auto-edit'`), `claude-cli.adapter.ts:305-311`, `decideUnattendedToolCall` (allows AUTO_EDIT_TOOLS inside `writableRoot` and allowlisted Bash), `session-child-settings.ts:78-94`.
- Current handling: the same policy is applied to `ask` and `auto-edit`.
- Recommendation: do not register the policy for `ask`, which keeps the monitor prompt. Or register an `ask` variant with an empty `bashAllowlist` and a `writableRoot` that matches nothing, so every out-of-policy call is denied. D7 ("never allows more than auto-edit") is true for `auto-edit` only. It needs a matching rule for `ask`.

### Attended approval removed for ownerless lanes

- Trigger: an ownerless Claude `ask` or `auto-edit` lane while a user watches the agent monitor panel.
- Symptom: calls the user would approve are denied at once, and the lane reports the denials as policy failures.
- Evidence: `sdk-permission-handler.ts:1394-1396` (a lane with `cliAgentId` is routable with a finite deadline); `claude-cli.adapter.ts:308` (`denyWindowMs: 0`); the replaced warning text itself says prompts "reach the agent monitor panel".
- Current handling: the decision rests on D6(b), "a prompt reaches no human". That holds only when nobody watches the panel.
- Recommendation: set a non-zero `denyWindowMs`, for example the CLI-agent timeout, so the bounded prompt still reaches the monitor before it denies. Or keep the policy only for lanes under a known unattended parent. Removing a human approval surface is a capability removal and needs explicit user sign-off.

### Lane allowlist is the session-child allowlist

- Trigger: any unattended policy lane.
- Symptom: the lane may run `git add` and `git commit`, which lanes are forbidden to do: "Lanes never run git", and only the coordinator commits. It may not run the focused checks it is told to run (`npx jest`, `npx tsc`, `npx eslint`). A user's custom `sessionChildren.bashAllowlist` now also widens CLI lanes without saying so.
- Evidence: `register.ts:223-227`, `session-child-settings.ts:77-94`.
- Recommendation: add a separate lane allowlist with read-only git and the focused-check commands, and no `git add` or `git commit`. Or filter git writes out of the session-child list before passing it on.

### Fresh and resumed lanes take different permission paths

- Trigger: resume an ownerless Claude `auto-edit` lane.
- Symptom: the fresh run denies at once. The resumed run prompts the monitor through the lane's own SDK session id, which is a valid UUID that no tab owns.
- Evidence: `claude-sdk-lane-options.ts:277-279` (`resumeSessionId ?? parentSessionId ?? routingId`), `:354`.
- Recommendation: choose the policy from the absence of a live parent or owner tab, not from the UUID shape of the routing id. Or apply the same check to resumed lanes.

### A raise is labelled as a cap

- Trigger: any raise from `auto-edit` to `yolo` under a yolo parent.
- Symptom: `ptah_agent_status` shows "requested auto-edit -> effective yolo (source: Parent plan cap)", and the capability text says "parent plan mode".
- Evidence: `cli-lane-policy-resolver.ts:72`, `mcp-response-formatter.ts:1994`, `agent-effective-capabilities.ts:157`.
- Recommendation: add a `parent-full-auto` source to the shared union. Or at least change both labels to "Parent session level", so the status text does not report a widening as a cap.

### Missing registry turns into a spawn failure

- Trigger: a host without the registry token.
- Symptom: every Claude `ask` or `auto-edit` lane without a routable id throws during option assembly.
- Evidence: `register.ts:219-222`.
- Recommendation: wrap the resolve in `c.isRegistered(SDK_TOKENS.SDK_UNATTENDED_SESSION_POLICY_REGISTRY, true)` and return `undefined` from `unattended` when it is missing, as is already done for the workspace provider.

### Ptah CLI raises are not logged and get no policy

- Trigger: a `ptahCliId` spawn under a yolo parent with `auto-edit`, or an ownerless one.
- Symptom: the raise is not logged, and the ownerless no-route behaviour stays as before.
- Evidence: `ptah-cli-registry.ts:809-815, 965`.
- Recommendation: move the raise log into the static `resolveLanePolicy`, or log at the registry call site. Pass `registerUnattended` on the Ptah CLI path, or record that it is out of scope.

## Blocking issues

None. Part 1 cannot widen past the parent's level, and part 2 cannot leak or collide.

## Serious issues

### S1. The unattended policy grants an `ask` lane write and Bash access with no human

- File: `libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-options.ts:356-358`; `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.ts:303-314`
- Scenario: an ownerless Claude lane spawned with an explicit `ask`.
- Impact: the user chose per-call approval. Instead the lane writes files and runs `git commit` or `npm run` with no prompt, while status still says `ask`. D9 does not cover this widening, because D9 is scoped to yolo parents.
- Fix: register the policy for `auto-edit` only, so `ask` keeps its monitor prompt. Or give `ask` a deny-all policy (empty allowlist and an unmatched root), and add a test for each.

### S2. Ownerless Claude lanes lose the agent-monitor approval path

- File: `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.ts:308` (`denyWindowMs: 0`)
- Scenario: a user watches the Electron agent monitor while an ownerless lane runs.
- Impact: calls are auto-denied when the user could have approved them. D6(b) assumes nobody can answer, but `classifyPermissionRoute` (`sdk-permission-handler.ts:1394`) shows lane prompts are routable to the monitor.
- Fix: use a bounded deny window, which goes through the existing `requestBoundedPermission` path, instead of 0. Or get the user's explicit sign-off for removing this capability and record it as a decision.

## Moderate and minor issues

- Moderate: the lane allowlist reuses the session-child list. It includes `git add` and `git commit` and excludes the mandated focused checks (`register.ts:223-227`, `session-child-settings.ts:78-94`).
- Moderate: part 1 does not fix the reported case, because `parentLevel` is undefined when the MCP context has no session id (`agent-namespace.builder.ts:590-592`). The root cause, missing caller identity for a child orchestrator, is still open.
- Moderate: fresh and resumed ownerless lanes take different permission paths (`claude-sdk-lane-options.ts:277-279, 354`).
- Moderate: the `parent-plan` source is reused for a raise, and the downstream labels say "cap" or "plan mode" (`mcp-response-formatter.ts:1994, 2010`; `agent-effective-capabilities.ts:157`). The `plan`-only message at `:2010` is guarded by `permission === 'plan'`, so it does not misfire.
- Moderate: Ptah CLI raises are not logged (`ptah-cli-registry.ts:809`), contrary to D9.
- Minor: the registry resolve is not guarded (`register.ts:219-222`).
- Minor: `writableRoot` uses `input.workingDirectory` instead of `options.cwd`, which differs on a certified named route (`claude-cli.adapter.ts:307` against `claude-sdk-lane-options.ts:241`).
- Minor: a saved or legacy Codex network `deny` silently suppresses the raise (`cli-lane-policy-resolver.ts:70-71`). Log the skip.
- Minor: the guidance (`tool-description.builder.ts:885-893`, `SKILL.md`) says Claude `auto-edit` "prompts for each Bash call". An ownerless lane now gets no prompt at all: allowlisted calls run and the rest are denied. Correct the text.
- Minor (tests): the adapter spec checks only the deny side (`git push`). Nothing asserts what the policy allows: an allowlisted Bash command, a write inside the cwd, and a write outside it. So the `ask` widening in S1 passes untested. "routes to the parent tab without installing a policy" uses a UUID parent. Nothing covers a resumed ownerless lane.

## Data flow

1. MCP `ptah_agent_spawn` → `agent-namespace.builder.ts:584-592`. `parentLevel` comes from trusted host state (`getParentLevel(rawSessionId)`). Any `parentLevel` or `resumePolicy` sent by the caller is stripped (`:856-857`). OK, cannot be spoofed.
2. Resume → `system-cli-lane-resumer.ts:48-54` and `ptah-cli-lane-resumer.ts:138-146`. `parentLevel` comes from the stored `parentSessionId` through the lifecycle manager, and an unknown session is capped to plan. OK.
3. `AgentSpawnEnvironment.resolveLanePolicy` (instance) → `resolveCliLanePolicy`. A requested `ask` under yolo is refused (`:147-149, 167-169`), and the resume snapshot `ask` is refused too. OK.
4. `resolveParentCeiling`: the raise applies only when `parentLevel === 'yolo' && permission === 'auto-edit'`. It targets `yolo`, which equals the parent's level, so nothing goes beyond it. `plan` is untouched, and Codex `plan` keeps network deny (`:160-164, 89-93`). Non-yolo parents fall through to the existing cap. OK.
5. Log: the instance method logs the raise (`agent-spawn-environment.service.ts:202-207`). The static Ptah CLI path does not log it. That is a gap.
6. Claude adapter → `buildClaudeSdkLaneOptions` → `resolveClaudeLanePermissionOptions`. `yolo` returns early with no policy. `plan` registers no policy. `ask` and `auto-edit` with a non-UUID routing id register `claude:<uuid>`, which is unique per spawn. OK on lifecycle. S1 and S2 apply to `ask` and attended lanes.
7. `SdkPermissionHandler.decide` → `unattendedPolicies.get(routingHint)` → `decideUnattendedToolCall`. The cron deny runs first, and gateway tools are excluded. The non-gateway `mcp__ptah__*`, SAFE and SUBAGENT tools are allowed, the same as on the attended auto-edit path. OK.
8. Lane end: `finish` → `disposeCallbacks` → `disposePolicy`. Abort triggers the listener, and `finally` releases the registration when the runner was never handed it. Each path is idempotent. OK.

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| Yolo parent raises `auto-edit` to `yolo` on every CLI that supports yolo, Codex included (D9) | PARTIAL | A saved or legacy Codex network `deny` silently skips the raise. Ptah CLI raises are not logged. |
| `plan` stays `plan`; `ask` under yolo is refused; non-yolo parents unchanged | COMPLETE | None. Tests cover the Codex auto-edit and ask parents. |
| Every raise logged with CLI, requested and resolved level | PARTIAL | Not logged on the Ptah CLI path. |
| Claude ask/auto-edit with no routable id uses the unattended policy, disposed at lane end | PARTIAL | Works and does not leak. It widens `ask` (S1) and removes monitor approval (S2). Resumed lanes are not covered. |
| Guidance text | PARTIAL | The Claude auto-edit wording does not match the new no-route behaviour. |

Implicit requirements not addressed: the policy must not exceed the lane's own level for `ask`; the lane allowlist must respect the lane git rules; the reported scenario (a child orchestrator with no MCP session id) still gets no yolo inheritance.

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Caller-supplied `parentLevel` | YES | Stripped at the MCP boundary | None |
| Codex `auto-edit` + `network: deny` under yolo | YES | The raise is skipped and auto-edit is kept | Silent, no log |
| Resume snapshot `auto-edit` under yolo | YES | Raised (D5) | The raised `yolo` snapshot persists, and a later resume under a lower parent caps it down. OK |
| Resume snapshot `ask` under yolo | YES | Refused | None |
| Two lanes with the same malformed parent id | YES | Key is `claude:<uuid>` per spawn | None |
| Runner throws synchronously | YES | Abort listener and `finally` | None |
| Abort mid-run | YES | Policy released at once | Later tool calls fall back to monitor prompts, which is harmless |
| Registry not registered | NO | `c.resolve` throws | The spawn fails |
| Named route whose cwd differs from the requested cwd | NO | `writableRoot` is the requested cwd | Wrong write root |
| Ownerless `ask` lane | NO | Gets the auto-edit-equivalent policy | S1 |

## Verdict

- Recommendation: REVISE
- Confidence: HIGH for part 1 (traced and the spec ran). MEDIUM for part 2, because the adapter spec was not run here and live Electron was not exercised.
- Top risk: an explicit `ask` Claude lane with no parent now writes files and runs `git commit` or `npm run` with no human seeing it, while its status still reads `ask`.
- What a robust implementation would add:
  - Policy only for `auto-edit`, or a deny-all policy for `ask`.
  - A non-zero deny window so the monitor panel can still approve.
  - A lane allowlist without git writes and with the focused-check commands.
  - Guarded resolve of the registry token.
  - `writableRoot` taken from the effective cwd.
  - A raise log on the Ptah CLI path.
  - A distinct source label for a raise.
  - Allow-side policy tests.
  - A follow-up for the missing MCP caller session id of child orchestrators.
