# Implementation plan: host-verified lane pins

Required Skills: none

## Rule

Under `enforce`, an agent's lane pin wins only when the user named that lane in the last message
they typed in that same session. Otherwise the host starts the router's choice and tells the agent.
`pinReason` stays required for an accepted pin, but it is never proof.

## Facts the design relies on

- `resolveSpawnRoute` (`vscode-lm-tools/.../mcp-core/spawn-route-resolver.ts`) is shared by all
  three spawn paths: HTTP `protocol-dispatcher.ts:1486`, stdio `agent-tool.dispatcher.ts:503`,
  Code Mode `agent-namespace.builder.ts:684`.
- `ptah_route_decide` accepts self-attested gate pins at `route-namespace.builder.ts:349-376`.
- Typed turns pass `ChatSessionService.admitHostRoutingTurn` (`chat-session.service.ts:1255`,
  callers near 1491, 2606, 2710). Lane completions, reports and parent messages call
  `sendMessageToSession` directly and do not pass it.
- That admission runs after the send, skips slash commands, and `HostRoutingCoordinator` ignores
  turns while host routing is disabled. It is therefore not usable as the recording point as is.

## Invariant

Verification runs in `resolveSpawnRoute`, at spawn time, on the lane that would start because of a
pin, whatever the origin: `cli`, `ptahCliId`, a live gate-pinned route, an expired or republished
pinned phase, or a route override. A stored `gatePinValidated` bit proves only that a reason was
given. It never proves current user authorization.

Goal: stop ordinary agent behaviour, not a hostile process with yolo shell access.

## Components

### 1. `UserLanePinRegistry` (new, `lane-routing/src/lib/route/user-lane-pin.registry.ts`)

- `noteUserMessage({ tabId, sessionId, text })` replaces the entry. `verify(callerIds, lane)` returns
  `'named' | 'not-named'`; no entry means `'not-named'`. `clearSession(id)`. Tab ID, SDK UUID and
  native session ID resolve to one entry, also when the SDK ID changes. A fork starts empty.
- Bounded, in memory. Text is never logged or persisted. Extract names at record time over the
  whole message, so a length cap cannot cut a lane name.
- Matching uses the resolved selector from the host inventory: CLI id, display name, Ptah CLI agent
  id and name, plus `gemini` for `antigravity`. Case-insensitive, complete identifiers, longest
  match first: `codex-api` does not name `codex`, and the reverse. A shared alias names nobody.
- Accepted limit: a mention counts, including "do not use Codex".

### 2. Recording (batch C)

- Record the authored text once per accepted submission, before dispatch, independent of the
  host-routing setting and including slash commands: chat start, continue, resumed and queued
  turns, Ptah CLI chat, gateway messages from the user. On a definite send failure, undo only if no
  newer message was recorded.
- Where the prompt is rendered (carry-over, surface submit), record only the part the user typed. If
  that part cannot be separated, record an empty text. This fails closed.
- Never record: child briefs, handoff prompts, recovery, cron, `ptah_session_send`, reports,
  completions. Do not record in the SDK adapter.
- "Resume agent" and "Resume all" send a generated prompt through chat
  (`chat-view.component.ts:1750,1777`). Carry an explicit generated origin through the queue and the
  chat RPC. The host then leaves the entry unchanged: no grant and no revocation.
- Follow-up, not in this task: an AskUserQuestion answer that names a lane.

### 3. Enforcement in `resolveSpawnRoute` (batch B)

Optional dependency `verifyUserPin`. Absent means a host without the feature (stdio CLI, VS Code,
benchmarks): today's behaviour. Present means enforce; an unidentified caller is `not-named`.

One trusted caller identity for spawn and decide on every transport: an authenticated lane uses its
own agent ID, never its parent. A lane therefore has no user text. SDK subagents share the session
identity of their parent; they share its authorization too (accepted, documented).

| Case under `enforce`, registry present | Result |
| --- | --- |
| Pinned lane named by the user | today's behaviour, reason still required |
| Not named, no route | rank as an unpinned spawn |
| Not named, but it is the lane the router ranked for this route phase | normal route use |
| Not named, route phase was pinned (live, expired or republished) | rerank the phase without its pin and pinned model; keep constraints and earlier authors |
| Not named, overrides a route with a lane primary | ignore the override and start the primary, unless the next row applies |
| Not named, recorded fallback of a lane primary that the host already dispatched | allow exactly the card's lane and model |
| Not named, overrides a route with a subagent or child-session primary | keep the existing `non-lane-executor` refusal; the agent asks for a fresh decision |
| Resume ID with a trusted record | unchanged |
| Resume ID without a record, lane not named | refuse: a fresh start would lose the context silently |
| No ranking after a pin was dropped | refuse `ranking-unavailable`; no native fallback |

Verify before pinned ranking, because `rankForSpawn` stores the pinned result as a route. A missing
reason on a dropped pin must not refuse. A dropped pin also drops its reason (below-floor rule),
`model`, `effort`, `modelTier`, `nativeConnectionId` and `accountSelection`. HTTP
(`protocol-dispatcher.ts:1444,1499-1524`) and Code Mode (`agent-namespace.builder.ts:699-709,
1021-1056`) restore raw values after routing; build both requests from the resolved arguments.

Fallbacks: store the validated card's lane fallbacks with the route phase. Mark the phase as
attempted once, at the actual dispatch boundary of its primary: after policy, role and skill
preflight, before the process manager call. Scope the mark to owner, route, phase and executor.
A preflight refusal does not mark; a launch exception does. Cover CLI and Ptah CLI branches, and
the transport adapters that do not use the common namespace.

### 4. `ptah_route_decide` and Code Mode

- Validate duplicate phases on the original list, then remove unverified lane pins, then require a
  reason on the rest. Add a warning per removed pin to the brief. Non-lane pins do not change.
- Keep the full host `ptahAPI.route`: HTTP and stdio need it for resolution and audit. At
  `protocol-dispatcher.ts:4904-4907`, give Code Mode a projected `route` with only `decide(args)`,
  one argument, caller bound from the request context. `sourceOverride` can otherwise mint a route
  that looks ranked. Test HTTP and stdio selection and audit together with the bridge isolation.
- Update descriptions and refusal text that recommend a better reason. `preferences.prefer` stays a
  score bias (follow-up).

### 5. Feedback and audit

- Spawn warning `pin-not-user-named` and a matching brief warning: ignored lane and started lane.
  Show it in the normal result text, also on a replayed result. The text tells the agent that only
  the user can name a lane.
- A dropped pin writes one `refusal` event for the ignored lane and one `routed` event for the
  started lane. This fits the existing CHECK constraint (migration 0086); no migration. Write both
  on an actual start: the start uses the agent ID, the refusal uses `ignored-pin:<agentId>`. Skip
  the `pinned` branch. Document that `enforceRefusals` now includes ignored pins.

## Batches (file-disjoint)

| Batch | Write set | Depends on |
| --- | --- | --- |
| A | `libs/shared` types; `libs/backend/lane-routing`: registry, DI token and registration, exports, fallbacks and attempted mark, brief warning; specs | none |
| B | `libs/backend/vscode-lm-tools`: resolver, three call sites, route namespace, Code Mode facade, formatter, audit, tool text; specs | A |
| C | `libs/backend/rpc-handlers`, `libs/backend/gateway-chat-bridge`, `apps/ptah-electron` DI list, `libs/frontend` chat send and queue path (generated origin only): recording; specs | A |

B and C run in parallel after A.

## Acceptance

1. Incident replay: the user types "Codex for helper lanes", then an unrelated message. A `codex`
   pin with a reason starts the router's choice, with the warning.
2. The same after the agent reuses the old route without `cli`: live, expired and republished.
3. A child session, and a CLI lane, whose brief says "use Codex" cannot pin `codex`.
4. The user types "use Gemini": an `antigravity` pin starts `antigravity`, also after an injected
   completion. Same for `/orchestrate ... use gemini`.
5. HTTP, Code Mode and `ptah_route_decide` agree. A script cannot call `rankForSpawn` through the
   real `execute_code` bridge.
6. An early fallback is ignored and the primary starts; after a dispatched primary it is allowed.
   A preflight refusal does not unlock it. A generated resume prompt changes no authorization. A trusted resume and hosts
   without the registry work as before.
7. The launched request has none of the dropped fields. Tests assert the process manager call.
8. Enforcement tests fail when the verification call is removed.
