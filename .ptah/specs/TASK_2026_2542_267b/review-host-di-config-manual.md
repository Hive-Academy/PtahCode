Manual replacement for the host-di-config lens (bot ran out of budget on this PR; see PR #1942 and #1938). Scope: DI registration, tokens, host wiring, settings. Reviewer had no access to prior review write-ups or the other lenses' findings.

# Host-DI-Config Review — `fix/stale-completion-signals-pr`

## Scope statement

This review covers only: DI registration/token wiring across Electron, VS Code and CLI
hosts; adapter-capability parity (`queuedInputCount`, `renderAtDelivery`); configuration
schema/default/consumer wiring; and migration/startup-ordering risk for persisted state
touched by this diff. Correctness/logic bugs, security issues and contract/API-shape
concerns are explicitly out of lens scope and are not detailed here even where noticed.

Diff reviewed: `git diff main...HEAD -- libs` (11 source files + matching spec files):
`routing-agent-adapter.ts`, `session-lifecycle-manager.ts`, `session-registry.service.ts`,
`session-stream-pump.service.ts`, `sdk-agent-adapter.ts`, `lane-completion-notifier.service.ts`,
`parent-delivery-drainer.service.ts`, `session-spawner.port.ts`, `session-spawner.service.ts`,
`agent-adapter.types.ts`, `ai-provider.types.ts`.

## Findings

**None confirmed in this lens's scope.**

Checks performed, with evidence:

1. **New `@inject` tokens.** `git diff main...HEAD -- libs | grep -E '^\+.*@inject\('`
   returns no matches. This PR adds no new DI token and therefore needs no new
   `register*` call under `apps/ptah-electron/src/di/`; `tools/di-lint/check-injects.ts`
   has nothing new to flag. Every dependency the new code touches
   (`TOKENS.AGENT_PROCESS_MANAGER` at
   `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:502`,
   `SessionChildRegistry` at
   `libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-delivery-drainer.service.ts:113-114`)
   was already injected before this PR; the diff only adds a new call against an
   already-resolved instance.

2. **`IAgentAdapter.queuedInputCount` capability parity.** Added as an *optional* member
   at `libs/shared/src/lib/types/agent-adapter.types.ts:181-182`. Exactly two production
   classes implement `IAgentAdapter`
   (`mcp__ptah__ptah_grep` for `implements IAgentAdapter` across `libs` returns exactly
   `RoutingAgentAdapter` and `SdkAgentAdapter`), and both implement it:
   - `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:2283-2285` delegates to
     `this.sessionLifecycle.queuedInputCount(sessionId)`, which resolves to
     `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.ts`
     (`queuedInputCount` returns `this.registry.find(sessionId)?.messageQueue.length ?? 0`).
   - `libs/backend/agent-sdk/src/lib/codex-app-server/routing-agent-adapter.ts:9-11`
     delegates to `this.adapter(sessionId).queuedInputCount?.(sessionId) ?? 0`, so a
     native/Codex-path adapter that does not implement the method degrades to `0` rather
     than throwing.
   - The one consumer,
     `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:~2733`
     (`this.adapter?.queuedInputCount?.(activeId) ?? 0`), double-guards: both the
     `TOKENS.AGENT_ADAPTER` injection itself (`{ isOptional: true }`, line 525-526) and the
     interface member are optional-chained, so a host/build where no adapter is registered
     (or an adapter predating this capability) settles the turn immediately instead of
     deferring forever. No host can observe an unhandled absence of this capability.

3. **`AIMessageOptions.renderAtDelivery` capability parity.** Added at
   `libs/shared/src/lib/types/ai-provider.types.ts:175-176`. The only production producer
   is `LaneCompletionNotifier.signalSessionChild`
   (`libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts:1206-1215`);
   the only consumer is
   `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.ts`,
   which calls it once at delivery time inside a `try`/`catch` that logs and keeps the
   originally queued text on either a thrown error or an `undefined` return. The field is
   forwarded unchanged through `SessionLifecycleManager.sendMessageToSession` →
   `SdkAgentAdapter.sendMessageToSession` (`libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:2309`)
   and transparently through `RoutingAgentAdapter.sendMessageToSession`
   (`routing-agent-adapter.ts:187-191`, a full-args pass-through). An adapter path that
   ignores the option (e.g. the native Codex path) simply never calls it — the already-sent
   admitted text stands, which is the pre-existing behaviour. No host is left in a state
   where the option is required but unimplemented.

4. **`SessionChildCompletionSubject.endState` capability.** Added as optional at
   `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.port.ts:552-556`.
   `signalSessionChild` has exactly one production call site,
   `session-spawner.service.ts:~3468` (`deliverSettle`), which always supplies `endState`,
   so there is no second call site that could omit it. The reader,
   `lane-completion-notifier.service.ts:~1260` (`subject.endState?.()`), optional-chains the
   read, so a hypothetical future caller that omits it still gets the pre-existing
   envelope text via `admitText()`.

5. **`ParentDeliveryDrainerService` stopped-child check.** The new branch at
   `parent-delivery-drainer.service.ts:324-329`
   (`this.sessionChildren?.get(parentSessionId)?.terminalStatus === 'stopped'`) reads the
   already-injected, already-optional `SessionChildRegistry` (constructor parameter
   unchanged by this PR; only its usage grew). `container.registerSingleton(SessionChildRegistry)`
   and `container.registerSingleton(ParentDeliveryDrainerService)` both live in the single
   shared `registerCliAgentRuntimeServices` function
   (`libs/backend/cli-agent-runtime/src/lib/di/register.ts:365,444`) that every host composes
   from, so there is no per-host registration path that could diverge. A host that resolves
   the drainer before the registry would have hit the same optional-undefined behaviour
   before this PR (the field already existed); this PR adds a new read of an existing,
   already-nullable dependency, not a new assumption of its presence.

6. **`stopChildLanes` → `AgentProcessManager.stop`.** New private method
   (`session-spawner.service.ts`, `liveLaneIds`/`stopChildLanes`) calls
   `this.agents.stop(agentId)`, where `this.agents` is the pre-existing, non-optional
   `@inject(TOKENS.AGENT_PROCESS_MANAGER)` (line 502) and `.stop(agentId, reason?)` is a
   pre-existing method of `AgentProcessManager`
   (`libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:3809`).
   No new token, no new host-conditional registration.

7. **Configuration schema/default/consumer wiring.** No file under a settings/config
   schema path appears in this diff (`git diff main...HEAD --stat -- libs` lists only the
   11 files above, all adapters/services/types). No new or renamed config key, default, or
   schema field is introduced by this PR; this check has nothing to evaluate.

8. **Migrations / persisted-state version skew.** Two persisted-state structures are
   touched by the surrounding logic:
   - `ChildRuntime` (the struct gaining `deferredSettle`) is explicitly documented
     "not part of the serialisable record" (`session-spawner.service.ts:251`), confirmed by
     `SessionChildStartStore`'s `recordSchema`
     (`libs/backend/cli-agent-runtime/src/lib/session-children/session-child-start.store.ts:19-56`),
     which persists only start/outcome metadata and has no `deferredSettle`,
     `heldCompletion`, or queue-related field. `deferredSettle` cannot be read back from an
     older on-disk shape because it is never written to disk.
   - `heldCompletion` (read/rewritten by the new `markEnvelopeStale` helper in
     `session-spawner.service.ts`) is likewise absent from `recordSchema` — it lives only in
     the in-memory `SessionChildRegistry` for the life of one process. The envelope text
     `markEnvelopeStale` pattern-matches (`<agent-lane-completed[^>]*>`) is always generated
     by the same build that reads it back, in the same process lifetime, so there is no
     cross-version persisted-format mismatch to trigger a silent no-op here.
   - `endedAt` / `endReason` (read by the new `endState` closure at
     `session-spawner.service.ts:~3474-3480`) are pre-existing optional fields already in
     `recordSchema` (`endedAt: z.string().optional()`, `endReason: z.string().optional()`,
     lines 32-33), so a record restored from a prior build still round-trips safely (both
     undefined, defaulted to `'unknown time'` / `'unknown'` by the same closure).
   No startup-ordering change (registration order, migration step, or first-boot-wins
   behaviour) is introduced by this diff.

## Residual uncertainty

- VS Code as a distinct host is not present under `apps/` in this worktree (only
  `ptah-electron`, `ptah-extension-webview`, `ptah-landing-page*`, `ptah-docs`); the
  "VS Code extension host" leg of host parity could not be concretely exercised beyond
  confirming the diff adds no host-specific registration anywhere, and the shared
  `registerCliAgentRuntimeServices` function registers identically regardless of host.
- `libs/backend/cli-engine` / `platform-cli` (the benchmark CLI consumer CLAUDE.md calls
  out) were checked only for the pre-existing tokens this PR reuses
  (`AGENT_PROCESS_MANAGER`, `SessionChildRegistry`), not exhaustively re-audited end to end;
  no new token or benchmark-specific binding appears in the diff for this lens to flag.

## Verdict

- **Overall: clean** for the host-di-config scope (DI registration, host parity,
  configuration integrity, migrations/startup behavior).
- No blocking, serious, or moderate findings in scope.
- Out-of-lens observations exist (noted, not detailed, per the scope boundary given for
  this review) in the regex-based envelope text splice and in provider/correctness paths
  already covered by other lenses.
