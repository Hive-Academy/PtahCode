# Code Logic Review — `TASK_2026_2423_5bba`

Verdict: REVISE
Review family: antigravity (implementer: claude subagents)

## Summary

| Metric              | Value          |
| ------------------- | -------------- |
| Overall score       | 6/10           |
| Assessment          | NEEDS_REVISION |
| Blocking issues     | 0              |
| Serious issues      | 2              |
| Moderate issues     | 0              |
| Minor issues        | 3              |
| Failure modes found | 2              |

Score rationale: The core removal of `LaneBudgetGuard`, its replacement with `LaneToolCallCounter`, the settings-tolerance contract, legacy `repeat-call` compatibility, and the Context Management UI/store updates are sound (keeping the score above 3–4). Two Serious defects separate this from 7–8: (1) `hostStopLine()` in a file touched by this diff still labels live `usage-limit`, `auth`, `session-mismatch`, and `host-restart` exits as `"Stopped by Ptah: repeated the same call"`, and (2) an Electron E2E test in `apps/ptah-electron-e2e` still asserts visibility of the deleted `settings-section-lane-guards` and `lane-guards-repeat` elements.

## Findings

1. **[Serious] `hostStopLine()` still emits `"Stopped by Ptah: repeated the same call"` for live non-budget `stopReason`s (`usage-limit`, `auth`, `session-mismatch`, `host-restart`)**
   - **Location:** `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-envelope.ts:40-51` (consumed at `lane-completion-envelope.ts:109-112`)
   - **Problem:** `AgentProcessManager.handleExit` stamps `stopReason: 'usage-limit' | 'auth' | 'session-mismatch'` (`agent-process-manager.service.ts:4309-4312`), and `LaneCompletionNotifier.buildSignal` copies `info.stopReason` onto `LaneCompletionSignal` (`lane-completion-notifier.service.ts:1287`). When `buildLaneCompletionEnvelope` formats that signal, `hostStopLine()` checks only `isAgentBudgetStop(signal)` (`'budget' | 'telemetry-unavailable' | 'duration'`) and falls through unconditionally to `Stopped by Ptah: repeated the same call (N tool calls). The caller did not stop it.` It also suppresses the `Tool calls: N.` line (`lane-completion-envelope.ts:110-112`). This diff edited `hostStopLine`'s JSDoc (`lane-completion-envelope.ts:36-38`) to claim it decodes legacy repeat-call stops written only by older builds, yet every live quota/auth/session-mismatch failure still reports a repeat-call guard stop to the parent orchestrator.
   - **Suggested fix:** Return `undefined` from `hostStopLine()` when `signal.stopReason !== 'repeat-call'` (after the `isAgentBudgetStop(signal)` branch), leaving legacy `repeat-call` signals rendering unchanged and letting live `'usage-limit'`, `'auth'`, `'session-mismatch'`, and `'host-restart'` envelopes fall through to `Tool calls: N.`. Add a regression test in `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-envelope.spec.ts` asserting those stop reasons never contain `repeated the same call`.

2. **[Serious] Electron design-preview E2E gate still asserts visibility and captures removed Lane guards DOM**
   - **Location:** `apps/ptah-electron-e2e/src/design-preview/settings-field-info.shot.ts:281-283, 298, 308, 314`
   - **Problem:** `LaneGuardsSettingsComponent` and its template entry `<ptah-lane-guards-settings />` were deleted, removing `[data-testid="settings-section-lane-guards"]` and `[data-testid="lane-guards-repeat"]` from the Context Management tab. `settings-field-info.shot.ts` was missed (the B2 search did not include `apps/ptah-electron-e2e`) and unconditionally runs `await expect(page.getByTestId('lane-guards-repeat')).toBeVisible()`, clips around `[budget, guards]`, and opens the info popover on `lane-guards-repeat`, causing the Electron Playwright test to fail on every run.
   - **Suggested fix:** Remove `guards`, `guardField`, the `lane-guards-repeat` visibility assertion, the `guards` element from `clipAround(page, [budget])`, and the `['guards', guardField, guards]` iteration in `apps/ptah-electron-e2e/src/design-preview/settings-field-info.shot.ts`, and update its comments on lines 2, 275, and 304.

3. **[Minor] `agent-lanes` skill text misstates that inactivity `timeout` stops a lane**
   - **Location:** `.claude/skills/agent-lanes/SKILL.md:303` and `plugins/ptah-core/skills/agent-lanes/SKILL.md:300`
   - **Problem:** The edited bullet says `"Only the inactivity timeout still stops a lane. Ptah no longer stops a lane for repeated tool calls."` In `agent-process-manager.service.ts:4022-4049`, `handleTimeout` asks for a handoff at `W` and pauses (tool-gates) the lane at `2W`; it never kills or marks the lane `timeout`.
   - **Suggested fix:** Reword both skill files to state that the inactivity watchdog asks for a handoff and then pauses new tool calls on a silent lane rather than stopping/killing it.

4. **[Minor] `LaneCompletionNotifier.buildSignal` attaches legacy `repeatedCalls` for any truthy `stopReason`**
   - **Location:** `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts:1312-1314`
   - **Problem:** `...(info.stopReason && context.repeatedCalls ? { repeatedCalls: context.repeatedCalls } : {})` checks only that `info.stopReason` is truthy rather than `info.stopReason === 'repeat-call'`. No live caller passes `context.repeatedCalls`, so there is no current defect, but tightening the condition keeps legacy repeat-call data isolated from provider stop reasons.
   - **Suggested fix:** Narrow the guard to `info.stopReason === 'repeat-call' && context.repeatedCalls`.

5. **[Minor] Continuation reset and stop/release counter telemetry are only partially exercised in `agent-process-manager.guard.spec.ts`**
   - **Location:** `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.guard.spec.ts:248-271`
   - **Problem:** `gives a new caller task a fresh call count` inspects private `laneCounters.get(agentId)?.toolCallCount` mid-turn rather than finishing the continued turn and asserting `signal.mock.calls[1][1].toolCalls === 1`, and no test verifies that `stop()` or `releaseSubprocess()` on a continuation-capable lane releases the counter while preserving `toolCalls` on the signal.
   - **Suggested fix:** Finish turn 2 in that test and assert `signal.mock.calls[1][1].toolCalls === 1`, and add a test that `stop()` on a running lane releases `laneCounters` and passes `toolCalls` in the completion signal context.

## Five logic questions

### 1. How does this fail silently?
- When a live lane exits with `stopReason: 'usage-limit'`, `'auth'`, or `'session-mismatch'`, `buildLaneCompletionEnvelope` succeeds without error but emits `"Stopped by Ptah: repeated the same call (N tool calls). The caller did not stop it."` (`libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-envelope.ts:40-51`) instead of `Tool calls: N.`. A parent LLM reading that envelope can misdiagnose a quota or auth failure as a tool-call loop.
- No silent failure was found on the settings load/import/RPC paths: `PtahFileSettingsManager.loadSync()` (`libs/backend/platform-core/src/file-settings-manager.ts:718-724`) flattens arbitrary JSON keys without allowlist rejection, `SettingsImportService` (`libs/backend/agent-sdk/src/lib/settings-import.service.ts:105-113`) skips config keys with an explicit `skipped` entry, and `agent:setConfig` (`libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts:950-1050`) ignores unknown fields without writing them.

### 2. What user action produces unexpected behaviour?
- Running the Electron design-preview field-info Playwright check (`apps/ptah-electron-e2e/src/design-preview/settings-field-info.shot.ts:281-319`) against the Context Management tab fails immediately when asserting visibility of `lane-guards-repeat`.
- In the live Electron Settings UI (`libs/frontend/chat/src/lib/settings/ptah-ai/orchestration-settings.component.ts` and `context-overview.store.ts`), opening Context Management with 5 overview segments works cleanly: `PtahInstrumentBandComponent` binds `--ptah-band-columns` dynamically (`libs/frontend/ui/src/lib/patterns/instrument-band/instrument-band.component.ts:55`) and stacks into 1 column below 760 px (`:118-127`).

### 3. What input data produces a wrong answer?
- Any `LaneCompletionSignal` carrying `stopReason: 'usage-limit' | 'auth' | 'session-mismatch' | 'host-restart'` fed into `buildLaneCompletionEnvelope()` produces the wrong stop explanation `"Stopped by Ptah: repeated the same call..."` (`libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-envelope.ts:44-50`).
- For `LaneToolCallCounter` (`libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-tool-call-counter.ts:48-67`), `tool-call` segments always increment and record `toolCallId`, `command` segments increment only on unseen non-empty `toolCallId`, and non-tool segments (`text`, `tool-result`, `thinking`) are ignored — matching the previous `LaneBudgetGuard` counting logic.

### 4. What happens when a dependency fails?
- If `settings:get` fails or rejects in `ContextOverviewStore.reload()` (`libs/frontend/chat/src/lib/settings/ptah-ai/context-overview.store.ts:123-141, 154-221`), each affected segment (`session-budget`+`limits`, `routing`, `close-rotation`) catches the error and renders `Unavailable` with `tone: 'warn'`, and `finally { done(); }` always releases the `PendingTasks` token.
- If `agent:setConfig` receives an existing settings file with `agentOrchestration.laneRepeatCallStopAt` or a legacy client payload `{ laneRepeatCallStopAt: 1 }`, it does not throw or corrupt other settings; `settings:set` rejects unknown keys outside `FILE_BASED_SETTINGS_KEYS` cleanly.
- If a lane exits via `sdkHandle.done` rejection, `stop()`, `releaseSubprocess()`, or `disposeAll()`, `releaseLaneCounter` / `laneCounters.clear()` cleans up the counter without leaking memory.

### 5. What is missing that the requirements never mentioned?
- `apps/ptah-electron-e2e/src/design-preview/settings-field-info.shot.ts` was outside the frontend implementer's search scope and still depends on `settings-section-lane-guards` and `lane-guards-repeat`.
- `hostStopLine()` in `lane-completion-envelope.ts` never checked `signal.stopReason === 'repeat-call'`, which becomes a glaring contradiction once `repeat-call` is legacy-only and live provider `stopReason`s remain active.
- Note (non-defect): `tools/mcp-bench/baseline/gate-baseline.json` and `tools/mcp-bench/questions/7910f34cf/relevance.json` reference `lane-budget-guard.ts` as historical benchmark fixtures, and `docs/design-system/settings/prototype/settings-prototype.html` is a static prototype; leaving those untouched is acceptable.

## Failure modes

### Misleading repeat-call stop text on live provider exits
- **Trigger:** A live lane fails with `stopReason: 'usage-limit'`, `'auth'`, or `'session-mismatch'` (or a restored record carries `'host-restart'`).
- **Symptom:** The `<agent-lane-completed>` envelope tells the parent `Stopped by Ptah: repeated the same call (N tool calls). The caller did not stop it.` and omits `Tool calls: N.`.
- **Evidence:** `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-envelope.ts:40-51, 109-112`, `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:4309-4312`, `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts:1287, 1400`.
- **Current handling:** `hostStopLine` checks only `isAgentBudgetStop(signal)` and falls through to repeat-call wording for all other `stopReason` values.
- **Recommendation:** Restrict the repeat-call branch to `signal.stopReason === 'repeat-call'` and return `undefined` for non-budget, non-repeat-call stop reasons.

### Broken Electron field-info design-preview test
- **Trigger:** Running `settings-field-info.shot.ts` against the Electron app.
- **Symptom:** Playwright fails waiting for `[data-testid="lane-guards-repeat"]` to be visible (and would also throw in `clipAround` on missing `settings-section-lane-guards`).
- **Evidence:** `apps/ptah-electron-e2e/src/design-preview/settings-field-info.shot.ts:281-283, 298, 308, 314`.
- **Current handling:** None — the test still expects the deleted component.
- **Recommendation:** Remove the Lane guards assertions and capture targets from `settings-field-info.shot.ts`.

## Data flow

1. **Segment stream → tool-call telemetry:** `sdkHandle.onSegment` (`agent-process-manager.service.ts:2193`) → `countLaneToolCall` (`:2329`, guards `status === 'running'`) → `LaneToolCallCounter.observe` (`lane-tool-call-counter.ts:32`, deduplicates `tool-call` + `command` by `toolCallId`, bounded at 512) → **OK**.
2. **Turn end / release → completion signal:**
   - Non-continuation lane: `handleExit` (`agent-process-manager.service.ts:4262`) calls `releaseLaneCounter` (copies `counter.toolCallCount` to `tracked.guardToolCalls`, deletes map entry) → `signalLaneCompletion` (`:4779-4781`) reads `laneCounters.get(id)?.toolCallCount ?? tracked.guardToolCalls` → `LaneCompletionNotifier.signal` → **OK**.
   - Continuation-capable lane: `handleExit` retains counter → `signalLaneCompletion` reads live `laneCounters.get(id)?.toolCallCount` → `continueConversation` (`:3576-3577`) resets counter and clears `tracked.guardToolCalls` → `stop()` (`:3736`), `releaseSubprocess()` (`:4190`), or `disposeAll()` (`:3827`) releases/clears counter → **OK**.
3. **Completion signal → parent envelope:** `LaneCompletionNotifier.buildSignal` (`lane-completion-notifier.service.ts:1287`) → `buildLaneCompletionEnvelope` (`lane-completion-envelope.ts:109`) → `hostStopLine` (`:40-51`) → **GAP (Finding 1)**: non-budget `stopReason`s (`usage-limit`, `auth`, `session-mismatch`, `host-restart`) falsely emit repeat-call text.
4. **Budget & inactivity notices → admission / tool gate:** `LaneBudgetTelemetry` (`agent-process-manager.service.ts:590`, source `'budget'`) and `handleTimeout` (`:4046`, source `'inactivity'`) → `publishLaneNotice` (`:680`) → `announceLaneNotice` (`tracked-agent.ts:220`) → `laneToolGateFor` (`:744`) / `laneNoticeParentText` (`:757`); cleared by `recordInactivityActivity` (`:3980`) and `handleExit` (`:4424`) → **OK** (no `'repeat'` producer or gate remains).
5. **Settings file / export / RPC:** `~/.ptah/settings.json` with legacy `agentOrchestration.laneRepeatCallStopAt` → `PtahFileSettingsManager.loadSync` (`file-settings-manager.ts:718-724`) flattens without rejecting; `SettingsExportService` (`KNOWN_CONFIG_KEYS`) omits it; `SettingsImportService` (`settings-import.service.ts:105-113`) skips all config keys; `agent:getConfig` omits it; `agent:setConfig` ignores extra `laneRepeatCallStopAt` without writing → **OK**.
6. **Frontend Context Management overview:** `OrchestrationSettingsComponent.ngOnInit` → `ContextOverviewStore.reload` (`context-overview.store.ts:123-141`) → `Promise.all([readBudget(), readToggle('routing', ...), readToggle('close-rotation', ...)])` → `values.set([budget[0], routing, rotation, budget[1]])` → `segments()` returns 5 segments (`prompt-cache`, `session-budget`, `routing`, `close-rotation`, `limits`) → `PtahInstrumentBandComponent` → **OK** in app; **GAP (Finding 2)** in `settings-field-info.shot.ts`.

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| 1. No repeat-call ask/pause/tool-gate; budget & inactivity monitors unchanged | PARTIAL | No ask/pause/gate exists, and budget/inactivity monitors are intact, but `hostStopLine` (`lane-completion-envelope.ts:40-51`) still emits repeat-call stop text for live `usage-limit`/`auth`/`session-mismatch` exits. |
| 2. Tool-call count reaches `signalLaneCompletion`, all release/exit paths run, `continueConversation` resets | COMPLETE | None (minor test-coverage note in Finding 5). |
| 3. Legacy read compatibility for `stopReason: 'repeat-call'` and `repeatedCalls` | COMPLETE | Shared unions, `formatAgentActionReason`, envelope snapshot, and `laneGuardStopText` remain intact. |
| 4. Settings removal does not break loading existing settings file or old export | COMPLETE | Verified across `PtahFileSettingsManager`, `SettingsExportService`, `SettingsImportService`, `agent:getConfig`/`setConfig`, and `SCOPED_SETTING_KEYS`. |
| 5. Frontend removal leaves no broken tuple, index, or template | PARTIAL | App code and unit tests are clean, but `apps/ptah-electron-e2e/src/design-preview/settings-field-info.shot.ts` still asserts deleted test IDs. |
| 6. No broken callers of removed exports across repo (`apps/`, `platform-cli`, `cli-engine`) | PARTIAL | No TS/compile callers remain; one E2E Playwright DOM caller remains (Finding 2). |

Implicit requirements not addressed: E2E/design-preview Playwright script cleanup (`settings-field-info.shot.ts`) and isolating `hostStopLine()`'s legacy repeat-call text from live provider `stopReason`s.

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Live lane exits with `stopReason: 'usage-limit' \| 'auth' \| 'session-mismatch'` | NO | `hostStopLine` falls through to repeat-call text | Finding 1 (Serious) |
| Legacy persisted lane with `stopReason: 'repeat-call'` and `repeatedCalls` | YES | Union members, `laneGuardStopText`, and `hostStopLine` preserve parsing/rendering | None once Finding 1 guards on `'repeat-call'` |
| `settings.json` still contains `agentOrchestration.laneRepeatCallStopAt` | YES | `PtahFileSettingsManager.loadSync` flattens without rejecting; tested in `file-settings-manager.spec.ts:277` | None |
| Legacy `agent:setConfig({ laneRepeatCallStopAt: 1 })` | YES | Ignored at runtime; returns `{ success: true }` and writes nothing (`agent-rpc.handlers.set-config.spec.ts:657`) | None |
| `command` segment matching prior `tool-call` `toolCallId` (Codex) vs `command`-only (OpenCode) | YES | `LaneToolCallCounter.isNewCall` deduplicates by `countedIds` (bounded to 512) | None |
| Continuation-capable lane across multiple turns then idle release / stop | YES | `handleExit` keeps counter, `continueConversation` resets it, `stop`/`releaseSubprocess`/`disposeAll` drop it | Minor test coverage gap (Finding 5) |
| Context overview with 5 segments in narrow (<760 px) and wide viewports | YES | `PtahInstrumentBandComponent` uses `grid-cols-1` below 760 px and `repeat(5, minmax(0, 1fr))` above | None |

## Verification evidence

- Ran focused Jest suite in this worktree:
  `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-tool-call-counter.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.guard.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-envelope.spec.ts`
  Result: PASS — 3 suites, 29 tests, 1 snapshot passed.
- `ptah_get_diagnostics` timed out after 45 s (TypeScript project check still running in background); implementer reports B1/B2 recorded passing scoped lint, typecheck, related Jest suites, and `typecheck-templates`.

## Verdict

- Recommendation: REVISE
- Confidence: HIGH
- Top risk: Live lanes failing with `usage-limit`, `auth`, or `session-mismatch` still emit `"Stopped by Ptah: repeated the same call"` in their completion envelopes, and the Electron design-preview E2E test `settings-field-info.shot.ts` will fail unconditionally on the deleted Lane guards selectors.
- What a robust implementation would add:
  1. Guard `hostStopLine()` (`lane-completion-envelope.ts:40-51`) on `signal.stopReason === 'repeat-call'` and add a test covering `usage-limit`, `auth`, `session-mismatch`, and `host-restart`.
  2. Remove the deleted Lane guards selectors/assertions from `apps/ptah-electron-e2e/src/design-preview/settings-field-info.shot.ts`.
  3. Tighten `lane-completion-notifier.service.ts:1312` to `info.stopReason === 'repeat-call'`, update the inactivity wording in both `agent-lanes/SKILL.md` files, and complete the turn-2 / `stop()` assertions in `agent-process-manager.guard.spec.ts`.
