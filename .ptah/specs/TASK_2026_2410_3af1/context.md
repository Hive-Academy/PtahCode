# Context

## Finding (CodeRabbit 4814950360, PR #1684)

`libs/backend/lane-routing/src/lib/brief/do-args.ts` `spawnDoOf`, `child-session`
case: emits `ptah_session_start` args with `model: option.model` (a policy tier
id) unless `option.laneDefault`. For a parent session on a **named account**,
the host rejects any explicit child `model` with `model-catalog-unavailable`
**before provisioning** — confirmed at
`libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts`
`resolveAgentChildModel` (~line 1421-1436): it calls `this.gateAccount(...)`
first; if the result is a resolved named account, it refuses immediately,
never reaching the model-catalog probe. So copying the card's args into
`ptah_session_start` always fails for a named-account parent.

`SpawnDoContext` (`do-args.ts`) carries no parent account state, so
`spawnDoOf` cannot know to omit `model` for this case.

## Root cause confirmed, trace of the call chain

- `resolveAgentChildModel` (chat-session.service.ts) is the implementation of
  `IChildChatSessionHost.resolveChildModel`
  (`libs/backend/cli-agent-runtime/src/lib/session-children/child-chat-session-host.port.ts`).
- `resolveChildSettings` (`child-setting-resolution.ts`) calls
  `host.resolveChildModel` only when `request.model` is set — i.e. only when
  the card's `model` arg is copied into the real `ptah_session_start` call.
- The MCP `ptah_route_decide` call is served by `routeDecideResponse`
  (`libs/backend/vscode-lm-tools/.../mcp-core/protocol-dispatcher.ts`), via
  `ptahAPI.route.decide` → `RouteDecideService.decide`
  (`libs/backend/lane-routing/src/lib/route-decide.service.ts`) →
  `computeGate` → `briefInputOf` (`brief/brief-input.ts`) →
  `assembleDecisionBrief` (`brief/assemble-brief.ts`) → `spawnDoOf`
  (`brief/do-args.ts`).
- `gateMainSessionAccount`'s `sessionId` branch (used by `gateAccount` with
  `inheritedSource: true` and a `parentSessionId`) resolves the named/ambient
  state from the session's stored account binding (`SessionMetadataStore`),
  **without needing `workspacePath`** — confirmed by reading
  `chat-slash-command-router.service.ts`. So the parent's named/ambient state
  is a cheap local-metadata lookup, not a model-catalog probe (which is the
  part that is genuinely unavailable without a launch).

## Fix

Add a `namedAccountParent: boolean` end to end:

1. `IChildChatSessionHost` (cli-agent-runtime port) — new optional
   `isNamedAccountParent(input: { parentSessionId }): Promise<boolean>`.
2. `ChatSessionService` (rpc-handlers) implements it: calls the same
   `gateAccount({ sessionId, inheritedSource: true })` used by
   `resolveAgentChildModel`, returns `Boolean(account)`. Any thrown exception
   is treated as `true` (omit model) — consistent with
   `resolveAgentChildModel`, which already refuses on any exception from
   `gateAccount` regardless of cause.
3. `SessionSpawnerService` (cli-agent-runtime) — new `isNamedAccountParent
   (callerSessionId)` reusing the existing read-only `checkStartEligibility`
   caller resolution (same pattern as `canStart`), delegating to the host.
4. `RouteNamespaceDependencies.childSession` (vscode-lm-tools
   `route-namespace.builder.ts`) gains an optional
   `isNamedAccountParent(): Promise<boolean>`; `RouteCandidateSource` gains
   the matching optional `namedAccountParent?(): Promise<boolean>`. Wired in
   `ptah-api-builder.service.ts` alongside the existing `canStart` closure
   (same caller-session resolution, `canStart()` and its liveness/MCP checks
   are untouched).
5. `RouteDecideService.computeGate` (lane-routing) awaits
   `source.namedAccountParent?.()` once per gate call (defaulting to `false`,
   treating a throw as `true`) and threads it through `GateFacts` →
   `BriefInput` → `SpawnDoContext`.
6. `spawnDoOf`'s `child-session` case omits `model` when
   `context.namedAccountParent` is true (in addition to the existing
   `option.laneDefault` omission). `lane` and `subagent` cases are unchanged
   (not subject to this host-side account gate).

## Scope / non-goals

- Does not touch `canStart()`, its liveness or MCP-availability checks.
- Does not touch the lane or subagent `spawnDoOf` branches.
- Does not change `resolveAgentChildModel`/`resolveChildSettings` behavior;
  only adds a cheap advance signal so the Decision Brief stops recommending
  an argument copy that is guaranteed to fail.
