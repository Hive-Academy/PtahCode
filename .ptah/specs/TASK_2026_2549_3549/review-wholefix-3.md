# Review wholefix-3

Verdict: Approve

Checks: provider-session-usage-capture.spec.ts (11 passed) and pi-packaging.spec.ts (4 passed), focused jest only.

1. (a) Fixed. provider-session-usage-capture.ts:58-60 nulls cost and sets basis 'unknown' whenever `observedSubtotal` is defined (set by the ledger only for an incomplete Pi turn, provider-session-usage-ledger.ts:224, including a zero subtotal). The model row, turn total and authority ('unpriced') all agree. Complete turns leave observedSubtotal undefined, so they use turnPrice.totalCost, costBasis and the provider-reported/model-priced authority exactly as before (line 66 now compares against knownCost, which equals totalCost there). The existing priced-turn tests (spec :34, :50) still pass.
2. (b) Fixed. pi-packaging.spec.ts:33-35 filters basenames matching .spec. or .test. before scanning; spec :54 tests both exclusions and a kept production file.
3. Minor, test gap: capture spec:109 covers the resume path, and the new unit test at the top of the file covers the row, but no assertion shows that a complete Pi turn still persists a non-null cost next to an incomplete one in the same capture spec (covered only indirectly by the earlier non-Pi tests). Optional.
4. Minor: the resume test builds the seed by hand using the SQLite NULL rule, not through the real store, so it proves the contract, not the SQL. Acceptable.
5. Minor: the basename regex ignores files under __tests__ or *.d.ts directories; none exist in the scanned tree today.

No new defects found.
