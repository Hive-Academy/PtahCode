VERDICT: REVISE

# Architecture review — implementation-plan.md (TASK_2026_2404_442d, P1)

Scope: the 8 components / batches B1-B8 against task-description.md R1-R21, parity-inventory.md,
review-task-description-r2.md, decisions.md, context.md, root CLAUDE.md. Every load-bearing
`file:line` claim was re-read in code at HEAD `61f80b5169` (matches the plan's stated base). The
architecture (pure projection, card.trace nesting, port-based R21) is sound and unusually
well-evidenced; three defects block execution as batched.

## Findings

### F1 — Serious — Component 3 / B4: deleting `earlierAuthorsOf` breaks a spec no batch owns
Component 3 says "DELETE `earlierAuthorsOf` (`phase-plan.ts:524-537`) — replaced, no other caller".
There are two spec callers besides `route-decide.service.ts:595`: `phase-plan.spec.ts:12,28` (in
B4's write set) and **`pipeline/live-model-options.spec.ts:7,143`, which is in no batch's write
set**. Deleting the export breaks that spec's compile, so B4's
`npm run verify -- --related -p @ptah-extension/lane-routing` (and any jest run of the project)
fails on a file the B4 lane is not allowed to touch.
Fix: add `live-model-options.spec.ts` to B4's write set (replace its `earlierAuthorsOf` use with
`reviewCoverageOf` or an inline expectation) and drop the "no other caller" claim.

### F2 — Serious — Component 6 / B6: trace-mode compaction cuts brief fields, contradicting R1.4
Component 6 defines one ladder: today's trace ladder → rung (a) drop traces → **rung (b) drop
`fallbacks` then `warnings` from cards** → rung (c) over-budget error, and "expired → jump to rung
(a), then (b)". Trace mode enters this ladder and flows through rung (b). Approved R1.4 states the
opposite for trace mode: "no brief field shall be removed or shortened. When the result still
exceeds the budget after every trace field is cut, the call shall return the existing over-budget
tool error, **not a brief with fields removed**" (S5 revision, approved in r2). R1.6b's drop rule is
scoped to "a brief" (brief mode). As written the plan violates R1.4 and would also make the
deadline-expired path cut brief fields in trace mode.
Fix: one sentence — trace mode runs today's ladder → (a) → (c); rung (b) exists only in brief mode;
make the deadline guard mode-aware.

### F3 — Serious — B2 vs B3/B4: R15/R16 code lands in B2, its spec fallout is batched later
The plan's own Selection-fixes table assigns R16 expectation updates to
"`spread.spec.ts`/`route-off-golden.spec.ts`/`route-choice.spec.ts` where a no-usage-source lane
won by 5". `spread.spec.ts` is in B2, but `route-choice.spec.ts` and `route-off-golden.spec.ts`
are in **B4's** write set, while the R16 code change (delete `score.ts:500-503`) is in **B2**.
B2's inner loop (`npm run verify -- --related -p @ptah-extension/lane-routing`, CLAUDE.md:49) runs
jest-related specs; both golden specs import the pipeline that imports `score.ts`, so they run and
fail against stale expected picks B2 may not edit. Same shape, lower certainty: the R15 row lists
`compile-reasons.spec.ts` ("prior N (local)") which sits in B3 while `priorSource:'local'` is
emitted by B2's `scoreResolvedCell` change.
Fix: move `route-choice.spec.ts` and `route-off-golden.spec.ts` (spec-only edits) into B2's write
set; re-check whether `compile-reasons.spec.ts` fixtures flow through `scoreResolvedCell` and, if
so, move it to B2 as well (or move the R15/R16 code changes to B4).

### F4 — Moderate — B6 write set lists four files with no assigned change
B6's write set includes `MCP/spawn-route-resolver.ts`, `MCP/protocol-dispatcher.ts`,
`mcp-stdio/agent-tool.dispatcher.ts`, `SH/types/agent-process.types.ts`, but component 6 assigns
them nothing ("R21.2 moved to component 8 (batch B8)") and B8's write set lists the same four
files. Sequential, so not a conflict, but a B6 lane told to own files with no described change
invites scope creep and muddies B6's diff review.
Fix: drop the four source files from B6 (keep `spawn-route-resolver.spec.ts` for the R2.3 tests)
or state the B6 change they carry.

### F5 — Moderate — Fallback `on` table has an uncovered cell and diverges from the approved example
Component 5's table covers "lane primary → lane fallback" and "any primary → non-lane fallback"
only. The approved worked example's design card is the missing cell: subagent primary → antigravity
**lane** fallback with `["spawn-failed","run-failed"]`. The table also adds `review-rejected` to the
first fallback of every non-review card (no example card carries it) and withholds `spawn-refused`
from non-lane fallbacks, while the example's plan/implement Agent fallbacks include it. The example
is approved contract ("structure, enums and rules are the requirement"); the divergence is
defensible (a route+pin spawn can hit `unknown-lane`, `spawn-route-resolver.ts:289-290`) but is
nowhere recorded.
Fix: write the full 2×2 table (primary lane? × fallback lane?) covering the subagent-primary case,
and record the `on`-set divergence from the worked example in Decisions.

### F6 — Minor — Citation drift (right file/function, wrong lines)
`decide()` returns `gate.result` at `route-decide.service.ts:243-245` (plan: `:224-226`); reuse
usage-zeroing is `:221-226` (component 4: `:207-210`); `nowMs` getter `:860-862` (plan: `:859-861`);
`toLaneCandidate` spans `candidate.types.ts:115-143` (plan: `:115-133`); structured success branch
is `model-call.ts:372-382` (plan: ":336-380"); `orderScored` spans `phase-plan.ts:672-694` with the
overwrite at `:681-687` (plan: `:683-686`). No claim is wrong in substance; refresh the numbers.

### F7 — Minor — Assumption A3 is resolvable now, and resolves against its wording
A3 assumes "`orderScored` overwrites `total` without touching `parts`". In fact
`phase-plan.ts:686` copies `row.parts` whenever the spread row carries them, and
`spread.ts:148-153,169` writes `preference`/`override` into those parts. So the planned
"MODIFY `orderScored`" is likely a no-op; keep the check but expect "no change needed".

### F8 — Minor — R20.4 has no sweep; three parity-named tests appear in no test list
R20.4 requires every parity `keep`/`move` row to be reachable "with the test named there". The
plan's test plan never names: the parity `tier` row's new spec "no `modelTier` on non-Claude system
CLI cards" (R2.5), the `confidence` row's "band ignores model confidence" (R4.3), and the
runner-up row's "≥1 fallback whenever ≥2 eligible" (R5.1). All are covered only implicitly by B5's
acceptance R-numbers.
Fix: add a B5/B6 acceptance line mapping each parity row to its spec, or name the three tests.

### F9 — Minor — B2/B3 parallel same-project check stagger is asymmetric
B3's note says "run B3's checks after B2's lane is idle"; the symmetric case (B2's
`-t lint,typecheck` while B3's lane has half-edited files in `@ptah-extension/lane-routing`) is
unaddressed, and project-wide `tsc` sees the other lane's in-flight files regardless of order
(CLAUDE.md:66-67). Fix: state that each batch's project checks run only when both lanes are idle,
or serialize B3 after B2.

## Requirement coverage (R1-R21 → component / batch / test)

| Req | Component | Batch | Test (plan) | Gap |
|---|---|---|---|---|
| R1.1-R1.2 | 1 (C1), 5 | B1, B5 | schema superRefine; assemble-brief.spec (test 2) | — |
| R1.3 | C3 | B1, B6 | args spec + handler spec (test 7) | — |
| R1.4, R1.6 | 6 | B6 | compaction spec (test 6) | F2 (trace-mode ladder) |
| R1.5 | 5 | B5 | size spec ≤12,288 B (test 1) | — |
| R2.1-R2.5 | 5 | B5, B6 | safeParse contract spec (test 3), spawn spec (test 4) | R2.5 test unnamed (F8) |
| R3 | 5 | B1, B5 | schema refine + why checks (test 2) | — |
| R4 | 5 | B5 | band examples, determinism (test 2) | R4.3 test unnamed (F8) |
| R5 | 5 | B5, B7 | fallback walk; skills trigger map | F5 (`on` table); R5.1 test unnamed (F8) |
| R6 | 1 (enum), 5 | B1, B5 | warning codes in C1; card/route warnings (test 2) | — |
| R7.1-R7.4 | 2, 3 | B2, B4, B5 | hard-constraints + review-coverage specs (test 5) | F1 (deletion fallout) |
| R7.5-R7.7 | 2, 5 | B2, B5 | family alias cases (test 5); schema invariant | — |
| R8 | 5 | B5 | unavailable/modelsAtLimit/partial-limit (test 2) | — |
| R9 | 5, 6 | B5, B6 | ledger + concentration (test 2); window adapter spec | — |
| R10 | 4, 5 | B3, B5 | cold/next (test 2); seed warnings | — |
| R11 | 5 | B5, B6 | `OutcomeReportArgsSchema.safeParse` (test 3) | — |
| R12 | 5 | B1 (const), B5 | route identity block (test 2) | — |
| R13 | 3 | B4 (unit), B5 (wiring) | question-order spec; restated per-pass acceptance; model-refine agreement spec | — (rewrite verified correct) |
| R14 | 2, 3 | B2, B4 | score-choice floor cases; rank-for-spawn spec (R14.7) | — |
| R15 | 2, 3 | B2, B4 | score/score-choice/assemble-gate specs | F3 (compile-reasons.spec) |
| R16 | 2 | B2 | score.spec + golden/choice pick updates | F3 (specs in B4) |
| R17 | 3 | B4 | assemble-gate.spec: low-confidence 5-lane + payload-fit 2 | — |
| R18 | 3, 4 | B3, B4, B5 | preflight-answer/preflight/contracts specs; `isProposalLabel` | — |
| R19 | 4 | B3 | model-call + preflight specs; R19.2 record in component 4 | — |
| R20.1-R20.3 | 6, 7 | B5, B6, B7 | skills grep; tool schema test 7; unchanged-consumer specs (test 8) | — |
| R20.4 | all | B5-B7 | parity rows' named tests | F8 (no sweep) |
| R21 | 8 | B8 (after sibling PR) | gather spec (10-min/7-hour/newer-run); spawn-resolver `pinned-at-limit` | — |

## Verified claims (checks 2-6, condensed)

- **R13 correction is right.** Review and non-review phases run in two passes with separate caps:
  `route-decide.service.ts:559` (nonReview), `:573` pass-1 `runPass`, `:580` (reviews), `:598`
  pass-2; per-pass cap `runPass` `:804-812` (`DECISION_QUESTIONS_PER_CALL = 2`,
  `routing-constants.ts:52`). R13.2's old cross-pass example cannot occur; the restated per-pass
  acceptance is consistent. R13.3's "no logic change" holds: `runLaneRequest`
  (`model-refine.ts:184-196`) re-filters/re-slices a list `runPass` already sliced, so both cuts
  agree once `runPass` sorts by stakes.
- **Pure projection / card.trace**: `decide()` is the only wire seam (`:243-245`); commit/route
  records (`:481-505`), `decideHostGate` (`:450-465`), `gateSummary`
  (`decision-summary.ts:46-63`, reads in-process `GateResult`), and `rankForSpawn` (`:322-399`)
  all keep reading `GateResult` — R20.3 satisfied with zero edits there. Field collisions
  (`confidence/source/reason`, `route-decide-result.schema.ts:218-223`) justify nesting trace
  rows as `card.trace` (AD2).
- **R14**: lower-effort pairs win with no sample floor today (`score.ts:250-266`);
  `effortFixed` pins effort to policy (`:253`); exploration replacement at `:284-304`; effort
  order = `MODEL_EFFORTS` (`route-decide-result.schema.ts:105`); floor kinds = R1+R2 kinds
  (`tier-effort-policy.ts:34-76`); `rankForSpawn` scores via `scoreCandidate` (`:348`) on the same
  plans and stores effort at `:363`/`:374`, so a `scoreChoice`-level floor covers R14.7.
- **R15**: split pair confirmed (`score.ts:306-316`, `total: exploit.resolved.total` `:315`);
  capped-mode double count confirmed (`:473-475`,`:489-490`); `priorSource` enum lacks `local`
  (`:481`, schema `:115`); row `score` is the raw cell at `assemble-gate.ts:738`, bounded at
  schema `:217` (AD11 widening needed and planned).
- **R16**: the `no-usage-source → 0` branch is exactly `score.ts:500-503`; after deletion
  `LIMIT_ADJUST` (`routing-constants.ts:39-43`) gives room 0 > unknown −5 > near −10; non-lanes
  map to unknown (`:495`). Matches R16.1-R16.2.
- **R7/R7.7**: `forbiddenReviewerFamilies` ignores `reviews` (`hard-constraints.ts:126-135`);
  `earlierAuthorsOf` returns every earlier chosen phase (`phase-plan.ts:524-537`); rule order and
  `not-listed` at `:137-163,:288-290`; `SUBAGENT_FAMILY='claude'` (`lane-family.ts:23`),
  ptah-cli family = providerId (`:32-42`); provider ids `anthropic-api`
  (`anthropic-api-lane-entry.ts:6`), `claude-cli` (`claude-cli-provider-entry.ts:26`) — the AD3
  alias map is sufficient.
- **R17**: `computeLaneOfferDispositions` (`phase-plan.ts:429-484`, prune causes `:471-481`),
  caller `assemble-gate.ts:106`, `pushExcluded` guard point `:284-289` — all as planned.
- **R19**: System One copies `usage.output_tokens` verbatim (`model-call.ts:241-250`);
  `tokenCount` null-vs-0 semantics `:435-440`; structured branch never reports usage (`:372-382`),
  so `usage-unreported` will fire on every structured call — consistent with R19.1's "reported no
  usage" but worth knowing.
- **Compaction/budget**: ladder `route-tool-handlers.ts:93-213`, per-row `traceOmitted`
  `:116-121,:185`, over-budget error `:243-249`, budget `tool-result-budget.ts:99-102` (64,000 /
  25,600) — all as cited.
- **Testing entry**: `/testing` path pattern exists at `tsconfig.base.json:25,149,172,267,289`;
  lane-routing has **no package.json** (project.json only), so the tsconfig path (B5) is the whole
  change — no exports map to update; nx jest preset resolves tsconfig paths. Nx names verified:
  `@ptah-extension/lane-routing`, `@ptah-extension/vscode-lm-tools`, `@ptah-extension/shared`,
  `@ptah-extension/rpc-handlers`, `ptah-electron`. Verify commands and lane rules match
  CLAUDE.md:49,52,61-64 exactly.
- **Off-limits (check 5)**: no write set touches auth-providers quota readers/ledger, shared
  plan-limit types/utils, acp-runtime, agent-sdk provider-session, or usage-analytics;
  `SH/types/agent-process.types.ts` (`:528-550,:684-699`) is not a plan-limit file.
- **B8 (check 6)**: depends on B5+B6 and the sibling PR; nothing in B1-B7 waits on it; the port
  method is optional with fallback to today's state (`RouteCandidateSource`,
  `route-candidate-source.port.ts:29-52`); forwarding points verified
  (`protocol-dispatcher.ts:1467,1544,1566,1727-1730`; `agent-tool.dispatcher.ts:505,561,582,656`;
  bypass built at `spawn-route-resolver.ts:319-325` with `held?.reason === 'at-limit'` reachable).

## Score

6/10 — real gaps, sound foundation. The evidence work is band-7-8 quality: every load-bearing
citation I re-read (60+ across 24 files) was accurate in substance, the R13 correction and the
projection architecture are verified right, and the batch/verify rules match CLAUDE.md. What holds
it at 6: three Serious defects that would each stop a batch as written — a spec compile break in
no one's write set (F1), a direct contradiction of approved R1.4 (F2), and R15/R16 spec fallout
batched after the code that causes it (F3). Fixing F1-F3 (all plan-text edits, no re-architecture)
plus the F4/F5 write-set and table cleanups moves this to 8.

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| REVISE despite sound architecture | approve with notes / revise | F1-F3 each fail a batch verify or violate an approved requirement; all fixable in the plan text | yes |
| F2 judged a contradiction, not an ambiguity | contradiction / ambiguous wording | Component 6's single ladder plus "expired → (a), then (b)" routes trace mode through brief-field cuts; R1.4's "not a brief with fields removed" is unconditional for trace mode | yes |
| R13.2 acceptance rewrite accepted, not flagged | flag as requirements change / accept | Two passes with separate caps verified in code (`route-decide.service.ts:559-600,804-812`); the old example is impossible; the plan discloses the correction openly | yes |
| F3 scoped to the two golden specs | include compile-reasons.spec as definite / name it as re-check | The plan's own R16 row names route-choice/route-off-golden; whether compile-reasons fixtures flow through `scoreResolvedCell` needs one read the B2 lane can do | yes |
