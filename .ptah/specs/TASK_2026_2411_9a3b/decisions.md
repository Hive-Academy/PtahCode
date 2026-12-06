# Decisions — TASK_2026_2411_9a3b

| # | Decision | Evidence / source | Reversible |
|---|----------|-------------------|------------|
| 1 | Task type RESEARCH (not FEATURE) | User asked to "evaluate" and "check ways"; route_decide pre-flight taskType null (skill-table, low-confidence, modelProposal o5 @0.19) → skill keyword table "evaluate/analyze" → RESEARCH. Implementation follows as a FEATURE task fed by research-report.md. | yes |
| 2 | Depth Full | route_decide pre-flight depth=Full, source model, confidence 0.7927, fallbackCause null | yes |
| 3 | Lanes enabled, Approval lane-review | No stored preference; spawnable capable lanes exist (grok, kimi, antigravity-Gemini, opencode, Anubis Code) | yes |
| 4 | r1-internal → subagent researcher-expert (override of grok card, score 62 vs subagent 60) | Deepest codebase phase (~34k LOC across 3 libs); synthesis must be grounded in it; keeps grok to one phase. Subagent reason: deep multi-lib code reasoning in-process. | yes |
| 5 | r2-external → grok lane (chosen card, ranking, effort high) | route_decide gate-0.1 routeId e23ce416… | yes |
| 6 | r3-stale-audit → kimi lane (override of grok card, kimi 59 ranked) | Avoid 2 concurrent phases on one no-usage-source lane; spread families. | yes |
| 7 | synthesis → subagent researcher-expert (override of grok card) | Report must reconcile r1 deep findings; keeps report author in-process so cross-side review is a lane. | yes |
| 8 | report-review → antigravity Gemini lane (chosen card, document-review, score 72) | Cross-side (lane vs in-process author) and cross-family (gemini vs claude/grok/kimi). | yes |
| 10 | r1 handoff record dismissed, no replacement subagent | Deliverable complete (285 lines, §1–9); two claims spot-checked against task-pr-reconcile-scan.ts:91-107 and task-status-overlay.ts:8-12. Unread items folded into synthesis as bounded sub-questions: TaskEndTransitionDetector inputs, harvest step inputs. | yes |
| 11 | r3 kimi lane: let finish after monitor pause (40 repeated calls) instead of stopping | Output shows progress, not a loop: repeated calls were awk-matcher debugging; reached final section (backlog sample). Queued msg 81c51808 to write deliverable now and stop tooling debug. Fallback if no deliverable: resume session_1f10623a… | yes |
| 12 | Accept synthesis correction: `.ptah/specs` is git-tracked | Verified: `.gitignore:116` `!.ptah/specs/**`; `git ls-files .ptah/specs` = 4464 | n/a |
| 13 | report-review on antigravity Gemini despite Gemini authoring research-external.md | Every eligible lane family authored an input (gemini, kimi) or is exhausted (grok, codex); reviewer told to weight checks to INT/AUD/gap-fill claims. Independence label: weakened for EXT-derived claims. | yes |
| 14 | Document review: REVISE (2 Blocking, 5 Serious) → round 1 → REVISE (1 Blocking edit regression, 1 Serious) → round 2 → APPROVED | research-report-review.md, -r1.md, -r2.md. Orchestrator verified review findings 1, 3, 6 against code (task-end-run-worker.ts:334-342, resolve-completion.ts:17-38, spec-harvester.service.ts:363, TASK_2026_959_daca/root-cause.md) and the r1 regression (report lines 25-26). Reviewer: antigravity/gemini (cross-side, independence weakened for EXT claims, see #13). | n/a |
| 15 | No user-reserved decision taken; U1–U10 in research-report.md go to the user | Removals, bulk edits, CLAUDE.md rule change, auth, publishing are user-reserved | n/a |
| 9 | Branch `docs/task-sources-research`, worktree `.claude-worktrees/task-sources-research` | CLAUDE.md worktree rule; output is a research doc | yes |
