VERDICT: REVISE

# Task-description review — `TASK_2026_2404_442d`

Document review of `task-description.md` (R1–R20) and `parity-inventory.md` against `context.md`, `decisions.md` (D5/D6), and `libs/backend/lane-routing` plus the spawn and outcome schemas. No source was edited. No tests or builds were run.

| Metric | Value |
| --- | --- |
| Overall score | 4/10 |
| Assessment | REVISE |
| Blocking | 2 |
| Serious | 6 |
| Moderate | 4 |
| Failure modes | 5 |

Score 4, not 5–6: P1 cannot be implemented as written. R2.3 and R11.3 fail against strict schemas, and P1 forbids the outcome-schema change R11 needs. Score not 3: the program split, parity table, and R13–R18 match the cited defects. D5/D6 are respected.

## Five logic questions

### 1. How does this fail silently?

The brief looks spawn-ready. `do` includes `tool` and omits `task`, so `ptah_agent_spawn` rejects it (`agent-spawn-args.schema.ts:87-138`) while the card says `status: chosen`. R7.2 with omitted `reviews` reports an independent review that can be the implement author. R8 lists a lane under `unavailable` while a card still selects another model of that lane. R19 can attach `usage-unreported` to a reused preflight that never called a model.

### 2. What user action produces unexpected behaviour?

An orchestrator that copies `do` into `ptah_agent_spawn`, the Agent tool, or `ptah_session_start`. A review phase that omits `reviews` on a route whose nearest earlier non-review phase is not the author that matters. A caller that passes `detail:'trace'` on a 9×12 roster and expects both the old traces and an uncut brief.

### 3. What input data produces a wrong answer?

Schema-max phase ids (64) at 100 phases with `do` left intact. A no-usage-source lane with n≥10 and a wide margin, which R4.2 can never mark `high`. An exploration substitution, where `scoreChoice` already publishes one pair’s total and another pair’s model (`score.ts:306-316`).

### 4. What happens when a dependency fails?

Provider `output_tokens: 0` on a real answer is specified (R19, `model-call.ts:249-250,435-440`). A model-list timeout is specified too broadly (R6.5). A question-cap drop is specified (R13) and matches the second slice (`model-refine.ts:184-196`). An outcome report built from `learn.bind` fails `OutcomeReportArgsSchema` (`lane-outcome.schema.ts:20-44`).

### 5. What is missing that the requirements never mentioned?

The phase prompt (and child-session `branch`) that every real spawn still needs. A map from fallback `on` values to host refusal codes. `rankForSpawn` / the post-exploration effort as in-scope for R14 (`context.md:47`). A family-identity criterion for ptah-cli versus subagents (only a risk row). Machine-wide lanes, correctly deferred to P2, but claimed in the P1 moat table.

## Findings

### B1 — R2 `do` is not a legal tool call

- Requirement: R2.1–R2.3, schema sketch `SpawnArgs`, worked example `phases[].do`, R5.2
- Evidence: `AgentSpawnArgsSchema` is `.strict()`, requires `task`, and has no `tool` key (`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-args.schema.ts:87-138`). `SessionStartArgsSchema` requires `task` and `branch` and has no `role` (`session-tool-args.schema.ts:45-73`). The resolver tells the agent to use “the child-session tool” (`spawn-route-resolver.ts:270-271`) and refuses a route on a subagent (`spawn-route-resolver.ts:264-268`). Skills still tell the agent to add the phase task (`lane-assignment.md:55-69`). The example `do` objects omit `task` and would fail `.strict()` because of `tool`.
- Impact: R2.3 (“passed unmodified”) cannot pass. Every lane, subagent, and child-session card teaches a call the host rejects. Putting `task` into every `do` also makes the 8,192-byte budget (R1.5) impossible, because the gate request is up to 8,000 characters.
- Fix: Split `{ tool, args }`. `args` is only keys that schema accepts, never `tool`, never the phase prompt. State that the orchestrator adds `task` from the phase handoff, and `branch` for `ptah_session_start`. Acceptance: `AgentSpawnArgsSchema.safeParse(args + { task })` succeeds, and a lane `args.route` resolves with no `policy-unjustified-pin` when `cli`/`ptahCliId` matches the route (`spawn-route-resolver.ts:254-279`). A different cli on that route is a pin (`spawn-route-resolver.ts:282-296`), which fallbacks must accept.

### B2 — R11.3 cannot be true inside P1

- Requirement: R11.1–R11.3, card `report`, `learn.bind`; out of scope “outcome-store schema”; backward-compat rule 4
- Evidence: `OutcomeReportArgsSchema` is a strict discriminated union (`libs/backend/lane-outcomes/src/lib/lane-outcome.schema.ts:15-44`). `deliverables` requires `paths`. `review` requires `verdict` and `target` (`runId` or `agentId`) and does not accept `reviews`. Host pairing parses the review deliverable and attaches by run id (`libs/backend/lane-outcomes/src/lib/lane-outcome-recorder.service.ts:375-400`), not by phase id. The worked example `bind` values are prose (“spawn result agentId”). P3 cites `lane-outcome-recorder.service.ts` under `cli-agent-runtime`; the file is under `lane-outcomes`.
- Impact: An agent that “fills `learn` and calls `ptah_outcome_report`” fails validation. The learning-loop moat does not close. Satisfying R11.3 needs a schema change P1 forbids.
- Fix: Delete “without further field mapping.” Say which fields are copied (`taskKind`, `routingSource` from card `source`, and `pin` when the spawned cli is not the primary) and which the agent still supplies after the run (`target`, `paths` or `verdict`). State that `report.reviews` is a hint for the review write-up, not an argument. Point P3 at `libs/backend/lane-outcomes/src/lib/lane-outcome-recorder.service.ts`.

### S1 — R7.2 weakens independence when `reviews` is omitted

- Requirement: R7.1–R7.3
- Evidence: `forbiddenReviewerFamilies` forbids every earlier chosen family and ignores `phase.reviews` (`hard-constraints.ts:126-135`). `earlierAuthorsOf` stops at this phase (`phase-plan.ts:524-537`). `reviews` may name any existing id, including a later one (`route-decide-args.schema.ts:111-120`).
- Impact: On code-review with no `reviews`, after implement=codex and tests=opencode, “nearest non-review” forbids only opencode. Codex can review the code it wrote, and R7.6 does not warn, because the covered family is opencode.
- Fix: Omitted `reviews` forbids every earlier chosen non-review family. A `reviews` id that is later in the plan or not `chosen` adds no family and adds a warning. Do not keep the nearest-only rule.

### S2 — R7.4 overrides other hard exclusions

- Requirement: R7.4
- Evidence: Exclusion order is at-limit, disabled, not-installed, capability, then reviewer-family (`hard-constraints.ts:137-163`). `not-listed` and user rules are separate (`hard-constraints.ts:288-290`).
- Impact: The criterion marks the phase `chosen` whenever any installed, enabled, not-at-limit outsider exists, including one that fails `missing-capability` or a user exclude. A correct capability failure fails the new test.
- Fix: The outsider must already be eligible aside from reviewer-family. The criterion is “not `unavailable` with reason `reviewer-family`,” not “always `chosen`.”

### S3 — `high` is unreachable for lanes without a usage source

- Requirement: R4.2, R16.3, worked example plan-review and code-review
- Evidence: `LIMIT_ADJUST` is confirmed-room 0, unknown −5, near-limit −10 (`routing-constants.ts:39-42`). `no-usage-source` is a special case of unknown (`score.ts:494-505`). R4.2 requires `limit = room` for `high`. R16.3 says `room` only for confirmed-room. The example’s grok review (n=18, margin 8) is `medium` only because limit is unknown.
- Impact: The confidence moat never rates the user’s strongest no-telemetry reviewer `high`. Quota uncertainty and thin evidence become the same band. `limit-unknown` already carries the quota fact (R6).
- Fix: `near` forces `low`. `unknown` does not. `high` stays n≥10 and margin>5.

### S4 — Partial at-limit is both `unavailable` and chosen

- Requirement: R8.1–R8.2, worked example `unavailable` antigravity versus design-review
- Evidence: Context finding 6 is per-model windows, not a dead lane. The example puts antigravity in `unavailable` with `models: ["claude-*","gpt-*"]` and still chooses `gemini-4-hydrogen-high`.
- Impact: An agent that treats `unavailable` as “do not spawn” skips a legal card. R8.1 and R8.2 disagree.
- Fix: `unavailable` is only an executor that cannot be selected for any model. Partial windows go on `lanes[]` (or a `partialLimits` list) and on the card warning. They are not repeated as a dead executor.

### S5 — Trace mode has two contradictory size rules

- Requirement: R1.2 versus R1.4; parity compaction row
- Evidence: A 9×12 result is estimated at 52–65 KB before brief fields are added (`task-description.md` context; `tool-result-budget.ts:99-102` caps at 64,000 chars). Compaction already drops traces (`route-tool-handlers.ts:137-213`, as cited).
- Impact: One test will require `candidates[]` on every trace response. Another will require those fields to be removed under budget. Both cannot pass on the reference route once brief fields are added.
- Fix: R1.2 applies to the object before compaction. After the ladder, trace fields may be absent and `traceOmitted` must be set. Brief fields are never shortened. Over budget after that, the existing tool error remains.

### S6 — Effort floor is not tied to the effort that is actually returned

- Requirement: R14; `context.md:47`
- Evidence: The exploit loop can pick a lower effort when the total beats the policy baseline by more than the closeness band (`score.ts:250-264`). Exploration can then replace the pair (`score.ts:286-304`). The returned `total` is the exploit total and `score` / `parts` / model come from the selected pair (`score.ts:306-316`). `rankForSpawn` stores `scored.effort` (`route-decide.service.ts:348-363`) and is the path context.md names. R14.5 correctly keeps `set.effort` pins (`phase-plan.ts:212` as cited).
- Impact: A gate-only check leaves pinned and bare spawns on the old rule, which is the dogfood failure (document-review resolved `low`). An exploration pair can still undercut the floor.
- Fix: R14 applies to the effort on the pair that is returned, after exploration, for both `runGate` and `rankForSpawn`. Name `scoreChoice`.

### S7 — R15 does not force one pair

- Requirement: R15.1–R15.2
- Evidence: Same `score.ts:306-316` split. `priorSource` is only `user` | `seed` | `neutral` even when the prior number is local (`score.ts:467-481`). Non-blended totals fold exploration into `learned` and also set `parts.exploration` (`score.ts:473-490`).
- Impact: Setting `score = total` without choosing a pair makes the ordered total belong to a different model than the card. Parts still will not sum.
- Fix: model, effort, parts, total, and trace `score` all come from the selected pair. Ranking uses that total. Exploration is in exactly one part. `priorSource: 'local'` when the prior number came from local evidence.

### M1 — `model-list-timeout` on every card

- Requirement: R6.5
- Evidence: Brief cards have no `candidates` array (R1.1). A timed-out lane is still in the phase inventory.
- Impact: One failed list stamps every card, which spends the 8 KB budget on repeated warnings.
- Fix: Put the warning on a card only when the chosen executor or a fallback names that lane, plus one route-level copy.

### M2 — R19 fires on intentional zeros

- Requirement: R19; parity preflight “usage zeroed on reuse”
- Evidence: `tokenCount` already returns null for a missing usage and returns 0 for a reported 0 (`model-call.ts:435-440`). Reuse zeros the tally (`route-decide.service.ts:221-226`, parity row).
- Fix: `usage-unreported` only when a call was sent and the provider reported 0 for a non-empty answer or omitted usage. A reused preflight stays distinguishable and does not warn.

### M3 — Fallback triggers are not operable

- Requirement: R5.2, R5.5; moat row “triggered fallbacks”
- Evidence: Refusal codes are `policy-unjustified-pin`, `unknown-lane`, `non-lane-executor` (`spawn-route-resolver.ts:62, 312-317`). Limit blocking is a separate gate. The example gives several fallbacks overlapping `spawn-failed` and no order.
- Fix: Try `fallbacks` in array order. Map each `on` value to the refusal or limit result that selects it. Say that a fallback cli on the same route is stored as `pin`.

### M4 — R1.6 is false for schema-max ids, and the example is not the oracle

- Requirement: R1.5–R1.6, Decisions size row, worked example note at `task-description.md:689`
- Evidence: Phase ids are up to 64 characters (`route-decide-args.schema.ts:22`). `why` is up to 160 (R3.1). A card with those fields, a route id, and an intact `do` is on the order of 750 bytes. One hundred of them exceed 64,000 characters before fallbacks. The published JSON abbreviates most fallbacks, truncates route ids with an ellipsis, and the architecture-review `why` never says `tie-break` while `decidedBy` is `tie-break` (breaks R3.2). The 7,407-byte measurement is not this JSON.
- Fix: Name one unabbreviated fixture, with bounded id lengths, as the only size oracle, produced by the assembler. If a schema-legal brief still exceeds 64,000 characters after fallbacks and warnings are cut, keep the existing over-budget error. Do not promise every 100-phase input fits with `do` intact. Make every example `why` contain its `decidedBy` token.

## Parity

No `keep` or `move` row is dropped. Proposed removals are empty, which matches D6. Two semantic edits are already disclosed (trace `score` becomes `total`; a reported output `0` becomes null).

What the brief stops showing, on purpose, is still in trace: per-candidate parts, preference diagnostics, prose `reason` / `explanation`, phase-scoped `user-rule:*` and `pruned`. Spawn records, the reminder, and outcome facts stay on the in-process decision (R20.3). That holds only if serialization does not replace the object those consumers read. The architect handoff already names that cut; keep it as a requirement, not an assumption.

R8 as written does drop a distinction the current `excluded[]` rule has: a partial window versus a fully excluded executor. That is S4, not a missing parity row.

`not-listed` remains only on `pin-unavailable` (`hard-constraints.ts:288-290`). It does not belong in the R8.1 state enum.

## P1 / P2–P4

The split is sound. P1 does not need the optimizer, burn forecast, matrix-key change, or seed rewrite. `projectedBurn: null`, advisory `expiresAt`, and warning codes `seed-stale` / `seed-unmatched` are reserves, not hidden P2–P4 work.

R14 and R16 will change picks. The risk row that says fixture expectations must move is right. Do not preserve a test that expects a lower effort under n<10, or `no-usage-source` to score 0 while other unknowns score −5, if R16.1 is kept.

## What would make the brief the differentiator

The contract shape is the right product. It is not yet an agent-operable one. After B1, B2, S3, and S4, the agent can spawn, can report an outcome the store accepts, can tell a hot lane from a thin cell, and will not skip a lane that still has a model. The cross-session count (codex already running elsewhere) stays P2; the moat table should not say P1 produces it. Family identity for Anubis / ptah-cli versus a Claude subagent needs an R7 criterion, not only a risk, or independence is a string compare the risk already doubts.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| REVISE rather than reject | Approve / revise / reject | R13–R18 and the parity table match the code; R2 and R11 do not | yes |
| R1.6 is Moderate, not Blocking | Blocking / Moderate | A bounded fixture can fit; the unbounded reading is what fails | yes |
| `expiresAt` constant stays with the architect | Reviewer picks a number / leave open | `task-description.md` open questions; registry has no clock | yes |

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| R1 | PARTIAL | S5, M4 |
| R2 | MISSING | B1 |
| R3 | PARTIAL | Example breaks R3.2 (M4) |
| R4 | PARTIAL | S3 |
| R5 | PARTIAL | M3; `do` inherits B1 |
| R6 | PARTIAL | M1 |
| R7 | PARTIAL | S1, S2 |
| R8 | PARTIAL | S4 |
| R9–R10, R12–R13, R16–R18, R20 | COMPLETE as requirements | R12 constant left open; R14/R16 will move fixtures |
| R11 | MISSING | B2 |
| R14 | PARTIAL | S6 |
| R15 | PARTIAL | S7 |
| R19 | PARTIAL | M2 |

Implicit requirement not in R1–R20: `context.md:47` effort floor on `rankForSpawn`.

## Edge cases

| Case | Handled | Concern |
| --- | --- | --- |
| Omitted `reviews` | NO | S1 |
| Later `reviews` id | NO | S1 fix |
| Capability exclusion with an outside family | NO | S2 |
| No usage source, large n | NO | S3 |
| Partial model window | NO | S4 |
| Trace over 64,000 chars | NO | S5 |
| Exploration changes effort | NO | S6, S7 |
| Reused preflight usage | NO | M2 |
| 100 phases, 64-char ids | NO | M4 |
| Child session / Agent prompt | NO | B1 |

## Verdict

- Recommendation: REVISE
- Confidence: HIGH on B1, B2, S1–S3, S6–S7 (schemas and cited lines read). MEDIUM on M4 byte arithmetic (estimated, not measured).
- Top risk: Shipping R2 as written makes every “copy `do`” spawn fail closed, so the brief never becomes the action the user asked for.
- What a robust revision adds: the B1/B2 contract fixes, the S1–S7 selection and size rules, and one unabbreviated assembler fixture as the size and `why` oracle.
