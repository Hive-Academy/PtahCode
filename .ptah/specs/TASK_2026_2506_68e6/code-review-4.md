# Fix round 3 review

**REVISE** — one minor test gap. No production regression found in `a714ab5300..34067f398c -- libs/` (decision 20).

| Fix | Implementation | What a revert would break |
| --- | --- | --- |
| Argument error boundary | Correct for all eight methods. Throwing reads return the fixed `invalid-argument` result. | Seven cases would reject. Reverting only `captureRegion` would pass undetected. |
| Monitor rounding | Validates all seven rounded values for finiteness and requires positive dimensions and scale. Signed origins remain valid. | Tiny dimensions or scale would round to zero and large coordinates or scale could overflow. The handler test expects fixed `backend-failure` replies, including for a physical width of 0.1. |
| Primary-preserving cap | Validates the entire list first. Keeps the first 16 if they include the primary, otherwise the first 15 and the primary. | A plain slice loses the 18th primary. The test checks order, contiguous IDs, `m15` resolving to `native-17`, rejection of `m16`, and pointer bounds on both retained and dropped displays. |

## New finding

**Minor — the region getter never reaches the service.** In `libs/backend/desktop-control/src/lib/desktop-control.service.spec.ts:1137–1150`, `Object.defineProperty` creates a non-enumerable getter. Spreading that object into `badRegionParams` omits `region`. I reproduced this in Node. The old parser also returns `invalid-argument` for a missing region. Define `get region(): LogicalRect { throw new Error(SENTINEL) }` directly alongside `monitorId: 'm0'` so reverting this method rejects the test call.

## Other checks

Compared both captures, movePointer, click, scroll, drag, pressKeys and typeText. The predicates, limits and check order are unchanged for ordinary inputs. Capability precedes session, then arguments, applicable monitor lookup and bounds checks, then execution. Malformed arguments retain `invalid-argument`, unresolved IDs retain `monitor-not-found`, and valid geometry outside the selected or available monitors retains `out-of-bounds`. Both captures now read the validated ID once.

Listing and capture use positions in the same capped sequence. `resolveMonitorById` checks the canonical ID and index range. Public results omit backend IDs. No added `any`, focus or raise calls, or unmarked swallowed catches. Both async observers have audit markers. The parser catch returns a structured error.

Focused desktop-control Jest passed 50 tests in 4 suites. Reviewed the handler tests and revert behavior by inspection. No source edits or reversions.
