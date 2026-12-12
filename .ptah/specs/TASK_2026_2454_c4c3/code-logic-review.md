# Code Logic Review — `TASK_2026_2454_c4c3`

Reviewer: Claude. Implementer: Codex. Scope: the uncommitted diff in `libs/frontend/command-center`, with the whole of `work-state.ts`, `work-projection.ts`, `command-center-projection.source.ts`, `command-overlay.component.ts` and `command-overlay-positioner.ts` read. I also read the consumers `status-context.ts`, `command-scene-renderer.ts`, `scene-layout.ts`, `command-center-page.controller.ts`, the dock and composer Escape handling, `FloatingUIService`, and the `SessionTurnPhase` and `ChatSessionSummary` contracts. I ran no tests and no `verify`.

## Summary

| Metric              | Value          |
| ------------------- | -------------- |
| Overall score       | 6/10           |
| Assessment          | NEEDS_REVISION |
| Blocking issues     | 0              |
| Serious issues      | 1              |
| Moderate issues     | 4              |
| Failure modes found | 6              |

## Five logic questions

### 1. How does this fail silently?

- A persisted-only child takes its state from `session.livePhase`, which is a snapshot of the last `session:list`. The sidebar indicator avoids this by letting the live `SessionLivenessRegistry` win over the row snapshot (`libs/frontend/chat/src/lib/components/atoms/session-organization-chips/session-live-phase-indicator.component.ts:12-16, 125-131`). The Command Center projection source does not do this (`command-center-projection.source.ts:119-123`). A child that finished after the last list refresh stays `running`. The root `idle -> running` rule then also forces the root to `running` (`work-projection.ts:219-225`). Nothing marks the state as stale.
- A persisted-only child with no `livePhase` (not loaded in this host) now maps to `idle` (`command-center-projection.source.ts:119-123`). It used to be `unknown`. A child that failed or was stopped in an earlier run looks the same as a healthy idle one. The renderer's "no live data" cue is gone (finding 2).

### 2. What user action produces unexpected behaviour?

- Hover a plate, then click it. `onLabelPointerDown` calls `close()` (`command-overlay.component.ts:418-421`), which destroys the card. The click then runs `pin()`, which creates a new card. The pinned card has no `invisible` class (`:192`) and no left/top yet, so it renders at the static `position: fixed` spot (the overlay's top-left) until the next rAF and the async `computePosition` finish (finding 4).
- Press Escape while typing in the draft composer, or while narration is capturing, with a card hovered, focused or pinned. The document capture handler dismisses or unpins the card and calls `preventDefault()` (`:460-464`). The composer's own Escape handling still runs, so one key press does two unrelated things (finding 5).
- Right-click or start a drag on a plate. The `pointerdown` sets `dismissedHoverId = id` (`:418-421`) and closes the preview, and no `click` follows. The preview stays suppressed until `pointerleave` (finding 8).

### 3. What input data produces a wrong answer?

- An outcome of `completed` or `failed` on `OwnedChild` replaces a live tab state (`work-projection.ts:137`). If the child was steered again and its tab is `streaming`, the node still shows `completed`. Nobody passes an outcome yet, so this cannot happen today. It is wrong the moment the follow-up wiring lands (finding 3).
- `isActive: true` with no `livePhase` maps to `running` (`command-center-projection.source.ts:121`). In the contract, `isActive` means "in the SDK lifecycle registry" (`libs/shared/src/lib/types/rpc/rpc-session.types.ts:711-713`), not "generating". `executeSessionList` hard-codes `isActive: false` (`session-rpc.handlers.ts:721`). The branch is dead in production, and it would be wrong if it ever fired.
- `lastActivityAt` in the future (clock skew) gives `age < 0`, so `status-context.ts:16` prints `unknown`. This was already so for children. Minor.

### 4. What happens when a dependency fails?

- `FloatingUIService.applyPosition` writes `visibility: visible` on every compute (`floating-ui.service.ts:280-287`). The positioner's `avoidNeighborPlates` re-hides the card in a promise `.then` or in a MutationObserver callback. Both run as microtasks before paint, so I see no visible flash. A rejected compute in `FloatingUIService.update` leaves the card `invisible` and unpositioned, because the class `invisible` is only overridden by inline styles. A hover card then never appears, with no fallback. Rare.
- If rAF never fires (a hidden Electron window), the hover card never shows. Acceptable.

### 5. What is missing that the requirements never mentioned?

- A live source of child state. The liveness registry is the only live signal for persisted-only children (finding 1).
- An outcome source. The follow-up is declared in `decisions.md`, and the PR description must say so.
- A guard that stops the Escape handler from touching IME composition or keys already handled (finding 5).
- A test of the hover-to-click recreation path. The new tests call `labels[0].click()` without a preceding `pointerdown`, so they never exercise it.

## Failure modes

### Stale persisted child "running" drives the root to "running"

- Trigger: a headless child session (no renderer tab) that was `generating` in the last `session:list` snapshot has since finished. `session:list` is reloaded only on events such as `session:metadataChanged`.
- Symptom: the child node and the root node show `running` with a spinner, and the status context says `running`, until the next list reload.
- Evidence: `command-center-projection.source.ts:119-123`; `work-projection.ts:219-225`; the live-registry-first precedent at `session-live-phase-indicator.component.ts:125-131`.
- Current handling: none. Before this diff the state was `unknown` and could never trigger the root rule.
- Recommendation: overlay `SessionLivenessRegistry.statuses()` on the snapshot, as the sidebar does. Otherwise do not let a persisted-only `running` trigger the root override.

### Persisted-only child loses its "no live data" cue

- Trigger: any child with no tab and no `livePhase`.
- Symptom: the child is drawn at full opacity as `idle`, though it may have failed, stopped or completed earlier.
- Evidence: `command-scene-renderer.ts:554-562` dims a child only when `state === 'unknown'` and there is no `tabId`. The source now never produces that combination.
- Current handling: the dimming code is dead for source-built nodes.
- Recommendation: keep `unknown` (or add a flag) when `livePhase` is null, and show `idle` only when the phase is positively known. Otherwise remove the dead cue.

### Outcome overrides a live tab

- Trigger: `OwnedChild.outcome` is terminal while the tab is `streaming`, `awaiting input`, `queued` or `starting`.
- Symptom: a running child shows `completed` or `failed`.
- Evidence: `work-projection.ts:137` (`workStateForChildOutcome(child.outcome) ?? child.state`).
- Current handling: the outcome always wins. This is the specified behaviour, but it is unsafe once an outcome is passed.
- Recommendation: apply the outcome only when the live state is `idle`, `unknown`, `completed` or `cancelled`.

### Pinned card flashes at the wrong place on a mouse click

- Trigger: hover a plate until the preview shows, then click it.
- Symptom: for one or two frames, a visible 256 px card appears at the overlay's top-left, then jumps to its slot.
- Evidence: `command-overlay.component.ts:418-421, 565-571, 192-194`. The class `invisible` is only applied while not pinned, and `pin()` runs after `close()` destroyed the card.
- Current handling: none.
- Recommendation: keep the card `invisible` until the positioner marks it placed (always bind `invisible` and rely on the inline `visibility` the positioner writes). Alternatively, do not close the preview in `onLabelPointerDown` when it is already open for the same node.

### Document-level Escape swallows unrelated Escape presses

- Trigger: the listener is attached on `requestOpen` (before any card shows) and removed only on `close()`. Any Escape press in the document while a card is hovered, focused or pinned triggers it.
- Symptom: `preventDefault()` on every Escape, including IME composition (`keyCode 229` or `isComposing`) and composer or dock handling. Both the overlay and the composer or dock act on the same key press.
- Evidence: `command-overlay.component.ts:460-464, 466-475`; `command-draft-composer.component.ts:194-200`; `command-dock.component.ts:411-415`.
- Current handling: no `isComposing`, `defaultPrevented` or "card is shown" guard.
- Recommendation: return early when `event.isComposing`, `event.defaultPrevented`, or when no card is active or pinned. Call `preventDefault()` only when a card was actually dismissed.

### Per-frame rect reads while a card is open

- Trigger: the card is open while the scene animates plate transforms.
- Symptom: every animated frame runs `getBoundingClientRect()` for the anchor and every visible neighbour to build the cache key, even if nothing moved.
- Evidence: `command-overlay-positioner.ts:104-111`.
- Current handling: the key short-circuits `computePosition`, but not the layout reads.
- Recommendation: acceptable for the plate count (at most 23). Revisit if plates grow.

## Blocking issues

None.

## Serious issues

### 1. Stale `livePhase` snapshot marks children and the root as running

- File: `libs/frontend/command-center/src/lib/components/command-center-projection.source.ts:119-123` (feeds `work-projection.ts:219-225`)
- Scenario: a persisted-only child was `generating` at the last `session:list` and has since gone idle. It stays `running` until a reload, and the root node is forced `running` with it.
- Impact: a wrong live status on the canvas, in the status context sent to the model, and in the running counts (`command-center-page.component.ts:184`). The old `unknown` could not cause this.
- Fix: map from `SessionLivenessRegistry.statuses().get(session.id)` first and fall back to `livePhase`, as the sidebar indicator does. Or exclude persisted-only nodes from the root-running rule. Add a spec where the registry says `idle` and the snapshot says `generating`.

## Moderate and minor issues

2. Moderate. `command-center-projection.source.ts:119-123` with `command-scene-renderer.ts:554-562`: persisted-only children can no longer be `unknown`, so the 0.52-alpha dimming for them is dead, and a not-loaded child reads as `idle`. Fix: keep `unknown` when `livePhase` is null (see Failure modes).
3. Moderate. `work-projection.ts:137, 148-149`: a terminal outcome wins over a live non-terminal tab state. Latent until the outcome is wired. Fix: only apply it over `idle`, `unknown`, `completed` or `cancelled`, and add a spec with `streaming` plus `completed`.
4. Moderate. `command-overlay.component.ts:418-421, 192-194, 565-571`: the pinned card is created without `invisible` and without coordinates after the pointerdown-close, so it flashes at the overlay origin. Fix: always bind `invisible` and let the positioner's inline `visibility` reveal it. Add a test that does `pointerdown` then `click` on a plate whose preview is open, and asserts the card is not visible before the positioner runs.
5. Moderate. `command-overlay.component.ts:460-464`: Escape `preventDefault()` has no `isComposing`, `defaultPrevented` or card-shown guard, and it fires together with the composer and dock Escape handling. Fix as in Failure modes.
6. Minor. `command-center-projection.source.ts:121`: the `isActive ? 'running'` branch is dead (the list handler returns `isActive: false`) and misnamed (it means "registered", not "generating"). The spec's `active` row asserts a case production never produces. Fix: drop the branch or the spec row, or document it.
7. Minor. `command-center-page.controller.ts:135-145`: the no-`rootSessionId` fallback root node has no `updatedAt`, so the status context still prints `unknown` for its age. Fix: pass `root.lastActivityAt` there.
8. Minor. `command-overlay.component.ts:418-421`: `onLabelPointerDown` does not check `event.button` or `isPrimary`. A right-click or drag leaves `dismissedHoverId` set until `pointerleave`. Fix: ignore non-primary buttons.
9. Minor. `command-overlay.component.ts:86-90`: `aria-expanded` is `'true'` or absent, and the plate also carries `aria-pressed`. Prefer `'false'` when the node has a card that is not open, or drop one of the two. Optional.
10. Minor test coverage: `command-overlay.component.spec.ts` ("keeps details interactive...", "leaves only plates interactive...") never covers a plate click while that plate's own preview is open (finding 4). `work-projection.spec.ts` has no case where a live tab and an outcome conflict.

## Data flow

1. Tab or session store -> `CommandCenterProjectionSource.input`. Root: `rootUpdatedAt` from `rootTab.lastActivityAt` is OK. The controller then overrides `rootTabStatus` from the same tab, which is consistent. Child tabs: `workStateForStatus` now maps `loaded` and `sleeping` to `idle`, which is OK. Persisted children: state from `livePhase` or `isActive`. GAP: stale snapshot (finding 1) and `unknown` lost (finding 2).
2. `projectOwnedWork`: outcome hook then `child.state`. GAP: the outcome overrides a live tab (finding 3). Dedupe by canonical session id is unchanged. The persisted entry is dropped when a live tab shares its session id, so a persisted `idle` cannot replace a live tab. OK.
3. Root rule (`work-projection.ts:219-225`): an `idle` root becomes `running` when a work node is `running` or `starting`. `idle` children do not trigger it. OK for tabs. GAP for persisted nodes.
4. Consumers: `buildStatusContext` now gets a real root age (OK). `scene-layout` priority treats `idle` as normal priority (2) and keeps `completed` last (3), so finished child turns no longer count as overflow-completed. This matches the intent. The status-colour mapping handles `idle` (`command-state-icon.ts`). OK.
5. Overlay: plate events -> `requestOpen` / `pin` -> `activate` -> positioner -> inline `visibility`. GAPs: the recreate flash (finding 4) and Escape handling (finding 5).
6. Listeners: `listenForDismissal` is idempotent (same function references, capture). `removeDismissListeners` runs on `close()`, on `cancelOpen` when nothing is active, on the open-timer miss, and on destroy. I found no leak path.

## Requirements fulfilment

| Requirement                                                   | Status   | Gap                                                          |
| ------------------------------------------------------------- | -------- | ------------------------------------------------------------ |
| Root age no longer `unknown`                                  | COMPLETE | The no-session fallback root still has no `updatedAt` (7)    |
| `loaded` / `sleeping` -> `idle`                               | COMPLETE | None                                                         |
| Persisted children derived from `livePhase` / `isActive`      | PARTIAL  | Stale snapshot (1); the `unknown` cue lost (2)               |
| Outcome hook (pure model)                                     | PARTIAL  | The outcome overrides live non-terminal state (3)            |
| Hover card is non-interactive; bridge removed                 | COMPLETE | None                                                         |
| Click, Enter or Space pin an interactive, dismissible card    | PARTIAL  | The pointerdown-close then re-pin flash (4)                  |
| Esc and background pointerdown dismiss; plate click still pins | PARTIAL  | The plate pointerdown correctly skips dismissal; Escape guard (5) |
| Positioner avoids neighbour plates; the pinned card is never hidden | COMPLETE | None |
| Focus on a plate shows the tooltip with `aria-describedby`    | COMPLETE | None                                                         |

Implicit requirements not addressed: live-registry precedence for child state; an IME and handled-key guard for the global Escape handler.

## Edge cases

| Case                                                 | Handled | How                                                          | Concern                                   |
| ---------------------------------------------------- | ------- | ------------------------------------------------------------ | ----------------------------------------- |
| Live tab and persisted entry share a session id      | YES     | The persisted entry is filtered by `childBySession`          | None                                      |
| Persisted entry with no `livePhase`                  | PARTIAL | Mapped to `idle`                                             | Not distinguishable from known-idle (2)   |
| Plate click while another card is pinned             | YES     | The pointerdown skips dismissal; `pin(B)` runs               | None                                      |
| Click inside the pinned card                         | YES     | `cardRef.contains(target)` returns early                     | None                                      |
| Listener lifetime across hover, pin, unpin and destroy | YES   | Idempotent add; removed in `close()` and `onDestroy`         | None                                      |
| Crowded scene, no free spot for the hover card       | YES     | Hidden inline; a pin shows it at the least-overlap spot      | The hover card never shows there; deliberate |
| Pinned card before the first position                | NO      | No `invisible` class when pinned                             | Flash (4)                                 |
| Focus then Esc on a plate                            | YES     | The card closes, focus is kept                               | None                                      |
| Reduced motion                                       | YES     | The transition class is dropped                              | None                                      |

## Verdict

- Recommendation: REVISE
- Confidence: MEDIUM-HIGH (static read; the stale-snapshot refresh cadence is inferred from `session:metadataChanged -> loadSessions`)
- Top risk: a stale `livePhase: 'generating'` snapshot now reports persisted children, and through the root rule the root node, as running.
- What a robust implementation would add: the live-registry overlay for persisted child state; keep `unknown` for children with no live data; apply outcomes only over non-live states; keep the pinned card `invisible` until positioned; guard the Escape handler against IME composition and already-handled keys; a spec for the hover-then-click path.

Verdict: REVISE
