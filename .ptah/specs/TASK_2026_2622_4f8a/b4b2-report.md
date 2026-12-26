# Batch B4b-2 Report — Renderer Status, Background State & Stuck Notice

## Files Changed

### Source Files (B4b-2 Write Set)
- `libs/frontend/chat-types/src/lib/chat-types.ts`: Added optional `backgroundWorking`, `stallNotice`, and `generatingStartedAt` fields on `TabState`, plus `isAntigravityProviderId`, `isAntigravityTurnState`, and `isAntigravityGeneratingTab` helpers.
- `libs/frontend/chat-state/src/lib/tab-manager.service.ts`: Updated `applyTurnState` to record `generatingStartedAt` (from `state.timestamp`), `backgroundWorking`, and `stallNotice` only for Antigravity `generating` states, and to clear them on non-generating phases (`awaiting-background`, `sleeping`, `idle`, `failed`), `applyHiddenTurnStateStatus`, `resetTabToFresh`, `applyNewConversationDraft`, `applyNewConversationStreaming`, `rebindTabSession`, and `applyResumingSession`.
- `libs/frontend/chat-streaming/src/lib/turn-state-applier.service.ts`: Injected `BackgroundTaskStore` and added `reconcileGeneratingTiles` so accepted Antigravity revisions populate/clear `BackgroundTaskStore` from `generatingTasks` (and clear on accepted Antigravity terminal revisions), while ignoring stale revisions and never clearing another provider's store on absent `generatingTasks` or empty SDK `backgroundTasks`.
- `libs/frontend/chat/src/lib/utils/turn-facts.utils.ts`: Added `TurnGeneratingStatus`, `TurnElapsedLabelOptions`, `formatTurnStallNotice`, and `formatLiveTurnLabel`; added optional `generatingStatus` on `TurnContext`; updated `turnElapsedLabel` to anchor live elapsed time on `primaryStartTs` ahead of segment/user `startTs` and support `'Working in background'`.
- `libs/frontend/chat/src/lib/components/molecules/turn/turn-disclosure-row.component.ts`: Added `collapsible = input(true)` and made `controlsId = input<string | null>(null)`. When `!collapsible()`, renders a noninteractive `<div role="status">` (no `<button>`, no `aria-controls`, no `aria-expanded`, no chevron) while preserving the pulse dot, static accessible head + `aria-hidden` timer span, and `extraMeta`/`metaTone` warning styling.
- `libs/frontend/chat/src/lib/components/organisms/message-bubble.component.ts` & `.html`: Updated `disclosureLabel` to show on `turn.isFirstAssistant` when `turn.hasActivity || Boolean(turn.generatingStatus)`, passing `[collapsible]="turn()?.hasActivity ?? true"`, `[controlsId]`, `primaryStartTs` from `generatingStatus.startedAt`, `Working` / `Working in background`, and stall warning `extraMeta` / `metaTone` (`Waiting for turn to finish · click Stop to end`, `No updates for 15m · click Stop to end`). Settled text-only turns and non-Antigravity turns remain unchanged.
- `libs/frontend/chat/src/lib/components/organisms/transcript/transcript-turn-contexts.ts`: Added `resolveCurrentAssistantTurn` and updated `TranscriptTurnContexts.compute` to attach `generatingStatus` exclusively to the single current turn (never earlier turns), include `generatingStatus` in `sameContext`, and assign `isFirstAssistant` to index `0` when an assistant record exists before any visible text/children arrive.
- `libs/frontend/chat/src/lib/components/organisms/transcript/chat-transcript.component.ts` & `.html`: Gated `antigravityStatus` / `antigravityPendingStatus` on `isAntigravityGeneratingTab` and `workActive()`, enabled `liveNow` while `antigravityPending()` is active (without reading `liveNow()` inside the clock predicate), narrowed `streamingTurnIds` to `currentTurnId` for Antigravity generating turns so only one current row is live across steers, and rendered the noninteractive `<ptah-turn-disclosure-row>` with `alt="Assistant"` for Antigravity pending gaps while keeping non-Antigravity skeleton markup (`alt="Claude"`) unchanged.

### Spec Files
- `libs/frontend/chat-state/src/lib/tab-manager.intent-mutators.spec.ts`
- `libs/frontend/chat-streaming/src/lib/turn-state-applier.service.spec.ts`
- `libs/frontend/chat/src/lib/utils/turn-facts.utils.spec.ts`
- `libs/frontend/chat/src/lib/components/molecules/turn/turn-disclosure-row.component.spec.ts`
- `libs/frontend/chat/src/lib/components/organisms/message-bubble.component.spec.ts`
- `libs/frontend/chat/src/lib/components/organisms/transcript/transcript-turn-contexts.spec.ts`
- `libs/frontend/chat/src/lib/components/organisms/transcript/chat-transcript.component.spec.ts`

## Behavior Implemented
1. **Antigravity-only generating status:** `isAntigravityProviderId` (`getProviderSessionProfile(providerId) === 'antigravity'`) and `isAntigravityTurnState` / `isAntigravityGeneratingTab` gate all new UI (pending status row, clock, `Working` / `Working in background` labels, `alt="Assistant"`, text-only disclosure row, and stall warnings) to Antigravity chat turns in the `generating` (`streaming`) state. Other providers retain their exact markup, clocks, and disclosure visibility.
2. **One current status row at a time:** `resolveCurrentAssistantTurn` identifies whether the latest non-system message is a `user` prompt/steer awaiting an assistant reply (`hasPendingAssistant: true`, even when earlier assistant trees remain in `streamingMessages`) or an `assistant` message owning `currentTurnId`. Only that one pending row or that one current turn's `isFirstAssistant` bubble renders the Antigravity status row.
3. **Admission-anchored elapsed clock across reloads and steers:** `TabManagerService.applyTurnState` stores `generatingStartedAt = state.timestamp` for Antigravity `generating` revisions (live or reconciled via `SessionLivenessReconcilerService` / `session:status`). `turnElapsedLabel` and `formatLiveTurnLabel` prioritize `generatingStatus.startedAt` ahead of segment/user `startTs`, and `ChatTranscriptComponent` freezes hidden tabs via `workActive()` and reconciles immediately on activation.
4. **Accessible non-announcing live timer:** In `TurnDisclosureRowComponent`, `!collapsible()` renders `<div role="status">` with `[attr.aria-label]="accessibleName()"` containing only the static verb head (`Working` / `Working in background`) and metadata/stall notice, while the ticking `· <elapsed>` span is marked `aria-hidden="true"` so screen readers do not announce every second.

## How Binding Amendments 4 and 5 Are Met
- **Amendment 4 (Restore tiles on reload and guard shared state):**
  - `TurnStateApplier` updates `BackgroundTaskStore` from `event.generatingTasks` (including clearing the session when `generatingTasks: []` arrives) and clears `BackgroundTaskStore` on terminal revisions only when the revision is accepted by `canApplyTurnState` / `acceptSurfaceRevision` and belongs to an Antigravity tab/session.
  - Stale terminal revisions (e.g., `ordered: false` probes or rejected revisions on bound tabs) are dropped before mutating `TabManagerService` or `BackgroundTaskStore`, including on hidden and background-workspace tabs.
  - Non-Antigravity sessions (such as `claude-cli` with `generatingTasks === undefined` and `backgroundTasks: []`) never have their `BackgroundTaskStore` entries cleared by `TurnStateApplier`.
  - `TabManagerService.applyTurnState` and `applyHiddenTurnStateStatus` clear `generatingStartedAt`, `backgroundWorking`, and `stallNotice` on terminal phases and hidden-tab terminal status updates when the revision is accepted.
- **Amendment 5 (Render one current status):**
  - The pending `liveNow` clock, `alt="Assistant"` skeleton header, noninteractive status row, and text-only disclosure row are strictly gated on `isAntigravityGeneratingTab`. Non-Antigravity markup and agent activity (`liveTurnIdsOf` with `turnAgents`) remain unchanged.
  - `generatingStatus.startedAt` (`TabState.generatingStartedAt`) is passed as `primaryStartTs` ahead of `ctx.startTs`.
  - `resolveCurrentAssistantTurn` detects steered user messages with no assistant reply yet even when `streamingCount > 0`, and `TranscriptTurnContexts.compute` attaches `generatingStatus` only to the single current turn so earlier turns (including those with still-running subagents) do not duplicate the status row.

## Verification & Results
All checks ran after the final edit under `node scripts/verify.mjs --exec`:

1. **Focused Jest Suites (`--runInBand --coverage=false --runTestsByPath`):**
   - `libs/frontend/chat-state`: 3 suites, 153 tests passed (`tab-manager.intent-mutators.spec.ts`, `tab-manager.persistence.spec.ts`, `tab-manager.cross-workspace.spec.ts`).
   - `libs/frontend/chat-streaming`: 2 suites, 51 tests passed (`turn-state-applier.service.spec.ts`, `background-task.store.spec.ts`).
   - `libs/frontend/chat`: 8 suites, 160 tests passed (`turn-facts.utils.spec.ts`, `turn-disclosure-row.component.spec.ts`, `message-bubble.component.spec.ts`, `transcript-turn-contexts.spec.ts`, `chat-transcript.component.spec.ts`, `lane-transcript.component.spec.ts`, `background-task-tiles-container.component.spec.ts`, `session-liveness-reconciler.service.spec.ts`).
   - **Total:** 13 test suites passed, 364 tests passed, 0 failures.
2. **TypeScript Library Type-Checks (`npx tsc --noEmit --project <lib>/tsconfig.lib.json`):**
   - `libs/frontend/chat-types/tsconfig.lib.json`: passed (0 errors).
   - `libs/frontend/chat-state/tsconfig.lib.json`: passed (0 errors).
   - `libs/frontend/chat-streaming/tsconfig.lib.json`: passed (0 errors).
   - `libs/frontend/chat/tsconfig.lib.json`: passed (0 errors).
3. **ESLint (`npx eslint` on all 17 changed files):**
   - Passed with 0 errors (9 pre-existing warnings: `max-lines` in `tab-manager.service.ts` and `chat-transcript.component.ts`, and pre-existing non-null/unused-var warnings on untouched lines in spec files).

## Open Risks
- **Angular template type-check and Electron visual check not run in this lane:** Per lane rules (`lane-rules.md` / `CLAUDE.md`), `nx`, `build`, `serve`, `dev`, `e2e`, and `package` targets were not run. `ngc --noEmit` (`typecheck-templates` on `ptah-extension-webview`) and light/dark theme Electron screenshots should be run by the coordinator before merging.
- **Pre-existing `tsconfig.spec.json` errors in `chat-state`:** Running `npx tsc --noEmit --project libs/frontend/chat-state/tsconfig.spec.json` fails on pre-existing lines in `session-identity.spec.ts`, `tab-manager.history-window.spec.ts`, `tab-manager.intent-mutators.spec.ts:100`, `tab-manager.lifecycle.spec.ts`, `tab-manager.persistence.spec.ts`, `tab-restore-sanitize.spec.ts`, and `libs/shared` ES2020 BigInt literals (per `CLAUDE.md`, CI does not run `typecheck-spec` on frontend projects).
- **Skill availability:** The system active-skills list did not have `ui-ux-designer` or `angular-frontend-patterns` loaded by default; workspace files `plugins/ptah-core/skills/ui-ux-designer/SKILL.md` and `plugins/ptah-angular/skills/angular-frontend-patterns/SKILL.md` were read directly instead.
- **Backend dependency:** Live Antigravity `generating` wire fields (`backgroundWorking`, `stallNotice`, `generatingTasks`) depend on batch B4b-1; in these frontend specs, `TurnStateEvent` and `TabState` payloads were constructed directly from the shared contracts.
