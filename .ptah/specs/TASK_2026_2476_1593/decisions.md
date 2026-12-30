# Decisions

## D1. Publish from the turn stream's settle point, not from SessionSpawner

- **Options:** (a) teach `SessionSpawner` to watch `SessionTurnStateRegistry`
  transitions; (b) emit `SdkAdapterEvents.turnEnded`/`turnFailed` where the Codex
  turn settles in `streamCodexChatTurn`.
- **Choice:** (b).
- **Evidence:** `SessionSpawner.onTurnEnded` already consumes the bus
  (`session-spawner.service.ts:533`); the Stop hook is the only existing emitter
  (`stop-hook-handler.ts:115`). Watching turn-state transitions would lose the
  final assistant text, background-task snapshot, cwd and stable turn revision,
  would race the broadcaster's `clear`, and would not feed the other bus
  consumers (lifecycle notifier, change-set recorder, host routing).
- **Reversible:** yes; the emission is one guarded side effect at the existing
  `settleTurn()` boundary.

## D2. Failed terminals publish `turnFailed`, not `turnEnded`

- **Options:** (a) always `turnEnded`; (b) `turnFailed` for `failed`, `turnEnded`
  for `completed`/`interrupted`.
- **Choice:** (b).
- **Evidence:** `SessionSpawner.onTurnEnded` always settles `completed` while
  `onTurnFailed` settles `failed` with a cause; reporting a failed Codex turn as
  completed would hide the failure from the parent. `interrupted` maps to
  `aborted_streaming`, matching `settleTurn`'s own registry reason.
- **Reversible:** yes.

## D3. Deduplicate with the registry's stable turn id

- **Options:** (a) timestamp only; (b) `SessionTurnStateRegistry.openTurn()` read
  at settle time.
- **Choice:** (b), guarded when a host fake does not provide `openTurn`.
- **Evidence:** `SessionSpawner.onTurnEnded` falls back to the timestamp guard
  only when `turnRevision` is absent (`session-spawner.service.ts:2240`); the
  Stop hook uses `openTurn` the same way (`stop-hook-handler.ts:113`).
- **Reversible:** yes.
