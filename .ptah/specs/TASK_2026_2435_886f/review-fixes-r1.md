# Review Fixes Round 1 — Batch B2 (`TASK_2026_2435_886f`)

Base commit: `27e6b687d4` (`feat/inspector-task-card`)
Review source: `.ptah/specs/TASK_2026_2435_886f/code-logic-review.md`

## Files Changed (Write Set Only)

- `libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.ts`
- `libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.spec.ts`
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts`
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts`
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts`
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts`

Pre-existing untracked files observed in worktree (untouched): `.ptah/specs/TASK_2026_2435_886f/code-logic-review.md`, `.ptah/specs/TASK_2026_2435_886f/visual-review.md`.

## Findings Addressed (1–7)

### 1. Serious — Background digest overwriting the result of the same Re-check
- **Change**:
  - `session-task-reader.ts:323-329,631-634,962-981,1040-1071`: Reserved digest ownership for explicit Re-check while `activeRecheckToken !== null` (both pending organization refresh and forced digest). Non-forced reads (`tasks:changed` debounce, worktree interval/visibility/re-selection, `retry`) queue into `pendingRead` stamped with `ownerToken` instead of starting concurrent RPCs alongside Re-check.
  - `session-task-reader.ts:1061-1065,1105-1188,1209-1227,1267-1290`: Added monotonic `activeReadGeneration` (`myReadGen`) checked by `isReadCurrent(readGen, token, ctxTransitionId, key)` on every digest commit, null-digest folder inspection commit, error/fallback listing commit, and cleanup. Starting Re-check or a forced read advances `activeReadGeneration`, so any older same-key read settling after the forced digest is dropped.
- **Test**:
  - `session-task-reader.spec.ts`: `reserves digest ownership during pending refresh so live updates queue and an older same-key result settling after forced digest is dropped (F1)`

### 2. Serious — Failed or superseded Re-check leaving the Task card stuck loading
- **Change**:
  - `session-task-reader.ts:283-294,414-456`: Split `result` into `settled` (holding only settled `ready` / `error` / `unknown` states) and `foregroundLoading` (separate loading wrapper). Starting a foreground refresh no longer destroys the last settled state.
  - `session-task-reader.ts:635-659,997-1025`: Lifting `foregroundLoading` on `recheck()` keeps the settled absence card visible; when `refreshOrganization` ends without applying a digest (`failed` or same-target `superseded`), `releaseRecheckSlotWithoutDigest` clears `activeRecheckToken` and `_rechecking`, releases any obsolete pre-click `inFlightReadGen`, restores the preserved settled state, drains `pendingRead` queued for this Re-check owner (in background when a settled state is restored so the absence card and inline error stay visible), or hands off to `read(false)` if no settled state existed yet.
- **Tests**:
  - `session-task-reader.spec.ts`: `restores settled absence and drains queued live work when Re-check fails with a pre-click foreground read still pending (F2)`
  - `session-task-reader.spec.ts`: `restores settled absence and drains queued live work when Re-check is superseded by a same-target list update with a pre-click foreground read pending (F2)`

### 3. Serious — Cache store ordinary vs forced read freshness race on off-list sessions
- **Change**:
  - `session-organization-cache.store.ts:62-65,171-180,234-240,259-301`: Replaced `refreshSeq` checking inside ordinary `read()` with one unified freshness policy (`appliedEpoch` + `lastAppliedPushEpoch`).
    - A failed forced refresh does not bump `appliedEpoch`, so an in-flight ordinary read's success is preserved and marks the entry `read`.
    - A successful forced refresh bumps `appliedEpoch`, records `lastAppliedPushEpoch`, and clears `stale`, so any ordinary read already in flight (started before or while the force was pending) is suppressed when it resolves later and cannot overwrite `fetched` (even after the override expires on a later list reload omitting the session).
    - An ordinary read only marks `entry.state = 'read'` when an accepted result exists for the current `pushEpoch`; otherwise it stays `'idle'` so subsequent list/push updates retry it.
- **Tests**:
  - `session-organization-cache.store.spec.ts`: `preserves an in-flight ordinary success on an off-list session when a concurrent forced refresh fails`
  - `session-organization-cache.store.spec.ts`: `keeps an off-list entry retryable when both a forced refresh and an ordinary read fail`
  - `session-organization-cache.store.spec.ts`: `suppresses an ordinary read started while a forced refresh is pending so an override expiry keeps the forced summary`

### 4. Moderate — Digest ownership depending on an Angular effect observing context switches
- **Change**:
  - `session-task-reader.ts:312-383`: Added `tabIdEpoch` (tracks every `tabId` signal write without reacting to unrelated tab updates, capturing coalesced away-and-back even with zero intermediate reads or effect flushes) and `contextSnapshot` (synchronous `(tabId, sessionId)` identity + monotonic `transitionId`).
  - `session-task-reader.ts:297-304,417-424,462-477,620-649,760-804,1051-1060,1196-1265`: Every digest read, null-digest inspection, fallback listing, preview read, and `state()` / `preview()` lookup captures and synchronously checks `contextSnapshot().transitionId`, and the `effect()` derives context invalidation from `ctx.transitionId !== this.activeContextTransitionId`.
- **Test**:
  - `session-task-reader.spec.ts`: `drops a same-key digest and handles coalesced away-and-back synchronously before Angular effects flush (F4)`

### 5. Serious — Re-check live announcement conflicting with absence classification & unguarded writes
- **Change**:
  - `session-task-reader.ts:59-105,738-744`: Exported `TaskAbsenceKind` and `classifyTaskAbsence(lead, outcome)` implementing the single R2-3 precedence rule; `recheck()` now returns the exact `TaskAbsenceKind` instead of collapsing non-carrierless `unknown` states to `'absent'`.
  - `inspector-task-section.component.ts:233-459`: `taskAbsence()` delegates to `classifyTaskAbsence()` and attaches a matching `announcement` string for every variant (`carrier-missing`, `folder-present-digest-null`, `listing-error` with specific §4.4h copy, `confirmed-missing`, `search-incomplete`, `stale-positive`).
  - `inspector-task-section.component.ts:1813-1814,2064-2177`: Added `recheckInteractionSeq`, `destroyed`, and `startedTabId` guards to `onRecheck()` and all `afterNextRender` focus callbacks (plus `effect` reset on `tabId` change), so a superseded handler never clears a newer attempt's live message or moves focus.
- **Tests**:
  - `session-task-reader.spec.ts`: `classifies Re-check outcomes accurately for folder-present and all four R2-3 failure/lead pairs (F5)`
  - `inspector-task-section.component.spec.ts`: `announces folder-present, search-incomplete, last-known-location, and confirmed-miss Re-check outcomes using the same classification as the card (F5)`
  - `inspector-task-section.component.spec.ts`: `announces the specific listing-failure copy on Re-check for <all 4 rejected/transport × missing/unresolved pairs> without claiming a confirmed miss (F5)`
  - `inspector-task-section.component.spec.ts`: `guards live announcement and deferred heading focus against a superseded Re-check handler (F5)`

### 6. Serious — Forced digest loading removing focused Re-check button and carrierless controls
- **Change**:
  - `session-task-reader.ts:1082-1091`: During a forced refresh (`force: true`), `read()` keeps `foregroundLoading` at `null` so a same-target settled absence or carrierless card (and its focused Re-check button and Documents controls) stays mounted while `rechecking()` drives `aria-busy="true"` and `Re-checking…`.
  - `inspector-task-section.component.ts:598,1806-1807,2086-2177`: Added `#recheckButton` viewChild and `restoreRecheckFocusIfLost(interaction, startedTabId)` so even if a cross-root refresh or loading transition unmounts and remounts the absence branch, focus is explicitly restored to the Re-check button when lost to `document.body`, while settling to `ready` still moves focus to `#sectionHeading`.
- **Tests**:
  - `session-task-reader.spec.ts`: `keeps the settled absence card mounted during a same-target forced digest refresh (F6)`
  - `inspector-task-section.component.spec.ts`: `preserves mounted Re-check button focus across absence -> pending forced digest -> absence and carrierless, and keeps carrierless controls mounted (F6)` (plus existing `announces Re-check lifecycle, uses aria-disabled while in flight, and moves focus to heading on load`)

### 7. Moderate — Stale Open completion writing an error into a new tab/session context
- **Change**:
  - `session-task-reader.ts:329,472,821-885,1229-1254`: Added `openSequence` (incremented on every `openDocument()` call and on context change) and `isOpenRequestCurrent(openSeq, ctxTransitionId)`. Verification completions and opener rejections owned by a previous tab/session or superseded by a newer Open call are silently dropped without writing `_openError`. In-context failures (revoked eligibility, disappeared task, opener failure) continue to publish user-facing `_openError` feedback.
- **Tests**:
  - `session-task-reader.spec.ts`: `silently drops a pending editor verification if the tab switches before it settles` (updated from prior stale-error assertion)
  - `session-task-reader.spec.ts`: `silently drops an opener rejection owned by a previous tab/session`
  - `session-task-reader.spec.ts`: `guards openError publication by the active Open request and keeps same-context failure feedback`

## Verification

| Command | Result |
| --- | --- |
| `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts` | PASS — 3/3 test suites, 165/165 tests passed |
| `npx tsc --noEmit -p libs/frontend/chat/tsconfig.lib.json` | PASS — 0 errors |
| `npx eslint libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.ts libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts` | PASS — 0 errors (2 pre-existing `max-lines` warnings) |
| `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts` | PASS — `TOTAL 0 unsuppressed site(s)` across 5089 scanned files |

## Anything Not Fixed

None. All 7 findings (5 Serious, 2 Moderate) are fixed and covered by focused tests. Note on required skills: `angular-frontend-patterns` and `angular-developer` were not listed in the host's built-in skill catalogue.
