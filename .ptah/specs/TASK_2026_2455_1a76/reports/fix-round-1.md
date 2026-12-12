# TASK_2026_2455_1a76 · Fix round 1

## Fixes

| Item | File and line | Change |
| --- | --- | --- |
| S1 / D20 | `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.ts:161,217` | Reserved 28 px for the absolute 24 px CC badge with a Command Center title. The host height formula and geometry sampler are unchanged. |
| m4 | `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.ts:205,219,260,540-553` | Hid visual badges from assistive technology. The expanded select button references its own live label and a hidden “, Command Center” suffix via aria-labelledby. Cleanup removes the reference when the badge disappears. |
| m2 | `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.ts:203-205` | Kept CC in the existing workflow row and allowed the workflow label to shrink and truncate. |
| M3 | `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.ts:587-600` | Accept either durable origin or a valid root marker even with cached chat origin. Parent and agent guards run first. |
| M1 | `libs/frontend/command-center/src/lib/model/session-coordinator.ts:121-155` | One five-second deadline bounds the wait across all batches. Clear the timer on completion and settle each stamp independently, including late rejections. |
| M2 | `libs/frontend/command-center/src/lib/model/session-coordinator.ts:51,80,142-155,169` | A workspace token and destruction guard control batches. A newer list request suppresses only the stale page-entry refresh. |
| m1 | `libs/frontend/command-center/src/lib/model/session-coordinator.ts:24-33,351-365` | Skip queued IDs and IDs confirmed by canvas adoption across page instances. Allow retries after refusal and clear confirmations on close. See visibility limit below. |
| m3 | `libs/shared/src/lib/types/rpc/rpc-session.types.ts:155` | Documented sending origin alone because a child refusal rejects the whole patch. No RPC behavior change. |

## Tests

- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.spec.ts:337-420` covers both expanded layouts, collapsed cards, fixed host height, badge width, accessible name wiring and cleanup, cached chat fallback and child exclusion.
- `libs/frontend/command-center/src/lib/model/session-coordinator.spec.ts:162-205,274-315` covers a deadline spanning two batches, a late rejection followed by another batch, concurrent refresh, workspace change, queued and confirmed IDs, reset, close and retry.

## Checks run

- `npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.spec.ts` — 64 passed.
- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/model/session-coordinator.spec.ts` — 43 passed.
- `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.lib.json` — passed.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` — passed.
- `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` — passed.
- `npx eslint libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.spec.ts libs/frontend/command-center/src/lib/model/session-coordinator.ts libs/frontend/command-center/src/lib/model/session-coordinator.spec.ts libs/shared/src/lib/types/rpc/rpc-session.types.ts` — exit 0, zero errors and 19 warnings (18 existing non-null assertions in the canvas spec and the canvas component length).

## Decisions

- Followed D23 and kept the overlay in canvas. The accessible name references the existing select button so state and focus updates remain current without editing chat-ui.
- Late stamps continue in batches of four and use the existing organization change notifications.
- Used angular-developer, angular-frontend-patterns and ui-ux-designer. The lane’s focused verification rules override general build guidance.

## Open issues

- m1 has a visibility limit. CanvasStore belongs to OrchestraCanvasComponent. The coordinator can see the shared pending queue and successful replies to its own requests. A tile restored or adopted independently before any such reply can still receive one redundant request. Canvas deduplicates that request. An authoritative check for every tile would require exposing membership across the canvas boundary outside the write set.
- No rendered Electron check was run. The DOM tests check wiring and host height. They do not verify pixel alignment, tooltip behavior or screen reader output.
