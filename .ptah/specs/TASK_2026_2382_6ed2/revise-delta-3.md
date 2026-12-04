# Revise delta 3 — response to review-codex-delta-3.md

All four findings were confirmed against the code and closed. Findings 2 and
4 share a root cause (one notice presentation for every outage, and
"presented" decided from dock visibility instead of the snackbar list) and
are fixed once. Files changed (all in `libs/frontend/git-ui/src/lib/services/`):
`git-status.service.ts`, `git-status-attention.service.ts` and both specs.
`@ptah-extension/core` (`notification.service.ts`) is unchanged; the fix uses
its existing `presentationKey` field and `snackbars()` list.

Each new test was checked to fail with its fix reverted (focused Jest run on
both specs: 4 failed, 72 passed), then to pass with the fix restored.

## 1. Serious — healthy Retry lost after switch-away — closed

Confirmed: in `fetchGitInfo`, `if (!accepted || !isCurrent()) return;` dropped
an accepted healthy result for a root the user had left, before it reached the
root's cache entry or `trackOutage`.

Fix: when the result is accepted but not current, a healthy result for a root
that is no longer active goes through `applyGitInfo` (inactive branch:
`writeCache` -> `trackOutage` clears the outage, `fetchedAt` stamped). The
`isCurrent` guard still protects the live signals; a stale-generation result
for the still-active root is still dropped (existing test "keeps the newer
response when two same-workspace fetches settle out of order").

Test: `git-status.service.spec.ts` "ends the outage of a root whose healthy
Retry resolves after the user switched away (#1602)" — timeout, Retry pending,
switch to B, Retry resolves healthy, return to A, same-reason timeout -> new
`outageId`. The toast for a new outage ID on return is covered by the
existing attention test "toasts a new outage that replaced a resolved one
while the workspace was inactive".

## 2. Moderate — expired inline warning recorded as shown — closed

Confirmed: `if (!visible && outage !== null) this.rememberPresented(...)` ran
before publication and only checked dock visibility; the warning's 10 s clock
(`notification.service.ts` `scheduleExpiry`) runs while inline-suppressed, so
after expiry the dock-hide upsert had no clock and no snackbar, yet the outage
was remembered.

Fix: the outage is remembered after `upsert`, and only when
`notifications.snackbars()` lists the key (not dismissed, not suppressed for
any reason, clock alive).

Test: `git-status-attention.service.spec.ts` "does not record an outage whose
warning expired while the dock was visible" (fake timers, 10 001 ms; hide the
dock -> no toast and not recorded; switch away and back -> toast).

## 3. Moderate — order guard drops a newer successful read — closed

Confirmed: `noteTimeout` rejected any outcome whose stamp was older than the
root's newest accepted observation, so a Retry dispatched before a timeout
watcher push arrived was dropped although its host read may be later.

Fix (narrowed rule): `lastObservedSeq` became `lastHealthySeq`. Only a failure
or timeout outcome whose read started before the newest accepted healthy
observation is dropped; a healthy outcome is always accepted by this guard and
advances `lastHealthySeq`.

Tests: new `git-status.service.spec.ts` "keeps a healthy Retry that resolves
after an older unavailable watcher push arrived (#1602)" (inverse of the
existing watcher-order test). The existing "ignores an older read that times
out after a newer healthy retry/watcher push" and "discards a thrown failure
superseded by a newer same-workspace read" still pass.

## 4. Moderate — changed reason on the active root reuses a dismissed presentation — closed

Confirmed: the upsert carried no `presentationKey`, so a new outage on the
active root kept the expired/dismissed presentation (no clock re-armed) and
was recorded as presented by the visibility check.

Fix: the upsert sets `presentationKey: outage-<id>`. `NotificationService.upsert`
already treats a changed presentation key as a new presentation (clears
`dismissed`, arms a new clock), so each outage gets its own toast; recording
follows the eligibility rule of finding 2.

Test: `git-status-attention.service.spec.ts` "toasts a changed reason on the
active workspace after the first warning expired" (dock hidden, expiry, reason
change without a root switch -> toast; switch away and back -> deduplicated).

## Verification

- `npm run verify -- --related -p @ptah-extension/git-ui -- --output-style=static`:
  22 suites, 755 tests passed (751 + 4 new).
- `npm run verify -- -t lint,typecheck -p @ptah-extension/git-ui -- --output-style=static`:
  both targets succeeded; 0 errors, 4 pre-existing `max-lines` warnings in
  untouched components.
- No template change; `typecheck-templates` not run.

## Open

None of the four. Residual limits are listed under "Follow-up" in
`context.md`, including: a healthy read that resolves after the user already
returned to its root without a new fetch is still dropped by the generation
guard; an older healthy read can still overwrite a newer healthy result
(renderer arrival order cannot establish host read order); a warning that
expired while the dock was visible toasts only on the next return, not on
dock hide.
