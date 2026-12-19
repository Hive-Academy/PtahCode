# Context — Make lane routing unskippable at the spawn gate

## Why this task exists

The user has asked repeatedly for routing enforcement as a **hook / mechanism**, not as more
markdown instructions. Markdown guidance has demonstrably failed. This task implements the
mechanism.

## Evidence (measured, not assumed)

Source: `~/.ptah/state/ptah.sqlite`, table `routing_bypass_events`, read 2026-12-19.

All events ever recorded in this workspace:

| `kind` | Count |
| --- | --- |
| `pinned` (agent chose the lane, no route) | 585 |
| `routed` (`ptah_route_decide` chose it) | 132 |
| `subagent` | 286 |
| `refusal` | **0** |

Pinned events by policy:

| Policy | `has_pin_reason` | Count |
| --- | --- | --- |
| `advise` | no | 236 |
| `advise` | yes | 319 |
| `enforce` | yes | **30** |
| `enforce` | no | **0** |

Readings:

1. `enforce` events exist only from 2026-12-19T18:15Z, about 90 minutes of data when read. All
   earlier events are `advise`, which never refuses. "Zero refusals" is therefore a small sample.
2. In that window every unrouted pin carried a reason and was admitted, nearly all to `codex`.
   Whether each pin was a genuine user request was not checked per session.
3. `routed` also counts unpinned spawns that the host ranked (`spawn-bypass-audit.ts`,
   `auditSpawnStart`) and routes whose phase was pinned. It does not count only
   `ptah_route_decide` choices.

Triggering incident: Command Center session `df834b0e-e239-4854-8f7f-4efce02355d4` (transcript
`01dbe9c7-...jsonl`) made 10 `ptah_agent_spawn` calls (8 `codex`, 2 the intern lane) and 8
`ptah_session_start` calls with zero `ptah_route_decide` calls at the time of reading. The user
asked for Codex helper lanes in the first task prompt; child briefs for unrelated work repeated it.

## Root cause

`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts:639-645`:

```ts
if (policy === 'enforce' && !reason) {
  return refuse('policy-unjustified-pin', ...);
}
```

That is the whole gate. `"x"` satisfies it. The reason text is then stripped at
`spawn-route-resolver.ts:215` and never persisted — `RoutingBypassEvent` keeps only
`has_pin_reason?: boolean`, a bit (`libs/shared/src/lib/types/routing-bypass.types.ts:1-10`).

**`enforce` asks the agent to self-certify. Self-attestation cannot be enforcement.**

Secondary holes:

- **The same hole exists in `ptah_route_decide`.** Gate pins need only a non-empty `pinReason`
  (`route-namespace.builder.ts:349-376`). The host then marks them `gatePinValidated`. Forcing a
  route without verifying pins only moves the self-attestation to another tool.
- Not a hole: an unpinned, routeless spawn is ranked by the host router. That is the wanted path.
- **Telemetry mislabels the defect as compliance.** `lane-completion-outcome.ts:97` writes
  `routingSource: routeFacts?.source ?? info.routingSource ?? 'not-routed'`. A direct pin records
  as `'pin'`, indistinguishable from a genuinely routed pin. `'not-routed'` never fires for this
  defect, so no dashboard could have flagged it.

## Scope of THIS task (design under user decision)

The first proposal was (1) resolve a route host-side when none is given and (2) stamp routes per
turn. Reading the resolver showed this is insufficient: `resolveSpawnRoute` already ranks every
routeless pin through `rankForSpawn`, then lets the pin win. A turn stamp proves that the router
was called, not that the pin was the user's.

The missing piece is host-verified pins: compare the pinned lane with text the user typed, in both
`ptah_agent_spawn` and `ptah_route_decide`. Parent briefs and agent messages do not count.

Out of scope: `route` on `ptah_session_start`, child-session outcome learning, UI for counters.

## Ruled-out implementation sites (verified, do not revisit)

- **`SessionSpawnerService.checkStartEligibility`** — circular dependency.
  `route-namespace.builder.ts:261` is `childSessionEligible: () => childSession?.canStart().ok === true`,
  and `canStart()` calls `checkStartEligibility()` (`session-spawner.service.ts:598`). The router
  asks that function whether a child session is viable. A "must have routed" check there makes the
  router drop `child-session` from its own candidate list.
- **The SDK `PreToolUse` hook alone** — too narrow. `createCommandCenterHooks()` fires only for
  `claude-sdk` sessions with `sessionRole === 'command-center'`
  (`sdk-query-options-builder.ts:1797`). It misses normal chats, `codex-app-server`,
  `provider-session` and `execute_code`.

## Compatibility constraints

From the Codex research lane (`.ptah/tmp/routing-enforcement-2026-12-19/spawn-gate-findings.md`),
callers that must keep working:

- Resume paths: `resume_session_id` / `canReplayResumeFacts` (`spawn-route-resolver.ts:198-209`).
- Task-only Code Mode calls: `ptah.agent.spawn({ task, taskKind })`.
- Hosts with no decision service: `buildRouteNamespace` throws `RoutingUnavailableError`
  (`route-namespace.builder.ts:313-320`). Degradation must be graceful, never a hard failure.
- Benchmark and e2e fixtures configured for `enforce`
  (`harness-boot.spec.ts:292-298`, `spawn-routing-compat.spec.ts:28-32`).

## Research inputs

- `.ptah/tmp/routing-enforcement-2026-12-19/spawn-gate-findings.md` (Codex lane, 450 tool calls)
- `.ptah/tmp/routing-enforcement-2026-12-19/session-start-gate-findings.md` (Antigravity lane)

Both were verified by the coordinator against source and against the live database before use.
