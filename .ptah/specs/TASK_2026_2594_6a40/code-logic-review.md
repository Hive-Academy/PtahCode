REVISE

### Moderate [P2] Preserve nonzero usage before confirming an idle window

`libs/shared/src/lib/utils/plan-limits/window-state.ts:279-281`

The new idle-window branch treats a rounded zero as proof that the provider reported no use. A valid Antigravity weekly bucket with `remaining_fraction: 0.9996` and no `reset_time` has 0.04% usage. The parser accepts this input and rounds it to 0% before emitting `provider-unofficial` with no reset (`libs/backend/auth-providers/src/lib/quota/readers/antigravity-usage.parser.ts:36-37,70-72,89-97,141-142`). The old classifier returned `not-confirmed`. The new one returns `ok`, contrary to the task requirement that nonzero usage without a reset retain its prior state.

The reader sets `windowSetEstablished: true` for parsed windows (`antigravity-cli-usage.source.ts:578-579`). With the other applicable windows healthy and no blocking evidence, the lane now receives `confirmed-room` (`libs/shared/src/lib/utils/plan-limits/lane-state.ts:442-445`). The classification change follows directly from the code. How often the CLI emits such fractions is unknown.

Preserve a positive percentage for positive usage that would round to zero, or carry an exact idle indication from the parser. Add a parser-to-classifier regression case comparing 0.9996 with 1 when the reset is absent.

### Review evidence

I found no bypass of an active limit. Window exhaustion, reset passage, estimated usage and age checks still precede the changed branch. The ledger preserves the usage observation time when carrying usage forward. The Antigravity parser is the only production writer of unofficial readings I found. Its enabled windows supply usage and its disabled windows skip carry-forward. I found no new mixed-source confirmation path.

Lane classification still prioritizes active owner and window limits. The spawn gate, lane lookup, routing and review selection retain their at-limit checks. The finding affects confidence, ranking and presentation. It does not establish that an exhausted lane can start.

All five changed suites passed in focused Jest runs, with 201 shared tests and 47 chat UI tests. The revised fallback test still exercises an unconfirmed active pool using an estimated reset. The new idle tests start with already normalized percentages, so they miss the rounding boundary.
