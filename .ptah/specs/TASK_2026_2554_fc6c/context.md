# Context — audit the Ptah skills learning loop

## Request

The user built the skills loop, reviewed the code and the evaluations, and confirmed that
data is sent and that learning, memories and other artifacts are extracted. He is not sure
the result is worth the effort. He wants to use this loop as the data source for a local
model later.

Phase 1 is an audit only. No product code changes. No paid model calls. The database is
opened read-only.

## Deliverable

`loop-map.md` in this folder holds the full map, the claim check, the honest answer, the
fix set and the controlled-test design.

## Method

- Read-only open of `~/.ptah/state/ptah.sqlite` (production profile) through
  `.ptah/tmp/q.mjs`, a 12-line `better-sqlite3` helper with `readonly: true`.
- `~/.config/Ptah/logs/Ptah Electron-*.log` for harvest outcome lines.
- Code reading in `libs/backend/skill-synthesis`, `libs/backend/lane-outcomes`,
  `libs/backend/task-end-hook` and `libs/backend/vscode-lm-tools`.
- `docs/development/memory-skills-evaluation.md` as the record of what was verified before.

## Headline result

Three specific breaks, not a design error:

1. `extractSkillSlug` reads a field the `Skill` tool never sends, so the use of an
   authored skill is never recorded (0 rows with `source='tool-use'`).
2. `skill_registry` holds no row with `kind='agent'`, so `findAttributions` discards all
   289 subagent events at its first filter.
3. Nothing records which skills a lane received, so a with-skill and without-skill
   comparison is impossible after the fact.

Two capabilities were retired on purpose before the current data window: automatic
enhancement (2026-10-19) and the candidate and promotion pipeline (migration `0057`).

The close-out `learning` step reported `ok` 46 times out of 46 while producing 12 grades
in total. That false green hid every break above.

## Overlap, not touched

- `TASK_2026_2544_9f40` (training session, worktree `feat-training-data-pipeline-…`) owns
  `router-plan.md` and the lane outcome recording change. Fix F3 lands in that area.
- `ptah-ptahcode-decision-model` owns the routing files. No fix in this task touches them.

## Phase 2 plan

Four pull requests, in this order.

1. PR 1 — F1, F2 and F4 together. One shared proof: a real session gives a tool-use row,
   an attribution and an honest count in the close-out learning step.
   Pull request #1948.
2. PR 2 — F5. Show that a bad run really receives `rejected`. A score that can only pass
   is not a score. Needs R1-a first, because no phase file emits a `REJECTED` word today.
3. PR 3 — the R1 recording, with F3 in it. Store the candidate list, the decision
   snapshot, the application version, the first CI result and `skills_delivered`.

   **Ownership confirmed 2026-12-19: this task implements R1 itself, in PR 3, together
   with F3. There is no separate task for it.** This replaces the earlier statement to
   the training-data session that this task is only an audit. An assignment of R1-d and
   F3 to a separate `lane-run-scoring` session was issued shortly before and is in
   conflict; both that session and the parent were told, and no schema code starts until
   the split is settled.

   Use ONE migration on `lane_outcome_records` if possible.

   The training-data session owns the contract and revised it after the `delivered`
   finding: Q4 now checks which changed files no lane claims, and the skills fields and
   the base commit are required, not optional. Read that version of
   `learning-set-contract.md` before designing the migration. Its commit and final field
   list were requested and are pending.
4. PR 4 — send the quality score to the decision model.

### PR 4 scope, set by the live decision-model test

A live test of 20 routes with real `clef-2` calls decided 1 phase of 58. Of the rest, 38
had no question because the ranking was already clear, and 19 had low confidence. The
prompt carries little more than near-equal scores, so the answers are near 50/50 (median
lift 0.17 against a threshold of 0.5).

So PR 4 is not one more percentage. The prompt must carry the facts that separate two
near-equal lanes:

- review pass rate
- first CI result
- rework (revise rounds and accepted findings)
- sample count
- results on similar tasks
- cost and duration

Each fact shows `unknown` when the data is missing. Rules for the test:

- Use the decision-model session's harness with the same 20 routes as the before-and-after
  test. It is on branch `fix/decision-fallback-causes`, commit `d4a27140d4`, worktree
  `.claude-worktrees/fix-decision-fallback-causes-9ca73839bb5f`. How to run it and the exact
  current payload: `.ptah/specs/TASK_2026_2555_3208/live-test.md`; the spec is
  `libs/backend/lane-routing/src/lib/route-decide.live.spec.ts`, skipped by default.
- Measure the first baseline with the SAME evidence the application already sends.
  `buildDecisionPayload` already supports past results, lane facts and strength hints, so a
  baseline against an empty payload would credit PR 4 with a gain the application already had.
- Before reporting PR 4 as ready, ask `ptah-ptahcode-decision-model-79e65f0007jw62t0au8i405`
  to review how the score appears in the prompt.
- Report the result as it is. Do not lower the threshold to improve the number.
- Do not invent review data. With few real verdicts the first effect can be small.
- The live key belongs to that session's test only. Use recorded or fake responses here.

## Known limits accepted in PR 1, no further code tonight

1. **A namespaced slug may not match a registry row.** `extractSkillSlug` keeps a
   `plugin:skill` or `apps/web:deploy` slug whole, because a slug may legitimately contain
   a colon. Whether such a value matches `skill_registry.slug` is not verified. If registry
   slugs are stored unprefixed, those `tool-use` events fail the `kind = 'skill'` check in
   `findAttributions` and are dropped without a trace. Nothing regresses, because no
   `tool-use` event was recorded at all before PR 1, so this can only be measured once real
   rows exist. Recorded as a limit by the parent's decision; no code change tonight.
2. **`writeGrades` counts grades written or confirmed**, including an unchanged re-write of
   an identical row. It is not a count of new grades. That is sufficient for the skip test
   of F4, but a future metric must not read it as "new".
3. **A subagent whose role has no task-kind mapping is dropped.** Built-in types such as
   `Explore`, `Plan` and `general-purpose` are probably in that set. This looks intended and
   was not verified.

## Ownership, settled 2026-12-19

`lane-run-scoring` (TASK_2026_2559_0595) owns R1-d, F3 and R1-c. The message in this tab
that assigned R1 to this task was an older one that arrived late. Every older message that
conflicts with that decision is superseded. This task writes no migration, touches no file
under `lane_outcome_records`, and does not design PR 3.

`fix-review-verdict-capture` (TASK_2026_2560_2e6c) owns R1-a, R1-b and F5.
`memory-extraction` owns findings B, E, D and A of `r2-memory-brief.md`, in that order.
C1, C2 and C3 of that brief wait for the user's decision.

The remaining work of THIS task is only bringing pull request #1948 to READY.

## State of pull request #1948

- URL: https://github.com/Hive-Academy/PtahCode/pull/1948
- Branch `fix/skills-learning-loop`, head `93e4e8bed6`.
- Commits: `7951f6d6e9` (F1 + F2 + F4) and `93e4e8bed6` (the review fix plus these notes).
- CodeRabbit reached its free limit on `7951f6d6` and produced no findings.
- A manual review of the exact head is posted as a pull request comment
  (`#issuecomment-7875311219`). It records the one real defect found and fixed, the five
  points checked and cleared, and the three limits above.
- Local checks, all green: `verify --related` for both libraries, `verify -t typecheck,lint`
  for both, the close-out suite at 37 of 37, the skill-synthesis trigger and grade-store
  specs at 38 passed with 1 skipped, the harvester at 77 of 77, the Electron composition
  integration test at 1 of 1, and `eslint` clean on every changed file.
- No renderer file changed, so no visual check applies.
- CI on the new head was still running when this was written. The pull request is NOT
  ready until those checks pass.

## Status

Phase 1 map written and independently reviewed. Phase 2 started: PR 1 is open as #1948.
