# Decisions

| # | Decision | Evidence | Reversible |
|---|---|---|---|
| D1 | Type BUGFIX, depth Partial; flow batch → implement → review → completion (research done by orchestrator in chat) | Known root causes, ~10 files, 4 projects | yes |
| D2 | Treat SDK `background_tasks_changed` as the authoritative level for background work: replace turn-state background tasks and reconcile `status:'background'` subagent records against it (grace window for just-registered records) | sdk.d.ts:4003 says consumers should replace their set with each payload | yes |
| D3 | Exclude `ambient` SDK tasks from handoff blockers | sdk.d.ts:4029 "hosts should exclude them from activity indicators" | yes |
| D4 | Wake-ups/crons no longer block a session handoff; they stay listed as information | User approved proposal point 2; crons are session-scoped and would otherwise block forever | yes |
| D5 | Stuck escalation is text-only (no new buttons): after 10 min with an unchanged work set the wait text says so and names the items | Avoids a new UI surface (would need design gate); root causes fixed by D2–D4 | yes |
| D6 | Work groups carry optional `items: {id,label}[]`; ids stay for compatibility | Additive contract change | yes |
| D7 | Subagent handoff turn is wrapped in `<subagent-handoff …>` and rendered as a peer card like `<agent-report>` | Matches existing inbound peer tag rendering | yes |
| D7b | Supersedes D7: send the handoff as `<agent-report agent-id=… agent="Subagent handoff · <type>" cli="ptah-budget-monitor">` so the existing envelope parser (`libs/shared/src/lib/utils/lane-envelope.ts:45`) renders it as a card with no new renderer surface | Parser accepts any attributes; attributes are display-only (file header) | yes |
| D9 | B1 accepted after orchestrator diff review; regression found: `sdk-message-transformer.ts` returns [] for a blank stream session id instead of falling back to `msg.session_id` — fixed in B2 | diff of B1 | yes |
| D10 | Backend send outcome forwards only `HANDOFF_WORK_RUNNING`; other rejections keep no code | existing spec "returns no error code for any other rejection" | yes |
| D11 | Code review: antigravity/gemini (implementer codex). Initial REVISE (2 Blocking, 3 Serious, 1 Moderate, 1 Minor), one fix round (backend + frontend lanes), scoped re-review APPROVED. The initial review covered the whole task diff, so it doubles as the final PR review | code-logic-review.md, code-logic-re-review.md | — |
| D12 | `sdk-query-runner.mcp-delivery.spec.ts` failures in local runs are environmental (`PTAH_MCP_HEADER_0` inherited from the Ptah host shell); pass with the variable unset | rerun 18/18 | — |
| D8 | Gate 0.1 roster per route 4d6c4968; lanes run one at a time | ptah_route_decide; memory `lane-concurrency-memory-limit` | yes |
