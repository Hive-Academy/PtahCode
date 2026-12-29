# Implementation plan: scope tool-call hardening to local/custom proxy providers only

## 1. Why this plan exists

The user added a hard scope constraint after the original root-cause writeup
(`context.md`): the tool-call JSON hardening and the lane-liveness stall guard must apply
ONLY to traffic for local/custom OpenAI-compatible providers, and must leave every other
caller of the same shared code byte-for-byte unchanged. This plan names the exact call
sites, the gating mechanism, and the regression tests that prove the "byte-for-byte"
requirement.

## 2. Caller audit (every consumer of the shared code)

### 2a. `OpenAIResponseTranslator` / `translation-proxy-base.ts` (`libs/backend/auth-providers`)

`TranslationProxyBase` (`translation/translation-proxy-base.ts`) is the only place that
constructs `OpenAIResponseTranslator`, inside the private `handleStreamingResponse` method.
Every subclass shares that one code path. Found via `ptah_grep "extends TranslationProxyBase"`
plus reading each subclass's header comment:

| Subclass | File | Provider(s) | `isLocal` / `isCustom` / `requiresProxy` (registry) | In scope? |
| --- | --- | --- | --- | --- |
| `CustomOpenAiTranslationProxy` | `providers/custom/custom-openai-translation-proxy.ts` | User-defined `provider.custom.entries` with `lane: 'openai'` | `customEntryToAnthropicProvider` (`libs/shared/.../provider-registry.ts:509-524`) sets `isCustom: true`, `requiresProxy: entry.lane === 'openai'` | **YES** |
| `LocalModelTranslationProxy` (→ `LmStudioTranslationProxy`) | `providers/local/local-model-translation-proxy.ts` | LM Studio | `LM_STUDIO_PROVIDER_ENTRY` (`libs/shared/.../entries/local-provider-entry.ts:112-121`): `isLocal: true`, `requiresProxy: true` | **YES** |
| `OpenRouterTranslationProxy` | `providers/openrouter/openrouter-translation-proxy.ts` | OpenRouter (cloud, API-key) | not `isLocal`, not `isCustom` | NO — byte-for-byte unchanged |
| `SakanaTranslationProxy` | `providers/sakana/sakana-translation-proxy.ts` | Sakana (cloud, API-key) | `sakana-provider-entry.ts:53`: `isLocal: false` | NO — byte-for-byte unchanged |
| `OpenCodeTranslationProxy` | `providers/opencode/opencode-translation-proxy.ts` | OpenCode Zen/Go (cloud, subscription-style) | `opencode-provider-entry.ts:73,97`: `isLocal: false` | NO — byte-for-byte unchanged |
| `StubTranslationProxy` / `FakeTranslationProxy` | `*.spec.ts` test doubles | test-only | n/a | n/a (tests updated directly) |

Ollama is explicitly excluded already at the architecture level: the file header of
`local-model-translation-proxy.ts` states "Ollama no longer uses this proxy... speaks
Anthropic Messages API natively", and its registry entry has `requiresProxy: false`. It
never reaches `TranslationProxyBase` at all, so no gating is needed for it — confirms the
user's "only if it already uses this path" condition resolves to "it does not".

No reference to `OpenAIResponseTranslator` exists outside `translation-proxy-base.ts`
(`ptah_lsp_references` on the class found zero additional call sites; the text-scan grep
for subclasses above is the complete list of indirect consumers through the base class).

**Subscription CLIs** (Claude Code, Codex/ChatGPT, Copilot, Cursor, Antigravity/Gemini,
Kimi, Grok) never construct a `TranslationProxyBase` subclass at all — they are handled by
entirely separate adapters under `cli-agents/cli-adapters/`. They are unaffected by
construction, not by a runtime flag. No code in this plan touches those adapters.

### 2b. `PtahCliStreamLoop` (`libs/backend/cli-agent-runtime`)

`PtahCliStreamLoop` is constructed in exactly one place:
`libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-runner.ts:371` (confirmed by
`ptah_grep "new PtahCliStreamLoop"` — only that file and test specs match). This runner
backs the "Ptah CLI" agent type for **every** provider it can run against — a genuine Claude
subscription account via certified launch (`claudeActualLaunch`, `ClaudeCertifiedLaunchContext`
imports at the top of the file) AND any provider reachable through the translation proxy
(custom/local, OpenRouter, Sakana, OpenCode). It is shared, so the stall guard must be
conditional on the resolved `providerId`, not unconditional.

`providerId` is already in scope at the `new PtahCliStreamLoop({...})` call site (used at
line 437 for `isPlanBilledLaneProvider(providerId)`), so the same pattern is reused: a small
pure function reads the registry and returns a boolean.

## 3. Gating mechanism

### 3a. Translator/proxy gate — `hardenToolCallStreaming` option, set by class identity

Add an optional field to `TranslationProxyConfig` (the config object
`TranslationProxyBase`'s constructor takes, in `translation-proxy-base.ts`):

```ts
/**
 * Buffer, validate and (if truncated) repair streamed tool-call JSON before
 * it reaches the SDK, instead of forwarding raw argument chunks live.
 * Off by default so every existing caller keeps its exact current behavior.
 * On only for the local/custom proxy path (TASK_2026_2494_c03c).
 */
hardenToolCallStreaming?: boolean;
```

Only two `super(...)` call sites pass `hardenToolCallStreaming: true`:
`CustomOpenAiTranslationProxy`'s constructor (`custom-openai-translation-proxy.ts:98-102`) and
`LocalModelTranslationProxy`'s constructor (`local-model-translation-proxy.ts`, its own
`super(...)` call). Every other subclass's `super(...)` call is untouched, so the field stays
`undefined` → falsy for them.

This is a **class-identity gate, not a runtime registry check** — simpler and with zero
ambiguity, since only these two classes exist to serve the custom/local path. The registry
audit in §2a is what proves that identity is correct and exhaustive; it does not need to be
re-checked at request time.

`TranslationProxyBase.handleStreamingResponse` passes the flag into the translator:

```ts
const translator = new OpenAIResponseTranslator(model, requestId, {
  hardenToolCalls: this.config.hardenToolCallStreaming === true,
});
```

`OpenAIResponseTranslator`'s constructor gains a third, optional parameter
(`options?: { hardenToolCalls?: boolean }`, default `{}` → `hardenToolCalls` falsy), stored as
`private readonly hardenToolCalls: boolean`.

**Inside the translator**, `handleToolCallDelta`, `flushToolCallBuffers`, and the stop-reason
selection in `handleFinishReason`/`finalize` branch once, at the top, on
`this.hardenToolCalls`:

- `false` (every existing caller: OpenRouter, Sakana, OpenCode, and all current tests): run
  the **exact current implementation, unmodified, copied verbatim** into a
  `...Legacy` branch/method. Not refactored, not merged with the new logic — copied as-is, so
  there is no risk of accidental behavioral drift and the existing
  `response-translator.spec.ts` assertions keep passing unchanged against this branch.
- `true` (custom/local only): run the new buffer → validate → (repair) → emit-once logic from
  `context.md` §"Fix design" item 1.

Stop-reason selection today reads `this.hasToolCalls` (set as soon as any tool delta arrives).
That flag stays exactly as-is and keeps driving the legacy branch. The hardened branch
introduces a second, separate flag — e.g. `this.emittedToolUse` — set only when a real
`tool_use` block is actually written, and `handleFinishReason`/`finalize` pick
`this.hardenToolCalls ? this.emittedToolUse : this.hasToolCalls` when computing `stopReason`.
This keeps the legacy branch's semantics completely untouched.

### 3b. Upstream-error / abrupt-end finalize fix — same flag, same byte-for-byte rule

`handleStreamingResponse`'s `proxyRes.on('error', ...)` handler and the `on('end', ...)`
handler's trailing-buffer branch are **shared, unconditional code today** — they run for every
subclass. Per the user's constraint ("every other caller behaves byte-for-byte as before"),
the "always call `translator.finalize()` before closing" fix is gated by the exact same
`this.config.hardenToolCallStreaming` flag:

- `error` handler: when the flag is on, call `translator.finalize()`, write any returned
  events (guarded by `!res.writableEnded`), then `res.end()`. When off, keep today's
  unmodified `res.end()`-only behavior.
- `end` handler: when the flag is on, after the existing trailing-buffer handling, call
  `translator.finalize()` unconditionally (it is idempotent — a no-op if `finish_reason` or
  `[DONE]` already finalized) and write any returned events before `res.end()`. When off, keep
  today's code exactly as it is — no fallback `finalize()` call.

**Named, accepted trade-off** (to call out explicitly in the PR description): OpenRouter,
Sakana, and OpenCode keep today's pre-existing gap where an upstream error or an abrupt
stream end without `finish_reason` can still skip `message_delta`/`message_stop`. This is a
real, separate bug, but fixing it for those providers is outside this task's now-locked scope.
Recorded as a suggested follow-up, not fixed here.

### 3c. Lane-liveness stall guard — scoped by provider lookup, not by class

Add a small pure helper, next to `isPlanBilledLaneProvider` in
`libs/backend/cli-agent-runtime/src/lib/ptah-cli/helpers/ptah-cli-lane-plan-limits.ts`:

```ts
import { getAnthropicProvider } from '@ptah-extension/shared';

/**
 * True only for the local/custom translation-proxy path (LM Studio-style
 * local providers, and user-defined custom entries on the OpenAI lane) —
 * the only lanes where a stalled upstream can leave the SDK's stream
 * waiting forever with no compensating message (TASK_2026_2494_c03c).
 * False for every subscription CLI, OAuth provider, and cloud API-key
 * provider (OpenRouter, Sakana, OpenCode, etc.), which keep today's
 * unbounded wait.
 */
export function isLocalOrCustomProxyLaneProvider(providerId: string): boolean {
  const provider = getAnthropicProvider(providerId);
  return (
    !!provider &&
    provider.requiresProxy === true &&
    (provider.isLocal === true || provider.isCustom === true)
  );
}
```

This reuses the exact registry fields audited in §2a (`isLocal`, `isCustom`, `requiresProxy`)
— no new registry field, no new provider metadata. `requiresProxy === true` excludes Ollama
(`isLocal: true`, `requiresProxy: false`) and any custom entry on the `anthropic` lane
(`isCustom: true`, `requiresProxy: false`), both of which never reach this proxy/translator
path anyway, so excluding them here is consistent, not just defensive.

`claude-sdk-lane-runner.ts`, at the existing `new PtahCliStreamLoop({...})` call (line 371),
adds:

```ts
stallTimeoutMs: isLocalOrCustomProxyLaneProvider(providerId)
  ? PTAH_CLI_LOCAL_PROXY_STALL_TIMEOUT_MS // 300_000 — see ptah-cli-stream-loop.service.ts
  : undefined,
```

`PtahCliStreamLoopConfig.stallTimeoutMs` stays optional; `PtahCliStreamLoop.run()` only engages
the stall race when it is a defined, positive number. A subscription-account lane or an
OpenRouter/Sakana/OpenCode lane therefore gets `undefined` and keeps today's unbounded
`for await` with no timeout — byte-for-byte unchanged behavior, confirmed by a regression
test (§5).

## 4. `PtahCliStreamLoop.run()` — stall-guard mechanics (unconditional code, conditional trigger)

The guard code itself lives unconditionally in `run()` (it is inert — never fires — when
`stallTimeoutMs` is `undefined`), addressing the implementer's open questions from the first
pass:

- Drive the iterator manually: `const iterator = sdkQuery[Symbol.asyncIterator]();`, loop on
  `iterator.next()`.
- When `stallTimeoutMs` is set, race each `iterator.next()` call against a fresh
  `setTimeout(stallTimeoutMs)` per iteration — the timer resets on every message, so a
  long-running tool call that keeps emitting `tool_progress`/`stream_event` messages (the SDK's
  existing heartbeat for in-flight tools) never trips the guard. Only genuine silence — no
  message at all for the whole window, which is exactly what happens when the SDK's internal
  tool dispatcher fails before ever starting the tool — trips it. Always `clearTimeout` on
  whichever side of the race wins; never let a timer leak across iterations.
- On a stall: do not await `iterator.return?.()` — an async generator queues `return()` behind
  the still-pending `next()`, so awaiting it would hang the same way. Call it and let it settle
  on its own (`void iterator.return?.().catch(() => {});`), log a clear error, emit the same
  `emitOutput`/`emitSegment({ type: 'error' })` shape the existing non-abort `catch` branch
  uses, and `return 1` — exactly like that branch, so `run()`'s promise still settles normally
  and the existing `streamLoop.run(sdkQuery).then(finish, ...)` wiring in
  `claude-sdk-lane-runner.ts` (unchanged) resolves the lane's in-flight turn.
- Default constant when a caller supplies no value and the feature is engaged:
  `DEFAULT_STALL_TIMEOUT_MS = 300_000` (5 minutes) — shorter than the ~20-minute real
  incident, long enough that no normal turn is silent that long. Exported so tests can override
  it with a small value (e.g. 50 ms) without faking timers.
- `stop_reason` / exit-code mapping question from the first pass is settled by §3a's flag
  swap alone: with `hardenToolCalls` on and no `tool_use` actually emitted,
  `handleFinishReason`'s existing `switch (finishReason)` table already yields `max_tokens` for
  `'length'` and `end_turn` for everything else — no special case needed, because the table was
  already keyed on `finishReason`, only the gate (`hasToolCalls` → `emittedToolUse`) changes.

## 5. Regression tests proving "byte-for-byte when off"

- `response-translator.spec.ts`: keep every existing test passing unmodified (they already
  construct `new OpenAIResponseTranslator(model, requestId)` with no options → `hardenToolCalls`
  false → legacy branch). Add one new test per existing "tool call" scenario, constructed with
  `{ hardenToolCalls: false }` *explicitly*, asserting the event sequence is identical to a
  capture taken before this change (pin the exact SSE strings) — this is the literal "same
  output events for the same input stream when the option is off" proof the user asked for,
  not just "tests still pass".
- `translation-proxy-base.spec.ts` (or a same-directory new spec if none covers
  `handleStreamingResponse`'s error/end paths yet): a fake upstream that errors mid-stream,
  run once with a stub subclass that leaves `hardenToolCallStreaming` unset — assert `res.end()`
  was called with no `message_delta`/`message_stop` written (today's exact behavior, pinned).
  Run again with it set — assert the clean finalize sequence now happens.
- `ptah-cli-stream-loop.service.spec.ts`: new test with `stallTimeoutMs` unset — a never-again
  iterator must NOT resolve within a short test-controlled window (proves the guard is truly
  inert when the option is absent, not just "high timeout"). Existing tests are otherwise
  untouched. A second new test sets a small `stallTimeoutMs` and asserts `run()` resolves with
  exit code `1` and an error segment within that window.
- `claude-sdk-lane-runner` level (or `isLocalOrCustomProxyLaneProvider` unit test, whichever
  existing spec file already covers this runner's construction): assert the helper returns
  `true` for a custom entry with `lane: 'openai'` and for `lm-studio`, and `false` for
  `openrouter`, `sakana`, the OpenCode entries, `ollama`, and a Claude subscription provider id.

## 5b. Revision after independent review (software-architect, agent a31b3f9ca709ccaa8)

Verdict was REVISE. The gating design (§3a/§3c) and the "keep §3b behind the same flag"
call were both confirmed correct. Six concrete defects in §3a/§4/§3b are fixed by this
revision before any code is written:

1. **Stall timer must not fire between turns.** The lane is long-lived; `iterator.next()`
   is meant to stay pending while the mailbox has no new prompt. Arming a 5-minute timer on
   every `next()` call regardless of state would kill an idle custom/LM Studio lane after 5
   quiet minutes. Fix: `PtahCliStreamLoopConfig` gains `isStallGuardActive?: () => boolean`.
   `claude-sdk-lane-runner.ts` passes a callback computing `inFlight.length > 0 && !<a
   tool-approval decision is currently pending>` (see point 2). `run()` only races the
   current `next()` against the timer when both `stallTimeoutMs` is set AND
   `isStallGuardActive()` is true at the moment that `next()` call starts; otherwise it
   awaits `next()` with no timeout, exactly like today.
2. **A pending `canUseTool`/`AskUserQuestion` approval must also suspend the guard** — the
   SDK sends nothing while a human decides, in `ask`/`auto-edit`/`plan` modes
   (`claude-sdk-lane-options.ts`, `resolveClaudeLanePermissionOptions`,
   `canUseTool: permissionHandler.createCallback(...)` at line 387). The implementer must
   check whether `SdkPermissionHandler` already exposes a "decision pending" signal; if not,
   add a minimal counter/flag to it (incremented when `canUseTool`'s promise is created,
   decremented when it settles) and read it from the same `isStallGuardActive` callback in
   point 1. Do not guess this wiring — read `claude-sdk-lane-options.ts` fully first and
   report the exact mechanism found or added.
3. **Do not change the loop shape for everyone.** Keep today's `for await (const msg of
   sdkQuery)` completely untouched as the code path taken whenever `stallTimeoutMs` is
   `undefined` (every non-custom/local lane, byte-for-byte). Only when `stallTimeoutMs` is a
   set, positive number does `run()` take the alternate manual-iterator path with the race.
   Attach `.catch(() => {})` to any abandoned `next()` promise after a stall so a later
   rejection is not unhandled. Never `await iterator.return?.()` — fire it and ignore its
   outcome.
4. **Stop-reason mapping for a failed-only tool call is its own function, not a shared
   switch.** `handleFinishReason`'s existing switch maps `finish_reason: 'tool_calls'` to
   `stop_reason: 'tool_use'` unconditionally (`response-translator.ts`, the `case
   'tool_calls':` arm) — that is exactly the legacy behavior and must stay untouched. The new
   hardened stop-reason selection is a **separate, dedicated function**, not a gate in front
   of the shared switch: `emittedToolUse ? 'tool_use' : (finishReason === 'length' ?
   'max_tokens' : 'end_turn')` — every other `finishReason`, including `'tool_calls'` with no
   real `tool_use` emitted, maps to `'end_turn'`. Add the regression test named in §5 for
   exactly this case.
5. **`finalize()` must set `this.finalized = true` itself.** Today only
   `handleFinishReason` sets that flag; `finalize()`'s own top-of-method guard
   (`if (this.finalized) return []`) relies on it having been set elsewhere. Add
   `this.finalized = true;` at the end of `finalize()` itself. This is unconditional (not
   flag-gated) and provably inert for every existing caller: today `finalize()` is invoked at
   most once per request (from the `[DONE]` sentinel in the `data` handler), so an unexercised
   second call being newly short-circuited changes no observed behavior. It becomes load-bearing
   only once the hardened branch adds extra `finalize()` call sites in §3b.
6. **The trailing-buffer `JSON.parse` in the `end` handler has no try/catch.** Today a
   garbled final chunk throws uncaught inside that event handler for every caller. Per the
   byte-for-byte rule, do not touch the ungated code path's behavior here. Wrap this in a
   try/catch only inside the new hardened branch added by §3b, so a garbled trailing chunk on
   a custom/local lane still reaches `finalize()` instead of throwing; the ungated path keeps
   its current unguarded `JSON.parse` exactly as-is.

**Also adopt the reviewer's structural recommendation for §3a**: do not rename or touch
`handleToolCallDelta`, `flushToolCallBuffers`, `handleFinishReason`, or `finalize`'s existing
bodies at all. Add new, separate `hardened*` methods (e.g. `hardenedHandleToolCallDelta`,
`hardenedFlushToolCallBuffers`, the dedicated stop-reason function from point 4 above), and
add one dispatch branch on `this.hardenToolCalls` at each call site
(`translateChoice`, `finalize`, `handleFinishReason`) that picks the legacy or hardened
method. The legacy methods then have **zero diff**, which is the simplest possible proof of
"byte-for-byte when off".

**Additional test required**: iterate every built-in provider id in the shared
`ANTHROPIC_PROVIDERS` registry (plus a representative custom entry on each lane) through
`isLocalOrCustomProxyLaneProvider`, and assert the `true` set is exactly `{lm-studio}` ∪
{the one custom-entry-on-openai-lane fixture}. This turns "a future provider silently
becomes in-scope" into a failing test instead of a silent change. Also note (not a defect,
a documented fallback): if a custom entry's registry record is not yet loaded when the lane
spawns, the lookup returns `false` and the lane keeps today's unbounded wait — safe
direction to fail in.

## 6. Scope statement for the PR description

- **Changed providers:** user-defined custom entries on the OpenAI lane
  (`provider.custom.entries`, `lane: 'openai'`), and LM Studio.
- **Unchanged providers (verified by regression test, not just by inspection):** OpenRouter,
  Sakana, OpenCode (Zen/Go), Ollama (local and cloud), and every subscription CLI (Claude Code,
  Codex/ChatGPT, Copilot, Cursor, Antigravity/Gemini, Kimi, Grok) and any other first-party API
  path — none of these construct a gated class or resolve `isLocalOrCustomProxyLaneProvider`
  to `true`.
- **Named follow-up (not in this PR):** extend the upstream-error/abrupt-end clean-finalize
  fix to every `TranslationProxyBase` subclass, once this scoped change has shipped.
