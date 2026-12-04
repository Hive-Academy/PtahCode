# Review fix 5b report: PreCompact honours the pending re-key hold

Finding: "Blocker — PreCompact bypasses an active re-key hold"
(`review-logic-codex-rereview-2.md`, `memory-curator.service.ts:280`).

## Changes

- `libs/backend/memory-curator/src/lib/memory-curator.service.ts`
  - :207 new field `private captureHeld: (sessionId: string) => boolean = () => false;`
    (default: nothing is held).
  - :393 new public `setCaptureHoldCheck(check: (sessionId: string) => boolean): void`.
    The trigger service is expected to call it with `(id) => rekeyHold.isHeld(id)`;
    that wiring belongs to the triggers/ subagent and is not in this change.
  - :284–295 PreCompact: a local `resolveOwner()` checks the hold first and returns `null`
    when held, otherwise calls `resolveCaptureOwner` as before. It runs BEFORE the transcript
    read. `null` returns `stalled`, which `preCompact.settle(reservation, false)` turns into
    a released auto slot with no watermark (no cooldown), and no read.
  - :308–316 after the read and before either `curate` call (real or ordinary placeholder):
    `if (!sameCaptureOwner(owner, resolveOwner()))` logs
    `'[memory-curator] PreCompact capture deferred; session held or owner changed during the read'`
    at warn and returns `stalled` (same deferral path). This re-checks the hold and
    re-resolves the owner; a refusal on re-resolution also defers.
- `libs/backend/memory-curator/src/lib/curator-bot-access.ts:68` new pure helper
  `sameCaptureOwner(before: CaptureOwnerResolution, after: CaptureOwnerResolution | null): boolean`
  — `null` never matches; kinds must match; for bots the principal, partition kind,
  partition root and owned `ownerBotId` must match. Placed here to keep the service under
  `max-lines` and beside `resolveCaptureOwner`.

## Deviations

- The pass still curates with the FIRST resolved `owner.access` when the re-resolution
  matches (unchanged behaviour; the existing "passes the resolver's own access object"
  test still holds). Matching is by owner identity (kind, bot, partition kind, root,
  owner), not object identity, so a resolver that mints a fresh admission per call does
  not defer every pass.
- The hold check is not wrapped in try/catch: the intended check is `PendingRekeyHold.isHeld`
  (a set lookup). A throw would surface through the existing `.catch` as a curator error.

## Spec cases (`memory-curator.service.spec.ts:3210`, describe "the pending re-key hold")

1. Held session: hold check called with the id; resolver, read and curate not called; after
   the hold lifts an immediate PreCompact curates (no watermark/cooldown).
2. Hold installed during the read: read called once, curate not called, deferral warn
   logged; next PreCompact after the hold lifts curates.
3. Owner changes from `none` to a bot during the read: resolver called twice, curate not
   called; next PreCompact curates with the bot access.
4. Bot partition changes (owned → workspace) during the read: curate not called.
5. Registered check holding nothing: check called twice (before and after the read),
   one read, curate called with the unchanged ordinary input.
6. No check registered: bot pass unchanged (one read, curate with the resolver's access).

## Checks (from the worktree root)

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/memory-curator.service.spec.ts`
  → Test Suites: 1 passed; Tests: 99 passed, 99 total.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json` → exit 0, 0 errors.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json` → exit 0, 0 errors
  (no errors from triggers/ files at the time of the run).
- `npx eslint libs/backend/memory-curator/src/lib/memory-curator.service.ts libs/backend/memory-curator/src/lib/memory-curator.service.spec.ts libs/backend/memory-curator/src/lib/curator-bot-access.ts`
  → exit 0, no output (no `max-lines` warning).

Logs: `.ptah/tmp/fix5b-jest.log`, `fix5b-tsc-lib.log`, `fix5b-tsc-spec.log`, `fix5b-eslint.log`.
