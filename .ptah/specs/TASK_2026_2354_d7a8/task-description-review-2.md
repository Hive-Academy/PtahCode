# Re-review: task-description.md (round 1)
Verdict: REVISE
Reviewer: team-leader subagent (in-process). Author: Kimi Code (CLI lane). Scope: the fixes only.

## Finding status

| Finding | Status | Note |
| --- | --- | --- |
| Blocking 1 | fixed | R30 names inputs (turn text, lib/file counts), outputs (`taskType`, `depth`, `engineering`), the cited rule table (SKILL.md:14-44) and a fixture table with the context request as FEATURE/Full; AC4 tests it. |
| Blocking 2 | partly fixed | R26/R27/R28/R34 cover local and remote Ollama. A remote probe that returns `resident === null` is still undefined, and it can leak into the non-Ollama path (New defect 1). |
| Serious 1 | fixed | R9 and AC4 list model-cold, low-confidence, unavailable scope and null engineering, one fixture each. |
| Serious 2 | fixed | R6 requires `effectiveLaneState` and `{ allowCliFallback: true }`; AC3 has CLI-only, cooldown and full-window fixtures. |
| Serious 3 | fixed | R32 covers route-only, a mismatch treated as a pin, record lifetime and resume. "Routing reset" is not defined (Minor 3). |
| Serious 4 | fixed | R31 matches D11: a 12/8/4/2 boost, no pin, at-limit never wins. Host `source` overrides `routingSource`. |
| Serious 5 | fixed for local | Formula `ceil(size*1.25)` from `/api/tags`, `SYSTEM_ONE_LOAD_TIMEOUT_MS`, local null rule, one shared guard keyed by `(baseUrl, model)` in R34. Remote null: see New defect 1. |
| Serious 6 | fixed | R13 names the user seed path, the packaged asset, the compiled fallback, the matrix overlay, the reload triggers, and the missing-file and invalid-file paths. |
| Serious 7 | fixed | R12 states next-turn delivery; `## Scoring` has the admitting-turn row. |
| Minor 1-7 | fixed | Citations corrected, `force` preserved and cited, compact roster, badge states for all kinds, machine-independent seed, the compiler range, delivery order. |
| Minor 8-9 | n/a | Notes only. No removal proposed; R25 and the out-of-scope list keep `force`, pins, `route`, resume and model overrides. |

## New defects

1. **Serious, R19/R26/R34: on a remote target, a failed `/api/ps` probe can still lead to a cold-load POST.**
   R26 defines `resident === null` only for a local target. R34 blocks the POST only for a "known Ollama target", and the
   only way to make a target known is a successful `GET /api/ps` (R19). On the planned LAN server, a `custom` Ollama
   daemon whose `/api/ps` probe fails or times out is therefore not known. Ollama also answers `GET /v1/models`, so the
   R34 non-Ollama path passes the reachability check and POSTs. That is the 15 s abort during a load (context.md:43-56).
   A fixture cannot decide this case from the text. Exact change: (a) In R26, `resident === null` forbids the POST for
   every `ollama` selection and for every `custom` target not yet classified as non-Ollama, local or remote. (b) In R19,
   classify a `custom` target as non-Ollama only when `GET /api/ps` returns an HTTP 404 or another non-Ollama response.
   A transport failure or timeout leaves the target unclassified. (c) Keep the classification in the R34 guard state
   keyed by `(baseUrl, model)`. (d) Add a remote null-residency fixture to AC7.
2. **Minor, R33: the source of "task type and depth used by that session" is not named.** The host does not see the
   session's choice unless a route carries it. Gate-0.1 route records already take `taskType`/`depth`
   (`libs/backend/lane-routing/src/lib/contracts/route-decide-args.schema.ts:76-80`). Change: take them from the route
   record: the gate-0.1 args, or the R30 rule-based values for a reminder route. Take the proposal and its confidence from
   the session's latest pre-flight answer (`modelProposal`, `preflight-answer.ts:150-164`). Add no new spawn parameter.
   R33 still records only, with no tuning and no UI, which matches D12.
3. **Minor, R32/R34/R19/R31: requirements from the review or the lane are tagged `[user-requested]`.** These are the
   mismatch-as-pin rule, the record lifetime, the `(baseUrl, model)` shared guard, the "any HTTP response is reachable"
   rule of `/v1/models`, and the rule that host `source` overrides `routingSource`. D11 covers only the boost. Change: tag
   these clauses `[lane-proposed]`, add them to `## Lane-introduced constraints`, and define "routing reset" in R32.
4. **Minor, R1: the "deterministic, documented fallback" kind is not named.** Change: name the default phase kind for a
   spawn with no phase or task kind, for example `implement`, so that an AC1 fixture can assert it.

No contradiction between requirements was found. No scope creep was found: R33 comes from D12, and R30 comes from
context.md:82-83. No existing capability is removed.

## Citation spot-check

| Citation | Correct | Note |
| --- | --- | --- |
| `.claude/skills/orchestration/SKILL.md:14-44` (R30) | yes | keyword precedence table 16-25, depth table 31-35 |
| `agent-spawn-limit-gate.ts:153-189` (R8) | yes | `blocked && !force` refuses at 153-167; refusal text tells the caller to pass `force` (189) |
| `capability-matrix.store.ts:44-53` (R13) | yes | `{ptahHomeDir}/routing/capability-matrix.json`, last valid copy kept |
| `preflight-answer.ts:147-164` (R30) | yes | fallback value null, source `skill-table` |
| `SYSTEM_ONE_LOAD_TIMEOUT_MS` (R26) | yes | `system-one.residency.ts:26`, 60_000; `DEPTHS` has `Full` |

## Open items for the user

None. New defect 1 restores protection that the user already asked for (the remote LAN server). It needs no new user
decision.

## Round 2 check

| Finding | Fixed | Note |
| --- | --- | --- |
| New defect 1 (Serious) | yes | R26: `resident === null` forbids the POST for every `ollama` selection and for each `custom` target not yet classified non-Ollama, local or remote. R19: a target is non-Ollama only after a 404 or a non-Ollama answer; a transport failure leaves it unclassified. R34: the classification is kept in the shared `(baseUrl, model)` state, and an unclassified probe failure sends no POST. AC7: local and remote null-residency fixtures. |
| New defect 2 (Minor) | yes | R33: task type and depth come from the route record (gate-0.1 args or R30 values). Proposal and confidence come from the latest pre-flight answer. No new spawn parameter, no UI, no tuning. This matches D12. |
| New defect 3 (Minor) | yes | The `[lane-proposed]` tags on R31 (`source` precedence), R32 (mismatch, lifetime), R19 (`/v1/models`) and R34 match the new Lane-introduced constraints entries. R32 defines a routing reset as a disable/enable cycle or an explicit route-record clear. The D11 boost stays user-requested. |
| New defect 4 (Minor) | yes | R1 defaults to `implement`, and AC1 has a fixture with no kind. |
| Contradictions in touched text | none | R19, R26, R34 and R28 agree: cold applies only to Ollama, reachability only to classified non-Ollama targets, and an unclassified target never POSTs. Under R18 an unclassified target can show only `unknown`. That follows from the rules, and no fixture result conflicts with it. |

Final verdict: APPROVED
