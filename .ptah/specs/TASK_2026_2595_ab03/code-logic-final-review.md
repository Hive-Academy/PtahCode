APPROVED

No open Blocking or Serious defect found in `origin/main...HEAD`.

## D8 findings

1. Fixed — A failed refresh marks the saved success. Routing checks that mark even within 30 seconds (`plan-usage.service.ts:419-425,678-682`).
2. Fixed — A late success retains the highest later failure sequence. An earlier failure cannot mark a newer success (`plan-usage.service.ts:678-681,712-717`).
3. Fixed — Routing checks provider age on every available cache hit, using read time, then fetch time, then insertion time (`plan-usage.service.ts:419-425,639`).

## Minor — An ordinary cache hit can start a pinned read at the TTL boundary

`libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:380-382,419-421,429-433`

An ordinary caller passes the TTL check at 29,999 ms. If the second clock sample reaches 30,000 ms, the service starts or pins a background read without opt-in. The returned snapshot still follows the ordinary rule. This boundary race predates D8 on the branch. Guard the refresh with `options.background` and use one clock sample.

## Scope and evidence

D8 adds no regression for ordinary callers. They retain the 30-second rule and ignore the routing marker. With an empty scope, a newer transient failure leaves no entry to mark and an older success may populate it. I found no serious impact from that accepted case.

Reviewed both requested diffs and traced routing through lane lookup. Focused Jest passed all 97 service tests, including the three D8 regressions. The clock boundary finding is from code inspection.
