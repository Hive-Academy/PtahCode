# Ptah skills learning loop — state map (2026-12-19)

Counts come from a read-only open of `~/.ptah/state/ptah.sqlite` (the production profile)
and from `~/.config/Ptah/logs/Ptah Electron-*.log`. Code references are `file:line` in this
worktree, branch `fix/skills-learning-loop`.

**The database is live.** Counts move between queries. Every count below was taken between
20:50 and 23:10 UTC on 2026-12-19. A count marked **(C)** is corroborated by the
independent Codex audit at `.ptah/tmp/skills-benefit-audit-2026-12-19.md`, which used a
20:40 cutoff, and a count marked **(R)** by the independent reviewer of this map.

## 1. One row per step

| # | Step | Worked when | Works now | Evidence | Cause of the break |
|---|------|-------------|-----------|----------|--------------------|
| 1a | Record the use of a **skill** (`Skill` tool) | never | **NO** | `skill_invocation_events` has **0** rows with `source='tool-use'` **(C, R)**. Meanwhile `observation_queue` holds **165** `tool_name='Skill'` rows, 2026-12-12 to 2026-12-19, and `json_extract(tool_input_json,'$.skill')` returns real slugs: `orchestration` 60, `session-handoff` 38, `agent-lanes` 23, `ui-ux-designer` 20, `frontend-design` 8, `angular-developer` 5, `ptah-surface-authoring` 4. Codex counted 159 at its earlier cutoff **(C)**; the reviewer counted 247 `"name":"Skill","input":{"skill"` blocks in the local transcripts **(R)**. | `skill-trigger.service.ts:203-215` `extractSkillSlug` reads `toolInput.command`. The real field is `toolInput.skill`. **Proof in one database:** `memory-trigger.service.ts:1025` writes `toolInputJson: safeStringify(payload.toolInput)` from the **same** `PostToolUseCallbackRegistry` (`:329-330`) that `skill-trigger.service.ts` registers on. The identical payload object yields `$.skill` for the memory trigger and `undefined` for the skill trigger. The unit tests pass because they send `{ command: '/review' }` (`skill-trigger.service.spec.ts:37`, `skill-trigger.integration.spec.ts:95`), a shape no caller sends. |
| 1b | Record the use of an **agent** (`Task` tool, SubagentStop) | 2026-12-12 → now | yes | 291 rows, 291 with `run_id`, 190 with `task_id`, 289 with `cost_usd` **(R)**. | — |
| 1c | Record the use of a **command** (slash command) | 2026-12-12 → 2026-12-18 | partly | 42 rows; `task_id`, `run_id` and `cost_usd` null in all 42 **(C)**. 40 are `orchestrate`. | `onUserPromptExpansion` (`skill-trigger.service.ts:119-131`) passes no `runId` and no transcript, so `recordInvocation` cannot derive a task id (`:166-180`). |
| 2 | **Harvest** a finished task | 2026-12-13 → now | runs, produces almost nothing | 44 `outcome: harvested` log lines; `task_close_out_steps` has `learning` = `ok` **46 of 46** times, with `detail` empty in all 46. | The step reports `ok` whenever the harvest completes, not when it records a grade (`task-close-out.service.ts:388-396`). It is a false green. |
| 3 | **Attribute** a lane or event to a task | partly | **mostly NO** | `lane_outcome_records`: **1369 of 1660** rows have `task_id IS NULL`; only **36** distinct task ids **(R)**. 12 harvest log lines report `reasons: {"no-attributions":1}`. | Two independent causes. **(a)** Most lanes are never tagged with the task. **(b)** `findAttributions` (`skill-task-grade.store.ts:274-277`) requires `EXISTS (… skill_registry WHERE slug = e.skill_slug AND kind='agent')`. `skill_registry` holds **15 rows: 10 `skill`, 5 `command`, 0 `agent`**, so **0 of 291** subagent events match **(R)**. **Nothing failed to run:** `SkillRegistryCatalogService.sync` fills the registry from `mirror.listClones`, called at `plugin-activation.ts:477`, so the registry only ever holds cloned or mirrored plugin items. The 14 hand-authored agents in `.claude/agents` are not clones and are never listed **(R)**. The registry describes what is cloned, not what is used. |
| 4 | **Score** / grade a subject | 2026-12-13, 2026-12-18 | barely | `skill_task_grades`: **12 rows** (5 `agent`, 7 `phase`) across **5 tasks** **(C)**, last 2026-12-18. **All 12 verdicts are `pass`. Zero `fail`.** | A grade needs a verdict from a batch status, a lane `final_review`, or a parsed review file (`spec-harvester.service.ts:482-483`, `if (!verdict) continue`). `final_review` is non-null on **14 of 1660** rows and every one is `approved` **(C, R)**. The `rejected` → `fail` mapping **does exist** (`lane-outcome.schema.ts:83`, `spec-harvester.service.ts:473`); nothing ever writes `rejected` **(R)**. Separately, **50** lanes carry `verdict='failed'` and none becomes a grade **(R)**. |
| 5 | **Reconcile** an event to a verdict | 2026-12-18 | barely | 25 of 331 events have `succeeded` set; all 25 are `succeeded = 1` **(C)**. | Same cause as step 4. |
| 6 | **Session verdict** (archaeology) | never | **NO** | `skill_session_verdicts` = **0 rows** **(C, R)**. | `SessionVerdictStore.save` (`session-verdict.store.ts:113`) and `recordDegraded` (`:165`) have no production caller. The only non-spec use is the read-only `evidenceClassForSessions` in `skill-telemetry-seam.adapter.ts:33` **(R)**. |
| 7 | **Suggestion** of a new skill | separate feature | yes, user-driven | `skills-sh/services/skill-recommendation.service.ts` with its own `SkillJudgeService` (`skills-sh/services/skill-judge.service.ts:540`), reading the skills.sh registry. | Not a defect. A different loop. It never consumes `skill_task_grades`. |
| 8 | **Judge** an enhancement candidate | manual only | yes when called | `SkillJudgeService` (`skill-synthesis/src/lib/skill-judge.service.ts:148`), called only from `SkillEnhancerService.generateProposal`. | — |
| 9 | **Enhancement** of a skill | until 2026-10-19 | **retired** | `isEligible` returns `false`: "Automatic enhancement is retired; callers retain this compatibility seam" (`skill-enhancer.service.ts:327-334`) **(R)**. Retired in `0f13015e92`, 2026-10-19. | Deliberate. Enhancement now runs only from a user click in the Library panel. |
| 10 | **Promotion** of a synthesized candidate | until 2026-10-20 | **removed** | Migration `0057_drop_skill_pipeline.ts` drops `skill_invocations`, `skill_candidates`, `skill_suggestions`, `skill_synthesis_queue`, `skill_synthesis_budget` and `skill_synthesis_workspace_cursor`, and deletes the pipeline's scheduled jobs. `schema_migrations` holds version 57 and the four tables are absent from `sqlite_master` **(R)**. File added 2026-10-20 **(R)**. | Deliberate. `skill_registry.candidate_id` is now a dead column: null in all 15 rows. |
| 11 | **Applied** enhancement on disk | never in this install | **NO** | `skill_registry`: all 15 rows have `clone_status='clone'`, `diverged=0`, `last_enhanced_at IS NULL`, `candidate_id IS NULL`. | Nothing has ever been enhanced here, so no improved skill text exists to measure. |
| 12 | **Delivery** of a skill to a CLI lane | on request only | mechanism works, **never used** | `agent-namespace.builder.ts:712-745` resolves `request.skills ?? request.phase?.skills` and prepends the text; `skillDelivery: 'inline'` at `:973` and `:1072`. A second path exists at `session-spawner.service.ts:834-864` **(C)**. **Codex measured 0 of 970 direct `ptah_agent_spawn` calls carrying the top-level `skills` field** (639 Codex, 150 Claude, 97 Antigravity, 40 Grok, 44 unspecified), and all 26 first-call metrics had `skills_chars = 0` **(C)**. | No defect in the mechanism. Nothing selects a skill from a score, and in practice no caller passes one. This is the intern-replay report generalized: the omission was not an exception, it was every call. |
| 13 | **Measured result** of a delivered skill | never | **NO** | `skillDelivery` lives only on the in-memory `AgentProcessInfo` (`agent-process.types.ts:746`). It is never written to `lane_outcome_records`, which has no skill column, and no other table or log line records it **(R)**. | The with-skill and without-skill arms cannot be separated after the fact. This is the gap that matters most for a local training set. |
| 14 | **Memory** curation | 2026-12-12 → now | **yes** | `memories` = 2856 rows; 62–777 new rows per day over 8 days. `observation_queue` = 60010 rows. Close-out `memory` step: 16 `ok`, 15 `no-linked-sessions`, 15 `all-sessions-gated`. | Memory is the one part of the loop that clearly produces data. Codex notes it carries **no outcome labels** for episodes **(C)**. |

## 2. What the user verified earlier, and what changed

`docs/development/memory-skills-evaluation.md` is the evaluation guide. It checks exactly
what steps 2 and 4 do: "the harvester reads task folders with a valid `task.md` carrier and
records attributed skill grades". The guide is accurate about the mechanism. It asserts no
grade count, and it already states the limit "Skill invocation events without a task ID
cannot be reconciled to a task" (line 179).

Nothing in the measured half regressed. Two capabilities were **removed on purpose**, both
before the current data window:

- 2026-10-19, `0f13015e92` — automatic enhancement retired.
- 2026-10-20, migration `0057` — the candidate, suggestion and synthesis-queue pipeline
  dropped, with its scheduled jobs.

What the user remembers as "a loop" was that pipeline. What remains is a telemetry and
grading half plus a manual enhance button. The telemetry half was never broken; it was
built after the pipeline was cut and it has never had enough verdicts to be useful.

## 3. Claim check

| Claim | Verdict | Evidence |
|-------|---------|----------|
| `skill_session_verdicts` is empty because no production code writes it | **true** | 0 rows; `SessionVerdictStore.save` has no non-spec caller. |
| Skill scores may be missing because the decision model returned HTTP 402 | **false** | Skill scoring does not use the decision model. The judge and enhancer resolve `skills.enhancement.model` = `"haiku"` through `model-resolver.ts`, which reads only the judge model setting and the active provider's `selectedModel`. `agentOrchestration` and `decisionModel` have **zero** hits under `skill-synthesis` and `skills-sh` **(R)**. The routing decision model is `agentOrchestration.decisionModel` = `ollama-cloud / clef-2:35b-a3b-cloud`. `decision_model` is non-null on 5 of 1660 lane rows, all `clef:27b-cloud`, confidence 0.10–0.20. |
| PR #1943 fixes a confidence-scale defect | **true, but unrelated** | It fixes `lane-routing` decision confidence and touches no skill scoring path. Its own body records that the real-call proof was not run. |
| The intern-tool-use skill did not reach the model because `skills` was not passed | **true, and it is the rule, not the exception** | 0 of 970 direct spawn calls passed `skills` **(C)**. |
| 1,625 lane outcomes exist but only 31 carry a quality result | **close, slightly optimistic** | 1660 rows. `final_review` non-null on **14**. `skill_task_grades` holds **12** rows over 5 tasks. The sets overlap. |

## 4. Is it worth it? Honest answer

**What can be proven today**

- The loop collects real, well-shaped execution telemetry: 1660 lane outcomes with model,
  provider, role, phase, effort, cost, duration and verdict, plus 333 agent and command
  invocations with token and cost figures. This is a genuine asset for a routing or cost
  model.
- Memory curation works and holds 2856 memories.
- Skills **are** used by the main sessions: 165 `Skill` calls in 8 days, and Codex measured
  a workspace skill loaded in **85 of 178** Claude main sessions **(C)**.
- The grading code is careful where it runs. Its refusals (cross-repository keys,
  conflicting verdicts, document reviews) are deliberate and well tested.

**What cannot be proven today**

- That any skill improved any outcome. There is no with-skill and without-skill contrast
  in the data, because delivery is not recorded (step 13) and was never requested (step 12).
- That the grades mean anything. 12 grades, all `pass`, over 5 tasks, is not a signal. A
  classifier trained on it would learn the constant `pass`.
- That the use of a skill was ever observed by the loop itself. Zero `tool-use` rows. The
  333 events are agent spawns and slash commands.

**The one benefit estimate that exists, and it does not favor skills.** Codex joined CLI
threads to lane outcomes and compared runs with and without evidence that a skill file was
read **(C)**:

| Group | Evidence | n | Median tokens | Median minutes |
|---|---|---:|---:|---:|
| Codex | present | 67 | 961,515 | 3.41 |
| Codex | absent | 524 | 829,663 | 3.28 |
| Claude CLI | present | 5 | 46,442 | 7.48 |
| Claude CLI | absent | 108 | 16,131 | 3.06 |

Runs that touched a skill cost **more** tokens and slightly **more** time, and the formal
final review was populated on **none** of them. This is observational and confounded —
harder tasks plausibly attract skills — so it does not prove that skills hurt. It does
mean there is no measured upside anywhere in the record.

**The measurable cost side is real.** Codex tokenized the skill listing attachment: a
median of **811 tokens** per main session (292 lists) and **618 tokens** per Claude lane
(173 lists), about 26 entries each **(C)**. Every session pays that before any skill is
opened. The two delegation skills alone are 12,996 proxy tokens of body **(C)**.

**The honest summary.** The effort produced a usable **lane and cost** dataset and a
working memory store. It has not produced a **skill quality** dataset. Three small, specific
causes explain that: one wrong field name (1a), one registry whose scope excludes authored
agents (3b), and no recorded link between delivery and outcome (13). None is a design error.
Until they are fixed, any claim that the skills help is belief, not measurement — and the
only numbers that exist point the other way.

**Value for a local model.** The lane and cost rows are ready now. The skill rows are not,
and further collection will not fix that while step 13 is missing.

## 5. Smallest fix set, in order

Each fix states the test that proves the whole path with a real row, not only a unit test.

| # | Fix | Why in this place | Proof with a real row |
|---|-----|-------------------|----------------------|
| F1 | In `extractSkillSlug`, read `toolInput.skill`. Keep `command` only as a fallback. Correct both specs to the real shape. | The field name is now certain from production data in the same database. Without it the authored skills stay invisible. One line. | Call `Skill({skill:'orchestration'})` in Electron, then `SELECT skill_slug FROM skill_invocation_events WHERE source='tool-use'` returns `orchestration`. **Note:** F1 alone gives an event, not a grade — `onPostToolUse` supplies no `runId`, no transcript and no `task_id`, so attribution still needs `session_task_links` (174 rows) **(R)**. The grade proof belongs to F2. |
| F2 | Narrow the `EXISTS` clause in `findAttributions` so `source='subagent'` no longer requires a `skill_registry` row of `kind='agent'`. | **Smaller and safer than registering the agents.** Lane rows already resolve through `taskKindForRole` (`skill-task-grade.store.ts:290`); widening the catalog's scope would change what the Library panel lists **(R)**. One clause. | After one real task close-out, `skill_task_grades` gains a row with `subject_kind='agent'` and a slug such as `code-logic-reviewer`. The query must come from a close-out, not from a direct `EXISTS` test, so that the `inRepository` filter is exercised too **(R)**. |
| F3 | Record delivery per run: add `skills_delivered` (slug list) and `skill_delivery` to `lane_outcome_records`, written where `skillDelivery: 'inline'` is already set. | The only change that makes a with-skill comparison possible. **Coordinate with the training session, which owns the lane outcome recording change.** | Spawn two lanes, one with `skills: [...]` and one without. `SELECT run_id, skills_delivered FROM lane_outcome_records` shows the list on the first row and null on the second. |
| F4 | Make the close-out `learning` step report what it recorded: `ok` with grade and reconcile counts in `detail`, `skipped` with the reason when the count is zero. | 46 `ok` out of 46 with empty `detail` is the false green that hid every break above. | After a close-out, `SELECT state, detail FROM task_close_out_steps WHERE step='learning'` shows a non-empty `detail` with the counts. |
| F5 | Write `final_review='rejected'` from review publication when a review lane rejects. | The `rejected` → `fail` mapping already exists and is unused **(R)**. This is the smallest way to give the signal variance. Folding the 50 `failed` lane verdicts into grades is a **separate, larger** change, not part of F5. | `SELECT verdict, COUNT(*) FROM skill_task_grades GROUP BY verdict` returns at least one `fail`. |
| F6 | Decide `skill_session_verdicts`: either write it from the close-out path, or delete the table, the store and the `0034` consumers. | Dead code that looks like a feature. | If kept: one row per closed-out session. If dropped: the table is gone and `skill-telemetry-seam.adapter.ts` no longer joins it. |

F1, F2 and F4 are each a small isolated change and together they make the loop honest.
F3 needs coordination. F5 touches review publication. F6 is a decision, not an
implementation.

## 6. Controlled test with and without a skill (do not run before approval)

This design follows the Codex audit's statistics **(C)**, which are stronger than a
simple two-arm comparison.

**Goal.** Measure whether one skill changes the first-attempt outcome of a bounded,
repeatable task, for one executor.

**Precondition.** F1, F3 and F4 are merged. Without F3 the arms cannot be told apart in
the data; without F4 a silent failure looks like a pass.

**Subject skill.** `intern-tool-use`, on the intended local executor. It is the skill the
user wants for the local model, the replay already failed to deliver it, and its body is
pinned, so the treatment is exact. Do **not** use `ptah-surface-authoring` as the subject:
its single recorded invocation is a `slash-command` row with null `task_id` and `run_id`,
not a `Skill` tool use, so "no prior bias" cannot be claimed for it **(R)**.

**Tasks.** Ten independent, previously unseen tool-use tasks with deterministic acceptance
checks, chosen to cover the representative failure modes.

**Design.** One clean matched pair per task: **20 runs**. Randomize arm order. Hold fixed
the model build, the seed where available, the snapshot, tools, permissions, prompt,
catalog, memory, budget and stop rule. Isolate caches and sessions. Block incidental skill
reads in **both** arms. Inject the pinned body only in the treatment arm, through the spawn
`skills` field. Before counting a pair, verify the final assembled body digest in the
treatment run and its absence in the control run. Re-run delivery failures and report their
count separately.

**Primary measure.** First-attempt acceptance without rescue. Blind any reviewer. Log the
first check, findings, corrective commits, tokens, wall time and rescue minutes separately.
Publish paired wins, losses and ties.

**Power and the stop rule.** Six discordant pairs all in one direction give a two-sided
exact sign test p of 0.03125. Ten pairs can detect only a large, consistent effect. If the
result is inconclusive, plan one independent larger test from the observed discordance and
a stated minimum worthwhile effect. **Do not repeat the test until it turns positive.**

**Cost.** 20 lanes. Budget **$2 to $4** and about 60 to 90 minutes of wall time at two
concurrent lanes.

**Scope of the answer.** This trial answers one skill for one executor. Break-even needs
expected uses times minutes saved per use to exceed writing, maintenance and the extra
execution cost measured in section 4. Run a separate memory on and off trial before
valuing episodes.

## 7. Overlap, not touched by this task

- The training session owns `router-plan.md` and the lane outcome recording change
  (worktree `feat-training-data-pipeline-26ad622082c0`, `TASK_2026_2544_9f40`). **F3 lands
  in that area and must be handed to that session or sequenced after it.**
- `ptah-ptahcode-decision-model` owns the routing files. **F1, F2, F4, F5 and F6 touch no
  routing file.** Section 3 only reads routing data.

## 8. Who removed the pipeline, when, why, and what the user lost

**The user decided it himself, and he approved the data step separately.**

| Question | Answer |
|---|---|
| Who | The user. `.ptah/specs/TASK_2026_662_3eea/context.md` records his words of 2026-10-14: *"go , i like retiring old and unused code that bloating everything around it"*, approving the purge plan. |
| When | Plan approved 2026-10-14. Migration registered 2026-10-20 (`902e37d2f7`, "batch 68"). Merged 2026-10-20 22:51 UTC. |
| Task | Epic `TASK_2026_639_97f0`, execution task `TASK_2026_662_3eea` (batches 1-72, phases A-F). The inventory that justified it is `.ptah/specs/TASK_2026_659_cec4/parity-inventory.md`. |
| Pull request | **#788**, `refactor/skill-synthesis-purge`, "refactor: purge skill-synthesis pipeline, keep the Library". |
| Why | The inventory marked each capability `remove-proposed` with evidence of non-use: `skill_invocations` **0 rows, no production caller**; the replay gate **never produced a result** across 620 forensic records; the **2 promoted skills had 0 loads since 2026-10-04**; and the synthesis counters "measure activity, not value". |
| What replaced it | "Keep and fix the Skills Library, add a success signal from task-folder reviews." That success signal is the `skill_task_grades` harvest audited in section 1. The counters were to be replaced by **"Use / Lift per skill"**. |
| What the user lost | **No data.** PR #788 required an archive before the drop, and the archive ran. `~/.ptah/state/backups/skill-pipeline/pre-0057-*` holds four receipts; in each one all seven pipeline tables are `"present": false` and every `.jsonl` file is 0 bytes. No pipeline table exists in any older database on this machine (`ptah.pre-migration-*`, `backups/ptah-2026-12-17`). This install postdates the removal, so there was nothing here to lose. |

**What he did lose, and may not know.** Two things, both promises rather than data:

1. **The replacement metric was never delivered.** The purge promised "Use / Lift per skill" in place of the counters. "Use" is dead (row 1a: the field-name defect) and "Lift" was never built (row 13: no delivery link). So the capability the purge removed was replaced by a metric that does not exist.
2. **`skill_session_verdicts` was marked `remove-proposed` too.** The inventory recorded it at **262 rows, 106 "unverified", 79 with a null evidence class**. Migration `0057` dropped six tables but **not** this one. Its writer went; the table stayed. That is the complete explanation of row 6: it is not an unfinished feature, it is a leftover from an incomplete deletion. **This strengthens fix F6 towards deleting it.**

## 9. Where Ptah should attach skills automatically

**The pipe is already built end to end. Only the producer is missing.**

- Transport: `PhaseSkillV1` is defined in `shared` and threaded through `lane-routing`,
  `agent-sdk` (`sdk-query-options-builder.ts:955,1212`), `cli-agent-runtime`
  (`session-spawner.port.ts:185`) and both spawn surfaces.
- Consumer: `agent-namespace.builder.ts:712-719` already reads
  `request.skills ?? request.phase?.skills` and prepends the text, setting
  `skillDelivery: 'inline'`. `session-spawner.service.ts:834-864` does the same.
- Designed attach point: `resolvePhaseDispatch(kind, readDefinition, skills)` at
  `phase-definition-resolver.ts:144-157`. Its own comment says "Existing callers may
  continue using resolvePhaseDefinition without skills."
- **Producer: none.** `resolvePhaseDispatch` is called only from
  `child-phase-policy.spec.ts`. No production caller passes `skills`.
  `route-decide.service.ts` contains no reference to skills at all.

That is why 0 of 970 spawn calls carried skills, and why my own calls carried none either:
nothing was ever wired to supply them, so neither an agent nor a careful caller could
inherit them. Asking agents to remember is the wrong fix; the attach point is one function.

**Recommendation, in order.**

1. **Attach by phase kind, in the route pipeline.** Fill the `skills` argument of
   `resolvePhaseDispatch` where the phase text is already resolved (`gather.ts:1047`).
   Every spawn surface then inherits the skills with no change to any caller, because both
   already read `phase.skills`. Start with a static map: `design` → `ui-ux-designer`,
   `docs` → `technical-content-writer`, `plan` and `batch` → `orchestration`,
   `implement` → the stack skill for the changed files.
2. **Allow a per-role override** for roles that do not map onto one phase, resolved after
   the phase default so a role can add or replace one entry.
3. **Keep the explicit `skills` parameter as the override**, exactly as
   `agent-namespace.builder.ts:713` already orders it: an explicit request wins over the
   phase default.
4. **Do not auto-attach before F3 lands.** Without a recorded `skills_delivered` the
   automatic attachment would make every future run look alike, and destroy the control
   arm the controlled test in section 6 needs.

## 10. What the Codex correlation can and cannot support

The comparison (67 of 67 delivered with a skill read, 483 of 524 without) **cannot support
any benefit claim**, for three reasons that are each sufficient on their own.

1. **There is no outcome variable.** "Delivered" means the declared deliverable files exist
   and are non-empty. The project's own signal model already treats it that way:
   `agent-signals.ts:56-64` reports `delivered` and `reviewPass` as **separate** ratios.
   `reviewPass` is the quality ratio, and its denominator across the whole store is 14.
   In the Codex table the final review was populated on **0** of the 67 skill runs. Both
   arms therefore have no quality measurement to compare.
2. **Survivorship, and the data shows it.** A run must survive long enough to read a file
   before it can "have a skill". Average tokens by verdict: `delivered` **1,195,718**
   (n=1110) against `failed` **117,107** (n=54) — a tenfold difference — with
   `no-deliverable` at 389,122 (n=38). Failed runs are short, and a short run cannot read a
   skill. "67 of 67" is what exposure time predicts with no skill effect at all.
3. **The direction is confounded by difficulty.** Harder tasks plausibly attract both
   skills and more tokens, so the higher median token count of the skill arm (961,515
   against 829,663) is equally consistent with "skills are opened on hard tasks".

**What can honestly be taken from it.** Two things, both about cost, not benefit:

- A **cost floor**. The skill listing attachment costs a median of 811 tokens per main
  session and 618 per lane before any skill is opened. That number is measured and does
  not depend on the correlation.
- A **null result on the quality side**: across 591 Codex and 113 Claude CLI observations,
  no quality label exists in either arm. That is itself the finding — the store cannot
  answer the question, which is the case for fixes F3 and F5.

It should not be reported as "skills cost more" or "skills do not help". The correct
statement is: **this comparison has no outcome variable, and a controlled test is the only
way to get one.**

## 11. Where the Skill events are lost

**One place, and it is a field name.**

`skill-trigger.service.ts:97-106` handles `payload.toolName === 'Skill'` and calls
`extractSkillSlug(payload.toolInput)` at `:203-215`. That function requires
`'command' in toolInput`, reads `toolInput.command`, and returns `null` when it is not a
string. The real input is `{ skill, args }`. The guard fails, the function returns `null`,
and the `if (slug)` at `:99` never calls `recordInvocation`. No row is written and nothing
is logged, so the loss is silent.

The proof is inside one database. `memory-trigger.service.ts:329-330` registers on the
**same** `PostToolUseCallbackRegistry`, and `:1025` stores
`toolInputJson: safeStringify(payload.toolInput)` — the same payload object, unmodified.
`observation_queue` therefore holds the evidence the skill trigger discarded: **165** rows
with `tool_name='Skill'`, and `json_extract(tool_input_json,'$.skill')` returns
`orchestration` 60, `session-handoff` 38, `agent-lanes` 23, `ui-ux-designer` 20,
`frontend-design` 8, `angular-developer` 5, `ptah-surface-authoring` 4,
`tailwind-css-patterns` 2, `review-security` 2, `playwright-cli` 2, `orchestrate` 1.

There is **no second loss point**. Telemetry is enabled (291 subagent and 42
slash-command rows were written in the same window). `onUserPromptExpansion` would record a
skill as `source='prompt-expansion'`, and there are **0** such rows, so the user-typed path
does not compensate. The slash-command rows prove the asymmetry: `/session-handoff` typed
by the user is recorded, while `Skill({skill:'session-handoff'})` called by an agent is not.

## 12. The current design: session to memory to skill

The removal of the old pipeline is not treated as a defect here, and nothing below proposes
to restore it. This section traces only the path the current design promises.

### 12.1 The chain, link by link

| Link | State | Evidence |
|---|---|---|
| 1. Session or task close-out runs | **works** | 46 close-out runs, 2026-12-13 to 2026-12-19. The `memory` step is `ok` 16 times, `skipped` 30 times (`no-linked-sessions` 15, `all-sessions-gated` 15). Memory curation does not depend on close-out alone: it also runs on idle, turn, episode and session-end triggers, which is why the row count is far higher than 16 tasks. |
| 2. Memory is written | **works** | `memories` = 2856 rows; 62 to 777 new rows per day over 8 days. `observation_queue` = 60010 captured rows. |
| 3. Decision and fix knowledge is extracted | **works, and it is the strongest link** | The schema has dedicated columns: `request`, `investigated`, `learned`, `completed`, `next_steps`, `type`. Over the last 8 days: `decision` **695** rows (516 with `learned`), `bugfix` **497** (491 with `learned`), `discovery` **1413** (1377 with `learned`), plus `change` 107, `feature` 61, `refactor` 7. |
| 4. The knowledge is read back | **weak** | **1994 of 2856** memories have `hits = 0`. 667 have 1 or 2 hits, 195 have 3 or more. Most of what is extracted is never retrieved, even for its own purpose. |
| 5. Knowledge becomes a proposed skill change | **NEVER BUILT** | `libs/backend/skill-synthesis` contains **no** import of the memory store, no query and no port for it. Every match for "memor" in that library is a comment or the phrase "in-memory". The enhancer's only evidence input is `SpecFindingsPort.getRecentFindings(slug)` (`skill-enhancer.service.ts:1160-1174`), and that reads **task-folder review files**, not memories. |
| 5b. Even the built evidence path is starved | **effectively dead for skills** | `getRecentFindings` (`spec-harvester.service.ts:604-611`) keeps a spec only when `spec.batches` names the slug **or** `hasGradeForTask(taskId, slug, kind, workspace)` is true. `skill_task_grades` holds 5 `agent` and 7 `phase` subjects and **0 of kind `skill`**, and `batches.md` lists agent slugs. So for all 10 registered skills this returns `null`. The enhancer would run with empty evidence. |
| 6. A proposed change is surfaced to the user | **never built as a proposal** | The RPC surface is `previewEnhancement`, `applyProposal`, `revertEnhancement`, `getScorecards`, `getScorecardDetail`, `saveCloneBody`, `harvestSpecs`. **No RPC scans the evidence and proposes a change.** A skill is only ever examined because the user opened it. |
| 7. The skill file changes | **built, never exercised** | `applyProposal` writes the clone, records history and logs `[skill-enhancer] clone enhanced`. In this install `skill_registry` has **0 of 15** rows with `last_enhanced_at` set and **0** with `diverged = 1`. No skill file has ever been changed by the loop. |
| 8. The changed file reaches the agents | **built, untested** | `~/.ptah/user/skills` holds all 10 clones and `plugin-loader.service.ts:1800-1806` states that the user layer is the mirror's **base** desired state, so an applied change propagates. `applyProposal` calls `repropagate`. Nothing has ever travelled this link, so it is unproven in practice. |
| 9. Automatic delivery to a lane | **no producer** | Section 9: `resolvePhaseDispatch`'s `skills` argument has no production caller, and 0 of 970 spawn calls passed `skills`. |
| 10. The use is measured | **NO** | Section 11: the `Skill` tool's use is not recorded at all. |

### 12.2 Three real finished tasks

All three closed out with a merged pull request in the last two days.

| Task | PR | Memories | With `learned` | Retrieved at least once | Grades | Skill changed |
|---|---|---:|---:|---:|---:|---|
| `TASK_2026_2532_d5b3` | 1909 | 365 | 339 | 75 | **0** | **no** |
| `TASK_2026_2533_90cd` | 1929 | 76 | 66 | 9 | **0** | **no** |
| `TASK_2026_2517_aee2` | 1929 | 144 | 131 | 35 | **1** | **no** |

**What was extracted, and is it correct and useful?** Yes, and this is the part of the
design that works. The `learned` text is specific, technical and reusable. Examples, by
type, from these three tasks:

- A routing decision recording that a pinned lane excluded from ranking must return
  `pin-held` with reason `ineligible`, and that the previous guard let it spawn.
- A bugfix recording that the HTTP spawn surface identifies callers by tab id while the
  stdio dispatcher uses the SDK session id, so keying route ownership by one of them breaks
  the other path.
- A bugfix recording that `routeOwnership` returns `unknown` for routes evicted from a
  bounded 64-entry history, so `unknown` cannot decide whether a route was issued.
- A decision recording that `setState` and session start must not create task folders,
  because only the writer service may publish them.
- A decision recording that an untokened local HTTP POST was accepted as a read-only
  caller, which exposed files and search results to any local process.

These are correct and they are exactly what the user expects the loop to capture. Two
observations about their shape matter for the fix:

1. Only **some** are skill-shaped. "Only the writer service may publish task folders" is a
   durable rule that belongs in a skill or in `CLAUDE.md`. "The bench host now mints one
   credential per root" is a project fact that belongs in memory and nowhere else. A step
   that copies everything into skills would make the skills worse.
2. **None of the three tasks changed any skill, and none could have.** Each has 0 or 1
   grade, so `getRecentFindings` returns `null` for every skill, and no code reads their
   memories. The chain stops at link 5 in all three cases.

### 12.3 Plain answer

**No current step turns memories into a skill change.** The gap is not a bug in an existing
step; link 5 was never built. Memory and skills are two separate stores with no code path
between them. Everything upstream of link 5 works and produces good material; everything
downstream of it is built and idle, waiting for evidence that never arrives.

### 12.4 The smallest step, with human approval before any skill file changes

Two changes. Neither writes a skill file, and the existing approval gate is reused rather
than replaced.

**S1 — Make the knowledge visible per skill (read-only, no model call).**
Add a `MemoryFindingsPort` beside the existing `SpecFindingsPort`, with the same shape:
`getRecentFindings(slug, kind)`. Implement it with the memory store's existing hybrid
search, using the registered skill's own `description` as the query, filtered to
`type IN ('decision','bugfix')` and to the task's time window. Write the result into the
task folder as `skill-notes.md`, grouped by candidate skill slug, during the close-out
`learning` step.

- Why this first: it needs no model call, changes no skill, and makes link 5 observable.
  The user can read `skill-notes.md` and judge whether the selection is skill-shaped before
  any text is generated.
- Proof with a real row: after one close-out, `.ptah/specs/<task>/skill-notes.md` exists and
  names at least one registered skill with at least one `learned` line under it, and the
  `learning` step's `detail` reports the count (fix F4).

**S2 — Feed it to the existing preview, and keep approval where it is.**
Inject `MemoryFindingsPort` into `SkillEnhancerService.generateCandidate` next to
`collectSpecFindings`, as a second evidence block in the same prompt.

- Approval is unchanged and already correct: `generateProposal` only produces an in-memory
  proposal; `applyProposal` is a separate user action, the proposal is redeemable once, and
  `proposalClearsJudge` still requires the judge score. **No skill file changes without the
  user clicking Apply on a diff he has seen.** Nothing in S1 or S2 makes enhancement
  automatic; `isEligible` stays `false`.
- Proof with a real row: open a skill in the Library, click Preview, and the returned draft
  diff cites at least one memory line that appears in `skill-notes.md`. Then
  `skill_registry.last_enhanced_at` is still null until Apply is clicked, and non-null with
  `diverged = 1` after it.

**Deliberately not proposed:** no automatic enhancement, no restoration of the candidate or
promotion pipeline, no new approval surface, and no writing of memories into skills without
selection. S1 and S2 together are the whole step.

**Ordering against the other fixes.** S1 and S2 are independent of F1, F2 and F3 and can
ship first, because they do not depend on grades. F2 would additionally revive the
`SpecFindingsPort` half, and F1 plus F3 are still required before any claim that a changed
skill helped.

## 13. Review record

An independent reviewer re-ran every count and re-read every cited line. It confirmed the
step 1a, 3, 6, 9, 10, 12 and 13 causes and the decision-model separation. It corrected the
migration `0057` date, the invocation counts, the "no path yields `fail`" claim, the F2
approach and the F1 proof, and it named the registry writer. All corrections are folded in
above. Its one open uncertainty — whether a hook could rename the `Skill` input — is closed
by the `observation_queue` evidence in row 1a, which comes from the same `PostToolUse`
payload object.
