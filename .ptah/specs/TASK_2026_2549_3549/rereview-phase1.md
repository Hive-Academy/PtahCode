# Re-review of the phase 1 fix round (1B, 1C, 1D, 1E, 1F, 2B)

Scope: only the fixes and what they can break. Source was read-only. No jest, tsc, eslint or nx ran. One scratch script (`.ptah/tmp/rereview-1/bo.mjs`) ran. It copies the `BashOutput` ring buffer and compares it with a straight head-plus-tail slice over 300 random chunk sequences up to 12 chunks and 40 KB each. It found 0 mismatches.

## Verdicts

| Batch | Verdict |
| --- | --- |
| 1B Gate and operations | APPROVED |
| 1C Sources | APPROVED |
| 1D Runtime | APPROVED |
| 1E Worker | APPROVED |
| 1F Launch order | APPROVED (limited check) |
| 2B History journal | APPROVED |

I found no new Blocking or Serious defect. The new items below are Moderate or Minor. None justifies holding a batch.

## Status of earlier Serious and Moderate findings

### 1C

| Finding | Status | Evidence |
| --- | --- | --- |
| S1 short key aborts normal replies | Fixed | `pi-consent.ts:68,351` scans only keys of 16 or more characters. All four scans take `echoKey`: `:188`, `:214`, `:245` and `EchoGuard` at `:83`. Anthropic refuses a short key before sending (`:352-353`). Local keys under 16 characters get no echo scan. This is a known trade-off, because only the server sees the key. |
| M1 600 s cap | Fixed | `pi-consent.ts:309` uses `binding.record.totalMs`. The first-byte and idle timers re-arm at `:338,366,381,387`. |
| M2 usage anomaly aborts a reply | Fixed | `pi-inference.ts:241-315`. `observe` and `counts` set a sticky `invalid` flag and return `undefined`. `sendWithConsent` skips calibration (`pi-consent.ts:391`). |
| M3 key filter | Fixed | `pi-inference.ts:184` rejects only `__proto__` (depth cap 32 kept). |
| M4 ids | Mostly fixed | Local call ids now take 1 to 128 UTF-16 units without control characters (`pi-inference.ts:9-12`). See N3 for the remaining gap with the journal. |

### 1B

| Finding | Status | Evidence |
| --- | --- | --- |
| No kill fallback | Fixed | `pi-operations.ts:590-608`. It arms a 5 s timer, sends SIGKILL to the group, calls `finish(null)` and destroys the pipes. `ESRCH` is tolerated. |
| Partial output lost | Fixed | `pi-operations.ts:640-646` returns the captured output with exit code 124 or 130. |
| Head only | Fixed | The ring buffer at `pi-operations.ts:501-517` is correct (scratch test, 0 mismatches). The `result()` offset `total % T` is valid because head and tail have equal length. |

### 1F

| Finding | Status | Evidence |
| --- | --- | --- |
| `activateSession` rejects early | Disputed in the fix report, with a failed result instead of a throw | I read only the diff. The start paths now skip the account gate and the MCP registration for Pi (`chat-session.service.ts` around `preparationProviderId` and `storedPreparationProvider`). `assertPreparationProvider` still runs after `prepare`. I did not trace `activateSession`. |

### 1D and 1E

| Finding | Status | Evidence |
| --- | --- | --- |
| S1 131,072 record cap | Fixed | The transfer-id set is gone. `requestIds` is per `Turn` (`pi-isolation.ts:418`, `pi-runtime.ts:292-301`). See N4 for the per-turn limit. |
| S2 entries dropped after cancel | Fixed | `pi-runtime.ts:292-305` lets entries through while cancelling and does not count them as revoked calls. `storeEntry` (`:371-395`) serializes writes and skips `stored` once cancelling. `PiHistory.append` and `endTurn` do not check `op.signal`. Only `beginTurn` and `pending` do (`pi-history.ts:972,999`). So the aborted turn signal does not refuse a cancelled entry. |
| S3 journal failure told only to the worker | Fixed | `pi-runtime.ts:387-389` and `:600-604` override the status to failed and broken, then stop with `journal-failed`. `settle` and `pending` failures take the same path (`:396-405`, `:431-435`). |
| S4 request cap against compaction | Fixed within the accepted 65,536-token window | `pi-worker.ts:415-418` and `:277-284`. Known and accepted. |
| M4 slow consumer | Fixed | `pi-isolation.ts:123-185` merges adjacent deltas and sheds display events instead of throwing. See N2. |
| M5 reopen after stop | Fixed | `pi-runtime.ts:824-825` awaits `stopping`. `retired()` (`:876`) clears the map entry before `closed` settles (`:682-684`), so a retry after a failed cleanup does not stay blocked. |
| M6 byte flood | Fixed | `pi-runtime.ts:114-122` charges incoming bytes per second and per turn. |
| M7 `length` and non-stop reasons | Fixed | `pi-worker.ts:573-599`, plus the host message at `pi-runtime.ts:228-237`. |
| M8 no default turn deadline | Fixed | `watchIdle` (`pi-runtime.ts:307-311`). It is armed only while no call is open and it ignores pongs. A long approval, a long tool or a long inference holds a call, so the idle timer is off during them. Compaction runs as an `inference` call, so it is covered the same way. |
| M9 entries outside a turn | Fixed on the worker side | `pi-worker.ts:94-148,457` keep the SDK's startup entries (`persisted = entries.length`) and flush them under the first admitted turn before the first effect or inference. |
| M10 packaging | Not verified | Accepted. |

### 2B

| Finding | Status | Evidence |
| --- | --- | --- |
| M1 Windows modes | Accepted, out of scope | |
| M2 damaged last record | Fixed | `pi-history.ts:635-642` trims a damaged complete last line on a writable open. `:886-891` truncates only after `verifyBinding`. `:926-935` writes a recovery record with `damagedTail`. `apply` (`:493-499`) accepts it. A torn tail with no newline still goes through `ftruncate`. A bad line that is followed by more bytes still refuses `corrupt`. |
| M3 call id pattern | Mostly fixed | `pi-history.ts:72` accepts 1 to 256 code points without control characters. See N3 for the empty id. |
| M7 `length` and `deferred` | Fixed (final entries). `pending` correctly refused. | Fix report and `pi-history.ts:193-212`. I did not re-run the SDK round-trip. |

## New findings

### Moderate

**N1. A checksum-valid but semantically refused last record is trimmed as "damage"** (`pi-history.ts:623-641`)
- The `try` block also wraps `state.apply(...)`. When `apply` refuses (`invalid-turn`, `invalid-entry`, `mismatch`) and the record is the last line, a writable restore treats it as a damaged tail and truncates it.
- Scenario: a real bug in an earlier writer, or a hand-edited journal, silently loses a valid last record. Only a recovery notice is left. It also hides a `mismatch` from a stale revision record.
- Fix: catch only envelope, JSON and checksum failures for the trim. Let `apply` refusals propagate as `corrupt`.

**N2. A shed display event leaves a gap, and an answer delta can be dropped** (`pi-isolation.ts:167-179`, `pi-runtime.ts:557-567`)
- `event()` takes `++this.sequence` before `push`. A dropped or merged event leaves a hole in `sequence`.
- A `textDelta` is dropped when the queue holds 256 items or 16 MiB and `findIndex` finds nothing to evict, for example 256 items made of text, terminal and usage events. Merging only joins same-`itemId` neighbours. Text that alternates with tool events can reach this state when the consumer stalls.
- The journal is unaffected, so only the live display loses text. Document it, or let `push` return a flag so the runtime can mark the turn "display incomplete".

**N3. An empty or long tool call id still breaks the chat** (`pi-history.ts:72`, `pi-inference.ts:9-12`)
- The journal requires 1 to 256 code points. `node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js:242` builds `id: toolCall.id || ""` for a server that sends no id.
- The assistant entry is flushed before the next effect. The journal refuses it, and S3 now ends the turn `failed` and `broken` with `journal-failed`. I found no id normalization in `pi-worker.ts`.
- Local call ids from 129 to 256 units pass the journal but fail `preparePiRequest` with `invalid-request` on every later request.
- Fix: have the worker give every tool call a stable id (non-empty, at most 128 units) before it reaches the SDK context. Align the two limits.

**N4. Partial usage is shown as the turn total** (`pi-runtime.ts:469-479,606-612`, `pi-isolation.ts:500-517`)
- When a call has unknown usage, `recordUsage` is skipped, so `turn.usage` sums only the known calls. The final `usage` event does not say that some calls were unknown. The journal correctly records `null` (`:469`, `:333`), but the displayed total looks authoritative.
- Fix: mark the total as incomplete (omit it when any call was unknown, or add a flag).

### Minor

- `turn.requestIds.size < 4096` (`pi-runtime.ts:294`) is a per-turn ceiling. Each tool iteration costs about four ids (inference, invoke, two entries), so a turn with about 1,000 tool iterations ends in `protocol-unsupported`.
- `restore` and `load` compute `entries.some(...)` per entry (`pi-history.ts:543`), which is quadratic in journal length. At the 131k record cap this is slow on the main thread.
- The `finish` write wait (`pi-runtime.ts:580-588`) cannot time out in practice, because `PiHistory.commit` is synchronous. The 2 s timer only matters for a different journal port.
- Idle timer in `consume` is not re-armed while waiting on the sink (`pi-consent.ts:246`). A sink that blocks longer than `idleMs` is reported as a server `timeout`. The worker acks in milliseconds, so this is theoretical.

## Checks that found no defect

- **Entry order at turn end.** The worker flushes before `settled` (`pi-worker.ts:570`). The host `finish` waits on `turn.writes`, then calls `complete`, which calls `endTurn` once. The `this.turn === turn` guard stops a second `endTurn` after the timeout path. `onExit` awaits `turn.completion` before `closeJournal` (`pi-runtime.ts:676-678`), so `endTurn` never follows `close`.
- **Completion and pending.** Every path out of `broker` settles `pending`: success (`:469`), failure (`:509`), revoke (`:553`) and deadline (`:333`). `turn.completion` has a no-op catch (`pi-isolation.ts:444`), so a failed turn creates no unhandled rejection.
- **Crash during `create`.** `open` closes the journal and deletes only a fresh allocation (`pi-runtime.ts:881-886`). A start failure closes it once through `closeJournal`.
- **Slot accounting.** Host and worker use the same limit of 4. The host frees an entry slot in `finally` after sending `stored` in the same tick, and the worker frees it on receipt. Reservations register synchronously after `reserve`, so no await sits between `reserve` and `register`. I found no deadlock between parallel tools, entries and one inference, because a flush waits only on calls that do not themselves wait on a flush.
- **Abort during a flush.** `reserve` lets entries pass after an abort. `register` rejects as a resolve for entries, so the flush loop still sends each entry. The host drains them.
- **Resume identity.** The worker checks the header id, the linear parent chain, the entry count and the leaf (`pi-worker.ts:429-456`) before `createAgentSession`.
- **Output buffer.** Verified by the scratch run above.

## Not verified

- Anything that needs a run: the specs, type checks and lint were not executed. I relied on the fix reports for test coverage.
- `chat-session.service.ts` beyond the diff, and the `activateSession` path.
- `pi-model-source.ts` beyond the `totalMs` use at `pi-consent.ts:309`, and `pi-protocol.ts` (S1 fix) beyond the report.
- The `pi-gate`, `pi-tools`, `pi-prompt` and `pi-connection` files (other lanes were editing them).
- Real Electron `utilityProcess`, real SDK entry timing for auto-compaction (whether it appends after the worker's final flush at `pi-worker.ts:570`), Windows and macOS, packaging.
