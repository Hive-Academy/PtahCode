# Phase 1 summary — R1 ranking, R2 memory, R3 learning sets

This replaces the earlier phase 1 summary. Automatic editing of skills is out of scope and
is not proposed anywhere below. Evidence and the full loop map are in `loop-map.md`.

Counts come from a read-only open of `~/.ptah/state/ptah.sqlite` and from
`~/.config/Ptah/logs/Ptah Electron-*.log`, taken on 2026-12-19. The database is live, so
totals move between queries.

---

# R1. Ranking of the CLI lanes

## What works now, with real rows

| Part | State | Evidence |
|---|---|---|
| Outcome recording after each lane run | works | 1693 rows in `lane_outcome_records` with model, provider, family, role, phase kind, effort, cost, duration, verdict, failure class and revise rounds. Phase kinds: `review` 605, `implement` 572, `research` 75, `plan` 71, `tests` 37, `visual-review` 33. |
| The score formula | works, and it is correct by design | `matrix/local-derivation.ts` blends a **delivery rate** (`delivered / (delivered + noDeliverable + failed)`) with a **review rate** (`approved / (approved + rejected + unresolvedRevise)`), shrinks each toward a seed prior, **excludes capacity failures** from quality, records `sampleCount` and marks staleness. |
| The score reaches the decision model | **yes** | `decision-model/decision-payload.ts:109-120` puts `score <n>` into each option label, next to lane, family, model, effort and limit state. `:176-215` adds per-choice facts and a legend. |
| Review verdict capture | mechanism works and is strict | `lane-outcomes/review-verdict.parser.ts` accepts `Reviewed-Run: <runId>` plus `Verdict: APPROVED|REVISE|REJECTED`, refuses ambiguity and self-review, and the recorder resolves a bare agent id. |
| Accepted findings | works, 2 days old | `review_findings` has the right columns (`status`, `severity`, `confidence`, `addressed_at`, `reopened_at`, `pr_number`). `review_publications` 92 and `review_stages` 1488 rows, all on 2026-12-18 and 2026-12-19. |

## What is missing

**1. 605 review verdicts are refused, and the reason is one missing line.**
The log tally over all Electron logs is `Review capture refused` with
`{"refusal":"no-target"}` **605 times, and no other refusal reason**. That equals the number
of `review` phase lanes. `no-target` means the deliverable had no `Reviewed-Run:` line.
The cause is a contract mismatch, not a defect in the parser:

- `plugins/ptah-core/skills/orchestration/phases/review.md` says, under "Return value":
  `Return WROTE: <absolute report path> — APPROVED|REVISE`.
- The parser needs two separate lines, one of which names the reviewed run.
- **No phase file in `plugins/ptah-core/skills/orchestration/phases/` contains the string
  `Reviewed-Run`** — I checked all twelve.

**2. A `rejected` verdict is unreachable.**
`review.md` frontmatter declares `verdict: ['APPROVED', 'REVISE']`; `document-review.md` the
same. `visual-review.md` declares `[APPROVE, REVISE, REJECT]`, and those words do not match
the parser, which requires `APPROVED` and `REJECTED`. Store result: `final_review` is
`approved` on 14 rows and `rejected` on **0** rows out of 1693.

**3. Therefore the score the decision model sees is a delivery rate.**
`scoreBucket` (`local-derivation.ts:354-358`) returns the **pure delivery rate** when
`reviewTotal === 0`, and `reviewTotal` is 0 for almost every cell. The prompt makes this
explicit: the legend text is "Past outcomes by lane/task kind: **delivery %**, sample
count", and `DecisionOutcomeFigures` (`decision-payload.ts:71-78`) carries only
`delivered` and `failed`. No quality field reaches the prompt at all.

**4. The first CI result is not stored.** There is no CI table. `task_close_out_runs` holds
`pr_number`, `pr_url` and `branch` only, per task, not per run.

**5. Accepted findings are not joined to a run.** `review_findings` has 2 rows (PR 1930,
both `status='addressed'`, severity `Major`). Nothing links a finding to the lane run that
caused it.

**6. Rework is barely recorded.** `revise_rounds > 0` on **18 of 1693** rows.

**7. A finished quality signal exists but is wired to the wrong consumer.**
`lane-outcomes/agent-signals.ts:52-72` already computes `delivered`, `reviewPass`,
`avgReviseRounds` and `topFailureClass` per role, and correctly keeps `delivered` and
`reviewPass` apart. Its only consumers are the Library UI cards
(`skill-synthesis-ui/.../clone-card.component.ts`). **It never reaches routing.**

## The smallest fix, in order

| Step | Change | Size |
|---|---|---|
| **R1-a** | In `review.md`, `document-review.md` and `visual-review.md`: require the two lines `Reviewed-Run: <runId>` and `Verdict: APPROVED\|REVISE\|REJECTED` in the Return value section, and add `REJECTED` to the `verdict` frontmatter (and correct `APPROVE`/`REJECT` to the parser's words). | Three phase files. **No product code.** This is the adaptation of the existing workflow, and it alone unblocks up to 605 refused verdicts. |
| **R1-b** | Count the refusals instead of only logging a warning: a per-reason counter the host can read, so a silent 605 can never recur. | Small, in the recorder. |
| **R1-c** | Carry quality into the prompt: add `approved`, `rejected`, `reviewed` and `reviseRounds` to `DecisionOutcomeFigures`, emit a review percentage beside the delivery percentage, and update the legend. Keep **unknown explicit**: emit no percentage when the denominator is 0, never a zero. | One type, one builder, one legend string. |
| **R1-d** | The recording change on the `router-plan.md` base: `head_sha` at run start, the decision snapshot, `route_id` and `phase_id` for every routed run, and per-task `pr_number` with the first CI result and its commit. Join `review_findings.addressed_at` to the run. Treat "unknown" as a value. | The first small pull request. Sequenced after `TASK_2026_2546_0a2b` merges, because `route-record.registry.ts` and `route-decide.service.ts` overlap. |

Order matters: R1-a and R1-b produce the data; R1-c spends it; R1-d widens it.

## Proof test on a real run

1. Run one task with a review phase after R1-a. **Expected:** no
   `Review capture refused` line for that reviewer, and
   `SELECT run_id, final_review FROM lane_outcome_records WHERE run_id = '<reviewed run>'`
   returns a non-null verdict.
2. Have one review return `REVISE` with a blocking finding, then re-review to `APPROVED`.
   **Expected:** `revise_rounds >= 1` on the implementing run and `rejected` reachable on a
   genuinely rejected run.
3. After at least one `approved` and one `rejected` row exist for the same lane and task
   kind, trigger one routing decision. **Expected:** the recorded decision payload for that
   call contains a review percentage for that lane, and
   `lane_outcome_records.decision_model` and `proposal_confidence` are non-null for the run
   it produced.

Step 3 is the only test that proves the complete R1 path: run, score, prompt, next choice.

---

# R2. Memory

## What works now, with real rows

- `memories` = 2856 rows, 62 to 777 new rows per day over the last 8 days, across **118
  distinct sessions**.
- The schema carries the decision and fix knowledge in dedicated columns: `request`,
  `investigated`, `learned`, `completed`, `next_steps`, `type`, `concepts_json`,
  `files_json`.
- Last 8 days by type: `decision` **695** (516 with `learned`), `bugfix` **497** (491),
  `discovery` **1413** (1377), `change` 107, `feature` 61, `refactor` 7.
- The content is correct and specific. Real examples from three closed tasks: that a pinned
  lane excluded from ranking must return `pin-held` with reason `ineligible`; that the HTTP
  spawn surface keys callers by tab id while the stdio dispatcher keys them by SDK session
  id, so keying route ownership by one breaks the other; that `routeOwnership` returns
  `unknown` for routes evicted from a bounded 64-entry history, so `unknown` cannot decide
  whether a route was issued.

## What is missing

1. **Not every session.** 118 of **186** observed sessions have at least one memory, so 68
   produced observations and no memory.
2. **A large unprocessed backlog.** **27,647 of 60,010** `observation_queue` rows have
   `processed_at IS NULL`.
3. **Close-out coverage.** The close-out `memory` step is `ok` 16 times and `skipped` 30:
   `no-linked-sessions` 15 and `all-sessions-gated` 15.
4. **Correctness is never checked.** No verification step and no sampling exist. The
   hygiene paths are built and idle: `memories.quarantined_at` **0 rows**, `archived_at`
   **0 rows**, `observation_quarantine` **0 rows**.
5. **Little is read back.** **1994 of 2856** memories have `hits = 0`; 667 have 1 or 2 and
   195 have 3 or more. For the three sampled tasks the retrieved share was 75 of 365, 9 of
   76 and 35 of 144.

## The smallest fix, in order

| Step | Change |
|---|---|
| **R2-a** | Report coverage and backlog where they can be seen: observed sessions against sessions with memories, and the unprocessed queue depth, in Memory diagnostics. A 27,647-row backlog must not be invisible. |
| **R2-b** | Record the gating reason per skipped session so `all-sessions-gated` can be told apart from a real exclusion, and show the per-session result at close-out. |
| **R2-c** | Measure retrieval, not only writing: report the share of memories with `hits > 0` per window. A memory nobody reads is a cost, not an asset. |

No change to extraction is proposed. Extraction is the part that works.

## Proof test on a real run

Finish one task, then for its session id: `observation_queue` rows for that session reach
`processed_at IS NOT NULL`; `memories` gains rows of type `decision` or `bugfix` with
`learned` non-empty; the close-out `memory` step reports `ok` with a count in `detail`; and
Memory diagnostics shows the backlog figure falling. Then run one agent query that should
hit that knowledge and confirm `hits` increments on at least one of those rows. The last
part is what proves the memory is reachable and not only stored.

---

# R3. Learning sets

## What works now

**Nothing. No export exists.** The only `export-*` script in the repository is
`scripts/export-skill-pipeline-archive.ts`, which belongs to the 2026-10 pipeline removal.
There is no training-set export, no manifest, no split and no Unsloth path.

What does exist is the **raw material** for the structured routing records: 1693
`lane_outcome_records` rows with model, provider, lane, role, phase kind, effort, task
kind, verdict, failure class, duration, tokens, cost, revise rounds, routing source,
decision model and proposal confidence.

## What is missing

Everything in the export contract, plus the fields the records themselves lack:

1. **The export step.** A fixed schema, a `schema_version`, a dataset hash and a manifest.
2. **Secret and personal data removal**, with the whole export stopping on any hit.
3. **Removal of the student model's own turns**, so a local model is not trained on itself.
4. **A held-out split** that keeps all rows of one pull request on one side.
5. **A usable target.** The first CI result is not stored (R1 item 4), and "delivered" is
   not a quality target. `final_review` gives 14 usable rows.
6. **The decision snapshot.** Without the candidates and their limit state at the moment of
   the decision, a row cannot teach a choice. By the training session's quality rules,
   **every row recorded today is rejected for this reason**.
7. **Field origin marking**, so host-derived and agent-chosen fields can be separated.

## The smallest fix, in order

| Step | Change |
|---|---|
| **R3-a** | Land R1-d first. The snapshot and the first CI result are preconditions, not export features. Without them the export produces only rejected rows. |
| **R3-b** | One export command that reads `lane_outcome_records`, applies the quality rules, and writes `records.jsonl`, `rejected.jsonl` (row hash and rule number only), `train.jsonl`, `heldout.jsonl` and `manifest.json` with the schema version and dataset hash. **Structured routing records only.** |
| **R3-c** | A secret and personal data scan that aborts the whole export on any hit, and a filter that drops the student model's own turns. |

**Blocked, deliberately:** any set containing text written by Claude stays blocked until the
terms question has an answer. The first set is structured fields only: ids, enums and
numbers.

## Interface with the training session

`ptah-feat-training-data-pipeline-26ad622-8991630007jw62t0au8i401` owns the schema and the
quality rules; I own the recording and the export. Agreed so far in writing with that
session:

- `skills_delivered` and `skill_delivery` are required fields. **`null` means unknown and
  `[]` means the host confirmed none; never default to `[]`.** The manifest reports the null
  count, and no comparison by skill is allowed until a producer exists.
- `head_sha` at run start is in the contract, under that name. `head_sha_after` is not,
  because it cannot show authorship.
- `changed_files` must come from a Git comparison, not from the output journal:
  `changedFiles()` reads only `file-change` segments, which exist for Codex patches and ACP
  diffs but not for a shell write, is capped at 200 paths, and its checkpoint is removed
  when the run ends. A tool-derived list counts as missing.
- No free text in the outcome table. Unknown never becomes fail. Store the parts of the
  score, not only the total. CI belongs to the pull request, not to each run.
- No field will be added on `skill_session_verdicts`.

**Open on my side:** the field-name mapping, which I send once the assignment is confirmed.

---

# Skills (short, kept from the earlier audit)

Two questions remain open, and neither proposes editing a skill.

**Delivery to lanes.** The transport is complete from the route decision to the model
prompt: `PhaseSkillV1` runs through `lane-routing`, `agent-sdk` and both spawn surfaces, and
`agent-namespace.builder.ts:713` already reads `request.skills ?? request.phase?.skills`.
The attach point is `resolvePhaseDispatch(kind, readDefinition, skills)`, and it is called
**only from a spec file**; `route-decide.service.ts` never mentions skills. That is why 0 of
970 spawn calls carried skills. The fix is one producer, keyed by phase kind with a
per-role override, and it must land **after** `skills_delivered` is recorded, or the control
arm is destroyed.

Separately, the use of a skill is not recorded at all: `extractSkillSlug`
(`skill-trigger.service.ts:203-215`) reads `toolInput.command` where the real field is
`toolInput.skill`, so 0 `tool-use` rows exist while `observation_queue` holds 165 `Skill`
rows with real slugs.

**The with-and-without test.** Ten paired tasks, 20 runs, one skill, one executor, digest
verification that the body reached the treatment arm and not the control, first-attempt
acceptance as the measure, blinded reviewer, and a two-sided exact sign test (p = 0.031 at
six concordant pairs). Budget $2 to $4. It needs the delivery recording first. Full design
in `loop-map.md` section 6.
