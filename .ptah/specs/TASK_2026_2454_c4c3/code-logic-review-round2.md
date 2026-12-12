# Code Logic Review, Round 2 — `TASK_2026_2454_c4c3`

Reviewer: Claude. Implementer: Codex. Scope: the uncommitted fix-round diff in `libs/frontend/command-center`. I read these in full: `command-overlay.component.ts`, `command-overlay-positioner.ts`, `command-center-projection.source.ts` and `work-projection.ts`. I also read the diff of `work-state.ts`, `FloatingUIService.position/applyPosition`, `SessionLivenessRegistry` (keying and aliases), the composer and dock Escape code, and the caller in `command-center-page.controller.ts:147-154`.

I ran 5 specs with the focused jest command: overlay, projection source, work-projection, work-state and status-context. All 116 tests pass. The TypeScript diagnostics show no error in the two changed component and source files. The errors in sibling spec files are not caused by this change.

## Verification of the round-1 fixes

1. **Serious (stale `livePhase`): resolved.**
   - `command-center-projection.source.ts:123-136` reads `this.liveness.statuses().get(session.id)` first. The `SessionLivenessRegistry` wins over `session.livePhase`, as it does in the sidebar indicator. It falls back to `workStateForTurnPhase(livePhase)`, and then to `idle`.
   - The registry is keyed by the canonical session id. `session.id` is the real SDK id, so the lookup is correct. A tab id is not used here. A placeholder id is folded into the real id by `rekey()`.
   - `workStateForLiveness` covers all four `LivenessStatus` values.
   - The dead `isActive` branch is gone.
   - `input()` runs inside the `computed` at `command-center-page.controller.ts:147`, so a registry change re-projects.
   - The root `idle -> running` rule at `work-projection.ts:233-239` is still correct. It fires only when the root is `idle` and a child or agent is `running` or `starting`. A root that awaits input is not overridden. A persisted child now carries a live state, so the rule can fire for it. That is intended.
2. **Terminal outcome: resolved.** `childWorkState` at `work-projection.ts:81-94` applies the outcome only to `idle`, `unknown`, `completed` and `cancelled`. A live `running`, `starting`, `streaming` or `awaiting input` state is kept. Both the tab-child path (`:152`) and the persisted path (`:163`) use it. `failed` is never overwritten.
3. **Overlay: resolved.**
   - The card has a static `invisible` class (`command-overlay.component.ts:191`). The pinned and hover paths both stay hidden until the positioner writes inline `visibility`.
   - `avoidNeighborPlates` sets `visible` when `bestArea === 0 || this.pinned()` (`positioner.ts:177-180`). A pinned card therefore always becomes visible. `candidates[0]` always yields a finite area, so `bestLeft` and `bestTop` are always assigned. A hover card with a free spot becomes visible. A hover card with no free spot stays hidden, which is the intended design.
   - `onLabelPointerDown` ignores non-primary buttons and non-primary pointers. It no longer closes an already open preview of the same node (`:417-422`). The click then runs `pin()`. `activate()` does not stop the positioner, because the node is the same. The `pinned()` change alters the position key (`positioner.ts:106`), which forces a recompute. A hidden crowded preview is therefore revealed on pin.
   - The Escape guards cover `isComposing`, `keyCode 229`, `defaultPrevented`, and "nothing open, pinned or pending". `preventDefault` is called only after a real dismissal (`:461-471`).
   - No listener leaks. `addEventListener` with the same function reference and capture flag is idempotent. `removeDismissListeners` runs in `close()`, in `cancelOpen()` when no card is active, in the open-timer branch that finds the node not previewed, and in `onDestroy`. The `pin()`, `unpin()` and `closeCard()` paths all end in `close()`. The MutationObserver is disconnected in `stop()`, which `close()` and `destroy()` both call.

## Defects

1. **Moderate** — `command-overlay.component.ts:480-486` (`activate`) and `command-overlay-positioner.ts:32-40` (`stop`). A card that switches node shows the new content at the old node's slot for one frame.
   - The `@if (activeNode(); as node)` view and the `#card` element are reused when the active node changes. The existing spec at `command-overlay.component.spec.ts:584-604` asserts the same element.
   - `stop()` only resets the cached anchor and key. It leaves the inline `left`, `top` and `visibility: visible` of the previous placement. Hover from plate A to plate B, or click plate B while A is pinned, renders B's content at A's coordinates until the rAF, the async compute and `avoidNeighborPlates` finish.
   - This is the same "wrong-place flash" that the round-1 pinned-card fix targets, in the card-reuse case.
   - It already existed before this diff, so it does not block approval.
   - Fix: in `activate()`, when the id changes and `this.cardRef()` exists, set `card.nativeElement.style.visibility = 'hidden'` before `_activeNodeId.set(id)`. Or have `CommandOverlayPositioner.stop()` hide the current card.
2. **Minor** — `command-overlay-positioner.ts:115-125`. `void this.floating.position(...).then(...)` has no rejection handler.
   - A rejected `computePosition` is an unhandled rejection. The card stays `invisible` because `command-overlay.component.ts:191` is now static. A pinned card then never appears, whereas a hidden hover card is only a missing tooltip. A rejection is rare.
   - Fix: add `.catch(() => { if (this.pinned() && this.activeId() === id) card.style.visibility = 'visible'; })`. Or call `avoidNeighborPlates` from the catch.
3. **Minor** — `command-draft-composer.component.ts:194-200` against `command-overlay.component.ts:461-471`. A keypress still does two things.
   - The overlay handler runs in the capture phase. It calls `preventDefault()` only when a card is hovered, pinned or pending. The composer's `(keydown.escape)` then runs anyway and does not check `defaultPrevented`.
   - With a card open and the composer focused, one Escape press dismisses the card and also collapses the field.
   - The guard round fixed the idle case. This residual remains when a card is open.
   - Fix: in `onEscape`, `return` first when `event.defaultPrevented`. This makes the card dismissal win and leaves the field intact for the next press.
4. **Minor** — `command-center-projection.source.ts:132-134`. A persisted-only child with neither a registry entry nor a `livePhase` maps to `idle`, not `unknown`.
   - A child that failed or stopped in an earlier run is drawn as healthy. This is carried over from round-1 finding 2. The renderer's no-live-data dimming for `unknown` with no `tabId` (`command-scene-renderer.ts:554-562`) is still dead for source-built nodes.
   - If this was a deliberate decision to match the sidebar, record it in `decisions.md`. Otherwise keep `unknown` when there is no signal, and use `idle` only for a positive `idle` or `sleeping` phase.
5. **Minor** — `command-center-projection.source.ts:129-134`. When the registry has no entry for a session this renderer never streamed, the stale `livePhase` snapshot still decides the state. A stale `generating` can still push the root to `running`. This is the same fallback as the sidebar and cannot be fixed in the renderer. It is noted only so the limit is visible.

No Blocking or Serious defect remains.

Verdict: APPROVED
