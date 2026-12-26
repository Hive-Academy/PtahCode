# Implementation Plan: Batches B5 & B4 (Antigravity Slash Commands & Long Turns)

**Execution order:** `B1 + B2 + D4` (plus coordinator B1/B2 handoff) → **`B5`** → **`B4`**.
Shared files (`provider-session-chat-adapter.ts`, `provider-session-turn-stream.ts`, `acp-session-runtime.ts`, `acp-provider-session-runtime.ts`, `acp-vendor-profile.ts`, `antigravity-acp-profile.ts`, `chat-message-handler.service.ts`) are modified by B5 first; B4 starts only after B5 lands.
**Compatibility invariants:** Keep `ProviderSessionHistoryPort.read(sessionId, signal)` and its `{ events, stats }` result unchanged. Every change to `FlatStreamEventUnion` is additive and optional only. Keep Claude, Codex, Grok, Kimi, OpenCode, Pi, CLI lanes (`hiddenLaneCommands === undefined`), and benchmark paths unchanged.

---

## Batch B5: Antigravity Slash Commands & `/compact`

**Prerequisites & release boundary:** Independent of B4 (no B4 events, projectors, worker schemas, or turn-state UI). Builds on B1, **B1b** (`b1b-brief.md`, which changes `provider-session-pool.ts` before B5 starts — attach B5 pool wiring so both `load` and B1b's single `resume` fallback share it), and B2.

### 1. Contracts
```ts
// libs/shared/src/lib/types/rpc/rpc-misc.types.ts
export interface AutocompleteCommandsParams extends PickerWorkspaceScopedParams {
  query?: string; maxResults?: number; providerId?: string; sessionId?: string;
}
// libs/shared/src/lib/types/messages/message-constants.ts
// MESSAGE_TYPES.AUTOCOMPLETE_COMMANDS_INVALIDATED = 'autocomplete:commandsInvalidated'
// Payload (pathless): { sessionId: string; providerId?: string }

// libs/backend/provider-session-contracts/src/lib/provider-slash-command.ts (re-exported from src/index.ts)
export type AntigravitySlashCommandKind = 'local-clear' | 'native' | 'native-compact' | 'template' | 'unknown';
export interface ProviderAvailableCommand { readonly name: string; readonly description?: string; }
export interface AntigravitySlashTemplateRef {
  readonly name: string; readonly folded: string; readonly scope: 'project' | 'user'; readonly description: string;
}
export type AntigravitySlashResolution =
  | { readonly kind: 'local-clear' | 'native' | 'native-compact'; readonly name: string; readonly args: string }
  | { readonly kind: 'template'; readonly name: string; readonly args: string; readonly template: AntigravitySlashTemplateRef }
  | { readonly kind: 'unknown'; readonly name?: string; readonly args: string };
export const ANTIGRAVITY_COLD_START_CHAT_COMMANDS: readonly ProviderAvailableCommand[] = /* compact, usage, goal, plan, grill-me, teamwork, learn, boost, schedule, browser */;
export function isValidProviderSlashCommandName(name: string): boolean; // /^[A-Za-z][A-Za-z0-9._:-]{0,127}$/ && !name.includes('..')
export function parseProviderSlashCommand(text: string): { readonly name: string; readonly folded: string; readonly args: string } | undefined; // preserves multiline args & literal $
export function expandSlashCommandTemplate(body: string, args: string): string | undefined; // blank -> undefined; body.replaceAll('$ARGUMENTS', () => args) or [body, args] joined once
export interface ProviderSlashTemplateScan {
  readonly entries: ReadonlyMap<string, AntigravitySlashTemplateRef>; // folded -> project-over-user winner
  readonly errored: ReadonlySet<string>; // folded names failing containment, ambiguity, or listed-winner identity
  readonly scanFailed: boolean;
}
export function resolveAntigravitySlashCommand(input: {
  readonly text: string;
  readonly snapshot: readonly ProviderAvailableCommand[] | undefined; // undefined = unknown; [] = authoritative empty
  readonly seeds: readonly ProviderAvailableCommand[];
  readonly templates: ReadonlyMap<string, AntigravitySlashTemplateRef>; // folded -> project-over-user winner
}): AntigravitySlashResolution;

// libs/backend/provider-session-contracts/src/lib/provider-session.types.ts (re-exported from src/index.ts)
export interface PreparedProviderSlashTurn {
  readonly kind: AntigravitySlashCommandKind; readonly resolvedSnapshotVersion: number; readonly dispatchText: string;
}
// On ProviderTurnInput (optional): readonly preparedSlash?: PreparedProviderSlashTurn;
// On ProviderTurnReceipt (:296-298, optional): readonly slashCommandKind?: AntigravitySlashCommandKind;
// On ProviderSession (optional):
getAvailableCommands?(): readonly ProviderAvailableCommand[] | undefined;
onCommandsUpdated?(listener: (commands: readonly ProviderAvailableCommand[]) => void): () => void;
prepareSlashTurn?(input: ProviderTurnInput, signal: AbortSignal): Promise<PreparedProviderSlashTurn | undefined>;
// On AcpProviderSessionOpenRequest (optional):
readonly antigravityTemplates?: {
  scanForDispatch(signal?: AbortSignal): Promise<ProviderSlashTemplateScan>;
  read(ref: AntigravitySlashTemplateRef, signal?: AbortSignal): Promise<string>;
};
// libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts: readonly coldStartChatCommands?: readonly ProviderAvailableCommand[];
```

### 2. Implementation Steps
1. **Single resolver, name grammar & expansion (`provider-slash-command.ts`, `slash-command-interceptor.ts`):**
   - Implement `isValidProviderSlashCommandName`, `parseProviderSlashCommand` (supporting dotted basenames e.g. `review.v2`, preserving multiline arguments and literal `$` sequences), and `expandSlashCommandTemplate` (callback `$ARGUMENTS` replacement or single `\n\n` append when absent; reject blank body/expansion; never recursively expand or invoke Pi skill resolution).
   - Implement `resolveAntigravitySlashCommand`: `clear` (case-insensitive) → `local-clear`; active native set (`snapshot ?? seeds`) → `native-compact` if `compact`, else `native`; else `templates.get(folded)` → `template`; else `unknown`. Make `SlashCommandInterceptor.intercept` (`:37,63`) match `clear` case-insensitively on both start and continue.
2. **ACP full lane storage & pathless chat snapshot (`acp-session-runtime.ts`, `acp-provider-session-runtime.ts`, `antigravity-acp-profile.ts`):**
   - Keep `AcpSession.getAvailableCommands()` returning the full `AcpAvailableCommand[]` (`[]` before first update) unchanged for lanes (`acp-session-runtime.spec.ts:1472`). On `available_commands_update` (before replay early return, `:778-779`), **always** store the full list (including `_meta.path`) for lanes.
   - Maintain `chatCommandsSnapshot: readonly ProviderAvailableCommand[] | undefined` (omitting `_meta.path`) and monotonic `commandsVersion`. Compare only the pathless chat snapshot (treating `undefined → []` and `undefined → [...]` as changes); on change, update snapshot, bump `commandsVersion`, and notify `onCommandsUpdated`. Expose `getAvailableCommandsSnapshot`, `getCommandsVersion`, `hasPendingInstructions`, and `onCommandsUpdated` on `AcpSession`; expose `getAvailableCommands` (snapshot) and `onCommandsUpdated` on `ProviderSession`. Set `antigravityAcpProfile.coldStartChatCommands = ANTIGRAVITY_COLD_START_CHAT_COMMANDS`; keep `hiddenLaneCommands` untouched (`undefined`).
3. **Command-only contained template lookup (`contained-command-templates.ts`, no cache, no watcher):**
   - Build `ContainedCommandTemplates` (reusing `contained-read.ts`) used by **both** listing and dispatch. Anchor project `<workspaceRoot>/.claude/commands` to `resolveProjectRoot(workspaceRoot)` then confine files to that commands subtree; anchor user `<os.homedir()>/.claude/commands` to `resolveProjectRoot(os.homedir())` then confine files to that commands subtree (never scan `.claude/skills`).
   - Walk directories recursively (abort-checked, cycle-guarded), validate basenames via `isValidProviderSlashCommandName`, confine files with `containedFile`, and reject escaping symlinks, traversal, and same-scope folded-name duplicates (marking them errored in that scope rather than guessing or falling through to `user`). Resolve validated names strictly via discovered entries — never by joining slash input to a path.
   - Maintain only an internal listed-winner ledger keyed by `(normalizedRoot, folded)` storing `{ scope, root, folded, dev, ino }` (replaced per root on `list()`; no content cache or watcher). On `scanForDispatch()`, verify against the fresh scan and ledger (flagging missing or swapped winners in `errored`, even when a lower-priority duplicate exists); on `read()`, read via `readContainedText`, throwing pathless `RpcUserError` (`PROVIDER_SESSION_UNSUPPORTED_OPTION`, naming `/<name>`) on scan failure, escaping link, ambiguity, missing/deleted/swapped winner, unreadable file, or blank body — never falling through to another file, skill, or raw prompt.
4. **Pool wiring, scoped peek & invalidation (`provider-session-pool.ts`, `provider-session-composition.ts`, `autocomplete-rpc.schema.ts`, `autocomplete-rpc.handlers.ts`, `command-discovery.facade.ts`, `composer-input.controller.ts`, `chat-input.component.ts`, `chat-message-handler.service.ts`):**
   - Inject `antigravityTemplates` factory through `ProviderSessionPoolDeps` (`provider-session-composition.ts:776-787`, covering both `antigravity-cli` and `gemini-api` credential paths) and attach it in `provider-session-pool.ts:548-553` only when `openRequest.profile === 'antigravity' && openRequest.consumer === 'chat'`, bound to `openRequest.policy.cwd` (avoids editing `provider-session-open-request.ts`). Store normalized `workspaceRoot` and monotonic `entryGeneration` on `PoolEntry`; check `workspaceRoot` in `sameConnection`.
   - On entry installation (for both `load` and B1b's `resume` fallback): subscribe to `onCommandsUpdated` (checking current entry identity & generation to drop stale callbacks), then immediately emit pathless `AUTOCOMPLETE_COMMANDS_INVALIDATED` `{ sessionId, providerId }` if `getAvailableCommands() !== undefined` (updating menus already open before load). On entry removal or replacement (`:703-709`), detach and emit `AUTOCOMPLETE_COMMANDS_INVALIDATED`. Add read-only `Pool.peekAvailableCommands({ sessionId, providerId, profile, workspaceRoot })` (never spawns or borrows another session's list).
   - Add optional `sessionId` to `AutocompleteCommandsParamsSchema`. In `autocomplete:commands` for `isGeminiConnectionId(providerId)` (`antigravity-cli` & `gemini-api`), build candidates (`/clear`, `snapshot ?? seeds`, `project` then `user` from `ContainedCommandTemplates`), filter/order each through `resolveAntigravitySlashCommand` so menu precedence matches dispatch identically, omit all paths, apply `query` and `maxResults`. Scope `CommandDiscoveryFacade` and `ComposerInputController` by `(sessionId, providerId, workspaceRoot)`, discard out-of-order responses, clear on scope switch, bypass indefinite cache for Antigravity, and re-fetch open matching `/` menus (including in-flight races) on `AUTOCOMPLETE_COMMANDS_INVALIDATED`.
5. **Routing, manual-compact reservation & single compaction owner (`chat-session.service.ts`, `chat-slash-command-router.service.ts`, `provider-session-chat-adapter.ts`, `provider-session-turn-stream.ts`, `antigravity-compaction.ts`):**
   - Forward `userTypedSlash: true` for Antigravity on start (`chat-session.service.ts:2686-2691`) and continue (`provider-session-chat-adapter.ts:385-412,530-539,1094-1103`), keeping busy/held refusal and using `startUntilAdmitted` so pre-admission failures reject the RPC cleanly.
   - In `chat-slash-command-router.service.ts:362-555`, skip early `requestManualCompact` for Antigravity until after `prepare()`, resolve kind via `resolveAntigravitySlashCommand` (using `peekAvailableCommands` + `ContainedCommandTemplates`), and apply `manualCompactAdmission` reservation/coalescing **only** for `kind === 'native-compact'` (released on failure). Route Antigravity slash commands through `sdkAdapter.resumeSession(..., { prompt, userTypedSlash: true, files, images, clientMessageId })` (`startedQuery: true`); keep non-opted-in profiles refusing `/compact` and Pi untouched.
   - Keep `ProviderSession.prompt` as the dispatch method (`provider-live-history.ts:37-64` wraps it unchanged and preserves original `input.text`), returning `ProviderTurnReceipt.slashCommandKind`. Pass `receipt.slashCommandKind === 'native-compact'` into `AntigravityCompaction.finish` (replacing regex text inspection, retaining automatic drop detection for non-compact turns and zero-usage completion for text-only `/usage` without calling `recordProviderUsage` or resetting context). Keep original `input.text` in `userEcho` and `ProviderLiveHistory`.
6. **Exact dispatch order & pre-admission rejections (`provider-session-turn-stream.ts`, `provider-session-chat-adapter.ts`, `acp-provider-session-runtime.ts`, `acp-session-runtime.ts`):**
   - Dispatch order for Antigravity `userTypedSlash: true`: **(1) Acquire & confine attachments** (`deps.live`, `capabilities().images`, `providerTurnInput`) with a per-turn `preAdmissionAbort` (aborted by Stop in `interruptSession` before receipt); **(2) Resolve** inside cancellable `live.prepareSlashTurn(prompt, signal)` via `resolveAntigravitySlashCommand` using current `getAvailableCommandsSnapshot()` + `scanForDispatch(signal)`, recording `commandsVersion`; **(3) Read template** (if `template`, read via `read(ref, signal)` & expand via `expandSlashCommandTemplate`; if `unknown` hit `scanFailed` or `errored`, reject); **(4) Preflight instructions** (if raw slash and `acp.hasPendingInstructions()`, reject leaving `pendingInstructions` intact); **(5) Recheck** `await deps.waitForLowerPermission(session)`, `session.live === live`, `!session.closing`, `!session.stopRequested`, `!session.pendingInterrupt`, `!signal.aborted`, subscribe `live.events`, run `checkBeforeDispatch`, then synchronously inside `live.prompt` (no awaits) verify open/idle/instructions and recheck `commandsVersion`/precedence (re-resolve or decline if `kind` changed; never expand an advertised name); **(6) Admit** via `acp.prompt` returning `{ turnId, slashCommandKind }`, bind tab, resolve `admission.accepted()`, yield original `userEcho`; **(7) Send** inside `acp.prompt` after any `turnStartMode` (`session/set_mode`) await with a final synchronous `beforeSend` check of `commandsVersion` & `pendingInstructions` right before consuming `pendingInstructions` and calling `conn.prompt`.
   - **Errors rejecting before admission** (no receipt, `userEcho`, history row, ACP turn, consumed instructions, or held compact reservation): pathless `RpcUserError` (`PROVIDER_SESSION_UNSUPPORTED_OPTION`) for `/clear`, scan/containment/escaping-link/traversal/ambiguity/deleted-winner/unreadable/blank template errors, raw slash with `pendingInstructions`, or precedence drift; `ProviderSessionChatAdapterError` / `SessionAdmissionRefusedError` for closing, Stop/abort during lookup, replaced session, permission refusal, `checkBeforeDispatch` refusal, busy/held, unsupported images, or `process-exited`.

### 3. B5 Write Set
- `libs/shared/src/lib/types/rpc/rpc-misc.types.ts`, `libs/shared/src/lib/types/messages/message-constants.ts`
- `libs/backend/provider-session-contracts/src/index.ts`, `src/lib/provider-session.types.ts`, `src/lib/provider-slash-command.ts`
- `libs/backend/workspace-intelligence/src/index.ts`, `src/autocomplete/contained-command-templates.ts`
- `libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts`, `profiles/antigravity-acp-profile.ts`, `acp-session-runtime.ts`, `acp-provider-session-runtime.ts`
- `libs/backend/agent-sdk/src/lib/helpers/slash-command-interceptor.ts`, `provider-session/antigravity-compaction.ts`, `provider-session/provider-session-chat-adapter.ts`, `provider-session/provider-session-turn-stream.ts`
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.ts`, `chat/session/chat-session.service.ts`, `chat/session/chat-slash-command-router.service.ts`, `handlers/autocomplete-rpc.schema.ts`, `handlers/autocomplete-rpc.handlers.ts`
- `apps/ptah-electron/src/di/provider-session-composition.ts`
- `libs/frontend/core/src/lib/services/command-discovery.facade.ts`
- `libs/frontend/chat/src/lib/services/chat-message-handler.service.ts`, `libs/frontend/chat/src/lib/services/composer-input.controller.ts`, `libs/frontend/chat/src/lib/components/molecules/chat-input/chat-input.component.ts`
- Untouched: `provider-live-history.ts`, `provider-session-open-request.ts`, `command-discovery.service.ts`. Specs: `chat-session-provider-profile.spec.ts`, `chat-slash-command-router.provider-session.spec.ts` (refusal fixture moved to non-opted-in profile e.g. `grok`), and matching `.spec.ts` per changed/added file.

### 4. B5 Failing-First Tests
1. Resolver & contained templates (`provider-slash-command.spec.ts`, `contained-command-templates.spec.ts`, `slash-command-interceptor.spec.ts`): `/clear` case-insensitive on start & continue; seeds protected when `undefined`; authoritative `[]` lets project `compact.md` win; dotted names (`review.v2`), multiline & literal `$&`/`$$`/`$1` args, callback `$ARGUMENTS`, no recursive expansion or skill lookup; escaping project/user symlinks, traversal, blank file, same-scope duplicates, and deleted project winner with lower-priority user duplicate all reject with pathless `RpcUserError`.
2. Snapshot, pool & composer (`acp-session-runtime.spec.ts`, `provider-session-pool.spec.ts`, `autocomplete-rpc.handlers.spec.ts`, `command-discovery.facade.spec.ts`, `composer-input.controller.spec.ts`): full lane list retains `_meta.path` on path-only updates; chat snapshot notifies `undefined → []`; menu already open before `session/load` invalidates on install and on entry removal/replacement; stale callbacks ignored; both `antigravity-cli` and `gemini-api` credential paths + B1b `resume` fallback; session/root isolation, reverse-order RPC discard, tab switch clear, in-flight invalidation re-fetch; no paths leaked.
3. Dispatch, compaction & races (`chat-slash-command-router.provider-session.spec.ts`, `chat-session-provider-profile.spec.ts`, `acp-provider-session-runtime.spec.ts`, `provider-session-turn-stream.spec.ts`, `antigravity-compaction.spec.ts`): Stop during template lookup rejects before admission (no send/interrupt); load-time and `turnStartMode` advertisement races never expand an advertised name; raw slash with `pendingInstructions` rejects before admission leaving instructions intact; project `compact.md` (after `[]`) neither triggers `manualCompactAdmission` nor emits a false manual compaction marker; genuine auto-drop detection preserved; `/usage` completes text-only with no usage record; native `/compact` works on start and continue (`23,504 → 12,955`) keeping original text in echo/history; Pi & `antigravity-acp-lane.spec.ts` unchanged.

### 5. B5 Acceptance
- Cold and live Antigravity chats (`antigravity-cli` and `gemini-api`) list `/clear`, agy commands (incl. `/usage`, `/compact`), and contained `.claude/commands` templates with identical menu/dispatch precedence, live updates (incl. menus open before load), and zero cross-session or path leaks.
- `/usage`, `/compact`, and unadvertised `.claude/commands` templates dispatch cleanly with pre-admission validation, accurate zero-usage and single-owner compaction handling, and pathless refusals on invalid/missing templates.

---

## Batch B4: Long Antigravity Turns (Steer, Background State, Silence, Stuck Detection)

Not approved. Apply d4-review-2.md finding D and the B4 binding amendments in a separate revision before implementation.

### 1. Contracts
```ts
// libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts (additive to B5)
export interface AcpVendorProfile {
  readonly steersWithPrompt?: (init: InitializeResponse) => boolean; // fail closed if unknown
  readonly replyEndsWithUsageUpdate?: boolean;
  readonly isBackgroundTool?: (tool: { readonly title?: string; readonly kind?: string; readonly input?: Record<string, unknown> }) => boolean;
}
// libs/backend/provider-session-contracts/src/lib/provider-session-events.ts (added to ProviderSessionEventBody)
| { readonly type: 'steerInjected'; readonly clientMessageId: string; readonly text: string;
    readonly attachments?: readonly { readonly kind: 'image' | 'file'; readonly name?: string }[]; }
| { readonly type: 'backgroundActivity'; readonly active: boolean; readonly tasks: readonly ProviderBackgroundTask[]; }
| { readonly type: 'turnStalled'; readonly active: boolean; readonly reason?: 'reply-unsettled' | 'inactive'; readonly silentMs?: number; }
export interface ProviderBackgroundTask {
  readonly taskId: string; readonly taskType: string; readonly description: string; readonly command?: string;
}
// libs/shared/src/lib/types/execution/stream-background.ts (additive optional on SessionTurnState & TurnStateEvent)
readonly backgroundWorking?: boolean;
readonly stallNotice?: { readonly reason: 'reply-unsettled' | 'inactive'; readonly silentMs: number } | null;
// Mirror optional fields in libs/shared/src/lib/types/sdk-hook.schemas.ts (SessionTurnStateSchema)
// and libs/worker-protocol/src/lib/chat-profile.ts (strict members.turn_state).
```

### 2. Implementation Steps
1. **Single outer turn, concurrent steer & additive accounting (`acp-session-runtime.ts`, `acp-provider-session-runtime.ts`, `antigravity-acp-profile.ts`, `provider-session-turn-stream.ts`):**
   - Keep ordinary `prompt()` exclusion and one outer turn with one stable `turnId`, mapper, permission scope, and settlement promise. Assign monotonic internal `callSeq` to each `conn.prompt(...)` call inside the turn.
   - Gate `capabilities().steer` on `consumer === 'chat' && profile.steersWithPrompt?.(init) === true` (verify Antigravity chat initialization capabilities/version; fail closed when unknown, keeping queue-first fallback).
   - **Readiness & atomic steer admission:** Track `firstPromptReady` (set on first prompt stream activity: thought/text/tool/plan). Prefer a prompt-readiness check in `steer(input, expectedTurnId)` that declines promptly before dispatch (`TURN_CHANGED`, item stays queued) when `!promptInFlight`, `!firstPromptReady`, `turnId !== expectedTurnId`, `pendingApprovals.size > 0`, `turnCancelledByPtah`, or closing; serialize concurrent steer calls inside the runtime.
   - On admission: increment `activeCallSeq` atomically before `conn.prompt(...)` can settle, emit `steerInjected` (carrying `clientMessageId`, `text`, attachment summary), dispatch `conn.prompt(...)` without re-running `turnStartMode`, and immediately resolve `{ turnId }` (original turn receipt, never awaiting model completion).
   - **Dual-prompt settlement & additive usage:** Record one final `ProviderUsage` contribution per `callSeq` (from `PromptResponse.usage` only — never bill `sessionUsage`, replay, or preview). When a superseded prompt settles (`callSeq !== activeCallSeq`), store its usage contribution and do not finalize. When `activeCallSeq` settles, close steer admission, await any remaining older prompt up to a short bound (`ACP_SUPERSEDED_REPLY_GRACE_MS`, e.g. 5 s), attach rejection handlers to late promises, and retire the transport (`disposition: 'broken'`) only if an older call remains indeterminate. Finalize **exactly once** (including on exit, abort, cancel timeout, or missing reply) and never let stale callbacks clear the next turn.
   - **Sum usage (`12,001 + 25,866 = 37,867`):** Sum additive token/cache counters and reported costs across settled `callSeq` contributions once (preserving missing values, never double-counting included `thoughtTokens`, keeping latest model-compatible `contextTokens`/`contextWindow`). Live `usageProgress` previews `completedContributions + currentCallCumulativeSample`. Preserve terminal-only usage on interruption/failure.
2. **Queue boundary & bounded Stop (`provider-session-follow-up-queue.ts`, `acp-session-runtime.ts`):**
   - In `ProviderSessionFollowUpQueue.steerHeld`, keep `pending.submitted = false` (withdrawable) until immediately before `live.steer` dispatch, serialize competing steers per session, and after every `await` recheck `pending.settled`, `stopGeneration`, `stopRequested`, `closing`, `session.turnId === turnId`, `session.live === live`, `keepsOldPermission`, and approvals.
   - Roll back (requeue) **only** definite pre-send failures (`TURN_CHANGED` / pre-dispatch errors); surface ambiguous post-send failures on the turn without automatic resend. Preserve Stop withdrawal/failure and one `drainIfIdle` after pending ownership clears.
   - **Bounded coalesced Stop (NO forced restart):** Delete any `restartOnInterrupt`. Coalesce concurrent `interrupt()` calls, abort waiters and `turnApprovals`, bound approval-settle and cancel-reply waits (`ACP_INTERRUPT_REPLY_TIMEOUT_MS`), send at most one `session/cancel` for the still-current prompt, and keep a healthy process reusable (`probe-results.md:13-17`, `decisions.md:12`); retire (`stopProcess`) only on actual cancel failure, timeout, or transport exit.
3. **Steer user bubble, multi-tab sync & B1 history (`flat-stream-projector.ts`, `cli-segment-projector.ts`, `provider-live-history.ts`, `chat-message-handler.service.ts`, `follow-up-queue.service.ts`):**
   - In `flat-stream-projector.ts`: project `steerInjected` following `codex-chat-events.ts:268-280` — emit one user `message_start` with `messageId: event.clientMessageId`, `clientMessageId: event.clientMessageId`, `promptBoundary: 'steered'`, and rotate **only** the root assistant segment (`${turnKey}:assistant:${segmentSeq}`), resetting root `started`/`completed`/text/thought block counters while preserving `children` and `toolStarts` across the split. Never emit final token totals on both pre-steer and post-steer assistant segments. Explicitly ignore `steerInjected`, `backgroundActivity`, `turnStalled` in `cli-segment-projector.ts`.
   - In `provider-live-history.ts`: when recording `steerInjected`, materialize one full user row group (`message_start` without `promptBoundary` + `text_delta` + `message_complete`, `messageId = clientMessageId`) so reloads have the text without duplicating the live boundary.
   - In `chat-message-handler.service.ts` & `follow-up-queue.service.ts`: let bound tabs without a local queue entry materialize the steered user message once from the stream payload, deduplicating by `clientMessageId` across receipt, stream, and reload in either arrival order.
4. **Background state, silence & advisory stuck detection (`acp-session-runtime.ts`, `session-turn-state.registry.ts`, `provider-session-chat-adapter.ts`, `provider-session-turn-stream.ts`, `stream-background.ts`, `sdk-hook.schemas.ts`, `chat-profile.ts`, `chat-types.ts`, `tab-manager.service.ts`, renderer components):**
   - **Open tool tracking & timers (`acp-session-runtime.ts`):** Track `openTools: Map<toolId, ProviderBackgroundTask>` independently of text (allow `usage_update` before tool start; separate ongoing background tasks from foreground activity). Classify `execute` tools as background tile candidates; keep subagent/task tools (`isTaskTool`) on the existing agent surface (since `BackgroundTaskTilesContainerComponent` excludes `isAgentTaskType`). Emit `backgroundActivity` on set changes when `replyClosedByUsage && openTools.size > 0` (or ongoing background tools exist), and clear on resume/tool-end/settlement.
   - **Advisory stuck detection (no PID polling, never auto-kill):** Rely on existing `target.transport.exited` (`:983-989`) and `conn.closed` (`:1679`, `:1862-1877`) to fail dead processes immediately. For an alive process, reset advisory timers on actual ACP activity, pause while `openTools.size > 0 || pendingApprovals.size > 0`, rearm on close, and dispose on every exit: emit non-fatal `turnStalled` at `30 s` (`reply-unsettled`, after `usage_update` closed reply with no open tools/approvals) and `15 min` (`inactive`). Clear immediately on any subsequent ACP event or turn exit.
   - **State & tile plumbing (`session-turn-state.registry.ts`, `provider-session-chat-adapter.ts`, `provider-session-turn-stream.ts`, `tab-manager.service.ts`):**
     - Call `turnState.markGenerating(session.id)` immediately at Antigravity turn admission (before awaiting first chunk), keeping the admitted `timestamp` across generating updates, steers, and reloads (`session-turn-state.registry.ts:696-708`).
     - Extend both `turnState` Picks (`provider-session-chat-adapter.ts:109-112`, `provider-session-turn-stream.ts:138-141`) with `applySnapshot` and a revisioned `updateGeneratingActivity(sessionId, { backgroundWorking, stallNotice })`. Emit valid `background_tasks_snapshot` events (`taskId/taskType/description/status:'running'`) on set changes and an empty snapshot on cleanup; map `SdkBackgroundTaskSummary` (`id/type/status/description`) separately if stored on `TurnState`. Clear `backgroundWorking`, `stallNotice`, and task sets before settlement on completion, error, Stop, early stream return, and reload reconciliation; keep terminal phases terminal.
     - Thread `backgroundWorking` and `stallNotice` through `toTurnStateEvent`, `SessionTurnStateSchema`, `worker-protocol/chat-profile.ts` (`turn_state`), `TabState`, and `TabManagerService.applyTurnState` (do not wipe live `backgroundWorking`/tasks on `generating` updates; clear on terminal phases).
   - **Renderer silence & status (`turn-facts.utils.ts`, `turn-disclosure-row.component.ts`, `message-bubble.component.ts/.html`, `chat-transcript.component.ts/.html`):**
     - Enable `liveNow` while pending (`isStreaming && streamingCount === 0`) as well as live turns (`chat-transcript.component.ts:872-893`).
     - Make `TurnDisclosureRowComponent` support a noninteractive `[collapsible]="false"` mode (renders non-button status container without `aria-controls`/chevron when `!collapsible`, keeping a stable accessible label across state changes).
     - Show noninteractive `Working · <elapsed>` (or `Working in background · <elapsed>` + warning `stallNotice` meta without "process running" claim, e.g. `No updates for 15m · click Stop to end`) both during pending pre-first-chunk silence (`chat-transcript.component.html:175-192`, replacing `alt="Claude"` with `alt="Assistant"`) and during live text-only gaps (`message-bubble.component.ts:446-459`), using the admitted turn start time. Settled text-only turns remain hidden.

### 3. B4 Write Set
- `libs/shared/src/lib/types/execution/stream-background.ts`, `libs/shared/src/lib/types/sdk-hook.schemas.ts`
- `libs/worker-protocol/src/lib/chat-profile.ts`
- `libs/backend/provider-session-contracts/src/lib/provider-session-events.ts`, `flat-stream-projector.ts`, `cli-segment-projector.ts`
- `libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts`, `profiles/antigravity-acp-profile.ts`, `acp-session-runtime.ts`, `acp-provider-session-runtime.ts`
- `libs/backend/agent-sdk/src/lib/helpers/session-turn-state.registry.ts`, `provider-session/provider-session-chat-adapter.ts`, `provider-session/provider-session-follow-up-queue.ts`, `provider-session/provider-session-turn-stream.ts`
- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-live-history.ts`
- `libs/frontend/chat-types/src/lib/chat-types.ts`, `libs/frontend/chat-state/src/lib/tab-manager.service.ts`
- `libs/frontend/chat/src/lib/services/chat-message-handler.service.ts`, `services/chat-store/follow-up-queue.service.ts`, `utils/turn-facts.utils.ts`, `components/molecules/turn/turn-disclosure-row.component.ts`, `components/organisms/message-bubble.component.ts`, `components/organisms/message-bubble.component.html`, `components/organisms/transcript/chat-transcript.component.ts`, `components/organisms/transcript/chat-transcript.component.html`
- Matching `.spec.ts` files for each changed unit.

### 4. B4 Failing-First Tests
1. Sanitized probe replays (`acp-session-runtime.spec.ts`, `acp-provider-session-runtime.spec.ts`, `provider-session-turn-stream.spec.ts`): concurrent steer settles prompt 1 at 8 ms, surviving tool finishes under prompt 2, additive usage sums `12,001 + 25,866 = 37,867`, reordered replies, cancellation with usage, simultaneous steers, approval active, Stop before dispatch, early end, late rejection, never-settling older prompt (bounded + retired), EOF/connection close, reuse of same process after Stop.
2. Queue & multi-tab history (`provider-session-follow-up-queue.spec.ts`, `flat-stream-projector.spec.ts`, `provider-live-history.spec.ts`, `chat-message-handler.service.spec.ts`, `follow-up-queue.service.spec.ts`): withdraw before dispatch; post-send failure surfaced without resend; one ordered user boundary & one history row per `clientMessageId` across receipt/stream/reload and second tab; root-only segment rotation preserves child/tool links; single drain on idle.
3. Background, silence & stuck timers with fake timers (`acp-session-runtime.spec.ts`, `session-turn-state.registry.spec.ts`, `tab-manager.service.spec.ts`, `chat-profile.spec.ts`, `message-bubble.component.spec.ts`, `chat-transcript.component.spec.ts`): pending clock & status before first chunk; text-only live gap; tool-only work & usage before tool start; `background_tasks_snapshot` tiles + empty cleanup; 30 s & 15 min advisory warnings paused during tools/approvals, cleared on activity/exit, never killing alive turns; terminal cleanup & strict worker-protocol validation.

### 5. B4 Acceptance
- Clicking **Send now** during an active Antigravity turn steers cleanly into the running turn with one user bubble (also intact on reload and second tabs), surviving tools, exact summed usage, and one terminal event; Stop keeps a healthy process reusable.
- Pre-first-chunk silence, reasoning gaps, background work, and long-silence advisories render accurately without ever terminating legitimate multi-hour turns.

---

## Review Resolution Table

| Finding | Resolution | Plan Section |
| --- | --- | --- |
| 1. First reply ends turn / unbounded wait hangs | Single outer turn + monotonic internal `callSeq`, atomic steer promotion, bounded older-reply wait, late-rejection handling, single terminal & usage | B4 §2.1, §4.1 |
| 2. Startup, Stop & queue boundary; delete `restartOnInterrupt` | Prompt-readiness gate, withdrawable until dispatch, post-await rechecks, pre-send-only rollback, coalesced bounded Stop reusing healthy process | B4 §2.1–2.2, §4.1–4.2 |
| 3. Steer user bubble conflicts with queue / loses reload text | `steerInjected` → `codex-chat-events` boundary (`clientMessageId`), full B1 history row, multi-tab dedup, root-only segment rotation | B4 §1, §2.3, §4.2 |
| 4. Command lists leak across sessions / miss load & idle updates (`d4-review-2` E) | Full ACP list always stored for lanes; pathless chat snapshot diff (incl. `undefined → []`); subscribe then invalidate from installed snapshot; invalidate on removal/replacement; ignore stale callbacks; scoped pool peek & facade/composer | B5 §1, §2.2, §2.4, §4.2 |
| 5. Per-prompt additive sum & no-usage `/usage` path | Sum per-`callSeq` contributions once (`12,001 + 25,866 = 37,867`); keep `/usage` visible & complete text-only without fabricating usage | B4 §2.1, §4.1; B5 §2.2, §2.5, §4.3 |
| 6. Slash routing, precedence & admission boundary (`d4-review-2` A, C) | Single `resolveAntigravitySlashCommand` + `ProviderTurnReceipt.slashCommandKind`; case-insensitive `/clear`; resolve before `manualCompactAdmission` & feed `AntigravityCompaction.finish`; pre-admission cancellable lookup & instruction preflight + post-await & pre-`conn.prompt` rechecks | B5 §1, §2.1, §2.5–2.6, §4.1, §4.3 |
| 7. Background contract cannot feed renderer | Emit valid `background_tasks_snapshot` + empty cleanup, keep subagents on agent surface, thread revisioned `backgroundWorking`/`stallNotice` through Picks, schemas, `chat-profile.ts`, `TabState` | B4 §1, §2.4, §4.3 |
| 8. Silence hides timer & advisory | Immediate `markGenerating` at admission, noninteractive disclosure mode, `liveNow` while pending, admitted start time, tool-independent tracking, transport-exit dead check (no PID polling) | B4 §2.4, §4.3 |
| 9. Contained templates, grammar & write sets (`d4-review-2` B) | Command-only `ContainedCommandTemplates` anchored to project/home subtrees (no cache/watcher, listed-winner identity tracking, rejects escaping links/traversal/ambiguity/blank); shared dotted grammar & callback `$ARGUMENTS`; B1b prereq, `provider-session-contracts/src/index.ts`, pool/composition wiring (no `provider-live-history.ts` or `provider-session-open-request.ts` edit) | B5 §1, §2.1, §2.3–2.4, §3, §4.1–4.2; B4 §3 |
