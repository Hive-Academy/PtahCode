# Code Logic Re-Review (Round 2) — `TASK_2026_2382_878f`

Read-only verification of the fix round against the round-1 findings
(`code-logic-review.md`: B1, S1, M1, M2, M3, FM5) in the uncommitted working diff of
`.claude-worktrees/lane-provider-failures`, plus a hunt for defects the fixes introduced.
Fix-round claims: `.ptah/specs/TASK_2026_2382_878f/fix-round-report.md`. No source or git
writes performed.

## Summary

| Finding | Status | Evidence |
| ------- | ------ | -------- |
| B1 — model-written text classified as quota notice | **Resolved** (one minor residual, N2) | `lane-limit-classifier.ts:247-252`, `agent-process-manager.service.ts:4352-4356`, specs below |
| S1 — unbounded error-derived resets | **Resolved in code** — but the fix left a stale test (N1) | `lane-limit-classifier.ts:38,240-243`, `review-lane-selection.ts:24,34` |
| M1 — duplicate pool classifiers | **Resolved** | `review-lane-gateway.ts:6,183,196,221`, `cli-agent-runtime/src/index.ts:186` |
| M2 — unmapped agy group blocks all pools | **Resolved** | `lane-limit-lookup.service.ts:316` + spec |
| M3 — lane-health timestamp mixing | **Resolved** | `scripts/lane-health.mjs:28-36` |
| FM5 — abort swallowed during substitution listing | **Resolved** | `review-lane-gateway.ts:198-201` |
| **N1 (new, serious)** — lens-stage spec contradicts the 8-day clamp | open | `lens-stage.runner.spec.ts:268` vs `review-lane-selection.ts:34` |
| N2 (new, minor) — residual false-positive surface of the anchored check | open | `lane-limit-classifier.ts:247-252`, `agent-process-manager.service.ts:4353-4355` |
| N3 (new, minor) — duplicated 8-day constants across libs | open | `lane-limit-classifier.ts:38`, `review-lane-selection.ts:24` |

## Per-finding verification

### B1 — resolved

`classifyAntigravityQuotaNotice` (`lane-limit-classifier.ts:247-252`) accepts the notice
only when everything before the match is whitespace plus an optional `⚠`/`⚠️`
(`!/^\s*(?:⚠️?\s*)?$/.test(text.slice(0, match.index))` → null), and rejects texts
carrying `MODEL_CAPACITY_EXHAUSTED`. The manager now routes turn **error** segments
through the unanchored classifier (CLI-originated text) and only the joined
`text`/`info` tail through the anchored check (`agent-process-manager.service.ts:4352-4356`).
The real event still classifies: the observed ACP notice chunk is `'\n⚠ Third-party…'`,
whose 3-char prefix passes the anchor test. Coverage added and verified passing:

- quoted mid-sentence → `completed`, no owner evidence
  (`agent-process-manager.service.spec.ts:4907-4918`, "does not classify a quota notice
  quoted in successful output");
- standalone notice → `failed`/`quota`/`usage-limit` + `claude-gpt` pool evidence
  (`agent-process-manager.service.spec.ts:4920-4931`);
- anchor/cap unit cases (`lane-limit-classifier.spec.ts:27-32`) — ran it myself:
  63/63 pass.

The realistic quoting vectors from round 1 (fixture quoted mid-sentence, inside a code
fence, or after any prose) are all blocked by the prefix anchor. Residual: N2 below.

### S1 — resolved in code

`capReset` clamps every classifier result to `observedAt + MAX_ERROR_DERIVED_RESET_MS`
(8 days) at the single exit point of `classifyLaneLimit` and in
`classifyAntigravityQuotaNotice` (`lane-limit-classifier.ts:38,240-243,234,251`). Real
windows fit: claude/codex clock-time resets < 24 h, agy ≈ 5.1 days, weekly ≤ 7 days; no
classifier path produces monthly resets. Review-side, `reviewLaneStopResetAt` clamps to
`now + 8d` while preserving shorter resets (`review-lane-selection.ts:24,34`) — verified
passing myself (4/4, incl. "caps distant resets while retaining five-day resets": 999 d →
8 d, 5 d → 5 d). The stopResetAt-from-registeredResets fallback
(`agent-process-manager.service.ts:4390-4400`) can still surface provider-stated ledger
resets > 8 d, but those are provider-stated timestamps, not error-derived text — out of
S1's scope. **However**, the clamp change was not propagated to one existing spec → N1.

### M1 — resolved

The gateway now imports the shared `antigravityModelPool` (exported at
`cli-agent-runtime/src/index.ts:186`) for the scope check, the spawn recheck, and the
Gemini candidate filter (`review-lane-gateway.ts:183,196,221`). Gateway and lookup can no
longer disagree; unmapped ids consistently resolve to `undefined` scope → `unknown`
state → conservative no-substitution on both sides. The round-1 divergence (gateway
regex accepting names the runtime mapper rejected) is gone.

### M2 — resolved

Windows with an unrecognized non-empty agy group now get
`modelScope: \`unmapped:${window.group}\`` (`lane-limit-lookup.service.ts:316`), which
equals no real pool and no `undefined` scope, so it applies to no lane
(`lane-state.ts:76-81`) while still marking list-only lookups `modelScopeUnresolved` →
`unknown`. An unknown future group now blocks nothing instead of everything. Spec:
"ignores unknown Antigravity groups for mapped pools" (Image models at 100% blocks
neither pool). Corner noted, not a finding: an empty-string group would stay unscoped —
the parser's `GroupSchema` requires a name and real agy groups are named.

### M3 — resolved

`scripts/lane-health.mjs:28-36` parses ISO timestamps via `Date.parse` and glog
timestamps via local-time `new Date(y, m-1, d, h, m, s, ms)` (matching glog's local
semantics), compares as epoch numbers, and prints the winner as ISO. The string-ordering
defect is gone. Diagnostic-only; not re-executed here (single-run rule from lane C still
applies), but the parsing logic reads correct, including fractional seconds and the
no-glog branch.

### FM5 — resolved

The substitution `catch` now rethrows when the caller's signal aborted
(`review-lane-gateway.ts:198-201`), so cancellation propagates out of `choose()`
immediately; the 8 s catalog timeout (signal not aborted) still degrades to
`undefined`/lane-skip as intended.

## New issues introduced by the fix round

### N1 (serious) — `lens-stage.runner.spec.ts` far-future row contradicts the 8-day clamp; next native review-core run fails

- File: `libs/backend/review-core/src/lib/stages/lens-stage.runner.spec.ts:268` vs
  `libs/backend/review-core/src/lib/lanes/review-lane-selection.ts:24,34`.
- The row `['a far-future reset', 'usage-limit (resets at 2026-12-10T00:00:00.000Z)', 9 * 24 * 60]`
  asserts the codex lane is still blocked at `startedAt + 9 d − 1 ms` and free at `+9 d`.
  With the clamp, `reviewLaneStopResetAt` returns `min(+9 d, +8 d) = 2026-12-09T00:00Z`,
  so at the first check the stop is already expired, `choose()` returns codex (not the
  expected claude + `at-limit` fallback), and the assertion at
  `lens-stage.runner.spec.ts:280-283` fails. Verified numerically: expiry
  `2026-12-09T00:00:00.000Z` < first check `2026-12-09T23:59:59.999Z`.
- Timeline evidence: the passing native run (`.ptah/tmp/native-review-core-2.log`, 513/513
  at 13:55:02) predates the clamp edit (`review-lane-selection.ts` mtime 14:04:53); the
  spec was last edited 13:54:27 — i.e. the test was adjusted to the *unclamped* behaviour
  and never re-run after the clamp landed. The post-clamp `verify --related` run
  (`.ptah/tmp/verify-related-2.log`, exit 1) failed review-core only via the known
  plain-jest SIGSEGV on the SQLite suites (Nx terminal output 975112309063831650: worker
  SIGSEGV in `lens-stage.runner.spec.ts`, `dry-run-fixture.spec.ts`,
  `verification-stage.runner.spec.ts` — suites crashed at load, tests never ran), so no
  valid post-clamp execution of this spec exists. The fix report's review-core jest run
  covered only `review-lane-selection.service.spec.ts`.
- Impact: the next `npm run test:native -- review-core` (required by the task workflow)
  and CI go red on a product change that is otherwise correct.
- Fix (one line): change the expected cooldown for the far-future row from `9 * 24 * 60`
  to `8 * 24 * 60`, matching the clamp (the unit spec already pins 999 d → 8 d). Do not
  remove the clamp instead — that would reopen S1.

### N2 (minor) — residual false-positive surface of the anchored notice check

- File: `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.ts:247-252`,
  `agent-process-manager.service.ts:4353-4355`.
- The anchor constrains only the text *before* the notice. A turn whose entire output
  *begins* with the exact notice sentence (whitespace/⚠ only before it) still classifies
  as quota no matter what follows — e.g. a user asks an agy lane to "repeat this error
  verbatim" and the model complies as its whole opening. Also, the previous 16 KB tail
  bound (`LIMIT_CLASSIFIER_TAIL_CHARS`) was dropped: the whole turn's text/info is now
  joined and scanned (linear, exit-time only — cost is acceptable, but a suffix rule
  would also tighten the anchor). Likelihood is far below round 1's anywhere-in-16 KB
  exposure; acceptable to ship, worth a follow-up: require the text after the duration to
  be whitespace/punctuation only, or require the turn to contain no `tool-call` segments.

### N3 (minor) — the 8-day ceiling exists as two independent constants

- File: `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.ts:38`
  (`MAX_ERROR_DERIVED_RESET_MS`) and
  `libs/backend/review-core/src/lib/lanes/review-lane-selection.ts:24`
  (`MAX_RESET_COOLDOWN_MS`). Same value, two libs, no shared source — they can drift, and
  the gateway emits resets capped by one while selection clamps by the other. Move one
  into `@ptah-extension/shared` (where the classifier's reset resolvers already live) or
  cross-reference them in comments.

## Checks run for this re-review (focused, per lane rules)

- `npx jest --config libs/backend/review-core/jest.config.ts --runInBand --coverage=false --runTestsByPath …/review-lane-selection.service.spec.ts` — 4/4 pass (current tree).
- `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath …/lane-limit-classifier.spec.ts` — 63/63 pass (current tree).
- Numeric simulation of the clamp vs the lens-stage check times (node one-liner) — N1 confirmed.
- Did **not** run `lens-stage.runner.spec.ts`: it imports `@ptah-extension/persistence-sqlite`
  at module level (`lens-stage.runner.spec.ts:2`) and the SQLite suites segfault under
  plain jest (observed in the post-clamp verify run); per lane rules it must run via
  `npm run test:native -- review-core`, which is the coordinator's step.
- `.ptah/tmp/verify-lt-2.log` (lint+typecheck of the final tree, after all source edits):
  10/10 tasks succeeded — the fix round's static checks are independently confirmed.

## Verdict

All six round-1 findings are resolved with correct, tested implementations; the anchored
notice check, the reset caps, the shared pool classifier, the `unmapped:` quarantine, the
abort rethrow, and the epoch timestamps each do what the fix report claims, and no new
product-logic defect was found. One serious test-level defect remains: N1 leaves the
required native review-core suite red on the next run — a one-line expectation fix
(`9 * 24 * 60` → `8 * 24 * 60` at `lens-stage.runner.spec.ts:268`). N2/N3 are follow-up
minors and do not block.

VERDICT: CHANGES REQUIRED
