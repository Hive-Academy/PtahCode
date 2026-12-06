# Cross-family review — TASK_2026_2404_442d (P1: Decision Brief + selection fixes)

Reviewer: cross-family review lane. Scope: `git diff main...HEAD` (6 commits, B1–B7) plus the
uncommitted B8 working-tree diff, against `task-description.md` (R1–R21), `implementation-plan.md`
and the batch reports. Review-only; no source or spec file was modified.

## Verdict: APPROVE

The branch implements the Decision Brief contract, the six selection fixes and R21 as specified.
The brief schema, its producers (`LR/brief/`, `route-decide.service.ts`) and its consumers (MCP
tool, Code Mode namespace, skills) agree; failure paths in gather are covered; the spawn path is
unchanged except the additive R21.2 warning. No Critical or Major defects found. Seven Minor
findings below; none blocks merge, but findings 1–3 should be fixed in this PR because they sit in
the agent-facing contract the task exists to ship.

## Findings

### 1. Minor — Garbled, duplicated sentence in the orchestration skill (both copies)

`/.claude/skills/orchestration/SKILL.md:43-45` and
`plugins/ptah-core/skills/orchestration/SKILL.md:43-45` (identical copies).

The B7 edit replaced "plus `overallConfidence`," but left the old trailing fragment, so the text
now reads:

```
`source`, `confidence`, `fallbackCause` and the decoded `modelProposal.value` with its
threshold, plus `usage`. If the tool is not listed, use the rules above.
`reasons` and `usage`. If the tool is not listed, use the rules above.
```

Problem: the sentence is duplicated and ungrammatical; the pre-flight recording instruction — the
exact prompt contract R20.1 requires to be precise — tells the agent to record `usage` twice and
`reasons` in a dangling fragment.

Failing scenario: an agent following the skill records a malformed decisions.md entry, or trips
over the contradictory instruction; a reviewer grepping for stale fields cannot tell whether
`reasons` is intentionally kept (it is — `PreflightWireSchema` still carries `reasons`).

Suggested fix: make lines 43–45 read "…`fallbackCause` and the decoded `modelProposal.value` with
its threshold, plus `usage` and `reasons`. If the tool is not listed, use the rules above." in both
copies, and re-run the B7 pair-diff check.

### 2. Minor — R5.5 acceptance test does not exercise a near-limit fallback lane

`libs/backend/lane-routing/src/lib/brief/fallbacks.spec.ts:49-52`.

The test titled "carries near-limit for a near-limit fallback lane (R5.5)" asserts the `implement`
card's `{ code: 'near-limit', lane: 'codex' }` warning — but codex is the *primary* of `implement`,
so the assertion exercises the primary branch of `laneWarnings`
(`libs/backend/lane-routing/src/lib/brief/warnings.ts:83-85` with `primary=true`), not the fallback
branch. No card in the reference fixture has a near-limit *fallback* lane (codex is only ever a
primary), so the `primary=false` path — the one R5.5 ("when a fallback's lane is near-limit, the
fallback shall carry the near-limit warning") actually specifies — has no test.

Failing scenario: a regression that gates the `near-limit` branch on `primary` (or drops fallback
lane warnings entirely) passes the suite; a card whose fallback lane is near-limit then ships
without the warning and the agent spawns into a limit it was told nothing about.

Suggested fix: in `fallbacks.spec.ts`, build a phase whose ranked list is
`[chosen kimi, fallback codex(near-limit)]` (or swap the `implement` fixture so codex is the
fallback) and assert the card carries `{ code: 'near-limit', lane: 'codex' }` from the fallback
pass; keep the existing primary assertion under its own title.

### 3. Minor — Unavailable review cards carry no `reviews` block (R7.5 wording)

`libs/backend/lane-routing/src/lib/brief/assemble-brief.ts:39-53` (the unavailable branch never
sets `reviews`); schema requires `reviews` only for *chosen* review cards
(`libs/backend/lane-routing/src/lib/contracts/decision-brief.schema.ts:295-297`).

R7.5 says "Every review card shall carry `reviews:{covers, authorFamilies, reviewerFamily}`". An
unavailable review card — precisely the card where the agent most needs to see which author
families starved the review (e.g. `reviewer-family` exclusion) — carries none; `coverage` is
computed for every review phase in `runGate` and could be projected with `reviewerFamily: null`
(the schema already allows null).

Failing scenario: code-review is `unavailable` with `exclusion.reason: 'reviewer-family'`; the
agent sees the exclusion reason and per-rule counts in `why`, but cannot tell from the brief which
phases/families the review was meant to cover, so it cannot decide whether to re-scope `reviews` or
accept the disclosed fallback without a second `detail:'trace'` call.

Suggested fix: in `cardOf`'s unavailable branch, emit
`reviews: { covers, authorFamilies, reviewerFamily: null }` when `facts.coverage` exists (review
kinds), and relax nothing in the schema (it already permits it). If the chosen-only narrowing is
preferred, record it as a decision against R7.5's wording; plan C1 implies it but the requirement
text was not updated.

### 4. Minor — `evidence.cold[].lane` names a subagent by bare type, inconsistently with sibling fields

`libs/backend/lane-routing/src/lib/brief/evidence-health.ts:21` uses `executorLabel`, which strips
the `subagent:` prefix, so the reference brief emits `{ lane: 'design', taskKind: 'docs', n: 0 }`.
The same executor appears as `subagent:design` in `evidence.next.try.executor`
(`evidence-health.ts:57`, full candidate id) and would appear as `subagent:design` in
`unavailable[].executor` (`decision-brief.schema.ts:241`). The worked example shows a third spelling
(`"lane": "subagent"`).

Failing scenario: an agent correlating `evidence.cold` with `unavailable[]` or with a card's
`do.args.subagent_type` must guess that `design` ≡ `subagent:design`; a lane literally named
`design` (a CLI id) would be indistinguishable from the subagent.

Suggested fix: use the full candidate id (`option.candidate.id`) for `cold[].lane`, matching
`evidence.next.try.executor` and the `unavailable[]` naming; update the assemble-brief expectation
(`assemble-brief.spec.ts:117`).

### 5. Minor — `modelsAtLimit.models` carries pool keys, not the "ids or patterns" R8.2 names

`libs/backend/lane-routing/src/lib/brief/lanes-ledger.ts:66-71` emits pool keys
(`models: ['claude-gpt']`). R8.2 specifies `modelsAtLimit:{models, window}` as "(ids or patterns)",
and the worked example shows `["claude-*", "gpt-*"]`. Assumption A8 allowed pool keys only if they
are not opaque; `claude-gpt` is a pool identifier, not a model id or a model pattern, and the pool
namespace is not documented in the brief.

Failing scenario: antigravity's Claude/GPT window is exhausted; the agent reads
`modelsAtLimit.models: ['claude-gpt']` and cannot reliably derive which spawnable model ids are
still usable (Gemini) versus blocked, so it cannot act on the `partial-limit` warning without
out-of-band knowledge of Ptah's pool keys.

Suggested fix: either emit label-derived patterns (the A8 fallback: `claude-*`, `gpt-*` from
`MODEL_POOLS` membership) or document the pool-key vocabulary in the `ptah_route_decide`
description / lane-assignment skill so the values are decodable. A schema comment alone does not
reach the agent.

### 6. Minor — R21.2 warning absent on the route+pin-override spawn path (the brief's own fallback flow)

`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts:287-304`.
The `pinned-at-limit` warning is added only in the no-route pin branch (`:329-331`). A fallback
spawn built from a card (`do.args = { cli, route }` naming a different lane than the route's pick)
resolves in the `spawnArgs.route` branch as `source:'pin', pinOverride:true`; when the ranking
returns `pin-held` with reason `at-limit` there, the spawn proceeds with no `routingWarnings` (and
no `routingBypass` — pre-existing).

Failing scenario: codex (primary) hits its limit at spawn time; the agent takes the card's lane
fallback to grok per R5.2a, but grok has since gone at-limit too; the route+pin spawn proceeds
silently and the lane fails in seconds — exactly the live-observation failure R21 was written from
(context.md: pinned grok spawn, `at-limit`, failed in 7 s), one branch over.

R21.2's letter ("in addition to today's advisory `routingBypass`") scopes the warning to the branch
that has a `routingBypass`, so the implementation matches the requirement as written; the gap is in
the requirement's coverage of the fallback path the brief itself creates.

Suggested fix: in the route+pin branch, when `ranked?.kind === 'pin-held' &&
ranked.reason === 'at-limit'`, attach the same `routingWarnings: [{ code: 'pinned-at-limit', lane:
namedLane, alternative: heldAlternative(ranked) }]`; add a resolver spec for a route+fallback pin
held at-limit. Alternatively, record the exclusion explicitly for P2.

### 7. Minor — R21.1 does not mark a confirmed-room lane with a fresh usage-limit failure

`libs/backend/lane-routing/src/lib/pipeline/recent-limit.ts:30-41` passes the lane's engine state
into `deriveLaneLimitVerdict`, whose U4 rule lets any known engine state stand; only
engine-`unknown` lanes can come back `at-limit`/`recent-failure`. R21.1's text ("A lane whose most
recent run in the last 6 hours ended with `failureClass: 'usage-limit'`, and which has no newer
successful run, shall be treated as `limit: 'near'` … even when its usage source is absent") has no
confirmed-room exception; the narrowing is documented in implementation-plan component 8 and
gather.spec.ts asserts it ("A known engine state always stands").

Failing scenario: a lane reads `confirmed-room` from a stale or partial window (e.g. the weekly
window has room but a per-day or per-model window does not), fails with `usage-limit` 10 minutes
before the gate, and is still picked with `confidence.limit: 'room'` and no `recent-usage-limit`
warning — the same shape of wrong pick R21 cites, on a lane whose usage source happens to answer.

Suggested fix: this needs a requirements decision, not code in this PR: either amend R21.1 to state
the confirmed-room exception (the shared function is the sibling task's and must not be forked),
or file a follow-up against the shared rule (engine `confirmed-room` + active recent-failure →
`near-limit`). Surface it to the user; do not silently ship the narrower reading.

## Verified correct (with evidence)

- **Brief contract and invariants.** `decision-brief.schema.ts` enforces R1.1 (no trace fields in
  brief mode), R3.2 (`why` contains `decidedBy`), R7.6 (`reviewer-family` ⇒ `needsDisclosedFallback`;
  `source:'pin'` ⇔ `pin-unavailable`), R8.1 (no card/fallback names an `unavailable[]` executor;
  listed once), route/phase consistency of `do.args.route.phaseId`, and `expiresAt ≥ issuedAt`.
  `decision-brief.schema.spec.ts` passes (390 lines of invariant cases).
- **Projection parity (R1.2).** `assemble-brief.ts` computes brief values once; trace mode only
  adds `card.trace` and trace top-level fields. Gate spec "stores the same route records for a brief
  and a trace call, and the same brief values" proves internal consumers (`commit`, route records)
  are mode-independent (R20.3).
- **Size (R1.5/R1.6).** Reference fixture asserts ≤ 12,288 bytes minified; compaction spec proves
  40 phases/32-char ids untruncated, 75 phases fit with trailing-card `truncated` cuts (fallbacks
  before warnings, `do`/`why`/`confidence`/`reviews`/`report` never cut), 100 phases/64-char ids →
  the over-budget tool error, and a mode-aware deadline guard (trace never enters rung (b)).
- **Selection fixes.** R7 coverage (`review-coverage.ts`) covers exactly listed-earlier-chosen or
  all earlier non-review chosen phases, ignores later/self/non-chosen ids (`reviews-ignored`
  warning), never covers earlier reviews implicitly; `reviewFamilyOf` maps `anthropic-api`/
  `claude-cli`/`claude` to one family with both-direction R7.7 tests. R13 `byStakes` (stakes desc,
  in-band total gap asc — `toOption.score` is `effectiveTotal`, plan order) is wired per pass and
  proven end-to-end ("asks the heaviest phases first in each pass"). R14 floor gates exploit,
  `concrete` promotion and exploration on the exact pair's own samples, with `EFFORT_FLOOR_PHASE_KINDS`
  pinned to policy rules R1/R2 by spec; `rankForSpawn` inherits it (R14.7 spec). R15 parts sum to the
  returned total on both paths (exploration delta carried in `parts.exploration`), row `score` is
  the total, `priorSource:'local'` added. R16 deletes the `no-usage-source` exemption; unknown
  causes share −5, room 0, near −10. R17 chosen id is recorded offered and skipped in `pushExcluded`.
- **R18/R19.** Gate and pre-flight proposals carry decoded `value` + `threshold`; the wire
  (`toPreflightWire`) drops the label; persisted calibration keeps labels (`isProposalLabel`).
  `output_tokens: 0` behind a parsed answer, or absent usage, reports `outputTokens: null` +
  `usage-unreported`; no flag when `requests === 0` (`noteUsage` returns before setting it).
- **Gather failure paths (R21).** `readRecentLimitInputs` makes one port call inside the gather
  deadline with the settlement margin; absent port, rejection, timeout and `null` all leave every
  lane unchanged and never mark `missing` (gather.spec covers all four). `recentLimitOf` only maps
  `at-limit`+`recent-failure` to `near-limit`; it never excludes (R21.1) and never touches quality
  cells (R21.3). The shared `deriveLaneLimitVerdict` is consumed, not forked.
- **R21.2.** At-limit pin proceeds with `routingWarnings:[{code:'pinned-at-limit', lane,
  alternative}]` beside the unchanged `routingBypass`; forwarded on HTTP and stdio (transport spec
  asserts `structuredContent.routingWarnings` on both); no warning for `ranked-lower`, unavailable
  ranking or unpinned spawns.
- **Code Mode parity (R18.1).** `RouteNamespace.decide` now returns `RouteDecideWire` and projects
  pre-flight through `toPreflightWire`; Code Mode (`ptah-api-builder.service.ts:928,944`) and the
  MCP handler share that one namespace object, so both surfaces return decoded proposals; the
  handler's own projection was removed (double projection no longer type-checks). rpc-handlers
  reads the service directly and keeps the internal labels for calibration.
- **Spawn path (R2.3, D6).** Card `do.args` + `task` resolves through the route with the card's
  `source` under off/advise/enforce with no ranking call; a lane fallback on the same route resolves
  as `source:'pin'`/`pinOverride` with no `policy-unjustified-pin` (resolver spec).
- **Contract compatibility (R2.1/R2.2/R11.3).** `route-brief.contract.spec.ts` safeParses every lane
  card and lane fallback of the reference brief against `AgentSpawnArgsSchema` (+`task`), a child
  session against `SessionStartArgsSchema` (+`task`,`branch`), and every chosen card's `report`
  against `OutcomeReportArgsSchema` — with no outcome-schema change.
- **Skills (R20.1, both copies).** orchestration and lane-assignment pairs are byte-identical to
  their plugin copies; agent-lanes differs only in the two pre-existing hunks (134–137, 358–365).
  Grep over `.claude/skills` finds `overallConfidence`/`candidates[]`/`explanation` only in the
  trace-mode paragraph of lane-assignment.md. `do.tool`+`do.args` consumption, fallback trigger
  mapping, `learn.afterRun`, `refreshIf`/`expiresAt` and `pinned-at-limit` are all documented.
- **Windows/ledger (R8/R9).** `laneLimitWindow` picks the highest-used applicable window (the same
  set `ptah_agent_list` renders), never estimates; `unavailable[]` lists only whole-executor,
  phase-independent exclusions and never a lane with a non-at-limit pool; `near-limit-concentration`
  fires at ≥ 2 primaries on a near-limit lane; `expiresAt` caps at the earliest reset of a chosen
  near-limit lane (spec).

## Checks run (focused, per lane rules)

- `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json` — pass; same for
  `tsconfig.spec.json`, `libs/backend/vscode-lm-tools/tsconfig.{lib,spec}.json`,
  `libs/shared/tsconfig.lib.json` — all pass.
- `npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath`
  brief specs (assemble-brief, do-args, confidence-band, fallbacks), recent-limit, gather,
  route-decide.gate, route-decide.preflight, decision-brief.schema, review-coverage,
  question-order, hard-constraints, score-choice — 13 suites, 334 tests, all pass.
- `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts …` route-tool-handlers,
  route-tool-handlers.compaction, route-brief.contract, spawn-route-resolver,
  route-namespace.builder, agent-spawn-limits.transport — 6 suites, 174 tests, all pass.
- `npx eslint` on 18 changed source files — 0 errors, 1 pre-existing `max-lines` warning
  (`gather.ts`, 983 lines; over the limit before this branch).
- Not run (forbidden for this lane): `npm run verify`, nx, builds, e2e. CI runs the full gate.

## Observations (non-blocking)

- Pass-2 review coverage is computed twice (before the pass for the question, after it for the
  stored plan); with an explicit `reviews:['<earlier review>']` the asked plan and the stored plan
  can differ. Pre-existing (same shape as `earlierAuthorsOf`); noted in the B5 report.
- `seed-unmatched` carries no `detail` (the host's `catalogReason` may embed model ids); the worked
  example shows one. Safe direction; add the detail only if product wants it.
- The `ptah_route_decide` description sits at ~996 of the 1000-char sweep budget; any P2 addition
  needs a cut elsewhere (B6 note).
- `route-decide.service.ts` and `assemble-gate.ts` remain over `max-lines`; both were over before.
- Lane skills note: this review needed no UI/design skills (no rendered surface); the available
  invocable skills in this environment are the built-ins only, which sufficed. Nothing was missing
  that blocked the review.
