
## Trigger service

Files: `libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.ts`,
`libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.spec.ts`.

- Optional `MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER` injection. Unbound: every session is
  ordinary (`ORDINARY_OWNER`), so today's call arguments are unchanged.
- All six enqueue sites go through `enqueueObservation`: ordinary rows keep the single-argument
  `enqueue`; bot rows pass `captureQueueScope(owner)`; a refusal drops the row (debug log).
- Live pass (`runCuratePass`) resolves before the transcript read. Bot: 4-argument drain with
  `OBSERVATION_DRAIN_BYTE_BUDGET` and the scope, `access` on `curate`, scoped `markProcessed`.
  A bot with a failed read or an empty composed transcript defers. A `MemoryOwnershipError`
  from `curate` or the mark defers (warn, no `error` event, no failure count).
- Queue re-key: a `MemoryOwnershipError` from `backfillSessionId` logs
  `queue re-key deferred` at warn; other errors still propagate.
- Boot scan: the service passes `ownerResolver: this.ownerResolver ?? undefined` to
  `BootScanRunner`. The callback takes an optional 4th `owner` (default ordinary), does not
  resolve again, passes `owner.access` to `curate`, refunds the hourly slot and returns
  `'failed'` for a bot with an empty or unreadable transcript, and returns `'failed'` on a
  `curate` `MemoryOwnershipError`. It makes no queue calls, so it needs no `captureQueueScope`.

### Decisions

- The trigger uses its own private owner lookup, not `resolveCaptureOwner` from
  `curator-bot-access.ts`: that helper's `source` type is limited to `'precompact' | 'boot-scan'`
  and it rethrows untyped errors. The private version defers on every error (untyped ones via
  `logger.error`) so the `inFlightCurates` claim is always released. Reversible.
- A deferral before the transcript read reports `transcript: 'read-failed'`; the closed
  `CurateTranscriptRead` set and `TaskEndCurationResult.failed` have no "not read" value.
- Live-path deferrals do not refund the hourly slot (not every caller is known to have taken
  one). The boot-path bot empty/unreadable deferral does refund: the slot was taken in the
  same callback.
- Coordinator overrides applied: unbound resolver means ordinary (not fail-closed); the boot
  runner, not the callback, resolves the owner.

### For B8

Bind `MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER` on every host (Electron and CLI
compositions) before `MemoryTriggerService` resolves; otherwise bot sessions are captured as
ordinary. Update `expected-resolvable` if the surface check needs it.

### Checks

- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json`: 0 errors.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json`: 0 errors.
- `npx jest ... --runTestsByPath .../memory-trigger.service.spec.ts`: 135 passed, 135 total
  (117 existing + 18 new in `bot capture ownership (bots phase 2a, B5c)`). One earlier run
  failed to compile on the sibling's in-progress `memory-curator.service.ts` edit; the re-run
  passed.
- `npx eslint` on both files: 0 errors, 1 warning (`max-lines` on the service, pre-existing;
  the file was 1798 lines before this batch).

## Boot scan and PreCompact

Files (all under `libs/backend/memory-curator/src/lib/`):

- CREATED `curator-bot-access.ts`: capture owner resolution and the bot-pass helpers
  moved out of the service (`bindToPartition`, `curateCoalesceKey`, `eligibleMergeTarget`).
- CREATED `precompact-throttle.ts`: `PreCompactThrottle` (the PreCompact reservation and
  watermark maps plus `shouldSkip`/`reserve`/`settle`/`forget`/`rekey`) and
  `CURATOR_PRECOMPACT_MIN_INTERVAL_MS`, moved from the service unchanged so it fits the
  700-line `max-lines` limit. The service re-exports the constant.
- MODIFIED `memory-curator.service.ts` (+spec), `triggers/boot-scan-runner.ts` (+spec).

New signatures:

- `resolveCaptureOwner(resolver: CaptureOwnerResolver | null | undefined, sessionId: string,
  cwd: string | null, logger: Logger, source: 'precompact' | 'boot-scan'):
  CaptureOwnerResolution | null`. `null` means defer: a `MemoryOwnershipError` was logged as
  `[memory-curator] capture deferred; session owner refused`. Other errors are rethrown.
- `type BotCaptureOwner = Extract<CaptureOwnerResolution, { kind: 'bot' }>`;
  `type CaptureOwnerResolver = Pick<IMemoryOwnerResolver, 'resolveForSession'>`.
- `MemoryCuratorService` constructor: trailing
  `@inject(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER, { isOptional: true })
  ownerResolver: IMemoryOwnerResolver | null = null`. `CurateInput.access?: AdmittedBotAccess`.
- `BootScanRunnerOptions.ownerResolver?: CaptureOwnerResolver`; `run` is now
  `(sessionId, workspaceRoot, signal?, owner?: BotCaptureOwner) => Promise<BootScanItemOutcome>`.

Behaviour:

- PreCompact resolves the owner before the transcript read. A refusal returns `stalled`, so the
  auto reservation is released with no watermark and no 15-minute cooldown. A bot session
  with no cwd or an empty transcript is deferred (`stalled`) with no placeholder pass
  (req 2.4). A bot session otherwise curates with the resolver's own `access` object and no
  `workspaceRoot`. A `MemoryOwnershipError` raised during the pass is logged as a deferral
  warning, with no `error` event and no `logger.error`.
- Boot scan: a private `dispatch` resolves the owner at both call sites (the scan loop and
  the ledger retry). A refusal or lookup error returns `'failed'` without calling `run`, so
  the ledger records it and the watermark does not move past it. An ordinary session gets
  the same 3-argument call as before. A bot session also gets its resolution as the fourth
  argument.

Decisions:

- If no resolver is bound, every session is ordinary (today's behaviour). When a resolver is
  bound, the resolver decides whether an incomplete gate defers every session, including
  ordinary ones, by throwing `MemoryOwnershipError`. The curator only honours that refusal.
- A bot curate omits `workspaceRoot`, and `bindToPartition` fills in the partition root. The
  resolver matched the canonical cwd. The partition check is a strict string comparison, so
  passing the raw cwd could reject a cwd that differs only in format.
- Deferral in PreCompact is reported as `stalled`, the outcome that already means "released,
  no watermark".

Sibling dependency (`triggers/memory-trigger.service.ts`, not edited here): it must pass
`ownerResolver` to the runner, accept the optional fourth `owner` argument, use
`owner.access` for `curate`, and use `captureQueueScope(owner ?? { kind: 'none' })` for queue
calls. Without that wiring, boot scans treat every session as ordinary.

Deviations: the PreCompact throttle was extracted to `precompact-throttle.ts` to satisfy
`max-lines` (the service was 715 counted lines after the bot changes). Behaviour is
unchanged, and the existing coalescing/rekey specs pass unmodified.

Checks (worktree root, logs in `.ptah/tmp/b5c2-*.log`):

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false
  --runTestsByPath .../memory-curator.service.spec.ts .../triggers/boot-scan-runner.spec.ts`:
  2 suites, 122 tests passed.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json` and
  `tsconfig.spec.json`: exit 0, no output.
- `npx eslint` on the six touched files: 0 errors and no `max-lines` warning. One warning
  remains: `no-useless-assignment` on `entries` in `boot-scan-runner.ts`. It was already
  present at HEAD (line 176) and is not from this batch.
