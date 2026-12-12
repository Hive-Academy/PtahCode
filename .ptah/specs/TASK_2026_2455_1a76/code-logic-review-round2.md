Verdict: APPROVED
Review family: claude (implementers: codex)

Scope: the fix-round-1 changes in `canvas-rail-card.component.ts` (+ spec), `session-coordinator.ts`
(+ spec) and `rpc-session.types.ts`, compared with `code-logic-review.md`. Read-only. I ran no checks.
The orchestrator reports that related tests, lint, typecheck and typecheck-templates pass.

| Item | State | Evidence |
| --- | --- | --- |
| S1 | Fixed | `canvas-rail-card.component.ts:160-162,211-222`: the overlay is "CC", 24 px wide at `start-7`. The title margin is 28 px, so the title loses about 28 px, not 104 px. The host height formula does not change. This is the D23 fallback. The `::ng-deep .rc-title > .rc-ellipsis` coupling stays, as D23 accepts. |
| M1 | Fixed | `session-coordinator.ts:122-135`: one `Promise.race` with one 5 s timer bounds the wait for all batches. The timer is cleared in `finally`. `Promise.allSettled` at `:150` absorbs late rejections. |
| M2 | Fixed | `session-coordinator.ts:47,80,121,141-155,169`: the stamp loop uses `backfillToken` (workspace + destroy). `sessionListRequest` only controls whether `openStart` calls `refreshSessions` (`:136`). A concurrent refresh no longer stops the stamps. Residual (this is the behavior that round 1 accepted): no code reads the list again when the late stamps finish. A user refresh that ran during the backfill can show a list without the legacy roots until the next refresh or page entry. |
| M3 | Fixed | `canvas-rail-card.component.ts:588-601`: the agent, parent and `startedBy === 'agent'` guards run first. Then `origin === 'command-center' \|\| validCommandCenterOrigin(tab.commandCenterOrigin)`. A cached default `'chat'` no longer hides the badge of a marked root. |
| m1 | Fixed (with the stated limit) | `session-coordinator.ts:21-33,351-365`: the coordinator skips queued ids and ids that the canvas adopted. `ADOPTED_TABS` is root-scoped and clears an id on `close`/`forceClose`. It keeps the id on `reset`, which matches `orchestra-canvas.component.ts:497-503` (the tile stays on reset). A canvas tile close also closes the tab (`canvas.store.ts:386-391`), so a stale "adopted" id cannot block a needed tile. |
| m2 | Fixed | `canvas-rail-card.component.ts:201-206`: the host is `flex-col` when a workflow exists (`:95-96` host class), so the row is `self-stretch` at the host width. The workflow badge has `min-w-0 truncate` and shrinks. "CC" keeps its content width. |
| m3 | Fixed | `rpc-session.types.ts:155`: "Send origin alone. A refused Command Center stamp on a child rejects the entire patch." No behavior change, as round 1 allowed. |
| m4 | Fixed | `canvas-rail-card.component.ts:196,205,220`: all visual badges have `aria-hidden="true"`. The collapsed button name has ", Command Center" (`:183`). The expanded select button gets the suffix through `aria-labelledby` (`:259-261,543-553`). See "aria answer". |

## New defects

1. Minor, not blocking. `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.ts:217-218` — the
   expanded overlay has `title="Command Center"` and also `pointer-events-none`.
   - Scenario: a mouse user hovers "CC" on a Command Center card without a workflow badge. The pointer
     goes through the span to the card, so the browser shows no tooltip. The user has no way to learn what
     "CC" means on this card form (the usual Command Center card). The workflow-row badge (`:205`) does show its
     tooltip, so the two forms behave differently. D23 asks for `title` "Command Center".
   - Fix: remove `pointer-events-none`. A click on the span bubbles to the host `(click)` handler
     (`:95`, `onClick` at `:641-651`), which opens the session, so the card still opens. Alternatively, move the
     `title` to an element that receives hover.

No other new defect. I checked: the timer cleanup, stale-token exit between batches, workspace change and
destroy during the backfill (the workspace binding at `command-center-workspace-binding.ts:21` refreshes, so the list
does not stay in `loading`), the root scope of `ADOPTED_TABS` and the guard order of `isCommandCenter`.

## aria answer

Recommendation: keep the current `aria-labelledby` approach (`canvas-rail-card.component.ts:543-553`). Do not
replace it with an `aria-hidden` overlay plus visually hidden text outside the button. Replace it later with a
chat-ui input (for example `originLabel` on `ptah-compact-rail-card`), as D23 plans.

- Self-reference: correct. In the accessible name computation (accname 1.2, step 2B), each referenced node
  is computed with `aria-labelledby` skipped. For the button itself this gives step 2D, its own `aria-label`
  (`selectName()`, which includes state and focus). This is a documented pattern and Chromium supports it.
  The name is "<title>, <state>[, in focus], Command Center", and it stays live when the child changes `aria-label`.
- Hidden suffix: correct. A `hidden` node that `aria-labelledby` references directly is included in the name
  (step 2A exception).
- Stale reference: low risk. The effect tracks only the `originName` view query. The suffix span and
  `ptah-compact-session-card` are in the same `#expandedCard` embedded view. When the attention frame toggles,
  both are created again, the query changes, the cleanup removes the attribute from the old button, and the new
  button gets it. The `.rc-select` button is static in `compact-rail-card.component.ts:253-261`, and the canvas
  passes a constant `variant="rail"`. If a future child change creates the button again without a new suffix,
  the result is a lost ", Command Center" suffix (the old name remains). It is not a wrong name.
- id collisions: none. `crypto.randomUUID()` gives a unique id, `||=` keeps an existing id, and the suffix id
  is derived from it. `crypto.randomUUID` already runs in the renderer (`session-coordinator.ts:49`).
- Cleanup: correct. `onCleanup` removes `aria-labelledby` when the badge goes away, on query change and on
  destroy. The spec covers the removal. The leftover `id` on the button is harmless.
- Coupling to the private `.rc-select` class: real, but the canvas spec mounts the real child and asserts
  `button.rc-select` and `aria-labelledby`. CI catches a rename. This is acceptable for the interim step.
- Why not the simpler option: text outside the button is not part of the button's name. Screen reader users
  who move through the rail with Tab hear only the button name, so the origin is lost in the main interaction path.
  In browse mode the text is read as loose text next to the card. This is the defect that m4 reported.
