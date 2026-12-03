# Review fix 6b: curator queued-pass window (CodeRabbit PR #1649, findings 4790027872 and 4790027861)

All paths are under `libs/backend/memory-curator/src/lib/`.

## Finding 1a: re-check the owner in doCurate

- `memory-curator.service.ts:167` adds `CurateInput.captureOwnerHolds?: () => boolean` as a new optional field.
- `memory-curator.service.ts:349`: the PreCompact handler passes `captureOwnerHolds: () => sameCaptureOwner(owner, resolveOwner())` on the ordinary and bot `curate` inputs. `resolveOwner` returns `null` while the re-key hold is set, so the check covers both a hold and an owner change. The placeholder fallback does not pass the check because it has no transcript.
- `memory-curator.service.ts:668-674` (`doCurate`): this check runs after the `signal.aborted` check and before the transcript is windowed or any provider call is made. If `captureOwnerHolds()` is false, the pass logs the warning `'[memory-curator] curation pass deferred; session held or owner changed while queued'` with `{ sessionId }` and returns `{ ...EMPTY_RUN, outcome: 'stalled' }`. The handler's `settle(reservation, false)` then releases the reservation without a watermark.
- `memory-curator.service.ts:819`: the ordinary append now passes `{ workspaceRoot, sessionId: input.sessionId }` to `store.appendChunks`. The store guard (1b) needs this session id.

## Finding 1b: store write guard

- `memory.store.ts:412` `private assertOrdinarySession(access: PartitionPrincipal | undefined, sessionId: string | null | undefined): void`
  - It does nothing when the call has bot `access`, because the partition already fixes the owner. It also does nothing when the session id is blank.
  - Otherwise it runs `SELECT 1 AS hit FROM bot_session_provenance WHERE session_id = ?`, a primary-key lookup. It throws `MemoryOwnershipError('OWNER_CONTEXT_MISSING', ...)` when it finds a row.
- The guard is called inside the write transaction, right after `assertPrincipalLive`:
  - in `insertMemoryWithChunks` (`:498`, with `insert.sessionId`)
  - in `appendChunks` (`:1246`). `appendChunks` takes a new optional `opts.sessionId?: string | null` (`:1214`).
  - An append with zero chunks writes nothing, so it is not guarded.
- Note: the store had no existing provenance rule for bot writes. It only checked owner liveness for a bot caller, so there was no rule to reuse. The guard reads the 0088 table `bot_session_provenance` directly, by primary key. Because the lookup runs inside the transaction and after the embedding await, a provenance row committed during that await is still seen.

## Finding 2: whitespace-only bot transcript

- `memory-curator.service.ts:324`: the bot check is now `transcript.trim() === '' && owner.kind === 'bot'`. The pass is deferred as `stalled`, with no placeholder pass and no watermark. The ordinary `if (!transcript)` placeholder fallback is unchanged.

## Spec cases

`memory-curator.service.spec.ts`:

- In the B5c harness, the curate-input expectations (the `toHaveBeenCalledWith` object at about `:3146`, and `ORDINARY_INPUT`) now include `captureOwnerHolds: expect.any(Function)`.
- The harness takes an optional `llm` parameter.
- `:3189` A bot session with a whitespace-only transcript is deferred with a warning and no watermark: the next PreCompact curates.
- `:3351` A hold that commits while the pass is queued: the pass runs through the real `curate`, returns `stalled`, `extract` is not called, and the warning is logged. No watermark is stamped: the next PreCompact curates.
- `:3377` An owner that becomes a bot while the pass is queued: the pass returns `stalled` and `extract` is not called.
- `:3389` An unchanged owner keeps the queued pass eligible (`captureOwnerHolds()` returns true).
- `:3014` The ordinary append's options are `{ workspaceRoot: '/ws', sessionId: 's-ordinary' }`.

`memory.store.spec.ts`, real SQLite with migration 0088 (`describe` at `:2650`):

- `:2710` An insert for a session with bot provenance is refused with `OWNER_CONTEXT_MISSING`. The `memories` and `memory_chunks` counts and the write counter are unchanged.
- `:2723` A provenance row inserted during the gated embedding await: the insert is refused and nothing is written.
- `:2741` An append for a bot session is refused, both with the row present before the call and with the row inserted during the embedding await. The target snapshot and the write counter are unchanged.
- `:2768` An ordinary session with no provenance row: insert and append succeed (+1 memory, +2 chunks).
- The nested `storeWith` adds a `handleFatalWriteError` stub, because the test-support connection stand-in lacks it. The store's catch calls it on any write error.

## Checks (run from the worktree root)

- jest: `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath` on five specs: `memory-curator.service.spec.ts`, `memory.store.spec.ts`, `memory-curator.admission.spec.ts`, `memory-ownership.isolation.spec.ts` and `bot-memory-access.spec.ts` (the last two call `appendChunks`).
  - The first run had 308 passed and 3 failed. All three failures were in the new store cases: a TypeError from the missing `handleFatalWriteError` on the stand-in connection.
  - After the stub was added, the `memory.store.spec.ts` rerun passed 82/82.
  - The other four suites passed in the first run.
  - Logs: `.ptah/tmp/fix6b2-jest.log` and `.ptah/tmp/fix6b2-jest-store.log`.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json`: exit 0.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json`: exit 0.
- `npx eslint` on the two sources and the two specs: exit 0, with 0 errors and 4 warnings.
  - All four warnings are in files that existed before this fix.
  - 3 are `no-useless-assignment` warnings in `memory.store.spec.ts`.
  - 1 is a `max-lines` warning on `memory.store.ts` (1608 lines; it was already 1571 lines at HEAD).
  - `memory-curator.service.ts` gets no `max-lines` finding.
- `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts`: `TOTAL 0 unsuppressed site(s)`.
- Not run: `memory-contracts/null-implementations.spec.ts` also calls `appendChunks`, but it is in another project. The new parameter is optional, so it cannot break that spec's types.
