# Code Logic Review — `TASK_2026_2398_52a5` PR #1676 follow-up

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 8/10 |
| Assessment | APPROVED |
| Blocking issues | 0 |
| Serious issues | 0 |
| Moderate issues | 1 |
| Failure modes found | 1 residual, outside the ten repaired paths |

This is a scoped review of the ten CodeRabbit follow-up paths and their regression tests, including the further fixes made during this review. The original task carrier describes an earlier MCP follow-up; the PR #1676 follow-up brief defines this scope. The reviewed fixes now preserve per-opening Codex credentials, retry transient native skill lookup, verify authored native projection, route approvals to background and inactive panes, and avoid stale gateway relist mappings. The remaining picker limitation requires a session-aware RPC contract and is recorded below; it does not negate the omitted-workspace-root fix.

## Five logic questions

### 1. How does this fail silently?

The reviewed authored-skill path now rejects non-`ok` source health and no supported native target (`created-skill-projection.ts:54-75,110-112`), retained edits and failed writes (`:77-87`), a wrong manifest owner (`:89-98`), and stale native instructions (`:99-108`). Its caller only returns created after reconciliation (`harness-namespace.builder.ts:881-907`). A Codex main-chat catalog miss fails before the first turn and releases its credential (`codex-chat-adapter.ts:462-467,583-604`; `codex-chat-adapter.spec.ts:252-265`). No remaining silent-success case was established within these follow-up paths.

### 2. What user action produces unexpected behaviour?

Switching between two live Codex sessions in one workspace can show a slash picker from the first registered session, because the catalog lookup receives the workspace root but no active session identity (`autocomplete-rpc.handlers.ts:145-173`; `codex-active-skill-catalog.ts:16-21`). This residual is described below.

### 3. What input data produces a wrong answer?

Two Codex contexts with the same normalized workspace key but different native skill catalogs produce the wrong picker list for the later context (`codex-active-skill-catalog.ts:8-21`). The single-context omitted-root case is covered by `autocomplete-rpc.handlers.spec.ts:268-279`.

### 4. What happens when a dependency fails?

A transient `skills/list` error or empty catalog is retried within the first-turn bound; exhaustion refuses the turn (`codex-app-server-lane.adapter.ts:1104-1157,1185-1195`; spec `:379-429,453-474`). The native source or target failure rejects skill creation (`created-skill-projection.ts:54-112`; spec `:69-115,126-132`). A gateway relist failure returns an unknown-tool path after a warning (`gateway-tool-bridge.ts:318-331`). A profile identity mismatch releases its credential before throwing (`codex-chat-adapter.ts:611-629`; spec `:221-234`).

### 5. What is missing that the requirements never mentioned?

The picker contract lacks an active Codex session or context identifier, so its catalog cannot be guaranteed to match the selected tab when multiple contexts share a workspace (`autocomplete-rpc.handlers.ts:145-160`; `codex-active-skill-catalog.ts:16-21`). A separate contract and UI change is needed for that guarantee.

## Failure modes

### Same-workspace Codex picker ambiguity (moderate residual)

- Trigger: Two registered Codex contexts share a normalized workspace root and expose different native skills.
- Symptom: The later session's slash picker can list commands from the first context, including a skill unavailable to the selected session.
- Evidence: `libs/backend/codex-runtime/src/lib/codex-active-skill-catalog.ts:16-21`; `libs/backend/rpc-handlers/src/lib/handlers/autocomplete-rpc.handlers.ts:145-160`.
- Current handling: The lookup returns the first matching context. The RPC params have provider/workspace, not session identity.
- Recommendation: Carry the selected tab/session identity through autocomplete and address its registered context; retain the workspace lookup only as an explicit fallback. This is a separate contract change.

## Blocking issues

None found in the reviewed follow-up paths.

## Serious issues

None remain after the credential identity-mismatch cleanup and authored native-content verification (`codex-chat-adapter.ts:611-629`; `created-skill-projection.ts:99-108`).

## Moderate and minor issues

- Moderate residual: same-workspace picker ambiguity, as above.
- Minor test limitation: the gateway regression verifies a fresh Grok alias relist but does not interleave two concurrent listings (`gateway-tool-bridge.spec.ts:47-74`). The implementation uses the list call's returned local map, which addresses the reported overwrite race (`gateway-tool-bridge.ts:167-189,318-323`).

## Data flow

1. Codex host issues a distinct credential subject for each profile opening and returns an idempotent release callback (`codex-chat-host-ports.ts:368-425,586-613`) — OK.
2. The adapter releases on profile identity mismatch, catalog failure, cancellation, or other pre-publication failure (`codex-chat-adapter.ts:462-467,583-629`); Electron retains and releases the callback on session close (`codex-runtime-composition.ts:846-856,957-984`) — OK.
3. A first-turn Codex slash skill is force-reloaded and resolved to native input before `runTurn`; missing or failed lookup refuses without starting the turn (`codex-app-server-lane.adapter.ts:1104-1157,1185-1199`) — OK.
4. MCP `harness.createSkill` writes an identical source once, retries reconciliation after failure, verifies health, manifest ownership and exact/canonical native content, then returns success (`harness-namespace.builder.ts:859-907`; `created-skill-projection.ts:47-112`) — OK.
5. The command picker selects Codex's active workspace root when omitted (`autocomplete-rpc.handlers.ts:155-160`) — OK for one context; multi-context ambiguity remains.
6. Gateway relist resolves the current call from the names returned by that list, avoiding a subsequent shared-map read (`gateway-tool-bridge.ts:318-323`) — OK.
7. Approval target attachment distinguishes background workspace tabs from surface-only targets; inactive panes show a fallback when their inline tool lookup cannot see the request (`permission-handler.service.ts:341-366,426-435`; `chat-view.component.ts:1479-1484`) — OK.
8. Pop-out checks pending prompts and streaming before opening and again before closing the source tab (`app-shell.component.ts:390-435`) — OK for the reviewed close race.

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| Per-opening Codex credential cleanup | COMPLETE | Identity-mismatch and catalog-failure regressions at `codex-chat-adapter.spec.ts:221-287`; shared-tab isolation at `codex-chat-host-ports.spec.ts:542-571`. |
| First-turn native skill lookup retry | COMPLETE | Error, empty, success and refusal cases at `codex-app-server-lane.adapter.spec.ts:379-483`. |
| Authored skill projection, user clone, local edit and retry | COMPLETE | Projection cases at `created-skill-projection.spec.ts:61-166`; identical retry at `harness-namespace.builder.spec.ts:1465-1483`. |
| Omitted workspace root in picker | COMPLETE | `autocomplete-rpc.handlers.spec.ts:268-279`. |
| Active session's exact picker catalog | PARTIAL | Workspace-only catalog selects first registered context (`codex-active-skill-catalog.ts:16-21`). |
| Grok relist mapping | COMPLETE | Local relist mapping at `gateway-tool-bridge.ts:318-323`; focused alias test at spec `:47-74`. |
| Background and inactive-pane approval visibility | COMPLETE | `permission-handler.service.spec.ts:588-639`. |
| Pop-out approval/streaming race | COMPLETE | `app-shell.component.spec.ts:43-87`. |

Implicit requirements not addressed by this follow-up: session-specific picker context when multiple Codex sessions share a workspace.

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Profile validation rejects after credential issue | YES | Release before throwing (`codex-chat-adapter.ts:615-627`) | None established. |
| Duplicate opening on same tab | YES | Unique credential subjects and independent callbacks (`codex-chat-host-ports.ts:374-380`; spec `:542-558`) | None established. |
| Reconcile reports no supported native targets | YES | Explicit refusal (`created-skill-projection.ts:110-112`) | None established. |
| Native skill has stale body | YES | Compare to source/canonical transform (`created-skill-projection.ts:99-108`) | None established. |
| Approval arrives while pop-out RPC is pending | YES | Recheck before source tab close (`app-shell.component.ts:420-431`) | The already opened panel may coexist with the original until the user resolves the prompt. |
| Two Codex contexts share one workspace | NO | First matching context wins (`codex-active-skill-catalog.ts:16-21`) | Picker can differ from selected session. |

## Verification evidence and limits

The independent reviewer inspected the affected production entry and cleanup paths and the cited focused tests. The implementation worker reported projection tests 14/14 and scoped `vscode-lm-tools` lint/typecheck passing; the other focused checks were reported by the coordinating agent. `ptah_get_diagnostics` was attempted on the affected files but returned unavailable after a 45-second timeout and then a 1024 MB TypeScript memory limit, so this review does not claim a diagnostics pass. This review did not execute paid provider calls or the full PR gate; the coordinator owns Dev retest and CI.

## Verdict

- Recommendation: APPROVE the ten repaired follow-up paths; track the multi-context picker contract separately.
- Confidence: MEDIUM. The changed paths and regressions were inspected, while broad CI and live Dev evidence remain with the coordinator.
- Top risk: The slash picker may show another Codex session's skills in a shared workspace.
- What a robust implementation would add: A session-aware autocomplete RPC and a concurrent gateway relist regression that interleaves two listings.
