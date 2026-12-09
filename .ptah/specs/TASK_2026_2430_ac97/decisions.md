# Decisions — TASK_2026_2430_ac97

| # | Decision | Evidence / source |
|---|----------|-------------------|
| D1 | Type FEATURE, depth Full (10 items, many libs). Flow: research (verify) → architecture → document-review → batch → implement → review → completion. | Issue #1734 asks to verify first; scope spans router, lanes, cron. |
| D2 | Lanes `enabled`, approval mode `lane-review`. Subagents on Sonnet per user. codex excluded (AT LIMIT weekly, resets 2026-12-10). | User instruction; `ptah_agent_list` at 17:43 UTC. |
| D3 | Research split: items 1-6 → Sonnet researcher-expert subagent; items 7-10 → antigravity lane (lane id 0da425be). | Parallel, independent; spreads usage off the Claude subscription. |

| D6 | Item 4 family question: keep `reviewFamilyOf` merging `anthropic-api` + `claude-cli` + `subagent` into one review family (R7.7, `review-family.spec.ts`). A reviewer-family check exists for model diversity, and both run Claude models. The API-key vs login separation the issue wants is a billing/quota-pool separation and goes into item 2 (billing mode + pool owner key). User can overturn. | verification-1-6.md §4; issue note "Ptah CLI agent on anthropic-api … separate family". |

| D7 | Plan O-1 (keyword promotion → opt-in, default off), O-2 (health breaker on), O-4 (`now` queues on deliverable lanes even with `allowPartialTurnLoss`) are NOT escalated: the issue author (the user) asked for exactly these ("removed or made opt-in", "mark the lane unhealthy", "refuse `now` … or queue it until the turn ends"). Flag each in the PR body. | Issue #1734 text. |
| D8 | Plan O-6 overturned: burn-rate penalty default ON (`burnRatePenalty=true`). The issue's core goal is to stop subscription burn; off-by-default would ship no effect. Constraint: the burn term is 0 when window length/reset data is missing, so goldens and `route-off-golden.spec.ts` stay green; if a golden changes, the batch must explain why. | Issue #1734 §2 "Wanted". |

| D9 | B2 follow-ups: (a) DI wiring of `burnRatePenaltySetting` / `laneHealthBreakerSetting` in `LR/di/register.ts` → B3 (owns register.ts). (b) Reminder-roster TTL in `libs/backend/rpc-handlers/.../host-routing.coordinator.ts` → B4 (rpc-handlers free in W4). (c) O1 origin not in lane-routing spawn ranking (spec proves at-limit lanes are excluded) → B4 checks the host evidence path for codex (`ptah_agent_spawn` advise output). | batch-B2-report.md |

| D10 | B7 coordinator verify: provider-session-contracts + acp-runtime tests pass; lint/typecheck pass for all 3. cli-agent-runtime: 1429/1429 tests pass but 9 suites fail to compile on B3's in-flight `lane-routing/route-decide.service.ts:140` (`RoutingRulesReadResult`), not B7. Re-run cli-agent-runtime related tests after B3 completes. | .ptah/tmp/b7-test.log, nx terminal output 13322392900745545444 |

## Observations during the run
- O1 (evidence for item 3): `ptah_agent_spawn` advise output for the antigravity pin offered `codex` (total 80) as the alternative, although `ptah_agent_list` showed codex AT LIMIT. The spawn advise path does not apply the at-limit hard constraint.
- O2 (evidence for item 3): antigravity lane in `auto-edit` refused every tool (shell and MCP
  `ptah_grep`: "auto-approve is off") and exited `no-deliverable` in 14-19 s with 0 useful work,
  twice. This is the "fast failure" pattern a health breaker should catch.
- O3 (evidence for items 3/10): grok lane failed in 2 s, stop-reason `usage-limit`, while
  `ptah_agent_list` showed grok as "no usage source" and the spawn path still accepted it.
- D5: after O2/O3, items 7-10 research moved to a Sonnet researcher subagent (reliability).
- D4: items 7-10 research moved to a grok lane (`yolo`, read-only brief) after O2.

| D11 | Wave 1/2 union checks: lint+typecheck exit 0 for 10 projects; related tests failed only in vscode-lm-tools (route-namespace.builder.spec missing `facts`, effective-tool-list snapshot hash moved by B6a cron text). Coordinator fixed both (inline facts literal, `jest -u` on that spec only); both specs pass. Committed waves 1-2 as 4 scoped commits (b21755e706..4d67ba328f). | .ptah/tmp/w12-*.log |
| D12 | W3/W4 merged into one parallel wave with file-disjoint write sets: B6c (kimi lane: CAR message router + VLT tool-description/sweep), B5 (antigravity lane: lane-routing child + model cap; CAR edit removed from its set), B4 (Sonnet subagent: VLT evidence/gate/formatter + rpc-handlers roster). Coordinator runs union checks after all three. Saves one wave of wall time at 85% weekly usage. | lane-rules.md; plan F4 rule kept at coordinator level |
| O4 | Spawn advise again offered codex (AT LIMIT) as alternative for the kimi B6c pin; the prompt-hook roster also listed codex for plan/implement. Given to B4 as O1 evidence. | ptah_agent_spawn output, UserPromptSubmit routing hook |
| D13 | W3-5 union: lint+typecheck exit 0 for lane-routing, cli-agent-runtime, rpc-handlers, vscode-lm-tools, cron-scheduler, ptah-electron, platform-cli, cli-engine. B6c report written by coordinator (lane exited without it). Coordinator closed B4 open item 1: spawn gate lookups pass `includeLocalEvidence: true`. | .ptah/tmp/w345-*.log |
| D14 | Review round 1: review-claude-batches.md (antigravity on B1-B4: 3 Blocking, 3 Serious, 1 Minor) and review-lane-batches.md (Sonnet on B5-B7: 3 Serious, 6 Minor). Fix all except: S3 marker prefix kept (issue #1734 asks for it) but tool text says the payload is not inspected; M6 (cron cap only bound in Electron) stated in PR. Fix groups F-A (pool-scoped local evidence: claude 1,2,6,7), F-B (overlay symlink/cache + roster TTL: claude 3,4,5), F-C (cron S1, M1, S3 text; child cap S2), F-D (Kimi M2, M3, M4; B6c preview M5). | review files |
- O5: kimi lane for F-D exited in 5 s with 0 tool calls and no output (verdict no-deliverable); F-D moved to a Sonnet subagent. Same fast-failure pattern as O2/O3 that the new health breaker counts.
