# Proposed issue bodies (public text)

## 1. Timers adoption batches (family T, step 5)
Labels: enhancement, ptah-task

## Summary
Complete the remaining session-list time formatting migration.

## What is left
Use shared relative-time formatting for recent sessions while preserving calendar labels, invalid dates and future timestamps.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: PR #1146; PR #1149; PR #1150; PR #1155; PR #1161.

---
Ptah task: TASK_2026_1010_ab69


## 2. Add a /goal workflow: a session completion condition with a Stop-hook evaluator loop
Labels: enhancement, ptah-task

## Summary
Review the proposed architecture and implement /goal with persistent session state, a Stop evaluator and visible status and clear controls.

## What is left
Whole feature: session completion condition, Stop-hook evaluator loop, SQLite persistence, goal RPC namespace, active-goal indicator.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: git grep for a /goal command, goal RPC namespace or goal evaluator in libs and apps: no implementation; context.md states the 2026-07-14 architecture was never approved.

---
Ptah task: TASK_2026_155


## 3. OpenCode as a main-chat provider and lane over ACP (program P11a-c)
Labels: enhancement, ptah-task

## Summary
OpenCode is not yet a main-chat provider on the shared provider-session path. The task needs its transport corrected to the HTTP server approach and a live CLI to verify against.

## What is left
Title says ACP, but the program decision D5 uses the native 'opencode serve' HTTP+SSE transport with a new opencode-runtime lib, not ACP. Copilot and Kimi are now admitted profiles, so follow that composition pattern. Still blocked on recording the OpenCode server API against an installed CLI.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: apps/ptah-electron/src/di/provider-session-composition.ts:131; libs/shared/src/lib/types/provider-session-profile.types.ts:16.

---
Ptah task: TASK_2026_2299_p11


## 4. Provider-session consolidation across agy, Grok and OpenCode (program P12)
Labels: enhancement, ptah-task

## Summary
Consolidation of provider-session providers is waiting for the Grok and OpenCode chat tasks. Scope should now include Copilot and Kimi.

## What is left
Scope now covers five admitted or planned profiles (antigravity, copilot, kimi, plus grok and opencode), not three. Still blocked on the Grok (P10) and OpenCode (P11) tasks. Any removal of an old path needs user approval.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: apps/ptah-electron/src/di/provider-session-composition.ts:131.

---
Ptah task: TASK_2026_2300_p12


## 5. Grok as a main-chat provider over ACP (program P10)
Labels: enhancement, ptah-task

## Summary
Extend Grok ACP support to main chat with model and permission controls, authentication status, Ptah tools and persistent per-turn costs.

## What is left
Grok is a valid profile id in libs/shared but is not in ELECTRON_PROVIDER_SESSION_PROFILES or PROFILE_TABLE, so Grok main chat over the provider-session path is not wired. Grok is only a CLI lane (grok-cli.adapter.ts). Task notes live test needs the Grok CLI and xAI auth.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: apps/ptah-electron/src/di/provider-session-composition.ts:131; commit e314aecb1c.

---
Ptah task: TASK_2026_2305_p10


## 6. Rebuild Z.AI as a GLM coding-plan integration (like Kimi Code)
Labels: enhancement, ptah-task

## Summary
Add GLM coding-plan authentication, live plan models and subscription accounting. Update the integration plan to reflect the current provider architecture.

## What is left
Verify supported GLM plan endpoints and authentication first. Specify credential storage and the transport required by GLM, including any local proxy, independently of the retired Kimi proxy. Replace the Z.AI entry with live coding-plan models and flat pricing.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/shared/src/lib/providers/provider-registry.ts:237-257.

---
Ptah task: TASK_2026_2307_glmcode


## 7. Continuing a chat after a main-agent switch sends the new provider's model
Labels: bug, ptah-task

## Summary
Protect continuing sessions from incompatible model fallback after switching providers.

## What is left
Cover missing session models and mismatched overrides. Validate against the session provider or omit the change while preserving explicit provider transfers.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: libs/frontend/chat-state/src/lib/tab-session-settings.ts:42; libs/frontend/chat/src/lib/services/message-sender.service.ts:672; libs/backend/rpc-handlers/src/lib/chat/session/live-turn-settings.ts:75; commit c4776beca9.

---
Ptah task: TASK_2026_2308_provswitch


## 8. Raise Ptah MCP tool adoption in chat agents and CLI lanes
Labels: enhancement, ptah-task

## Summary
Refresh committed agent guidance and use existing reporting to measure tool adoption in matched live lane runs.

## What is left
Regenerate role tooling blocks from the current renderer and check parity. Reuse the share report and lane summaries, identify any missing metrics and record paired before/after probes with build IDs, fallback counts and error rates.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: PR #1522; commit 22dc7b34e2; libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/nav/grep.ts:504; libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/__snapshots__/effective-tool-list.spec.ts.snap:29; .ptah/specs/TASK_2026_2332_5b4f/measure/after-run.md (state: not run).

---
Ptah task: TASK_2026_2332_5b4f


## 9. Feed harvested tasks into memory and lane-routing scores
Labels: enhancement, ptah-task

## Summary
Connect harvested findings to memory and review verdicts to lane scoring. Verify that local history reaches routing within the deadline.

## What is left
Use an available migration version for bounded per-feed retries. Persist ownership with memory writes and apply versioned review evidence idempotently. Reproduce Gate 0.1 timeouts against current route preparation before changing the deadline.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: PR #1626; libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.ts:73.

---
Ptah task: TASK_2026_2386_774c


## 10. Close out no-session tasks, backfill and show harvest results
Labels: enhancement, ptah-task

## Summary
Complete sessionless task association and backfill, then extend harvest reporting and executor scorecards.

## What is left
Resolve unique PRs and count ambiguous or missing links without closing those tasks. Add resumable backfill, separate declared CLI skills from observed use and extend existing summaries for partial and rejected runs and executor breakdowns.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: PR #1626; libs/frontend/skill-synthesis-ui/src/lib/services/skill-synthesis-state.service.ts:23; libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts:95.

---
Ptah task: TASK_2026_2387_2ffa


## 11. Defer only the stale chain, not the whole batch, in retirement apply
Labels: bug, ptah-task

## Summary
Leave independent retirements intact and distinguish dependency deferrals from edited rows.

## What is left
The stale-predecessor deferral still moves every applied row to skipped with reason 'changed-since-preview' (result.applied.splice(0)), not only the stale chain.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts:652-664.

---
Ptah task: TASK_2026_2437_f18f


## 12. Narrow hygiene retirement deferral to the affected chain
Labels: bug, ptah-task

## Summary
Keep independent retirements eligible and report dependent skips separately in the UI and specs.

## What is left
All five acceptance criteria: narrow deferral to the affected chain, dedicated skip reason, UI text, specs.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts:659-664 still splices every applied row to skipped; git grep deferred-predecessor: 0 hits.

---
Ptah task: TASK_2026_2440_1cb2


## 13. Show Command Center header as running while owned work runs
Labels: bug, ptah-task

## Summary
Align the session chip and canvas status with owned work in the rail while preserving stopped and error states.

## What is left
shownSessionStatus returns running only for the root tab statuses streaming, awaiting-background or sleeping; it does not look at owned children or lanes running, and the canvas header still prints that status next to the running-node count.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/frontend/command-center/src/lib/components/command-center-turn-status.ts:15-28; libs/frontend/command-center/src/lib/components/command-center-page.component.html:149.

---
Ptah task: TASK_2026_2456_c97d


## 14. Remote browser access to Ptah over Tailscale (program)
Labels: enhancement, ptah-task

## Summary
Finish remote access management around the existing pairing model.

## What is left
Review remaining device visibility, revocation, lifetime and port settings under the single-client policy. Reconcile the proposed standalone tab with the existing Advanced section.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: PR #1792; PR #1830; PR #1916; PR #1918 (integration merged to main); libs/backend/remote-access/src/lib/ws/remote-client-hub.ts.

---
Ptah task: TASK_2026_2458_c54c


## 15. Humanize agent-generation: split its god files behind an unchanged facade
Labels: enhancement, ptah-task

## Summary
Refactor the remaining agent-generation services behind their existing interfaces.

## What is left
Remove mirror work from this library plan. Prioritize shared stream conversion, smaller generation and wizard services, and filesystem abstraction for remaining direct reads.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: commit 9ecfe8ddb; libs/backend/agent-generation/src/lib/services/content-generation.service.ts:1032; libs/backend/agent-generation/src/lib/services/wizard/multi-phase-analysis.service.ts:1618; commit 2a70b716d8.

---
Ptah task: TASK_2026_246


## 16. Run heavy credential test on Ptah Dev Electron instance
Labels: enhancement, ptah-task

## Summary
Complete the provider connection checks on a current Electron development build, including independent Codex API and subscription use.

## What is left
Refresh the matrix on current main with user-entered credentials for named Claude, a second Codex account and Antigravity CLI. Verify Codex API use preserves subscription access. With user approval, record removal, refusal, re-entry, restart and redaction results.

## Status
Checked against the main branch on 2026-12-28: partly done. Open pull request: #1861. 
Evidence: .ptah/specs/TASK_2026_2475_6884/credential-test-report.md:1-12; PR #1825; PR #1827.

---
Ptah task: TASK_2026_2475_6884


## 17. Fix automatic handoff edge cases left open on PR #1831
Labels: bug, ptah-task

## Summary
Reconcile advisories with the queried tab, recover terminal withdrawal states, wait for budget data and clean up late acknowledgements after stop.

## What is left
All four findings still apply at HEAD: queued-list owner only taken from an explicit tabId on the snapshot; queued phase ignores undefined receipts so a lost withdrawal ack is not recovered; a missing budget snapshot makes the advisory ineligible and withdraws it; no late-ack removal for a stopped entry seen.

## Status
Checked against the main branch on 2026-12-28: open. Open pull request: #1890. 
Evidence: libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:696; libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:728; libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:821.

---
Ptah task: TASK_2026_2490_307f


## 18. Fix the plan-limit dials disclosure accessibility defects
Labels: bug, ptah-task

## Summary
Complete keyboard dismissal and accessible controls for plan-limit details.

## What is left
Close open details on Escape and restore focus. Associate each interactive gauge with its panel or use a single disclosure, and cover keyboard behavior and persistent targets.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/inspector-limits-dials.component.ts:112,140 (aria-controls now targets an always-present [hidden] panel); commit 604aa7cf12; no Escape handler in inspector-limits-dials.component.ts or its spec.

---
Ptah task: TASK_2026_2539_59dd


## 19. Build a gated training-data pipeline from local agent history
Labels: enhancement, ptah-task

## Summary
Complete validation and independent sample review for approved routing records. Keep restricted history outside the training set.

## What is left
Use the existing routing exporter and approved run and pull records. Verify scrub, leakage and split checks, define tool-contract checks for any approved tool data, and document a random sample audit by reviewers from multiple vendors. Defer restricted history until approved.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: PR #1951; scripts/export-learning-set.ts:135; scripts/learning-set/build-rows.ts:435; .ptah/specs/TASK_2026_2544_9f40/learning-set-contract.md:92; .ptah/specs/TASK_2026_2544_9f40/learning-set-contract.md:144.

---
Ptah task: TASK_2026_2544_9f40


## 20. Cap child session reports in code and finish stale-signal follow-ups
Labels: bug, ptah-task

## Summary
Finish child report limits, bounded stop handling and stale delivery follow-ups.

## What is left
Build on #1956. Bound and deduplicate busy stops, distinguish stopping in send and status, enforce an optional report cap and handle unresolved lane stops. Recheck remaining delivery, adapter, noise and restart gaps without repeating completed handoff fixes.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:2360 (send still answers session-ended when runtime.stopping); no maxReports anywhere under libs/ or apps/; unresolvedLaneStops still at session-spawner.service.ts:524,4873-4892; PR #1942 CLOSED; PR issue 1956 merged the signal fix and added this task folder.

---
Ptah task: TASK_2026_2545_2224


## 21. Show usage and cost for API-key providers in Analytics and the stats sidebar
Labels: enhancement, ptah-task

## Summary
Extend API-key attribution and consistent period totals across Analytics and chat statistics. Preserve subscription behavior and distinguish unknown prices from zero spend.

## What is left
Per-provider spend and token attribution and display for all API-key providers in Analytics and the stats sidebar (acceptance criteria 1-9).

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.ts:82-87 (ownerKey only for gemini-api); libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts:1162 (needsSpend unchanged); PR #1947 only added the task folder.

Related: #1977

---
Ptah task: TASK_2026_2552_43f9


## 22. Wire spawn-time skill list into lane-completion F3 (skills_delivered)
Labels: enhancement, ptah-task

## Summary
Carry spawn-time skill delivery through process state into lane outcomes, keeping it distinct from later skill usage.

## What is left
Columns and schema exist but the spawn-time skill list is not threaded into AgentProcessInfo or lane-completion-outcome.ts; skills_delivered and skill_delivery are still recorded as null.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/shared/src/lib/types/lane-outcome.types.ts:237; libs/backend/lane-outcomes/src/lib/lane-outcome.schema.ts:205; PR #1958.

---
Ptah task: TASK_2026_2568_0f6e


## 23. Follow up on PR A review-deferred precision and race-condition gaps
Labels: bug, ptah-task

## Summary
Update the deferred precision and concurrency work to cover the current recorder and change tracker.

## What is left
Reuse per-turn runtime timing for rework and verify cold-resume phase attribution. Separate cleanup from enrichment and cover drain admission, late facts and forced stops. Test clock boundaries, timestamp selection and remaining index and path cases after PR #1990.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: no turnStartedAt in libs/backend/lane-outcomes/src (git grep); libs/backend/lane-outcomes/src/lib/worktree-change-tracker.ts has no injectable clock; libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts:226-229 still uses drainLaneCaptures without an admission-aware drain; PR #1964 only added the task folder.

---
Ptah task: TASK_2026_2571_19f7


## 24. Add delegate-first mode for child sessions and chats
Labels: enhancement, ptah-task

## Summary
Complete delegate-first rollout with chat controls and delegation metrics.

## What is left
Extend the existing gate with child default-on migration, chat opt-in, a per-chat Hands-on override and direct versus delegated work metrics.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: PR #2008; libs/backend/agent-sdk/src/lib/delegate-first/delegate-first.service.ts:548; .ptah/specs/TASK_2026_2604_e0c2/decisions.md:16.

---
Ptah task: TASK_2026_2604_e0c2


## 25. Regenerate registry.md from the task-index watcher, not only from an RPC
Labels: enhancement, ptah-task

## Summary
Regenerate the registry after coalesced carrier changes and prevent self-triggered writes.

## What is left
The task-index watcher still only ignores registry.md writes; the only writer is the tasks:generateRegistry RPC. Nothing regenerates the registry from the watcher.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/backend/task-specs/src/lib/task-index.service.ts:190; libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts:1657; .ptah/specs/registry.md (last content change 2026-08-16).

---
Ptah task: TASK_2026_269


## 26. Merge the two subprocess probes into one spawnAndCapture utility in platform-core
Labels: enhancement, ptah-task

## Summary
Two subprocess probes still duplicate capture-with-timeout logic. A shared utility is still possible, but the scope must account for the richer CLI spawn helper.

## What is left
Both probes still exist and no spawnAndCapture exists. spawnCli has since gained a worker-thread spawner, Windows job policy and orphan cleanup, so share only the version-probe capture with timeout, or decide that the two probes should stay separate.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/backend/workspace-intelligence/src/project-analysis/toolchain-probe.ts:115; libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts:592.

---
Ptah task: TASK_2026_274


## 27. Extract an injectable store from external-marketplaces.component.ts
Labels: enhancement, ptah-task

## Summary
Extract marketplace orchestration into a testable store and preserve the two-step consent flow.

## What is left
Extract the state and RPC calls, keep rendering and event forwarding in the component and preserve the two-call consent flow.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/frontend/marketplace/src/lib/external-marketplaces.component.ts:596; libs/frontend/marketplace/src/lib/external-marketplaces.component.ts:667.

---
Ptah task: TASK_2026_275


## 28. Close the remaining harness preflight gaps and split harness-rpc.handlers.ts
Labels: enhancement, ptah-task

## Summary
Rootless cron jobs still run from the process working directory without a harness preflight, and resumed sessions need a verified preflight or a documented exception. The marketplace add/remove propagation choice needs a spec, and the harness RPC handler (about 1,650 lines) still has to be split below the 700-line ceiling.

## What is left
Same four items with refreshed numbers: harness-rpc.handlers.ts is now about 1,650 lines (ceiling 700); job-runner still uses job.workspaceRoot ?? process.cwd() with no harness preflight; the resume path needs a spec or an unsupported note, since the preflight runs from the query executor; marketplace add/remove propagation still needs a pinning spec.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:1816; libs/backend/cron-scheduler/src/lib/job-runner.ts:661; libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts:1651; libs/backend/rpc-handlers/src/lib/handlers/plugin-rpc.handlers.spec.ts:593.

---
Ptah task: TASK_2026_281


## 29. Show whether a tracked CLI agent can accept another turn in ptah_agent_status
Labels: enhancement, ptah-task

## Summary
Expose next-turn availability in agent status using current message delivery capabilities.

## What is left
Derive guidance from live state and adapter capabilities. Distinguish immediate delivery, queueing, waiting and finished sessions, and suggest resume only when supported and recoverable.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-response-formatter.ts:1944; libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-response-formatter.ts:1977.

---
Ptah task: TASK_2026_292


## 30. Enrich the markdown renderer: bare file references and fenced-diff upgrades
Labels: enhancement, ptah-task

## Summary
Link bare path and line references in prose and style diff fences in the full preset only.

## What is left
Bare path:line references in prose and fenced diff styling are not present in libs/frontend/markdown. Markdown links to files are already clickable (file-link-target.ts).

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/frontend/markdown/src/lib/marked-extensions.ts; libs/frontend/markdown/src/lib/markdown-file-links.ts.

---
Ptah task: TASK_2026_300


## 31. Make DI phase registration importable under Jest
Labels: enhancement, ptah-task

## Summary
Isolate import-time dependencies as needed so both diagnostics specs can invoke production registration and verify the override behavior.

## What is left
Isolate heavy import dependencies and replace source-text assertions with calls to production registration functions in both hosts.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: apps/ptah-electron/src/di/phase-2-diagnostics-override.spec.ts:206; libs/backend/cli-engine/src/lib/container-diagnostics-override.spec.ts:223.

---
Ptah task: TASK_2026_302


## 32. Stop CodeExecutionMCP on Electron shutdown and serialize its start and stop
Labels: bug, ptah-task

## Summary
The Electron quit chain does not stop the code-execution MCP HTTP server, and its start and stop are not serialized. The goal still stands, but the config-file cleanup part of the old text no longer applies.

## What is left
Await CodeExecutionMCP.disposeAsync() in the Electron quit chain under a bounded budget (main.ts disposeMcpGateway only disposes the gateway, not the HTTP server). Drop the .mcp.json cleanup claim: the server no longer writes a config file. Serialize start() and stop() so overlapping calls cannot corrupt server and port.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: apps/ptah-electron/src/activation/shutdown.ts:886; libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-http/http-mcp-server.service.ts:426; libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-http/http-mcp-server.service.ts:439; libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-http/http-mcp-server.service.ts:547.

---
Ptah task: TASK_2026_338


## 33. Register MCP for subagents on the two resume paths that only assume it
Labels: bug, ptah-task

## Summary
Have both activation paths register MCP or explicitly report unavailable. Remove the optimistic default and cover registration failures.

## What is left
Decide register-or-report for chat:resume activate and ensureSessionActiveForRewind, then drop the optimistic default.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:4904 (mcpRegisteredForSubagents = true default); libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:4217 (rewind path passes true, never registers); libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:3802 (chat:resume activate path, no registration).

---
Ptah task: TASK_2026_339


## 34. Repair the remaining CP1252-mojibake em dashes in 8 .ts files and add a guard
Labels: bug, ptah-task

## Summary
Repair corrupted punctuation across tracked TypeScript sources and guard against regressions.

## What is left
Rescan tracked TypeScript files, repair accidental sequences and preserve intentional sanitizer cases using explicit escapes. Add a repository guard for the offending byte sequence.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.schema.ts:44; libs/backend/auth-providers/src/lib/translation/translation-proxy-base.spec.ts:2; libs/backend/rpc-handlers/src/lib/utils/mask-key-hint.spec.ts:19.

---
Ptah task: TASK_2026_355


## 35. Build a Ptah-owned resumable fleet runner with SQLite run state and a content-hash stage cache
Labels: enhancement, ptah-task

## Summary
Persist fleet runs and stage results in SQLite, reuse completed stages by content hash and expose dispatch, resume and stage controls on the Tasks board.

## What is left
All of it: SQLite run and stage tables, content-hash stage keys, crash-safe resume, lane dispatch, Tasks-board surface.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: No run or stage tables, migration or runner service found by git grep in libs/ and apps/ (stageKey, fleet_runs, workflow_run); PR #917 only names the task and is the tasks UI revamp.

---
Ptah task: TASK_2026_358


## 36. Render the SDK fallback content block as a per-message model-switch chip
Labels: enhancement, ptah-task

## Summary
Carry the original and replacement model names through the stream and show a model-switch chip on the affected message.

## What is left
Model the fallback content block, emit a model_fallback stream event and render a per-message model-switch chip.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: git grep for FallbackBlock, isFallbackBlock and model_fallback finds nothing at HEAD.

---
Ptah task: TASK_2026_369


## 37. Finish the git review surface: create-PR and merge actions for a task worktree
Labels: enhancement, ptah-task

## Summary
The git review surface is mostly shipped, but a task branch still has no create-PR or merge action; the PR panel only shows status. That remaining work is what is open.

## What is left
Only add create-PR and merge actions on top of the existing git:prStatus panel (no git RPC creates a PR or merges today). The rest of the surface (dock, review canvas, spot editor, conflict banner, task worktree view) is on main, so drop the broad re-verification and keep only gaps that a short acceptance walk finds.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: PR #477; PR #630; libs/frontend/git-ui/src/lib/task/task-pr-panel.component.ts:197; libs/frontend/git-ui/src/lib/spot-editor/spot-editor.component.ts:375.

---
Ptah task: TASK_2026_386


## 38. Add private chat sessions on their own provider through an isolated session runtime
Labels: enhancement, ptah-task

## Summary
Complete isolated provider sessions using the existing runtime routing and persisted provider identity.

## What is left
Map current runtime and restore behavior against the isolation requirements. Complete missing profile leases, explicit selection, tab identity and reset isolation, and verify restart behavior.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: git grep for SessionExecutionConfig, executionConfig and PrivateRuntime finds no code at HEAD; PR #465 only filed the plan documents.

---
Ptah task: TASK_2026_388


## 39. Investigate duplicated assistant responses in chat UI
Labels: bug, ptah-task

## Summary
Check for partial repetition of a workflow announcement in live and resumed Electron chat. Correlate message IDs and rendered output before recommending any fix.

## What is left
Investigation never ran. The streaming path was rebuilt since the report and no reproduction exists; per the task, cancel as obsolete if it does not reproduce on current main.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/frontend/chat-streaming/src/lib/streaming-handler.service.ts:95 (EventDeduplicationService exists); 63 commits to libs/frontend/chat-streaming since 2026-11-07.

---
Ptah task: TASK_2026_407


## 40. Single-flight the boot readiness pull and make the harness target reads async
Labels: bug, ptah-task

## Summary
Finish asynchronous file handling in the harness targets.

## What is left
Keep the existing readiness guard. Convert remaining blocking filesystem work in both targets to asynchronous operations and verify startup behavior.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: libs/frontend/core/src/lib/services/boot-status.service.ts:270-275 (pullInFlight single-flight guard); commit 658d953e74; libs/backend/harness-sync/src/lib/targets/workspace-target.ts:502,997 (readFileSync still used); libs/backend/harness-sync/src/lib/targets/claude-target.ts:708 (readFileSync still used).

---
Ptah task: TASK_2026_415


## 41. Native uuid stamping picks the oldest unstamped user bubble
Labels: bug, ptah-task

## Summary
Exclude failed prompts from UUID reconciliation while preserving queue order. Cover a failed send followed by a successful send without a client ID in the echo.

## What is left
The no-clientMessageId fallback still stamps the oldest unstamped bubble; no spec covers the failed-send sequence.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/frontend/chat-state/src/lib/tab-manager.service.ts:2600-2620 (fallback still findIndex first unstamped user bubble); libs/frontend/chat-streaming/src/lib/streaming-handler.service.ts:188-193 (fallback for echoes without clientMessageId); commit d6882c99ae (id-based acknowledgeUserPrompt covers echoes with a client id).

---
Ptah task: TASK_2026_422_dee6


## 42. Cursor adapter waits for the SDK stream to end before completing
Labels: bug, ptah-task

## Summary
Measure the delay from terminal status to completion in Electron. If the stream stalls, handle terminal events and cover a stream that stays open.

## What is left
Measure whether stream() ends after a terminal status; if not, return on that message and add a never-ending-stream spec.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cursor-cli.adapter.ts:517 (for await over run.stream(), returns only when it ends); same file:799 (status message only emits output, never returns).

---
Ptah task: TASK_2026_424_b6bf


## 43. No regression guard for rewind while a prompt boundary is live
Labels: bug, ptah-task

## Summary
Trace rewind and fork eligibility during streaming and cover blocked actions or removed and replaced anchors. Change placement logic only for a demonstrated defect.

## What is left
Trace the rewind and fork gate while a prompt boundary is live and add the regression specs.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/frontend/chat-streaming/src/lib/message-finalization.service.spec.ts has boundary specs (lines 712-1024) but none for a boundary whose user message was removed by rewind or fork.

---
Ptah task: TASK_2026_425_b4f3


## 44. Give the remaining daisyUI modal dialogs one shared focus trap
Labels: enhancement, ptah-task

## Summary
Several dialogs still need keyboard focus containment and restoration.

## What is left
Recheck class-driven dialogs including update and bulk rebase, adopt a shared modal or focus trap where missing, and cover Tab wrapping and focus return.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/frontend/chat/src/lib/update-dialog/update-dialog.component.ts:49; libs/frontend/marketplace/src/lib/harness/harness-repair-dialog.component.ts:129; libs/frontend/memory-curator-ui/src/lib/components/corpus-build-dialog.component.ts:58; libs/frontend/skill-synthesis-ui/src/lib/components/clones/bulk-rebase-confirm.component.ts:45; libs/frontend/skill-synthesis-ui/src/lib/components/clones/skill-clones-view.component.ts:499.

---
Ptah task: TASK_2026_428_8f87


## 45. Make spawned-agent lifecycle reporting honest about not-found and stuck agents
Labels: bug, ptah-task

## Summary
Completed agents are now retained and inactive lanes get an ask and pause notice. Still open: the Agent not found message guesses at causes and advises re-spawning, and adapters that cannot detect completion are not flagged in status output.

## What is left
Retention and restore are done, and inactivity now raises a lane-inactive ask and pause notice. Remaining: reword the Agent-not-found message so it states only that this host holds no record, drops the guessed causes and the spawn-a-new-agent advice, and state in agent status when an adapter cannot detect completion.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: PR #555; libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:3124; libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:6019.

---
Ptah task: TASK_2026_429_ba4e


## 46. Share Ptah's core system prompt with every CLI lane and add a harness instructions facet
Labels: enhancement, ptah-task

## Summary
Deliver common instructions through each supported CLI and preserve user content when managing instruction sections.

## What is left
Deliver a CLI-neutral core prompt alongside existing instructions, expose the delivery channel, add reversible managed instruction blocks and verify preservation, mappings and live CLI behavior. Finish the prompt documentation cleanup.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: PR #803; libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts:783; libs/backend/harness-sync/src/lib/manifest/harness-manifest.builder.ts:154.

---
Ptah task: TASK_2026_436_7729


## 47. Stabilize the workspace-watch host AC-7 stress scenario on CI
Labels: bug, ptah-task

## Summary
Review recent AC-7 runs under concurrent CI load. Close if stable, or investigate recovery timing and delivery if the timeout recurs.

## What is left
Not started.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/backend/platform-electron/src/workspace-watch/workspace-watch-host.stress.spec.ts; commits c0670a9e80 and aacf995917 (re-probe, derived timeout, 15 s load margin).

---
Ptah task: TASK_2026_450_8383


## 48. Stabilize three load-sensitive specs that fail only under parallel runs
Labels: bug, ptah-task

## Summary
Three specs time out only under parallel load. The skills.sh spec only had its timeout raised; the causes are not fixed and the flakes were not re-measured.

## What is left
Cause of the three load-sensitive specs not shown fixed (skills.sh spec only raised timeout to 30 s); not re-measured beside a heavy project.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/backend/rpc-handlers/src/lib/skills-sh/skills-sh-source-root.service.spec.ts:170; libs/backend/platform-core/src/file-settings-manager.bench.spec.ts:72; libs/backend/memory-curator/src/lib/triggers/boot-scan-runner.spec.ts:284.

---
Ptah task: TASK_2026_456_b421


## 49. Stop createChild from resetting createdAt, cost and tokens on an existing record
Labels: bug, ptah-task

## Summary
Keep existing creation time, cost and token totals when marking a child session. Cover both creation orders.

## What is left
Make createChild keep createdAt, cost and tokens of an existing record, with a spec.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/backend/agent-sdk/src/lib/session-metadata-store.ts:3906-3930 (createChild writes fresh createdAt, totalCost 0, tokens 0); libs/backend/agent-sdk/src/lib/session-metadata-store.ts:2629-2760 (_saveInternal merge does not keep createdAt, totalCost, totalTokens).

---
Ptah task: TASK_2026_460_0398


## 50. Finish per-tile perf sampling and re-measure AC 2 on the current perf harness
Labels: enhancement, ptah-task

## Summary
Capture per-tile replay diagnostics and repeat cold, production and warm measurements on an idle machine.

## What is left
Replace the single first-marker sample with one per tile, review the change and record three cold dev, one production and one warm idle-machine run against AC 2 and AC 11.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: PR #524; apps/ptah-electron-e2e/src/support/perf-page-capture.ts:377; apps/ptah-electron-e2e/src/specs/chat/tile-open-longtask-budget.perf.spec.ts:625.

---
Ptah task: TASK_2026_468_a0e4


## 51. Stop the session-stats path from billing cached tokens at zero
Labels: enhancement, ptah-task

## Summary
Measure missing cache rates and document whether unpriced cache usage means unknown or free. Test that decision in session statistics.

## What is left
Apply the cache-rate guard in the session-stats path so unpriced cache tokens show cost unavailable.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/shared/src/lib/utils/pricing.utils.ts:404-408 (cache rates default to 0 in calculateMessageCost); libs/backend/agent-sdk/src/lib/helpers/live-session-stats-publisher.ts:553-572 (no pricesCacheTokens guard); libs/backend/agent-sdk/src/lib/session-stats/session-stats-owner.service.ts:272 (no cache-rate guard); pricesCacheTokens is used only in usage-analytics and frontend (commit e8114e0248).

---
Ptah task: TASK_2026_476_a1c9


## 52. Prove the docs and landing deployments after the dependency migration
Labels: enhancement, ptah-task

## Summary
Confirm both sites serve builds containing the dependency migration and record deployment evidence.

## What is left
Check the deployed revisions and build logs for both sites. Use the sync workflow for any stale target and verify the served pages.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: PR #1660; commit df046e2497; commit 5dddec2ee5; PR #473; commit cac6912663.

---
Ptah task: TASK_2026_501_3e9b


## 53. Smoke test the Electron installer on macOS and Linux
Labels: enhancement, ptah-task

## Summary
Record installer, launch, database, watcher and indexing results for both platforms.

## What is left
Install and start the packaged macOS and Linux Electron artifacts once on clean machines, open a workspace, and confirm the SQLite database, file watcher and code indexing work.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: .github/workflows/publish-electron.yml:493 and :569 only run verify-packed-native.js, which loads native modules but does not install or start the app; no macOS or Linux manual smoke record in the task folder or repo docs.

---
Ptah task: TASK_2026_503_8f60


## 54. Replace uuid with crypto.randomUUID, then take uuid 14
Labels: enhancement, ptah-task

## Summary
Remove the direct uuid dependency while preserving validation and Electron compatibility.

## What is left
Check native generation in development and packaged Electron. Migrate current imports including session handoff, replace SDK validation with equivalent behavior and remove the dependency.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: package.json:152 still has "uuid": "^11.1.0"; git grep "from 'uuid'" finds 7 non-spec imports, e.g. libs/shared/src/lib/types/branded.types.ts:7, libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1, libs/frontend/chat-state/src/lib/identity/ids.ts:22 (plus libs/frontend/chat/src/lib/services/session-handoff-prompts.ts:1, a newer import).

---
Ptah task: TASK_2026_504_b25e


## 55. Tailwind 4 and daisyUI 5
Labels: enhancement, ptah-task

## Summary
Migrate both frontends and port the custom themes and affected utility classes.

## What is left
Whole migration of the renderer and landing page to Tailwind 4 and daisyUI 5, including the five custom themes and about 450 class occurrences the codemod does not cover.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: package.json:199 daisyui ^4.12.24 and :220 tailwindcss ^3.4.18; apps/ptah-extension-webview/tailwind.config.js still holds the hand-authored daisyUI themes (anubis at :227-231).

---
Ptah task: TASK_2026_506_4a8f


## 56. cross-env 7 -> 10
Labels: enhancement, ptah-task

## Summary
Upgrade cross-env and verify Windows environment handling for all three consumers.

## What is left
Review Node compatibility and argument parsing, then update the dependency and lockfile. Check landing, lane-health and usage:tool-call-share for correct Windows variable propagation.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: package.json:198 still has "cross-env": "^7.0.3"; used by package.json scripts at lines 9, 34 and 58.

---
Ptah task: TASK_2026_508_e5b1


## 57. Reconcile session stats with message footers and pin the four fields
Labels: bug, ptah-task

## Summary
Lane usage is now shown apart from session totals, and tokens and cost are pinned by specs. Still open: pin model and time for a session with a lane, and reconcile or label differences between the session stats and the per-message footers.

## What is left
Lane labelling is done and tokens and cost are pinned with a lane present. Remaining: pin model and time for the lane case, and add a check or UI label for header vs footer differences (time sums message durations, footer shows one).

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: PR #587; PR #1473; libs/frontend/chat-ui/src/lib/molecules/session/session-stats-summary.component.spec.ts:344; libs/frontend/chat-ui/src/lib/molecules/session/session-stats-summary.component.spec.ts:906; .ptah/specs/TASK_2026_513_a7c2/investigation.md:42.

---
Ptah task: TASK_2026_513_a7c2


## 58. The MCP OAuth Electron e2e spec reads the real user profile and fails on a developer machine
Labels: bug, ptah-task

## Summary
Isolate the Electron test home and check both OAuth and Gemini fixtures against a populated developer profile.

## What is left
Give e2e launches an isolated home directory (or per-spec isolation), audit other specs for the same dependency, and handle the same root cause for the Gemini home folder (TASK_2026_558_f761).

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: apps/ptah-electron-e2e/src/support/electron-launcher.ts:115-118 sets only PTAH_DB_PATH, no HOME or USERPROFILE override; apps/ptah-electron-e2e/src/specs/rpc-new-features.spec.ts:162-176 still asserts zero OAuth-connected servers.

---
Ptah task: TASK_2026_522_c6b1


## 59. Four backend libraries inherit strict false, so a Zod-inferred type from the libs/shared barrel cannot compile in them
Labels: enhancement, ptah-task

## Summary
Enable strict mode in the four libraries, address diagnostics and record before and after counts without changing the base configuration.

## What is left
Enable strict mode in all four libraries, resolve diagnostics, and record before and after counts per library.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: tsconfig.base.json:349; libs/backend/auth-providers-tokens/tsconfig.json:2; libs/backend/memory-contracts/tsconfig.json:2; libs/backend/settings-core/tsconfig.json:2; libs/backend/voice-contracts/tsconfig.json:2.

---
Ptah task: TASK_2026_528_5d1e


## 60. Filled badge-success and badge-info fail WCAG AA in the anubis theme, and anubis-light was never audited
Labels: bug, ptah-task

## Summary
Correct filled badge contrast and add regression checks for both Anubis themes.

## What is left
Change the anubis tokens so filled badge-success and badge-info meet WCAG AA, audit anubis-light, and pin both themes' filled pairs in a contrast spec.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: apps/ptah-extension-webview/tailwind.config.js:227-231 anubis info #3b82f6 and success #16a34a still paired with #e8e6e1 content; apps/ptah-extension-webview/src/app/status-badge-contrast.spec.ts pins only .ok-solid-text on success and info fills, not filled badge pairs or anubis-light.

---
Ptah task: TASK_2026_529_b482


## 61. Route host dashboard surface updates into coding sessions and release them on close
Labels: enhancement, ptah-task

## Summary
Host dashboard surfaces are still routed only into the Apps page, and there is no surface:release RPC to free host surface state when a coding session closes. The plan needs a refresh against the display panel and detachable display window that have since landed.

## What is left
Re-plan against the display panel and detachable display window that merged in PR #858: decide how host dashboard SURFACE_UPDATED routing ids are claimed by a coding-chat tab and released on tab close. Then add the surface:release RPC (shared params, registry, strict schema, handler, SurfaceStateService operation, tests on each host).

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: PR #649 (ptah-ui blocks in the Electron coding chat; display panel renders surfaces via libs/frontend/chat-ui/src/lib/organisms/display-panel/display-panel.component.ts); libs/backend/rpc-handlers/src/lib/handlers/surface-rpc.handlers.ts:106-111 lists read, change, select, action, operation only; git grep surface:release finds nothing; only libs/frontend/mcp-apps-page/src/lib/services/apps-conversation-claims.ts claims ids on SurfaceUpdateInbox.

---
Ptah task: TASK_2026_539_67f5


## 62. Speed up and stabilize the Electron e2e suite
Labels: enhancement, ptah-task

## Summary
The Electron e2e suite still boots one app per test with a single worker. The task is to share one app per worker with a per-test reset and an explicit opt-out list, and to measure time before and after. The start-up hang part should be re-measured first.

## What is left
Problem 1 (worker-scoped electronApp with per-test reset, an explicit opt-out list, flake and mock audits, before and after timing) stays as written. For Problem 2 (start-up hang), first re-measure: PR #597 removed the CLI probe stall from boot, so only reopen it if the hang still reproduces.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: apps/ptah-electron-e2e/playwright.config.ts:22-23 workers 1, fullyParallel false; apps/ptah-electron-e2e/src/support/fixtures.ts has no worker scope on electronApp (git grep scope finds none).

---
Ptah task: TASK_2026_550_9a28


## 63. Stop orphaned rival-CLI probes from holding the Electron app open on quit
Labels: bug, ptah-task

## Summary
Cancel queued and active CLI probes on Electron shutdown. Verify prompt exit with slow CLIs and check for surviving child processes.

## What is left
Reproduce with slow CLIs, stop active and queued probes at quit, add a cancellation spec and verify prompt close with no surviving processes.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: apps/ptah-electron/src/activation/wire-runtime.ts:646; libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts:285; libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts:654.

---
Ptah task: TASK_2026_557_9dbc


## 64. Close the remaining TASK_2026_559 Track B tool and workspace follow-ups
Labels: enhancement, ptah-task

## Summary
Several follow-ups from the tool-output reducer and workspace tooling work remain open, such as unguarded URL decoding in the MCP HTTP handler, a very large protocol dispatcher, and the missing symbol-name index column. The umbrella task should be split by area and each item re-checked.

## What is left
Drop Track A and B2 (delivered). Split the remaining Track B list by area into separate tasks: reducer known issues, MCP transport and dispatcher (guarded decode, locator budgets, dispatcher split), symbol index column and migration, workspace_analyze monorepo fixes, release and smoke checks. Re-check each item against HEAD before filing.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-http/http-server.handler.ts:374,399,434,454,463 call decodeURIComponent without try/catch; libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts is 5472 lines; git grep symbol_name_lower in libs finds nothing; workspace-intelligence index.ts does not export ProjectDiscovery and has no at-nestjs/core rule.

---
Ptah task: TASK_2026_561_9e57


## 65. Trim injected prompt text and add the lane brief and resume gate (tokaudit)
Labels: enhancement, ptah-task

## Summary
Reassess repeated prompt content after the recent reductions and complete the bounded batch brief workflow.

## What is left
Measure residual listing, project guidance and lane preamble duplication. Confirm the indexed batch format before updating templates and inlining 8–12k character briefs at spawn. Preserve the current resume gate.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: commit 384266a777 (2026-10-04) feat(cli-agent-runtime): gate lane resumes on context size and idle time; libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-resume-gate.ts, used at libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:757,1399; no batches/batch-N.md format or inlined lane brief found by git grep in libs/backend/vscode-lm-tools or cli-agent-runtime.

---
Ptah task: TASK_2026_562_4b1d


## 66. Live-session QA evidence for the Electron Apps page
Labels: enhancement, ptah-task

## Summary
Record screenshots and results for surface permissions, tool results and a follow-up about a selected row in an authenticated Apps session.

## What is left
The task folder lacks test-report.md with screenshots and results for permissions, transcript rendering and selected-row state retrieval in a live authenticated Electron session.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: .ptah/specs/TASK_2026_585_3704/context.md:30; libs/frontend/mcp-apps-page/src/lib/apps-system-prompt.ts:24; PR #617.

---
Ptah task: TASK_2026_585_3704


## 67. Confirm before an active-provider key change or login ends running chat sessions
Labels: bug, ptah-task

## Summary
Keep unrelated chats running across credential and login changes and explain any unavoidable session retirement.

## What is left
Trace current login, key and scope writes. Target affected sessions at idle or confirm the affected count before a broad reset. Cover each path and document Electron behavior.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: PR #720; libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:553; libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:1118; libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:1321; libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts:243.

---
Ptah task: TASK_2026_598_e8df


## 68. Handle an unreadable key in the provider setup wizard and drop stale check verdicts
Labels: bug, ptah-task

## Summary
Show an unknown credential state in setup and prevent outdated checks from reaching callers.

## What is left
Preserve native revision and rejection handling. Guard the shared completion path and carry unreadable state into the wizard, with regression coverage for both.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts:1104; libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts:192; libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts:199.

---
Ptah task: TASK_2026_602_0427


## 69. Stop a failed settings write from landing later with the next save
Labels: bug, ptah-task

## Summary
Finish stale settings file cleanup and confirm failed writes stay isolated.

## What is left
Ignore ENOENT during stale file removal while preserving other warnings. Cover both cases and confirm regression coverage for two failures followed by an unrelated save.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: libs/backend/platform-core/src/file-settings-manager.ts:260; libs/backend/platform-core/src/file-settings-manager.ts:275; libs/backend/platform-core/src/file-settings-manager.ts:898.

---
Ptah task: TASK_2026_603_b573


## 70. Bring the oversized settings files under 700 lines and drop spec codes from comments
Labels: enhancement, ptah-task

## Summary
Several large Settings files are still over the 700-line soft cap, and Settings comments still cite internal spec codes. The file list and counts need refreshing against the lint rule before splitting without behaviour change.

## What is left
Refresh the file list: raw line counts at HEAD are styles.css 4477, reachability table 1818, providers-settings-state.service 1444, file-settings-manager 1118, provider-model-picker 967, cli-orchestration-matrix 988 and elevenlabs-panel 704. The lint rule counts only code lines (blank lines and comments skipped), so re-measure against that and split the real offenders behind unchanged exports. Replace spec codes such as A10, D15, P8 and M8 in Settings comments. No behaviour or pixel change.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: apps/ptah-extension-webview/src/styles.css:701; libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-reachability.table.ts:701; libs/frontend/chat/src/lib/settings/ptah-ai/cli-orchestration-matrix.component.ts:701; libs/frontend/core/src/lib/services/providers-settings-state.service.ts:701; libs/backend/platform-core/src/file-settings-manager.ts:701.

---
Ptah task: TASK_2026_604_e720


## 71. Type-check the chat, core and ui spec files in CI
Labels: enhancement, ptah-task

## Summary
Add spec type checking for chat, core and UI to the existing verification flow.

## What is left
Define spec targets for all three libraries, resolve spec errors and connect local verification. Confirm the existing affected CI step catches a deliberate spec error, measure overhead and list other uncovered frontend libraries.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: git grep typecheck-spec -- libs/frontend: no match; libs/frontend/chat/project.json:20 (typecheck runs ngc on tsconfig.lib.json only); nx.json:65 (generic target, not wired to frontend libs).

---
Ptah task: TASK_2026_605_3772


## 72. Fix the active workspace name contrast in the Electron sidebar
Labels: bug, ptah-task

## Summary
Use the standard foreground for active workspace names and check contrast in both Electron themes.

## What is left
Active workspace name still inherits text-primary from the row; move name to base-content and keep accent on icon/bar; measure axe in both themes with Electron captures. Rail label part already uses base-content.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: libs/frontend/chat/src/lib/components/organisms/workspace-sidebar.component.ts:112; libs/frontend/chat-ui/src/lib/atoms/sidebar-tab.component.ts:88; apps/ptah-extension-webview/src/styles.css:2857.

---
Ptah task: TASK_2026_607_7158


## 73. Align Settings with the app-wide focus, disabled and table-header styles
Labels: enhancement, ptah-task

## Summary
Consolidate focus and disabled styles and verify the shared table heading rule across themes.

## What is left
Settings-only disabled-control and focus-ring rules remain beside app-wide rules; no recorded one-rule decision, contrast re-measure or Electron captures. Table header colour is already an app-wide rule.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: apps/ptah-extension-webview/src/styles.css:533; apps/ptah-extension-webview/src/styles.css:537; apps/ptah-extension-webview/src/styles.css:567.

---
Ptah task: TASK_2026_608_a141


## 74. Ship the token-saving orchestration rules to all users with settings controls
Labels: enhancement, ptah-task

## Summary
Align shipped orchestration guidance and Settings with runtime budgets.

## What is left
Use active lane configuration and shipped skills for role defaults and turn limits. Reuse the handoff threshold, align batch controls and clean-batch guidance, and resolve the backup trigger.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: plugins/ptah-core/skills/orchestration/references/fleet.md:40; libs/shared/src/lib/types/advanced-settings.types.ts:185; libs/frontend/chat/src/lib/settings/advanced/advanced-settings-group.component.spec.ts:529; PR #1333.

---
Ptah task: TASK_2026_613_8f34


## 75. Make the linked-worktree re-listing test in git-watcher.real-git.spec.ts robust to slow CI
Labels: bug, ptah-task

## Summary
Wait on the worktree re-list signal, improve timeout diagnostics and confirm stability under the original coverage and worker settings.

## What is left
The test still polls against a three-second deadline. Add audit diagnostics, use a reliable trigger or signal, review similar waits and record 20 consecutive coverage runs with two workers plus CI.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: apps/ptah-electron/src/services/git-watcher.real-git.spec.ts:45; apps/ptah-electron/src/services/git-watcher.real-git.spec.ts:339; commit a38950b307.

---
Ptah task: TASK_2026_618_c8f4


## 76. Display panel follow-ups from TASK_2026_623
Labels: enhancement, ptah-task

## Summary
Complete outstanding display panel work, including long path wrapping, dock separation and acceptance coverage.

## What is left
Landmarks and avatar titles are addressed. Wrap long paths, extract dock wiring, provide CLI context, chip totals and Edit/Write metadata, and complete the auto-open, raw-copy, narrow-width and imitation-markup checks.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: PR #704; PR #943; libs/frontend/declarative-dashboard/src/lib/components/dashboard-avatar.component.spec.ts:16; libs/frontend/chat-ui/src/lib/atoms/file-path-link.component.ts:41; libs/frontend/chat/src/lib/components/templates/chat-view.component.ts:131.

---
Ptah task: TASK_2026_630_2250


## 77. Finish the TASK_2026_614 token-burn stages: S3 rest, S1b and S2, QA session, F + G follow-ups
Labels: bug, ptah-task

## Summary
Finish remaining token savings and verify usage on active lane implementations.

## What is left
Remove completed live idle handling from Stage A, reconcile configuration migration with existing budgets and ensure single prompt delivery. Assess capture on the active Codex adapter, recheck budget follow-ups and retain approval-gated QA.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: libs/backend/agent-sdk/src/lib/helpers/compaction/idle/idle-compaction.service.ts:133; libs/backend/agent-sdk/src/lib/helpers/compaction/idle/idle-compaction.service.spec.ts:568; libs/shared/src/lib/types/advanced-settings.types.ts:185; libs/backend/auth-providers/src/lib/translation/responses-request-translator.ts:138; libs/backend/auth-providers/src/lib/translation/responses-request-translator.ts:153.

---
Ptah task: TASK_2026_634_daec


## 78. Record M-final renderer and main-process memory on the canvas Rail board
Labels: enhancement, ptah-task

## Summary
Record Rail traces, heap and GC results, main-process memory and handle counts. Confirm baseline availability before comparing results.

## What is left
Record Rail renderer traces, heap and GC checks and main-process memory and handles during concurrent streaming. The required measurements.md with trace names and results is absent.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: PR #717; PR #730; libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.ts:376; .ptah/specs/TASK_2026_645_6aaa/task.md:43.

---
Ptah task: TASK_2026_645_6aaa


## 79. Run each workspace analysis phase as a visible chat session
Labels: enhancement, ptah-task

## Summary
Expose each analysis phase in a persistent chat tab while preserving background execution and resume behavior.

## What is left
Keep SetupRunStore responsible for analysis runs. Bind each phase to a workflow-tagged chat tab using the stored session ID and preserve background execution, cancellation and resume.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: PR #732; libs/backend/agent-generation/src/lib/services/wizard/analysis-run-checkpoint.ts:286; libs/frontend/setup-wizard/src/lib/services/setup-wizard-state.service.ts:547; libs/frontend/chat-routing/src/lib/stream-router.service.ts:621.

---
Ptah task: TASK_2026_651_2fb8


## 80. Skill value metric (Gate 0): compute Use and Lift for authored skills
Labels: enhancement, ptah-task

## Summary
Establish reliable skill attribution before measuring authored-skill use and lift.

## What is left
Identify a reliable source for both exposed and unexposed runs by kind. Exclude unknown attribution and document any coverage blocker. Once 30 days are available, compute Use and Lift and record the go/no-go decision.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/backend/lane-outcomes/src/lib/lane-outcome-reader.service.ts:200; .ptah/specs/TASK_2026_661_6b5f/task.md:22.

---
Ptah task: TASK_2026_661_6b5f


## 81. Lane data quality: deliverable vs role-file conflicts and OpenCode quota errors
Labels: bug, ptah-task

## Summary
Lane outcome data quality: a spawn that declares deliverables should win over a role's default file name (or reject the conflict), and OpenCode quota errors should be recorded as usage-limit failures, not 'Unknown error'. Parts of the original scope are done; the role-conflict handling and the quota path check remain.

## What is left
Role-vs-deliverable conflict handling still does not exist (no role-conflict code in libs); re-scope it to the roles that remain after the implementation and verification roles were retired. Keep the OpenCode check: confirm that an error event without a message does not end up as 'Unknown error' and that quota text reaches lane-limit-classifier.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:1341; libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.ts:886; libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.ts:242; libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.ts:198; libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-classifier.spec.ts:386.

---
Ptah task: TASK_2026_663_50d4


## 82. Return an acknowledgement when a child session fails to start
Labels: bug, ptah-task

## Summary
Ensure failed child and handoff starts cannot leave an announced tab busy when the error event is missed.

## What is left
Item 2 (held /session-handoff on tab close) delivered by PR #724. Item 1: reportStartFailure still broadcasts CHAT_ERROR without an ack; caller already gets started:false and the renderer settles the tab. Decide whether an ack is still wanted, else close.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: PR #724; libs/backend/rpc-handlers/src/lib/chat/session/child-chat-session-host.adapter.ts:411; libs/frontend/chat/src/lib/services/chat-store/chat-lifecycle.service.ts:277.

---
Ptah task: TASK_2026_667_af48


## 83. Prune per-session autopilot write counters
Labels: bug, ptah-task

## Summary
Release counters when sessions end and cover the race between release and an outstanding refresh.

## What is left
Release sessionWrites entries after session release without invalidating pending refresh guards and cover the race in a spec.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/frontend/core/src/lib/services/autopilot-state.service.ts:101; libs/frontend/core/src/lib/services/autopilot-state.service.ts:190; libs/frontend/core/src/lib/services/autopilot-state.service.ts:285.

---
Ptah task: TASK_2026_669_fc71


## 84. Remove dead settings keys
Labels: enhancement, ptah-task

## Summary
Verify usage of the five candidate settings and remove approved unused keys while preserving compatibility with older files and imports.

## What is left
All five keys remain declared. Confirm consumers and approval, remove unused keys and related plumbing, and ensure existing settings files and imports still load.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/backend/platform-core/src/file-settings-keys.ts:115; libs/backend/platform-core/src/file-settings-keys.ts:228; libs/backend/platform-core/src/file-settings-keys.ts:231; libs/backend/platform-core/src/file-settings-keys.ts:232; libs/backend/platform-core/src/file-settings-keys.ts:285.

---
Ptah task: TASK_2026_671_d4dc


## 85. Serialize handoff pointer collection per session
Labels: bug, ptah-task

## Summary
Serialize handoff collection per session or reserve separate windows before reads. Cover concurrent calls with a gated read.

## What is left
Serialize collection per cursor or reserve disjoint windows before waiting for reads. Add a gated concurrent-read regression spec.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-handoff-index.ts:287; libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-handoff-index.ts:304; libs/backend/agent-sdk/src/lib/helpers/compaction/subagent-handoff-index.ts:315.

---
Ptah task: TASK_2026_673_467a


## 86. Find and fix the NG0956 track-by-identity warning in the chat view
Labels: bug, ptah-task

## Summary
Investigate the NG0956 warnings recorded in the inspector task-section suite and check whether they also occur in current Electron chat.

## What is left
Start with the inspector task-section spec and capture the warning stack. Compare with the current Electron inspector, fix any confirmed unstable tracking key and add regression coverage. Document clean attempts if the warning is gone.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: .ptah/specs/TASK_2026_704_8918/context.md:26; libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-session-stats.component.ts:69; libs/frontend/command-center/src/lib/components/command-live-panel.component.spec.ts:231.

---
Ptah task: TASK_2026_704_8918


## 87. Close the lane and skill scoring loop with user signals
Labels: enhancement, ptah-task

## Summary
Use per-run feedback and numeric reviews in lane and skill scores while retaining revision outcomes.

## What is left
Connect reports, escalations, corrections, overrides and answer choices to scoring. Verify CLI skill credit separately from agent credit, preserve review scores and recheck legacy data before approved removals.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: PR #1957; PR #1967; libs/backend/skill-synthesis/src/lib/skill-task-grade.store.ts:461; libs/backend/skill-synthesis/src/lib/spec-extractor.ts:183; libs/backend/skill-synthesis/src/lib/spec-extractor.ts:527.

---
Ptah task: TASK_2026_720_6f98


## 88. Build ptah-review automated PR review pipeline
Labels: enhancement, ptah-task

## Summary
Extend the existing review pipeline with auditable, revocable rules derived from explicitly validated disagreements.

## What is left
Complete AC-12.1 through AC-12.5. Distinguish disputes from resolutions, present the finding and reply, validate scoped rules, record suppression reasons and support revocation. Require trusted maintainer approval for critical security findings.

## Status
Checked against the main branch on 2026-12-28: partly done. 
Evidence: PR #924; PR #935; PR #946; libs/backend/review-core/src/lib/stages/discovery-stage.runner.ts:40; libs/backend/review-core/src/lib/publication/review-publication.service.ts:78.

---
Ptah task: TASK_2026_873_f748


## 89. Finish Codex App Server leftovers (named roles, file rewind, live parity check)
Labels: enhancement, ptah-task

## Summary
Verify named roles through the existing Codex export and add safe file rewind before checking Electron parity.

## What is left
Check whether App Server loads exported project roles and document any gap before adding mappings. Implement private turn snapshots and rewind without touching the user index, with an explicit non-Git result. Verify subagents, history, resume, revert, rewind and approvals in both themes after approval for paid turns.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: libs/backend/codex-runtime/src/lib/codex-protocol-schemas.ts:596; libs/backend/harness-sync/src/lib/targets/transformers/codex-agent-transformer.ts:85; libs/backend/agent-sdk/src/lib/helpers/session-fork.service.ts:271; .ptah/specs/TASK_2026_887_65e5/task.md:21.

---
Ptah task: TASK_2026_887_65e5


## 90. Add steer and interrupt to the opencode lane via opencode serve
Labels: enhancement, ptah-task

## Summary
Restore the design review for active OpenCode steering and interruption while preserving queued continuation.

## What is left
Recover or refresh the opencode serve plan and obtain decisions on server lifetime, authentication, event streaming, completion, MCP configuration and supported versions. Then implement and verify both active-turn controls.

## Status
Checked against the main branch on 2026-12-28: open. 
Evidence: PR #658; libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.ts:427; libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.ts:431.

---
Ptah task: TASK_2026_888_36b0


## 91. Ask cloud decision models about eight phases per call
Labels: enhancement, ptah-task

## Summary
Review latency by question count before raising the cloud cap. Keep local and cost limits intact.

## What is left
Not started.

## Status
Checked against the main branch on 2026-12-28: open. 

---
Ptah task: TASK_2026_2556_718a


## 92. Epic: Cut agent token burn: handoff timing, model-aware effort, cost-aware lane routing
Labels: enhancement, ptah-task, epic

## Summary
Program: three phases (A handoff economics, B model-aware effort, C cost/headroom-aware routing and cold-lane exploration), one PR each.

## Children
- [x] Phase A: hand off at the handoff stage, deliver to busy sessions (done)
- [x] Count session budget during a turn and send the handoff notice in-turn (done)
- [x] Make lane effort depend on the model tier (done)
- [x] Add cost and headroom to lane ranking (done)
- [ ] Lane ranking follow-ups: cost, exploration, limit read, Ollama (partly done)

---
Ptah task: TASK_2026_2484_b68b


## 93. Epic: Memory reliability: no lost observations, no crashes, no main-thread hangs
Labels: enhancement, ptah-task, epic

## Summary
Epic. Curator failures that lose observations, the sqlite-vec close crash, synchronous SQLite on the Electron main thread, the cli-engine memory registration crash, and FTS drift. Children carry the work.

## Children
- [ ] Refund the curation rate-limit token when a pass stalls on an exhausted provider (open)
- [x] Stop the curator from reading an unparseable final message as an empty extraction (done)
- [ ] Repair the contentless memory_concepts_fts drift on real databases (open)
- [ ] Measure the memory retention batch timings on the Electron better-sqlite3 binding (open)
- [ ] Let the cli-engine worker host degrade instead of crash when memory registration fails early (open)
- [x] Move synchronous SQLite reads off the Electron main thread (done)
- [ ] Reduce extract-prompt over-suppression of durable content (open)
- [ ] Fall back to another curator provider when the configured one is rate-limited (open)
- [ ] Fix the 0xC0000409 fail-fast in SQLite close after sqlite-vec writes (WAL checkpoint) (open)

---
Ptah task: TASK_2026_635_5ea5


## 94. Epic: Memory quality, measured: better recall and a cleaner corpus
Labels: enhancement, ptah-task, epic

## Summary
Epic. Rerank that actually reorders, the scored memory and skills bench, merge policy and reversible corpus consolidation, sediment classification, and bench-guided tool fixes. Children carry the work.

## Children
- [x] Fix inert cross-encoder rerank in the embedder worker (done)
- [ ] Decide tier-2 merge candidates when tier 1 is empty (D4 option A vs B) (open)
- [ ] Classify and quarantine remaining event, task and worktree sediment (open)
- [ ] Consolidate near-duplicate memories with a scheduled, reversible merge job (open)
- [ ] Fix the ptah code-intelligence and memory MCP tools that miss their mcp-bench claims (partly done)
- [ ] Memory bench: record extraction cassettes, add a provenance gate, first scored memory run (open)

---
Ptah task: TASK_2026_636_0add


## 95. Thoth UI epic: Overview tab, quarantine list and restore, retention fault notice, locale
Labels: enhancement, ptah-task, epic

## Summary
Epic for the Electron Thoth memory UI (tabs memory, skills, cron, gateway). Children: 587 Overview, 572 quarantine list and restore, 517 retention fault notice, 641 locale, 457, 266.

## Children
- [ ] Add a memory graph and a 2-D vector-space explorer to the Memory tab (partly done)
- [ ] Report each memory lifecycle preview count on its own (open)
- [ ] Surface a retention fault without waiting for the user to open a tab (open)
- [ ] Add a memory UI view to list and restore quarantined memories (open)
- [ ] Thoth Overview tab: memory health, needs-attention and recent outcomes from lane-outcomes (open)
- [ ] Pin the locale in the memory UI date formatters (open)

---
Ptah task: TASK_2026_637_e30b


## 96. Epic: Memory code health: hygiene, boundary decision and file-size limits
Labels: enhancement, ptah-task, epic

## Summary
Epic. Dead code and hidden spec type errors in memory-curator, quarantine test gaps, the memory-curator to agent-sdk import decision, and the split of three oversized files.

## Children
- [ ] Decide the memory-curator to agent-sdk dependency direction and fix the cycle comment (open)
- [ ] Close quarantine test gaps on node:sqlite and pin restore (open)
- [ ] memory-curator hygiene: delete dead resolve-prompt.ts, fix hidden spec type errors, gate specs (open)
- [ ] Split memory.store.ts, memory-curator.service.ts and memory-trigger.service.ts under the facade rule (open)

---
Ptah task: TASK_2026_638_7a8e


## 97. Epic: Skills distribution to CLIs (harness-sync) and capability controls
Labels: enhancement, ptah-task, epic

## Summary
Epic. Provenance markers on harness copies, capability enforcement on system CLI lanes, harness disclosure e2e, the pi target, and the Python and Smithery scope decisions.

## Children
- [ ] Ship a ptah-python plugin with the two skills the Python stack profile names (open)
- [ ] Add a provenance marker to harness skill and command copies (open)
- [ ] Add a pi harness target and decide skills and commands for opencode (partly done)
- [ ] Decide whether to add Smithery skills as a second Marketplace skills provider (cancelled)
- [ ] Add Electron e2e coverage for the Marketplace harness health badge (open)

---
Ptah task: TASK_2026_640_11a5


## Link: #1503
Append to body: Ptah task: TASK_2026_MARKETPLACE_CLI_IMPORT

## Link: #1531
Append to body: Ptah task: TASK_1530_1531

## Link: #1686
Append to body: Ptah task: TASK_1530_1531

## Link: #1733
Append to body: Ptah task: TASK_2026_715_6cba

## Link: #1908
Append to body: Ptah task: TASK_2026_2505_6fb7 / Ptah task: TASK_2026_2507_79f0 / Ptah task: TASK_2026_2508_0b10 / Ptah task: TASK_2026_2509_52b9

## Link: #2006
Append to body: Ptah task: TASK_2026_2589_2d61

## Link: #2012
Append to body: Ptah task: TASK_2026_2570_9969

## Link: #2016
Append to body: Ptah task: TASK_2026_495_2d9f / Ptah task: TASK_2026_581_2af1

## Link: #2033
Append to body: Ptah task: TASK_2026_2486_35d5
