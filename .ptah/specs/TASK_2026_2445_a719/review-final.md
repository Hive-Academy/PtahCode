# Code Logic Review (final) — `TASK_2026_2445_a719`

Reviewer family: claude (implementer: codex). Scope: `git diff main` (uncommitted, 19 files), with
`decisions.md` D1-D12, `review-logic.md` (first review) and the b1-fix, b2-fix, b3-fix and b4 reports.
I read the changed source in full around each hunk. I traced the B4 owner id through
`AgentProcessManager.doSpawnSdk`, `ClaudeCliAdapter.runSdk`, `buildClaudeSdkLaneOptions`,
`resolveClaudeLanePermissionOptions` and `SdkPermissionHandler` (`createCallback`, `decide`,
`classifyPermissionRoute`, `requestUserPermission`, `handleResponse`).
Check run: `claude-cli.adapter.spec.ts`, 93 of 93 passed. I made no edits and ran no git writes.

## Summary

| Metric              | Value    |
| ------------------- | -------- |
| Overall score       | 7/10     |
| Assessment          | APPROVED |
| Blocking issues     | 0        |
| Serious issues      | 0        |
| Moderate issues     | 2        |
| Failure modes found | 4        |

Score: the earlier S1 and S2 are fixed, and so are the moderates D10 required. B4 is correct for
fresh lanes. No path I traced lets a yolo parent's lane get a prompting callback, and no path grants
more than the parent's level. The score is not 8+ for two reasons. B4 does not route prompts from
resumed owned lanes (M1). An "Always allow" answer on a lane prompt now writes a rule for the whole
parent session (M2). The score is not 5-6 because neither issue widens a lane beyond what a user
explicitly approves.

## 1. Earlier findings: status

| Finding (review-logic.md) | Status | Evidence |
| --- | --- | --- |
| S1: `ask` lane got the auto-edit policy | FIXED | `claude-sdk-lane-options.ts:363` registers the policy only for `level === 'auto-edit'`. An `ask` lane with no route keeps the monitor prompt and warning (`:374-378`). |
| S2: deny window 0 removed attended approval | FIXED | `di/register.ts:220-233` reads `permissionDenyWindowMs` from the session-child settings and falls back to `SESSION_CHILD_PERMISSION_DENY_WINDOW_MS.fallback`. The window is forwarded to the policy (`claude-cli.adapter.ts:314`). |
| Lane allowlist had git writes and lacked the checks | FIXED | `claudeLaneBashAllowlist` (`claude-cli.adapter.ts:66-69`) drops `git add/commit/push` and adds `npx jest/tsc/eslint`. |
| Fresh vs resumed paths differ | ACCEPTED (D11a) | Still true; see M1 for the owned-lane variant B4 exposes. |
| Raise labelled "Parent plan cap" | FIXED | `cli-lane-policy-resolver.ts:40`, `mcp-response-formatter.ts:1994`, `agent-effective-capabilities.ts:157`. |
| Ptah CLI path did not log raises | FIXED | `ptah-cli-registry.ts:815` passes the logger. `agent-spawn-environment.service.ts:223` wires `logInfo`. |
| Part 1 not reaching the reported case | SUPERSEDED (D12) | D12's log evidence shows `parentLevel` reached the resolver; the real gap was the missing owner in `runSdk`, which B4 fixes. |
| Unguarded registry resolve | FIXED | `c.isRegistered(..., true)` guard, `di/register.ts:220`. |
| `writableRoot` vs certified cwd | FIXED | `effectiveCwd` (`claude-sdk-lane-options.ts:243, 289`). |
| Codex network deny skips raise silently | FIXED | logged, `cli-lane-policy-resolver.ts:72-73`. |
| Guidance text | FIXED, one inaccuracy | `tool-description.builder.ts:885-899`. The claim "With a routable owner session, each Bash call ... prompt[s] in that session's tab" is false for resumed lanes (M1). |
| Dead adapter fallback removed | OK | The removed `!options.canUseTool` branch in `claude-cli.adapter.ts` could not run. When `lanePolicy.permissionMode` is set, `lanePermissionLevel` is set (`:328-331`). `resolveClaudeLanePermissionOptions` then always returns `canUseTool` for a non-yolo level. |

## 2. B4 review: `info.parentSessionId` into `runSdk`

- Data flow: `executeNamespaceSpawn` resolves the caller with `resolveSessionId`. A tab id becomes the
  real SDK id when one is live (`ptah-api-builder.service.ts:835-848`). Then `resumedOwner`
  (`agent-process-manager.service.ts:1342-1378`, the current caller only, never the old run) feeds
  `info.parentSessionId` (`:1465`). The id is spread into `runSdk` (`:1575-1577`) and read by the
  adapter (`claude-cli.adapter.ts:268, 324`). OK. No later key in the `runSdk` object literal
  overwrites it (`:1578-1639`).
- Other adapters: the b4 report checked them and I agree. Only Claude reads the field. The Ptah CLI
  path already passed a parent id (`agent-namespace.builder.ts:714`), so B4 brings Claude lanes in line
  with an existing behaviour.
- Non-yolo parent, fresh `ask`/`auto-edit` lane, UUID owner: `SessionId.safeParse` succeeds, so no
  policy is registered. `createCallback(SessionId(owner), cliAgentResolver, undefined, level, owner)`
  (`claude-sdk-lane-options.ts:380-393`). `classifyPermissionRoute` returns routable with
  `CLI_AGENT_PERMISSION_TIMEOUT_MS` (`sdk-permission-handler.ts:1394-1396`). The request carries
  `sessionId = owner`, so the prompt goes to the owner's tab with a finite deadline. Correct, and the
  test at `claude-cli.adapter.spec.ts` "routes to the parent tab without installing a policy" covers it.
- Tab id vs session id: when the owner is still a tab id, two cases apply. A UUID tab id is parsed as a
  session id, and the handler already accepts tab ids in that field (`createCallback` doc,
  `sdk-permission-handler.ts:679-690`). A non-UUID tab id is unroutable, so an `auto-edit` lane gets
  its own `claude:<uuid>` policy and an `ask` lane gets the monitor prompt. Both are safe.
- Yolo parent: `auto-edit` is raised to `yolo` (`cli-lane-policy-resolver.ts:69-81`). Claude supports
  yolo only with network `allow`, as every Claude mode does (`claude-cli.adapter.ts:138-146`), so for
  Claude the raise cannot be skipped. `ask` is refused (`:177-179, 204-206`), and an omitted level takes
  yolo. A yolo lane gets `bypassPermissions` with no `canUseTool`
  (`claude-sdk-lane-options.ts:351-358`), and the adapter deletes it again (`claude-cli.adapter.ts:341-344`).
  An explicit `plan` stays `plan`, and lane plan calls are decided without a prompt
  (`sdk-permission-handler.ts:796-802`). I found no yolo-parent lane that ends up with a prompting
  callback.
- `resumeSessionId` precedence: still `resume ?? parent ?? routingId` (`claude-sdk-lane-options.ts:284-286`).
  For a lane this is the wrong order. See M1.

## Five logic questions

### 1. How does this fail silently?

A resumed Claude lane of an attended `ask` or `auto-edit` parent sends its prompts with
`sessionId = <lane's own SDK id>` (`claude-sdk-lane-options.ts:284`), and no tab owns that id. The
prompt reaches only the agent monitor, then auto-denies after the CLI-agent timeout. B4 removed the
"No parent session id" WARN, so this now happens with no log line (M1).

### 2. What user action produces unexpected behaviour?

The user clicks "Always allow" on a lane's Bash prompt in their own tab. `canAlwaysAllow` is now true
(`sdk-permission-handler.ts:1500`). The rule is stored with `pattern = toolName` under
`permissionRuleScope(owner)` (`:1681-1715`), so the user's own session allows every Bash call too, and
so does every sibling lane, for the rest of the session (M2).

### 3. What input data produces a wrong answer?

A user's custom `sessionChildren.bashAllowlist` entry that is not a `git add/commit/push` prefix
still flows into the lane list (`claude-cli.adapter.ts:66-69`). Examples are `git` alone, or
`git -C x commit`. The filter is a prefix regex, not a whitelist. It only affects users who widened the
child list themselves (Minor).

### 4. What happens when a dependency fails?

If the registry is missing, `unattended` is `undefined` and the lane falls back to the monitor
warning path (`di/register.ts:220`). If the runner throws, the policy is released in `finally`
(`claude-cli.adapter.ts:466-468`). An abort or the end of the lane releases it through
`disposeCallbacks` (`:379-380`). No leak found. When the workspace provider is missing, the code uses
the default allowlist and window. OK.

### 5. What is missing that the requirements never mentioned?

- Owner routing for resumed lanes (M1).
- Rule scope for answers given on lane prompts (M2).
- The Ptah CLI path (`ptah-cli-registry.ts`) still registers no unattended policy for ownerless
  `auto-edit` lanes. Its prompts keep the old monitor path, which is safe (Minor, residual).

## Failure modes

### Resumed owned lane prompts reach no tab (M1)

- Trigger: resume a Claude `ask`/`auto-edit` lane from a non-yolo parent (`resumeSessionId` is set).
- Symptom: Bash and MCP prompts do not appear in the owner's tab, only in the agent monitor. Calls
  auto-deny after `CLI_AGENT_PERMISSION_TIMEOUT_MS`. No WARN is logged, because the parent id now exists.
- Evidence: `claude-sdk-lane-options.ts:284-286` (`resume ?? parent ?? routingId`). B4 now supplies `parent`
  on resume (`agent-process-manager.service.ts:1465, 1575`), but `resume` still wins.
- Current handling: same as before B4 (D11a covered only the ownerless case).
- Recommendation: route a lane's permissions by `parent ?? resume ?? routingId`. The lane's own SDK id is
  never a user surface. The assembly already passes the lane's id separately as `ownSessionId`
  (`claude-cli.adapter.ts:269`). Add a spec with both `resumeSessionId` and a UUID `parentSessionId`.

### "Always allow" on a lane prompt widens the parent session (M2)

- Trigger: the user answers a lane prompt in the owner tab with "Always allow".
- Symptom: a tool-wide allow rule (for example all `Bash`) is stored for the owner session. That rule
  then auto-approves the parent's own calls and every other lane of that parent.
- Evidence: `sdk-permission-handler.ts:1500` (`canAlwaysAllow: Boolean(sessionId)`) and `:1681-1715`.
  The rule scope is the owner id. Before B4, Claude SDK lanes had no session id, so "Always allow"
  applied only once (`:1685-1691`).
- Current handling: the Ptah CLI lanes already behave this way. B4 extends it to Claude lanes.
- Recommendation: for lane requests (`cliAgentId` set), either make "Always allow" one-time or scope
  the rule to the lane. Otherwise make the prompt text say that the rule applies to the whole session.
  This needs the user's decision because it changes approval semantics.

### Inherited parent unattended policy (residual, Minor)

- Trigger: the lane's routing hint equals the key of a session-child policy. Policies are keyed by
  `childTabId` (`session-spawner.service.ts:1337`) and looked up by `routingHint ?? tabId`
  (`sdk-permission-handler.ts:823-825`).
- Analysis: this needs the caller id to stay an unresolved child tab id. In that case `getParentLevel`
  returns `plan` (`ptah-api-builder.service.ts:855-860`), and lane plan calls are decided before the
  policy is read (`sdk-permission-handler.ts:796-802`). Once the id is resolved it becomes the SDK id,
  which matches no policy key. I found no reachable path. The handler comment at `:793-794` already
  names this inheritance.

### Allowlist filter is a prefix denylist (Minor)

- Evidence: `claude-cli.adapter.ts:67`. A user-widened child list such as `git` alone passes through.
- Recommendation: if lanes must never run git writes, filter on the matcher's semantics, or start from a
  fixed lane list and intersect it with the user's list.

## Blocking issues

None.

## Serious issues

None.

## Moderate and minor issues

- M1 (Moderate): `claude-sdk-lane-options.ts:284-286`. Resumed owned lanes do not prompt in the owner's tab. Fix: route by `parent ?? resume ?? routingId`.
- M2 (Moderate): `sdk-permission-handler.ts:1500, 1681-1715`. A lane's "Always allow" creates a rule for the whole parent session. Fix: one-time allow or a lane-scoped rule for `cliAgentId` requests (needs a user decision).
- Minor: `tool-description.builder.ts:890`. The guidance overstates owner-tab prompting. It holds for fresh lanes only until M1 is fixed.
- Minor: `claude-cli.adapter.ts:67`. Prefix-based git-write filter.
- Minor: `ptah-cli-registry.ts` has no unattended policy for ownerless `auto-edit` Ptah CLI lanes. This is safe, but the behaviour differs from Claude lanes.
- Minor (tests): no spec checks that a yolo-raised Claude lane with a routable parent has no `canUseTool`. "never registers a yolo policy" checks only the registry. No spec covers resume together with a parent (M1).

## Data flow

1. MCP caller id -> `resolveCallerParentId` (tab id to SDK id when live). OK.
2. `getParentLevel` -> `resolveCliLanePolicy` (raise, cap or refuse) -> `effectivePolicy`. OK; every raise is logged.
3. `resumedOwner` -> `info.parentSessionId`. OK (current caller only).
4. `runSdk({... parentSessionId })` -> `translateLaneSpawnPolicy` -> `lanePermissionLevel`. OK.
5. `buildClaudeSdkLaneOptions` -> permission routing id `resume ?? parent ?? routingId`. GAP: on resume the lane id beats the owner (M1).
6. `resolveClaudeLanePermissionOptions`: yolo -> bypass; UUID -> owner callback; non-UUID auto-edit -> own policy; non-UUID ask -> monitor. OK.
7. `requestUserPermission` -> owner tab with a finite deadline. GAP: "Always allow" scope (M2).
8. Policy release on finish, abort or throw. OK.

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| D9 yolo parent raises auto-edit for every CLI | COMPLETE | Codex with a saved network deny skips the raise, and that is logged. |
| `ask` refused under yolo, `plan` kept | COMPLETE | none |
| D10 unattended policy only for auto-edit, deny window from settings, lane allowlist | COMPLETE | prefix filter (Minor) |
| D12 owner id reaches Claude lanes | PARTIAL | resumed lanes still route by their own id (M1) |
| Guidance text | PARTIAL | one overstated sentence |

Implicit requirements not addressed: the scope of "Always allow" for lane prompts (M2).

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Yolo parent, Claude auto-edit | YES | raise to bypass, no callback | none |
| Yolo parent, ask | YES | refused | none |
| Non-yolo parent, fresh auto-edit/ask | YES | owner-tab prompt | M2 |
| Non-yolo parent, resumed lane | NO | prompt uses lane's own id | M1 |
| Ownerless auto-edit | YES | own policy, 60 s window | none |
| Ownerless ask | YES | monitor prompt | none |
| Owner is a non-UUID tab id | YES | treated as ownerless | none |
| Runner throws, abort or finish | YES | policy released once | none |

## Verdict

- Recommendation: APPROVE. M1 is a small follow-up that should land in this PR if time allows. M2
  needs a user decision.
- Confidence: MEDIUM. I did not observe live Electron prompt delivery.
- Top risk: a resumed lane of an attended parent auto-denies prompts that the owner never sees.
- What a robust implementation would add: owner-first permission routing for lanes, one-time or
  lane-scoped "Always allow" for lane prompts, and specs for resume with a parent and for a yolo
  lane's missing `canUseTool`.
