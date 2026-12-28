# Plan: teach the intern to choose a model for each task

Date: 2026-12-19. Design and counts only. **M** = measured today, read-only. **E** = estimate. Counts drift while sessions run.

## Recommendation

1. Fix collection first (stage 0a). It needs no model and no GPU. Today Ptah stores who ran, but not what else could have run or whether the work was good.
2. Then run the untuned intern in shadow (stage 0b).
3. Do not train until it loses to a simple rule on a held-out set for a reason that training can fix.
4. An LLM may not be needed. A smoothed success table per lane and task kind is the honest rival. The intern earns its place only if reading the task adds accuracy.

## 1. What Ptah records now

| Store | Rows (M) | Useful fields | Gap |
|---|---:|---|---|
| `lane_outcome_records` | 1,625, 12-19 Dec (the memory said 851) | lane, model, effort, task kind, time, tokens, verdict | No candidate list, no limit state, `route_id` on 3 rows |
| `routing_bypass_events` | 1,042 | pinned, routed, policy | No reason text, no route |
| `skill_invocation_events` | 329 | 187 with task, 287 with run | Only 25 carry a result |
| `skill_task_grades` | 12, in 5 tasks | verdict, run | All "pass" |
| `skill_session_verdicts` | 0 | - | See section 3 |
| Trajectory table | None in `ptah.sqlite` | - | - |
| `task_close_out_runs` | 46, all with a PR | task, PR, worktree | Stores no check result |
| `session_usage_turns` | 85,599 | tokens, cost | Not joined here |
| Task folders | 640, of which 396 done (parent counted 442) | - | Main checkout gives 396 too |
| Review files in task folders | 326 named `review*.md`, 1,473-1,475 with "review" in the name | 949 contain a verdict word | 0 contain the `Reviewed-Run:` line that Ptah needs |

### Trustworthy outcomes

- "Delivered" means that the declared file exists or the run ended normally. It does not mean good work. 87-98% of runs are delivered, so it separates almost nothing.
- Quality signals: 31 rows (14 final reviews, all approved, and 17 with a revision round). With hard failures, 95 rows of 1,625.
- Best label that no model writes: **the first CI result of the pull request**. 35 pull requests have one implementing lane and model plus a CI result: 22 passed, 13 failed (M). Only 9 of the 35 had exactly one implement run (7 passed, 2 failed). For the others the result belongs to the pull request, not to one run. `learning-set-contract.md` defines the rules.

### Bias

- Codex ran 85.4% of implement work outside subagents. Outside subagents, 808 rows are pins, 164 ranking and 7 model choices.
- Agents, often Claude, chose the pins. Training on "the selected lane" would only copy them. Never use it as the target.
- A result exists only for the lane that ran. Easy or hard tasks may go to certain lanes, so raw rates do not compare models.

### Live defect found

The configured decision model (`gemini-decision-2`) answered 97 of 835 logged decisions (M, 12-19 Dec). The rest fell back to ranking. The causes are provider errors and the 1,000 ms timeout.

## 2. The join

| Link | Rows that join (M) | Key |
|---|---:|---|
| Run to task | 69.3% | Own `task_id` 17.8%, single linked parent session 44.1%, close-out worktree 7.3% |
| Run to pull request | 51.8% | Worktree folder name to branch name |
| Run to merged pull request | 50.8% | Same |
| Run to a CI result | 50.4% | Branch |
| Run to formal review result | 0.9% | `final_review` |
| Run to route decision | 0.2% | `route_id` |

Percentages for tasks use 1,625 rows, the others 1,558 repository rows. The worktree link is by name, so a reused name can join wrongly. Not checked by hand.

Complete chain (one implementing model, closed-out merge, review verdict): 8 of 64 joined tasks.

| Task | Join | Phase | Lane and model | Chosen by | Outcome | Minutes | Review files | Merged |
|---|---|---|---|---|---|---:|---|---|
| 2446 | Session | implement | codex, gpt-6.3-astra | pin | delivered | 3 | approved, revise | Yes |
| 2448 | Own ID | implement | codex, gpt-6.3-astra | pin | delivered | 3 | approved | Yes |
| 2486 | Own ID | implement | codex, gpt-6.3-astra | pin | delivered | 4 | revise, approved, approved | Yes |
| 2533 | Close-out | implement | codex, gpt-6.3-astra | pin | delivered | 11 | revise | Yes |
| 2485 | Own ID | implement | codex, gpt-6.2-sol | ranking | delivered | 3 | approved, revise, revise | Yes |

Each task had 2-3 implement lanes. The review verdict belongs to the task, not surely to the lane shown.

## 3. Why `skill_session_verdicts` is empty

**Not wired.** The table, the store and a reader exist. The code search found no production caller of `save` or `recordDegraded`, and no archaeologist service, only its settings and type names. It is not a switched-off feature.

## 4. Smallest change that makes each lane usable

No new table. `lane_outcome_records` is already one row per run and already forbids free text.

| Change | Files |
|---|---|
| A. Store the route ID for every routed run. Now it is written only for a pin override | `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts:125-126` |
| B. New column `decision_snapshot_json`: candidates with lane, model, effort, score, limit state and percent used, the default choice, how it was chosen, later the shadow choice | New migration after `0102` in `persistence-sqlite/src/lib/migrations/` plus `index.ts`, `shared/src/lib/types/lane-outcome.types.ts`, `lane-outcomes/src/lib/lane-outcome.schema.ts`, `lane-outcomes/src/lib/store/sqlite-lane-outcome.store.ts` |
| C. Keep the candidates until the run ends | `lane-routing/src/lib/route/route-record.registry.ts`, `lane-routing/src/lib/route-decide.service.ts` |
| D. New columns `pr_number`, `first_ci`, `files_changed`, `lines_changed`, filled at close-out | `task-end-hook/src/lib/close-out/task-close-out.service.ts`, `task-end-hook/src/lib/ports/pr-status.port.ts` |
| E. Host writes the reviewed run from the route phase's `reviews` field, not from a line the agent must remember | `lane-outcomes/src/lib/lane-outcome-recorder.service.ts` |

**Overlap with TASK_2026_2546_0a2b.** Its branch already changes `route-record.registry.ts` and `route-decide.service.ts`, and plans to change `spawn-route-resolver.ts`. Do C after it merges. It also changes what "pin" means, so store whether the user verified the pin, and do not mix rows from before and after. A and D do not touch its files so far.

### Data break at the release of TASK_2026_2546_0a2b

Reported by that task's session through the parent. Not verified by me, and the code is not merged.

- An ignored pin will write one `refusal` and one `routed` event, not `pinned`. A `refusal` then no longer means that no lane started.
- The outcome row of that run should show the router's lane with source `ranking`, not `pin`.
- `routed` also counts spawns that the host ranked itself and routes with a pinned phase. It is not a clean label for "`ptah_route_decide` chose this".

Rules for the data:
1. Add a column `host_version` to change B, filled by the host. No outcome column stores it today. A release date alone is weak, because the development and installed apps can run side by side.
2. Treat rows without `host_version` as the old period. Never pool the two periods without a check.
3. Take "how it was chosen" from `decision_snapshot_json`, not from the bypass events.
4. Old `pin` rows mix user requests with agent choices and cannot be separated, because the reason text was not stored.

### Collector: close-out step, not a skill

I agree with the close-out step. Evidence: the one label that depends on agents, the `Reviewed-Run:` line, appears in 0 of 1,475 review files. The learning step ran for all 46 closed tasks. Limits: it runs only for tasks with a linked merged PR, so failed and abandoned work is missing. Record run facts at lane completion and add CI and size at close-out. Mark runs without a merged PR as "unknown", not as failures.

## 5. Where Claude-written text enters

| Entry | Risk | Use instead |
|---|---|---|
| Task brief and summary | Mostly written by agents | Planned size (never the real file count, which is known only after the run), languages, libraries, tests present, browser needed |
| `task_kind` (1,190 rows marked explicit) | The spawning agent chooses it | Phase kind from the route, or rules on the files |
| Pins | Agent's choice | Never a target |
| Review verdicts | A model's judgment, even as one word | CI and rework. Keep verdicts for evaluation only until the terms are clear |
| Reason text | Model prose | Do not train on it. Use a template |
| User's own words | Safe source, but child sessions hold agent briefs | First typed message of the parent session, scrubbed locally |

If a summary is necessary, let Qwen4-35B-A3B write it. Its license is Apache 2.0, which grants "a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable copyright license". The license text has no sentence on training with outputs. Whether an enum chosen by Claude counts as an output is a question for Anthropic, together with the open one.

## 6. Baseline, metric and sample size

- **Baselines:** (1) the current router, (2) "always Codex unless at its limit", (3) a smoothed success table.
- **Metric:** verified first-pass rate: first CI passes and no later lane reworks the same files. Ties go to lower limit use, then time.
- **Held-out set:** split by pull request and date, the newest 20%. Frozen before prompt tuning.

| Purpose | Number (E) | Basis |
|---|---:|---|
| Detect +15 points, same tasks on both choices | 105 tasks | 80% power, 30% of tasks differ |
| Detect +10 points | 236 tasks | Same |
| Detect 60% to 70% from separate real logs | 353 per choice | 80% power |
| First training run | About 1,000 labelled decisions, at least 100 for each of 3 lanes | Judgment, no formal basis |

Rate: the 35 clean labels came from about 8 days, so 1,000 would take about 230 days (E). Labels per lane instead of per pull request could give up to about 64 implement runs a day, so weeks, but only if each lane's own change can be checked. Non-Codex lanes are the bottleneck.

## 7. Prompt size and time per decision

| Item | Value |
|---|---|
| Prompt with 4 / 8 / 12 candidates and 5 past results | 830 / 1,210 / 1,593 tokens (M, test prompt with the real tokenizer) |
| Answer | About 19-40 tokens |
| Time with the model loaded | About 3-19 s (E from logs: 410-496 tokens/s read, 2.7-21 tokens/s written) |
| GPU time for 150 decisions a day | About 0.1-0.8 h (E) |

- Too slow for the live path: the decision timeout is 1 s and the whole route has 8 s. In shadow it runs after the lane starts.
- Reasoning must be off, or the time has no useful limit. The lane's 26,656-token prompt must not be used. Call the local model directly.
- The model must stay loaded. Load time was not measured.

## 8. Replay cost (stage 2)

| | 30 tasks x 3 lanes | 105 tasks x 3 lanes |
|---|---:|---:|
| Lane time, one after another (E) | 12 h | 43 h |
| GPU | Only shadow decisions, under 1 h | Under 1 h |

Basis: average implement run of 6.3 min Codex, 6.1 min Claude, 12.1 min Antigravity (M). Plan-limit use is not included. Test time is not included.

Rules: start from the commit before the change, hide later git history and memories, use tasks whose spec fails before and passes after.

## 9. Capabilities and limits stay in the prompt

Agree. They change weekly. One addition: training on lane names would still teach "Codex is good". So shuffle the candidates, label them e1 to eN and describe them only by current facts.

## 10. Memory, markdown and the coding documents

- **Memories and markdown:** retrieval only. Nothing in them is fit for router training. They are model-written and go stale.
- **Angular and Domain-Driven Design documents:** a separate track for a later coding role. First use them through retrieval or a skill. Then write new exercises from the principles, with answers checked by compile, tests and lint.
- **Copyright:** owning a book or article does not by itself give the right to copy it into training data. The rules differ by country and license. Use the user's own documents freely. For third-party texts, check the license or ask the publisher. Write exercises fresh and do not copy passages. This is not legal advice.

## Stages and gates

| Stage | Work | Continue when |
|---|---|---|
| 0a | Changes A to E | 2 weeks of rows: at least 90% of CLI runs have candidates, 70% have a PR or an explicit "unknown" |
| 0b | Untuned intern in shadow, choices stored, never used | 99% valid JSON, no choice outside the list |
| 1 | Compare shadow choices with the baselines where they agree with the lane that ran | Enough overlap to read |
| 2 | Replay 30 tasks, then 105 if the first set is useful | Intern or table beats "always Codex" |
| 3 | Train | Prompt alone is not enough, about 1,000 labels, terms question answered |

## Not checked

The five examples by hand against their diffs. CI failures caused by flaky tests. Model load time. Other providers' terms. Whether the intern gives valid JSON. Claude and Antigravity limit use per run.
