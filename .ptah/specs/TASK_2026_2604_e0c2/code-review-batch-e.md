Reviewed-Run: subagent:aac73c69429473c50
APPROVED

## Answers

1. No. Only the latest issued write can change the flag. Rejections and synchronous throws use the same guard as success (`delegate-first.service.ts:600–622`).
2. Yes for all three new charge sites. Exhaustion propagates through the shared budget and discards writes and conflict completion. The commit is masked or absent (`shell-write-classifier.ts:261,444,568,1037–1045,1060–1067`).
3. No differences in seven comparisons covering relative and absolute cd, multi-source cp and mv, cp -t, and install with and without -t (`shell-write-classifier.ts:284–291,423–471`).
4. Yes for a single path in the classifier, detailed below. I found no quadratic change in the service.
5. Some do. The old unchanged-entry return skips both retries and the newer-failure retry. It already passes the older-failure case expecting two writes (`delegate-first.service.ts:578–586`, `delegate-first.service.spec.ts:669–722`). The old classifier failed both folder limits and returned 5,000 writes on the copy-budget case. It already passed consecutive cd (`shell-write-classifier.spec.ts:428–432,1019–1045`). I did not run the four timing cases against the old code (`shell-write-classifier.spec.ts:999–1016`).

## Finding

**Minor — Pre-existing quadratic normalization** at `shell-write-classifier.ts:287–290`. For `"cd /" + "a".repeat(n) + "/b/../".repeat(Math.floor(n / 6)) + "; touch c"`, Node repeatedly scans the long first component while removing each b. The 4096 check runs after normalization. On Node 26.15.0 the classifier took 69, 271 and 1,283 ms at n of 40k, 80k and 160k. The old code also took 80 and 293 ms at 40k and 80k. This synthetic case returns unparsed but can stall the host. Bound work before normalization or use a linear component stack for long paths.

## Checks

- Reviewed the scoped diff and traced the retry and budget exits.
- Compared current and pre-change classifiers in memory by reversing the classifier diff. Timed the path above. Probed exhaustion after git commit via repeated cd, relative cp sources and cp -t joins. All three returned unparsed, zero writes, no conflict completion and a masked commit.
- Focused Jest through the review-e verification lock, in band with coverage off, passed both changed specs and all 107 tests. Service baseline conclusions are from code inspection.
