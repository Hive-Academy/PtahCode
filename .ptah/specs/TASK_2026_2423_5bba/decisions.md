# Decisions

1. **Remove the repeat-call guard entirely** (ask, pause, setting, settings UI). Source: user
   (AskUserQuestion). Removal approved by the user.
2. **Keep the tool-call count** for the lane completion signal (`toolCalls`) via a minimal counter
   that keeps the existing id de-duplication (tool-call + command segments). Evidence:
   `signalLaneCompletion` reads `toolCallCount`; the envelope shows it. Reversible.
3. **Keep legacy read compatibility**: `'repeat-call'` stays in the shared `AgentStopReason` union
   and `AgentActionReason`, `repeatedCalls` stays optional on the completion signal, and the agent
   card keeps its legacy stop text. Persisted lane records from older builds can carry them.
   Producers are removed. Evidence: `agent-card-header.component.ts:45` already documents legacy
   records. Reversible.
4. **Drop `'repeat'` from `LaneAdmissionSource`**: no producer remains. Specs that used it as a
   sample source switch to `'inactivity'` or `'budget'`.
5. **Setting key removal**: drop `agentOrchestration.laneRepeatCallStopAt` from file settings
   keys/defaults, settings export, rpc-auth settings schema, `agent:getConfig`/`setConfig`.
   An existing value in a user's settings file becomes an unknown key; check it is ignored rather
   than rejected (B1 verifies).
6. **Settings UI**: remove `LaneGuardsSettingsComponent` (its only field was this setting) and the
   "Lane guards" segment of the context overview.
8. Code review (antigravity, gemini-4-neon-high; implementers: claude subagents): REVISE,
   2 Serious + 3 Minor. Fixed 1-4 in the orchestrator's one bounded correction round. Finding 5
   (extra counter telemetry tests) deferred as a follow-up: tests only, no behaviour risk.
   The resumed re-review ran on antigravity with a Claude model (claude-opus-5-5-medium), which is
   the same family as the implementers. Weaker evidence; the original full review was cross-family.
7. Depth REFACTORING/Partial instead of routed FEATURE/Full (see context.md).
