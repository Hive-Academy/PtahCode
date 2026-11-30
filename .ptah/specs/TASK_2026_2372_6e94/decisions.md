# Decisions

| # | Decision | Evidence | Reversible |
| - | -------- | -------- | ---------- |
| 1 | Type BUGFIX, depth Partial. Flow: research (parallel) -> implement -> review -> tests -> completion. | User request gives the root cause and the fix outline. | yes |
| 2 | Gate 0.1: lanes `enabled`, approval `lane-review`. Roster from route `c7bed128` (source ranking, confidence null, no fallback cause, no model proposal): codex for research, implement and tests. antigravity for review. | `ptah_agent_list` and `ptah_route_decide` output in `context.md`. | yes |
| 3 | Accept the proposed fix: optional host activation port on the drainer offline branch. The host reuses the guards of `recoverAfterWatchdogStop` and sends no prompt. | `chat-session.service.ts:2986-3167`, `:3256`. `parent-delivery-drainer.service.ts:272-281`, `:617-632`. | yes |
| 4 | The port and token live in `cli-agent-runtime`. The implementation lives in `rpc-handlers`. Only the Electron host registers the token. | User requirement: shared libraries stay host-neutral. Same pattern as `CHILD_CHAT_SESSION_HOST`. | yes |
| 5 | Two file-disjoint implementation batches (A, B) run in parallel against the written port contract. | agent-lanes batch limits (two Nx projects for each batch). | yes |
| 6 | Review verdict REVISE (antigravity, review family differs from implementer family codex). Fix all six defects in one fix round on a codex lane. | `code-logic-review.md`. Defect 1 confirmed in `apps/ptah-electron/src/di/container.ts:33-37`. | yes |
| 7 | Defect 2, sub-case "sibling tab closed with no RPC": keep the scoped tab-binding guard now. A renderer-to-host tab-close notification becomes a later task. The session is still open in another tab in that case, so the resume does not start a session that the user left. | Fix lane report: `closed-tab-session-ender.service.ts:49-61` sends no RPC when another surface shows the session. | yes |
| 8 | Review round 2 verdict APPROVED (antigravity). One of two revise rounds used. Two notes become later tasks: (a) renderer-to-host tab-close notification, which also covers the case where the last tab later changes to a different session. (b) a narrow race between `chat:resume` of a different session into the same tab and an activation already in the SDK resume. | `code-logic-review-round-2.md` | yes |
| 9 | The coordinator added one line to `apps/ptah-electron/src/di/container.smoke.spec.ts` (logger registration in the new case). Test-only, so no separate review. | `fix-round-1-report.md`, Not done item 2. | yes |
