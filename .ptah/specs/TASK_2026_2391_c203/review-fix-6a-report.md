# Review fix 6a — CodeRabbit findings on PR #1649 (memory-trigger, pending-rekey-hold)

Paths are relative to `libs/backend/memory-curator/src/lib/triggers/`.

## 1. memory-trigger.service.ts:1535 (MAJOR), bot pass forwards the caller root

**Change**
- Live pass: the `curate` input spreads `...(owner.kind === 'bot' ? {} : { workspaceRoot })`
  (`memory-trigger.service.ts:1557`). It is preceded by a comment that gives the reason.
- Boot-scan callback: the same rule applies to `scanWorkspaceRoot`
  (`memory-trigger.service.ts:1853-1855`).
- A bot pass therefore reaches the curator with `access` only. The ordinary path keeps its root.

**Spec cases** (`memory-trigger.service.spec.ts`)
- `live path` › "a bot pass does not forward the caller root, whatever its spelling": the task-end
  pass runs with `/WS/`, and the curate input has no `workspaceRoot` but does carry `access`.
- `boot-scan callback` › "a bot pass does not forward the scan root, whatever its spelling".
- The ordinary live and boot tests now also assert `workspaceRoot === '/ws'`.

## 2. memory-trigger.service.ts:628 (MAJOR), live-pass claim lost on re-key

**Change**
- `inFlightCurates` is now a `Map<string, CurateClaim>` (`:215`). Each `CurateClaim` is an
  object with a mutable `sessionId` (`:178`).
- `claimCurate` and `releaseCurate` are defined at `:1669` and `:1680`. A release deletes the
  entry under `claim.sessionId` only when the map still holds that exact claim object.
- `moveSessionState` (`:641`) moves the claim object to `to` and updates its `sessionId`. If `to`
  is already claimed, that other pass's claim is kept. The moved claim then owns no entry, so its
  release deletes nothing.
- Task-end (`:888`, `:935`), `tryEpisodeCurate` (`:1216`) and `runCuratePass` (`:1491` for the
  early owner-null exit, `:1665` for the `finally`) pass the claim explicitly. `invokeCurate` and
  `runCuratePass` take a `claim: CurateClaim | null` parameter.
- The user-cue pass (`:1001`) never took a claim, so it now passes `null`. Before this fix, its
  `finally` could delete a claim that a concurrent pass held. It no longer can.

**Spec cases** (`owner change and held ids (review fix 5)`)
- "a claim moved to the final id by a mid-read re-key is released there". The pass claims
  `tab-1`. The re-key fails, and the 1 s retry then commits and moves the claim to `s1`. When the
  read resolves, the pass defers and the claim map is empty. A later `curateSessionForTaskEnd('s1')`
  returns `ran` and is not gated as in flight.
- "a moved claim does not release a destination claim owned by another pass". Passes A (`tab-1`)
  and B (`s1`) both have reads suspended. After the re-key, `s1` still maps to B's claim, also
  after A settles. The map is empty only after B settles.

## 3. pending-rekey-hold.ts:96-101 (minor), stop() kills retries for good

**Change**
- New method `PendingRekeyHold.resume()` (after `clear()`). It re-arms each entry that has
  `state === 'pending'`, a non-null `rekey` and no live timer, at the attempt that entry reached.
  Refused entries stay unscheduled.
- `MemoryTriggerService.start()` calls `this.rekeyHold.resume()` (`memory-trigger.service.ts:316`).
  `stop()` still calls `clear()`.

**Spec cases**
- `pending-rekey-hold.spec.ts` › "resume() after clear() re-arms pending holds; refused holds stay
  unscheduled". One pending hold resumes at its second delay (5 s) and commits. A hold refused by
  its retry and one created by `holdRefused` stay held with no timer.
- `pending-rekey-hold.spec.ts` › "resume() does not double-arm a pending hold whose timer is live".
- `memory-trigger.service.spec.ts` › "stop() then start() re-arms a pending re-key retry".

## Checks (worktree root)

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath <service, hold, boot-defer, integration specs>`:
  4 suites passed, 177 tests passed (`.ptah/tmp/fix6a-jest.log`).
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json`: 0 errors. The same
  command on `tsconfig.spec.json` also gives 0 errors.
- `npx eslint` on the 4 files: 0 errors. One warning remains, the existing `max-lines` warning on
  `memory-trigger.service.ts`, which was already over 700 lines before this change.
- `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts`: `TOTAL 0`
  unsuppressed sites.

## Decisions

- Name of the re-arm method: `resume()` on the hold, called from the trigger's `start()`. The
  other option was to re-arm from inside `clear()`'s counterpart in `start()` by hand. The hold
  owns its timers, so it also owns re-arming them. This is reversible.
- User-cue pass gets `null` as its claim instead of taking a claim. This keeps its existing
  non-coalescing behaviour, and only removes its ability to delete another pass's claim. This is
  reversible.
