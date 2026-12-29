# B2 · Antigravity usage, context and compaction

Antigravity main chats now publish live counters and context. The sanitized agy 1.6.4 fixture ends at **20,586 of 1,048,576 context tokens** and **61,122 billed tokens**. The history reader is exported. The coordinator still needs to call it in the history port after B1 and B2. B5 owns the existing slash-command refusal.

## Behavior and evidence

- `usage_update._meta.antigravity.turnUsage` uses the same validated counter mapping as the prompt response. Each chat progress frame replaces the current estimate. The final fixture has 24,537 uncached input, 726 output including 441 thought tokens, 35,859 cache reads and zero writes. Neither thoughts nor the reported total are counted again. The session preview adds just the latest estimate to previously committed totals.
- ACP identifies a session on these notifications. A delayed frame can briefly affect a live estimate. Only prompt-response usage contributes a turn to pricing, the ledger and persistence. The stream handles a response repeated at the terminal once. Higher revisions let the renderer replace a preview with committed totals, including when no usage comes back.
- `sessionUsage` supplies `used` and `size` for `lastTurnContextTokens`, `contextWindow`, SDK-native `contextCapacity` and the live context snapshot. A session event matching a progress frame does not publish a second preview. On interruption or failure, a response with usage still counts. Without response counters, the last progress is displayed with unknown cost and no persisted contribution.
- `message_complete.tokenUsage` now declares `cacheRead?: number` and `cacheCreation?: number`, matching `MessageTokenUsage`. The provider projector and the turn stream use `providerMessageTokenUsage` for both completed and interrupted turns. The shared fields accept numbers only. Both the provider mapper and the Claude transformer omit unknown or null cache counts and preserve reported zeros. Only cumulative progress projects to `message_delta`. Per-call progress retains its previous behavior.
- The router keeps the legacy callback and forwards live stats to provider sessions. The tab can use a first or corrected SDK-native capacity from a matching Antigravity CLI or Gemini API snapshot. Session, provider and model checks remain in place. The Codex callback path is untouched. New runtime progress is gated to Antigravity chat, and the new stream handling is scoped to the Antigravity profile.

## Coordinator handoff

Import the value from `@ptah-extension/agent-sdk`. The signature in `provider-session-usage-capture.ts` is

```ts
export function readProviderSessionStats(
  sessionId: string,
  sink: SessionUsageSink | null | undefined,
  logger: Pick<Logger, 'warn' | 'error'>,
  profile: string,
  providerId?: string,
  billingBasis?: 'api-key',
): Promise<SessionStatsEntry | null>;
```

At `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-history-port.ts:110–112`, use the Ptah session ID and the existing usage sink after acquiring history. For example, with `billingBasis` from the session seed when available,

```ts
const stats = await readProviderSessionStats(
  id,
  usageSink,
  logger,
  execution.providerSession.profile,
  execution.providerId,
  billingBasis,
);
signal?.throwIfAborted();
return { events, stats };
```

This reads the `provider-session` producer without reopening the session or writing a turn. It returns `null` for missing or empty data, a failed read or the shared 15-second timeout. A restored ledger reports saved tokens, message count, duration and per-model totals with partial coverage and labeled known cost. It cannot reconstruct context fill from historical billing rows. Leave the Pi journal branch intact.

## Compaction

A successful `/compact` prompt (including arguments, excluding `/compactly`) emits a matched `compaction_start` and `compaction_complete` at the terminal. Completion resets the renderer's stream state, so failed commands emit neither event. Repeated pre-compact readings on reattach are ignored until a distinct sample establishes the new baseline. The slash-command router was left to B5.

**Automatic compaction was not observed live.** The detector infers a boundary from consecutive positive readings in the same chat session with the same named model and unchanged window. A drop must be at least **8,192 tokens and one third of the previous fill**. The absolute minimum rejects small fluctuations and the relative minimum rejects ordinary reductions in a large window. The captured manual change from 23,504 to 12,955 clears both thresholds (10,549 tokens, about 45%). The automatic test reuses those figures without a manual prompt. Model changes, unknown/default models, zeros and capacity changes break the comparison. Smaller automatic compactions may be missed and another large same-model reduction could look like compaction. The marker carries no fabricated SDK measurement.

## Renderer scope

- First-reading support is implemented in `libs/frontend/chat-state/src/lib/tab-manager.service.ts:2941–2956` and `live-context-stats.ts:51–71`. The live callback reaches the existing handler at `libs/frontend/chat/src/lib/services/chat-store/session-stats-aggregator.service.ts:247–252`.
- If per-message cache breakdowns should also appear from a fallback completion or history replay, `libs/frontend/chat-streaming/src/lib/message-finalization.service.ts:240–244` and `libs/frontend/chat-streaming/src/lib/history-message-builder.service.ts:221–230` currently copy only input and output from the completion. These files were outside B2. The session stats path carries the cache classes.
- No edits to RPC handlers, `libs/frontend/chat/**`, the follow-up queue or slash-command routing. Verification was headless with captured data and tests. No live provider or rendered Electron session was run.

## Files changed

| Directory | Files |
| --- | --- |
| `libs/backend/acp-runtime/src/lib` | `acp-session-runtime.ts` and spec |
| `libs/backend/provider-session-contracts/src` | `index.ts` (token mapper export), `lib/provider-session-events.ts`, `lib/flat-stream-projector.ts` and projector spec |
| `libs/backend/agent-sdk/src/lib/provider-session` | `antigravity-compaction.ts` (new), `provider-session-turn-stream.ts`, `provider-session-usage-ledger.ts`, `provider-session-usage-capture.ts` and spec, `provider-session-chat-adapter.ts` and spec |
| `libs/backend/agent-sdk/src/lib/codex-app-server` | `routing-agent-adapter.ts` and spec |
| `libs/backend/agent-sdk/src/lib/message-transform` | `assistant-message.transformer.ts` (two cache guards) and one regression in its spec |
| `libs/backend/agent-sdk/src` | `index.ts` (reader export) |
| `libs/shared/src/lib/types/execution` | `stream.ts` |
| `libs/frontend/chat-state/src/lib` | `live-context-stats.ts`, `tab-manager.service.ts` and tab-manager spec |

## Verification

Sanitized fixtures use only counter and window values from `turn.ndjson`, `compact.ndjson` and `postcompact.ndjson`. The projector test also uses a synthetic nonzero cache write. First runs failed as expected in ACP (1), contracts (2), agent SDK (7) and chat state (1). A separate failing regression reproduced a duplicate automatic marker after manual compaction. Logs are under `.ptah/tmp/b2-red-*.log` and `.ptah/tmp/b2-repeat-d.log`.

The cache correction reproduced TS2322 at `libs/frontend/chat-execution-tree/src/lib/builders/message-node.fn.ts:50` and in a new compile-time assignment of the projected completion to `MessageTokenUsage` (`b2-cache-red-e.log`, `b2-cache-red-c.log`). Both now pass. The ACP regression sends a null write and an explicit zero read. The projector and adapter regressions use strict equality to check omission separately from zero. Neither `node.ts` nor `message-node.fn.ts` changed.

All checks ran serially with the lane verification runner. Focused Jest ran in band with coverage off and explicit spec paths. After the cache correction, `npx tsc --noEmit --project` passed for all three additional library projects.

| Project configuration | Result | Log under `.ptah/tmp/` |
| --- | --- | --- |
| `libs/shared/tsconfig.lib.json` | Passed | `b2-cachefinal-lib-s.log` |
| `libs/frontend/chat-execution-tree/tsconfig.lib.json` | Passed | `b2-cachefinal-lib-e.log` |
| `libs/frontend/chat/tsconfig.lib.json` | Passed | `b2-cachefinal-lib-h.log` |

| Project | Focused Jest | Library tsc --noEmit | Spec tsc --noEmit |
| --- | --- | --- | --- |
| acp-runtime | 133 passed, 2 suites | Passed | Passed |
| provider-session-contracts | 38 passed, 2 suites | Passed | Passed |
| agent-sdk | 379 passed, 5 suites | Passed | Passed |
| chat-state | 94 passed, 2 suites | Passed | Project check fails outside edited files |

**644 tests passed in 11 suites.** The final Jest logs use `b2-cachefinal-*.log` with suffixes a, c, d and t in table order. The corresponding library and backend spec checks use `b2-cachefinal-lib-*.log` and `b2-cachefinal-spec-*.log`.

The new Claude regression first failed with `cacheRead: null` (`b2-cache-claudered-d.log`). It now checks both combinations of a null cache counter and an explicit zero, including the expected cost in both cases. Only the two `typeof ... === 'number'` guards changed in `assistant-message.transformer.ts:405,408`. The existing `?? 0` inputs to pricing at lines 439–440 and the stats calculations are unchanged. This resolves the TS2322 at line 454.

The chat-state project spec check (`b2-cache-spec-t.log`) reports unrelated branded ID and object shape errors in other specs and shared BigInt literals under its ES2016 target. A focused no-emit TypeScript compiler check of the two chat-state suites plus setup with the target raised to ES2020 returned zero diagnostics (`b2-cache-focused-t.log`). No project settings changed.

ESLint on all 22 B2 TypeScript files exited 0 with zero errors and five warnings, covering four already oversized files and an existing non-null assertion. The Nx boundary rule skipped because no cached project graph was available (`b2-cachefinal-lint-d.log`).
