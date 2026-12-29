# Learning-set contract v1: routing outcomes (R3)

Status: v1, 2026-12-19. Nothing is exported. Code: `scripts/export-learning-set.ts` and `scripts/learning-set/`; `source-schema.ts` there is the exact interface that R1 must fill. R1 writes the source records, this contract reads them. R1 owner: TASK_2026_2559_0595 (recording, with fix F3).

## 1. What one row teaches

**Input:** one task and one candidate. **Target:** `pass` or `fail`, the first CI result.

The intern predicts whether a candidate will pass. Ptah asks for each candidate and ranks them. Why not train on "best choice": logs show only the lane that ran, and that lane was mostly picked by an agent. A "choice" set (`routing-choice`) is allowed only from replays where at least 2 candidates ran the same task. It is not part of v1.

**Unit: one row per pull request and model.** Not one per run. Of 35 pull requests with one implementing model and a CI result, only 9 had exactly one implement run (7 pass, 2 fail, measured).

## 2. Fields

Every field has an origin. `host` = Ptah code, `ci` = GitHub, `provider` = usage API, `agent` = chosen by a model.

| Field | Origin | Role |
|---|---|---|
| `schema_version`, `host_version`, `decided_at` | host | Metadata |
| `group_id` (keyed hash of the pull request), `task_group_id` | host | Split only, never in the prompt |
| `phase_kind`, `machine_capabilities`, `planned_tokens` | host if derived by rule, else agent | Input |
| `task_type`, `depth`, `task_kind` | agent today | Input, blocked in the strict profile |
| `candidate`: context size, machine capabilities, effort, limit state, percent used, hours to reset, billing | host, provider | Input |
| `candidate_history`: passes, fails, unknowns, median minutes, **counted only before `decided_at`** | exporter | Input. Rules below |
| `lane`, `model` | host | Metadata. The prompt says only "candidate" |
| `selection_source`, `user_verified_pin` | host | Metadata, for bias checks |
| `first_ci`: pass, fail, unknown | ci | **Target** |
| `rework`, `minutes`, `tokens`, `files_changed`, `lines_changed` | host, git | Analysis only |

**History rule.** Count results of the same lane and model, only from runs that had ended and CI that had completed before `decided_at`. Work added later to an earlier pull request must not change the count, so `unclaimed_share`, later malformed records and late snapshots are not used here. While the first implementing run of a pull request is open, nothing from that pull request counts. A training row never counts a result from a held-out group: with few peers, the count would reveal the held-out answer. A live call must count in the same way.

**Leak rule.** Anything known only after the run must not be in the input. This corrects `router-plan.md`: the real file and line counts are not valid inputs. Only a size planned before the start is.

`machine_capabilities` is the host's closed list. The `requiredCapabilities` of the phase files are prose (checked), so they are never stored or exported for this set.

No free text in v1: no brief, summary, reason, review text, path, branch, title or user words.

## 3. Quality rules

A row is dropped and counted under the first rule that it breaks. Q8 runs first: a malformed record cannot be judged by the other rules, and it drops its whole pull request, because it could hide a second model.

| # | Drop when |
|---|---|
| Q1 | The first implementing run has no decision snapshot, or any snapshot is later than its run's start. **All rows recorded today fail here** |
| Q2 | No `host_version`, or the row is from before the lane-pin release (TASK_2026_2546_0a2b) |
| Q3 | Target is unknown: no CI result at the source's `as_of` time, cancelled, the same commit both failed and passed, or the first CI run began before the first implementing run ended |
| Q4 | More than one implementing model or lane in the pull request, a run of unknown phase, or `unclaimed_share` is unknown or above 20% (starting value, judgment). See below |
| Q5 | Model unknown, or `resolved_model` or the lane disagrees with the request or with a snapshot of an implementing run. A review on another lane says nothing about who wrote the change |
| Q6 | The student model ran in the pull request, in any phase, or made the choice. A record with no model never overwrites a known one |
| Q7 | Stopped by the user, usage limit, login or infrastructure failure, or the end state is unknown |
| Q8 | A value outside its enum or range, or any free text |
| Q9 | No task fact of origin `host` is left except the phase. The strict profile withholds each `agent` field and counts it; it does not drop the row for that alone |
| Q10 | Row that could be longer than 2,048 tokens. Never truncate. The check is an upper bound (UTF-8 bytes plus 256 for the template), so it needs no tokenizer |
| Q11 | The local secret and personal-data scan finds anything. The whole export then stops |

**Q4 in detail.** Who made the commit is not evidence: worker lanes never commit, so the coordinating agent commits everything. `unclaimed_share` is the share of the pull request's changed code files that no implementing run changed. The host computes it at close-out and stores only that number, never a path. It shows work by the parent agent or a person without naming who did it.

- **Unknown:** the host stores `null` if one implementing run has no list from Git, or if the pull request has no code file. It never stores 0 or a partial share instead. Q4 drops a row with `null`: it cannot show whose work CI tested. The manifest counts it under Q4.
- **Limits:** it works per file, not per line. It misses an edit by the parent in a file that a lane also changed, or that was made while a lane ran.
- Check 20 pull requests by hand before the 20% limit is trusted.

"Delivered" is never a target. A missing result is `unknown`, never `fail`.

**Profiles.** `strict` excludes every `agent` field and is the only one allowed now. `full` adds enums that an agent chose. It stays blocked until Anthropic's terms question is answered. Risk: `strict` may say too little about the task. Then derive task kind by rule from planned paths, not from an agent.

## 4. Split

1. Group by pull request, then join groups that share a task, also through pull requests and records that are dropped. A group is never divided. Split before any history is counted.
2. Held-out = the newest 20% of groups by the newest start of any of their runs, dropped runs included. A pull request or task that an earlier build held out stays held out, also if its newest row is later dropped. Each build stores the keyed IDs of all of them in `reserved.jsonl`, and the ID of the group key. Without that same key no later build or audit runs. Choose the cut-off date once and store it: each later build of this schema version reuses the date of the last build.
3. Everything after the cut-off is held out, until a new set version is made.
4. Drop a whole training group if one of its CI results arrived after the cut-off, so no later knowledge enters. A malformed pull request record withholds its group too, because its times cannot be trusted.
   Compare a trained adapter only on the held-out part of the build that it was trained on: new work can move a group from training to held-out in a later build.
5. Fail the export if a group, task or row hash is in both parts.
6. Report the pass rate, and rows per lane and model, for both parts. Minimum for a first comparison: 30 held-out groups with both results present (judgment).

Balance: keep the natural pass rate in held-out. Report skew in training and do not copy rows to hide it.

## 5. Version and hash

- Name: `routing-outcome-v<schema>.<build>`. A published build never changes. A fix makes a new build.
- `manifest.json`: schema version, exporter commit, source database time, cut-off date, host versions, counts per rule Q1-Q11, rows per lane and target, profile, and SHA-256, size and row count of each file.
- Rows are sorted by row hash and written as canonical JSON, so the same input gives the same bytes.
- A change of the prompt text, of a rule or of a field needs a new schema version. Verification renders the messages again and compares them.
- Before training: copy the files to a read-only folder and check the hashes. After training: check them again and store them with the adapter hash. The last run recorded no hash.

## 6. Export contract

Folder: `~/.ptah/intern-datasets/routing-outcome/<version>/`, owner-only, never in the repository.

| File | Content |
|---|---|
| `train.jsonl`, `heldout.jsonl` | Only `messages`: one user message and one assistant message, `pass` or `fail` |
| `records.jsonl` | Full rows with metadata and row hash: the training rows, then the held-out rows, in file order |
| `rejected.jsonl` | Row hash and rule number only |
| `reserved.jsonl` | Keyed IDs of every held-out pull request and task, of this and all earlier builds |
| `manifest.json` | Section 5 |

- The user message comes from one renderer function. **Open:** no live shadow call exists yet. It must import this function, and a test must then compare both byte for byte. Required before training.
- **Open, required before training:** same template, system text and reasoning mode (off) in training and serving.
- **Open, required before training:** the loss covers only the assistant message. Prove it with the trainer's real labels on 3 rows before training.
- `--audit` is the default and prints counts. `--export` needs a separate user approval: a person types the build name at an interactive terminal, and no flag or caller can skip the question. Nothing is written before that. This stops unattended and accidental exports. It is no defence against code that fakes a terminal. Windows is not supported for `--export`, because file modes do not restrict access there. The exporter reads a JSONL file of source records and uses no network. A read-only adapter from the database follows after R1 is merged. R1 must therefore store the CI result first.
- The fixed instruction in the prompt was written by Claude. It is an input, never a training target.
- The secret and personal-data scan also covers the printed counts. Errors never show a path or a source value.
- Each rule needs a test with one poisoned row that it must reject.

## 7. What R1 must store

Decision snapshot with all candidates, `host_version`, `route_id`, pull request number, first CI result with its commit, number of implementing runs and models in the pull request, `user_verified_pin`, and the origin of each task field. Also:

- `unclaimed_share`, computed at close-out, with `files_changed` and `lines_changed`. No path is stored in the table.
  - Pull request files: its own diff as GitHub shows it. A merge base against `main` after a merge commit gives an empty diff.
  - Run files: those whose content differs between run start and run end, untracked files included. `git diff --name-only <head_sha>` alone misses them and lists older edits.
  - Do not use the agent output journal as the source. Its list misses files written by a shell command, and it is removed after the run ends (checked).
- `overlapped`: another non-review run was active in the same worktree. Git cannot say which run changed a file then.
- Base commit of the branch. Not used by a rule; for replays.
- `head_sha` at run start. It gives the exact base for a replay. It does not prove authorship: 279 of 464 implement runs overlapped another non-review run in the same worktree (measured).
- `skills_delivered` (slugs) and `skill_delivery`. Metadata in v1, so that runs with and without a skill are not mixed unseen. This is fix F3, now in TASK_2026_2559_0595. `null` means unknown and `[]` means that the host confirmed none; never write `[]` as a default. Nothing in the host supplies skills today: `resolvePhaseDispatch` accepts them, but only tests call it (checked). Until a producer exists the field is `null`, the manifest reports the count of `null` rows, and no comparison by skill is allowed. This does not block v1, because no rule or input uses the field.

Store the score's parts (CI, rework, time, limit use), not only one number: a formula can change, the parts cannot be rebuilt.

Attribution for the score: CI belongs to the pull request. With several runs, do not give each run the CI result as if it were its own.

Only the fields in `source-schema.ts` go to the exporter. Lane and model IDs must come from the host's own registry, because a pattern cannot tell a model ID from a short path: the adapter rejects an ID that the registry does not know. The other stored fields (base commit, `route_id`, `phase_id`, `head_sha`, `skill_delivery`) stay in the source, and the adapter leaves them out.

## 8. Three real records

From `lane_outcome_records` joined to GitHub CI on 2026-12-19. IDs, branches, sessions and times are removed. `null` means that Ptah did not store it. **All three are rejected today**, which shows the gap R1 closes.

```json
{"schema_version":1,"host_version":null,"day":"2026-12-12","phase_kind":"implement","task_type":"FEATURE","depth":"Partial","candidate":{"effort":"medium","limit_state":null,"used_pct":null},"lane":"codex","model":"gpt-6.3-astra","selection_source":"pin","user_verified_pin":null,"implement_runs_in_pr":1,"minutes":5.2,"first_ci":"pass","rejected_by":"Q1"}
{"schema_version":1,"host_version":null,"day":"2026-12-12","phase_kind":"implement","task_type":"FEATURE","depth":"Partial","candidate":{"effort":"medium","limit_state":null,"used_pct":null},"lane":"codex","model":"gpt-6.3-astra","selection_source":"pin","user_verified_pin":null,"implement_runs_in_pr":5,"minutes":5.7,"first_ci":"fail","rejected_by":"Q1"}
{"schema_version":1,"host_version":null,"day":"2026-12-18","phase_kind":"implement","task_type":"FEATURE","depth":"Partial","candidate":{"effort":"medium","limit_state":null,"used_pct":null},"lane":"codex","model":"gpt-6.3-astra","selection_source":"pin","user_verified_pin":null,"implement_runs_in_pr":4,"minutes":1.4,"first_ci":"unknown","rejected_by":"Q1"}
```

Rows 1 and 2 have the same stored input and opposite results. Without the snapshot and a planned size, no model can learn the difference. In all three, the store marks the model's origin as `unknown`, so they would also need proof for Q5.

## 9. Known gaps in the data

- Close-out sees only merged pull requests, so abandoned and failed work is missing. The pass rate is too high for the same reason.
- A code file is a source, style, script, SQL, JSON or YAML file, without lockfiles, build output and `.ptah/`. The recording side (TASK_2026_2559_0595) applies that rule.

## 10. Blocked

Any set with text written by Claude, the `full` profile, memories as training text, and `routing-choice` until replays are approved.

## 11. Open questions

- Answered by TASK_2026_2554_fc6c: the host cannot tell who changed code today. The outcome table has no commit, branch or skill column (checked). A Claude trailer is on 613 of 636 commits since 12 December (measured), so it separates nobody. Q4 now uses `unclaimed_share`.
- Is the first CI result stable enough? The share of flaky failures is not measured.
- Yield is unknown. If Q4 allows only single-run pull requests, today's rate is 9 in about 8 days. Review after 2 weeks of R1 data.
