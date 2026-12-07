# Requirements review — TASK_2026_2408_b61a (task-description.md), revision round 1

VERDICT: APPROVED

Reviewer: kimi (cross-family; original raiser of finding 7 on TASK_2026_2404_442d).
Scoped re-review of the revised document against my round-0 review (12 findings: 6
Moderate, 6 Minor). Every citation the revision added or changed was re-verified
against the real source in this worktree, not taken from my prior wording. All 12
original findings are resolved; four new Minor nits were found during re-check —
none blocks approval.

## Resolution of the 12 round-0 findings

1. **Moderate — "windowKey thrown away" mechanism — RESOLVED.** The Context
   (task-description.md:30-52) now describes the full path: debug log at
   `agent-process-manager.service.ts:4525`, `laneLimitEvidence()` at `:4657`
   reading `classification.windowKey`, `MODEL_POOLS` containing only `antigravity`
   (`model-pools.ts:12-30`, verified), persistence via `recordWindowEvidence` at
   `:4666-4667` (verified), APM read-back at `:4354-4364` (verified), and the
   ledger flagged as TASK_2026_2402_3d80-owned with an explicit
   do-not-duplicate/conflict instruction to the architect. The true gap statement
   (`AgentProcessInfo` `agent-process.types.ts:420-425`, `LaneStopSignal`
   `lane-limit-evidence.ts:44-51`, lane-outcome store, `deriveLaneLimitVerdict`)
   is accurate. Requirement 1 AC1 and the Scope bullet were updated to match.
2. **Moderate — outcome-types citation — RESOLVED.** Now cites
   `LaneOutcomeRecord` at `lane-outcome.types.ts:97-178` and `LaneOutcomeSummary`
   at `:180-212` (task-description.md:55). Verified exact against the file; the
   summary's `Pick` list (`:181-212`) indeed has no reset or window field.
3. **Moderate — `phaseKind` precedent citation — RESOLVED.** Requirement 2 AC2
   now cites `lane-outcome.types.ts:124` with doc comment `:120-123`. Verified
   exact.
4. **Moderate — `PlanWindowKind` mischaracterization — RESOLVED.** Requirement
   1's preamble, the taxonomy open question (now recorded as Resolved per
   `decisions.md` #6), and the risk row all enumerate the real six members
   (`'five_hour' | 'weekly' | 'weekly_model' | 'monthly' | 'overage' | 'other'`,
   `plan-limit.types.ts:40-41`, verified) and now distinguish `PlanWindowKey`
   (what `claudeWindow()` returns, `lane-limit-classifier.ts:121`, verified) from
   `PlanWindowKind` (mapped by `laneWindowDescriptor()`, `:379-396`, verified),
   including the `weekly_model:<family>` → `weekly_model` mapping.
5. **Moderate — Requirement 3 AC1 precedence for an already-`at-limit` engine —
   RESOLVED.** AC1 (task-description.md:211-220) now scopes the unconditional
   override to `confirmed-room`/`near-limit` and adds: when the engine is already
   `at-limit` with its own known `resetsAt`, "report the earlier of the engine's
   reset and the stop's/outcome's reset, never a later one". `LaneLimitState` has
   exactly four members (`lane-state.ts:225-226`: `at-limit | near-limit |
   confirmed-room | unknown`), so AC1+AC2+AC3 now cover the entire engine-state
   space. One residual gap remains — see new nit (c) below.
6. **Moderate — AC4 artifact and dropped precondition — RESOLVED.** AC4
   (task-description.md:227-238) now names the R21.1 canonical text
   (`.ptah/specs/TASK_2026_2404_442d/task-description.md:597-601`, verified) and
   both code comments as sweep targets — `lane-limit-evidence.ts:105-106` ("A
   known engine state (anything but `unknown`) always stands") and
   `recent-limit.ts:9-10` ("a known engine state always stands"), both verified
   verbatim — and mandates the substance with the precondition explicit: no
   parsed reset + non-`unknown` engine → engine verdict with no 60-minute block
   at all (AC2); the ~60-minute bound only for no-parse + `unknown` engine (AC3).
   The flat "fall back to ~60 minutes whenever no reset parses" reading is
   explicitly disclaimed.
7. **Minor — finding-7 narrowing recorded as deliberate — RESOLVED.**
   Requirement 3's preamble (task-description.md:200-207) quotes my original
   suggestion ("engine `confirmed-room` + active recent-failure → `near-limit`")
   with the correct citation (`.ptah/specs/TASK_2026_2404_442d/review-crossfamily.md:161-164`,
   verified), names the parent's narrower reset-bearing decision, and records the
   reason (a transient misfiled 429 must not suppress a confirmed-room probe —
   the PR #1680 round-2 bug class, `TASK_2026_2405_c2fb/review-response.md:112`,
   verified). Nothing was lost in translation; the narrowing is now explicit.
8. **Minor — AC1 freshness comparison — RESOLVED.** AC1 now states the override
   applies with no freshness comparison against the engine's evidence age, cites
   the existing semantics ("a later success does not clear it",
   `lane-limit-evidence.ts:110-111`, verified), and instructs implementers not to
   invent a freshness gate.
9. **Minor — "N-hour" overstatement — RESOLVED.** The Context now states the
   five-hour branch matches only the literal `\b5[- ]hour\b` regex
   (`lane-limit-classifier.ts:100`, verified exact) and that other "N-hour"
   wordings fall through to `weekly`/`{}` (matches `claudeWindow()` at `:364-373`),
   with fixture research (Req 1 AC6) required to pin the real wording.
10. **Minor — Classification attribution/footprint — RESOLVED.** The
    Classification section now attributes "5+ files" to `decisions.md` #1
    (verified) and the "3 libs" phrasing to `context.md`'s Strategy section
    (verified, `context.md:20`), and lists the real footprint of about six libs
    plus the migration (the Full-depth trigger).
11. **Minor — Req 7 AC3 warning-card producer — RESOLVED.** AC3 now names
    `recentLimitOf()` (`recent-limit.ts:24-48`, verified), the `RecentUsageLimit`
    fact's four fields, `candidate.types.ts`, and `recentLimitDetail` in
    `libs/backend/lane-routing/src/lib/brief/warnings.ts:82` (verified — the
    `recent-usage-limit` card is built there), and extends the AC to that file.
    See new nit (b) on the exact line.
12. **Minor — Scope vs OQ1 Kimi tension — RESOLVED.** The Scope's in-scope bullet
    now excludes Kimi explicitly and points to Out of scope; Out of scope records
    the parent's decision (`decisions.md` #5, verified present) as a follow-up,
    not a gap; Requirement 1 AC4 makes no-Kimi-parsing a spec-compliant outcome;
    Open Question 1 is recorded as Resolved. The contradiction is gone.

## New Minor nits (non-blocking)

- **(a) Minor — Copilot citation range one line narrow** (task-description.md:45).
  The Context cites `copilot-acp-profile.ts:31-32` for "`kind: 'quota' |
  'rate-limit'` plus a reset". `kind` is at line 32 but `resetsAt?: number` is at
  line 33 (the interface spans `:31-34`). Range should be 31-33 or 31-34.
- **(b) Minor — `RecentUsageLimit` citation points at the field, not the type**
  (task-description.md:305). `candidate.types.ts:41` is the doc comment of the
  `recentLimit` field; the `RecentUsageLimit` interface itself starts at `:46`
  (fields at `:47-52`). (This imprecision originated in my own round-0 review.)
- **(c) Minor — AC1 silent on engine `at-limit` without its own `resetsAt`**
  (task-description.md:211-216). AC1's second sentence is conditioned on the
  engine having "its own known `resetsAt`". When the engine is `at-limit` with no
  known reset and a stop carries a future reset, the AC does not say whether the
  verdict adopts the stop's reset (presumably it should — it is the only known
  reset and can only improve `wait-until`). One clause would remove the doubt;
  the outcome is correct either way since the verdict is `at-limit` regardless.
- **(d) Minor — observation about `decisions.md`, not this document.** Decision
  #6's own shorthand enumerates `PlanWindowKind` as `five_hour`/`weekly`/
  `monthly`/`other`, omitting `weekly_model`/`overage`. The reviewed document
  cites the real six-member type from source, so this is only a traceability
  wrinkle for a later reader of the decision log.

## Re-verified load-bearing claims (no drift)

- The guard quote in the Context matches `lane-limit-evidence.ts:179-184`
  exactly; `futureReset` derivation at `:174-178`; `currentLaneLimitVerdict` at
  `:243-262` with the `resetEstimated` early-return, so the stale-estimate
  defect described in the Context is real.
- `RECENT_FAILURE_RETRY_MS` = 15 min (`:23`), `RECENT_FAILURE_BLOCK_MS` = 60 min
  (`:33`) — Requirement 3 leaves both untouched; the override stays scoped to a
  parsed, still-future reset (AC1), the no-parse paths (AC2/AC3) are today's
  behavior, so the PR #1680 round-2 bug is not reintroduced.
- `classifyLaneFailure` at `agent-process-manager.service.ts:4505-4531`,
  `stopResetAt` threading at `:4377-4381` (with `copilotLimit?.resetsAt` at
  `:4378`), `kimi-cli.adapter.ts:137` (`limitReader: { state:
  'no-reliable-source' }`), store eviction 90 days / 2000 rows at
  `key-value-lane-outcome.store.ts:144-154`, migration head still
  `0088_memory_owner.ts` (next free 0089), `wait-until:` built from the verdict's
  `resetsAt` at `lane-usage.report.ts:529-533`.
- `decisions.md` #5, #6, #7 exist and resolve the three former open questions as
  the document records; the ownership boundary still holds — no requirement names
  a TASK_2026_2402_3d80-owned file as an edit target (`PlanWindowKind` imported
  read-only, Copilot parsing left in `acp-runtime`).

## Summary

All 12 round-0 findings are fixed, and fixed correctly: the Context now tells the
truth about where `windowKey` goes (including the 3d80-owned ledger copy the
architect must not duplicate), the miscited lines are corrected, the taxonomy is
enumerated from the real six-member type with the `PlanWindowKey`/`PlanWindowKind`
distinction drawn, Requirement 3 AC1 now scopes the override to
`confirmed-room`/`near-limit` with an earlier-of precedence for an already
`at-limit` engine, and AC4 names the R21.1 text and both code comments while
keeping the engine-`unknown` precondition explicit. As the original raiser of
finding 7: the document still implements the parent's narrower, reset-bearing
decision — and now records that narrowing as deliberate with correct citations on
both sides. The four new nits are one-line citation/edge-case touch-ups that can
be folded in during architecture without another review round. Approved.
