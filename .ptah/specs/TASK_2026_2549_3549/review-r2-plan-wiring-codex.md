# Pi plan approval and wiring review

## Findings

1. **High — A mode change leaves a stale plan approval pending.** `pi-plan.ts:138,163,195–199`, `pi-gate.ts:264–279`, `pi-composition.ts:388–401,468–477`. The gate exempts reads from both mode cancellation and revision checks. A user switching out of plan mode leaves the card waiting indefinitely with the call and turn clocks paused. Switching back to plan and accepting the old card changes the new plan session to ask. Even a single switch can allow the stale approval callback to run before the mode check (`exit-plan-mode.service.ts:103–106`). Capture the original mode signal when building the plan port. Combine it with the operation signal for the card wait and check it immediately before setting ask. Keep the post-change check on the operation signal alone so a successful approval does not cancel itself. Test a mode round trip and a late allow. The existing manual-switch test at `pi-plan.spec.ts:360` only covers a different final mode.

2. **High — Plan rejection feedback bypasses stored-key redaction.** `sdk-permission-handler.ts:1652–1657`, `pi-plan.ts:185–192`, `pi-composition.ts:511–521`, `pi-runtime.ts:869–882`. If rejection feedback contains a credential already protected by the host, the SDK embeds it in the denial message. The plan tool copies that into a refusal. Only successful output goes through `redactText`, so the worker receives the credential in the refusal reason and the tool-end event receives it in the error text. Use `errorText: redactText(piToolRefusalReason(error))` in the gate catch before either consumer sees it.

3. **Medium — Valid browser-prefixed MCP aliases are blocked.** `pi-gate.ts:256–262`, `gateway-tool-naming.ts:74–81,250–265`. A server named `browser-tools` can expose `browser_tools__open`. The pattern allows `browser__open` but rejects the longer alias before the host resolver runs, even after catalog admission. Restrict the bare browser alias denial to names without the gateway separator. Preserve the exact reserved names and require successful catalog resolution and the ordinary permission check for gateway calls.

4. **Medium — Some user MCP calls get the short host deadline.** `pi-runtime.ts:85–89,636–640`, `gateway-tool-naming.ts:74–81,250–265`, `upstream-client.ts:39–40`. A server named `ptah-local` produces names such as `ptah_local__search`. The prefix makes this a 90-second call, so a 100-second response times out within the gateway's 120-second budget. Approval time is accounted for separately in `pi-isolation.ts:542–559`. Recognize the gateway separator before applying the host prefix rule, or classify from the admitted MCP catalog. Keep ordinary host reads at 90 seconds.

5. **Medium — A plan refresh can overwrite a newer optimistic mode in the chip.** `autopilot-state.service.ts:77,181–193,280–315`. If the user starts a toggle while the approval notification is in transit, its write counter is already incremented. A refresh started by that notification can read ask before the toggle reaches the host. It passes the counter check and replaces the optimistic selection. A successful toggle never reapplies the selected level, leaving the chip at ask even if the host now allows auto-edit. Defer the notification refresh until that session's pending toggle settles, then read the live level. Test with a delayed toggle RPC.

### Simplification

**Low — Duplicate MCP lookup and a result cast.** `pi-composition.ts:199–211,496–510` resolves an MCP operation once for execution and again to infer the result shape. Retain the first lookup inside the gate resolver and reuse its presence for image handling. This avoids requiring a second resolver call to reproduce the first decision.

## What checked out

- The host derives the chat and tab, validates the plan-only input and requires a fresh SDK permission response. The SDK generates its own request ID and excludes ExitPlanMode from stored rules and sibling auto-approval (`sdk-permission-handler.ts:451–472,1485,1558,1735–1744`). I found no click-free exit through these paths. Stop and close abort the waiting request. A late reply after cancellation cannot authorize it.
- The Pi setter checks adapter ownership, updates only that session and broadcasts its ID. The frontend refresh does not write the saved default. The adapter queues permission changes separately and Pi applies the mode synchronously, with no wait for turn completion (`provider-session-session-controls.ts:318–323,359–371,414–425`, `pi-composition.ts:894–900,1219–1231`). No tool-call deadlock found.
- The inference path reads the live mode for each request. Pi suppresses the global plan event. The legacy boolean event still works, and the SDK already excluded plan approvals from permanent rules. No Claude or Codex plan regression found in the shared changes.
- Browser operations are ordinary and execute_code is shell. The gate denies these in plan and prompts in ask and auto-edit. MCP resolution stays inside the gate. No approval bypass found in the wiring. Image checks enforce count, byte budgets, canonical encoding and signatures. The runtime omits images for text-only models.
- The checkpoint callback verifies the active operation. Branch wiring supplies the busy state, roots and redactor. Choice copying receives the existing disk, filename, owner, saved-chat schema and resolver.

## Done, decisions and checks

Reviewed the requested uncommitted changes using `git status`, `git diff --stat`, scoped `git diff` and source and spec inspection. Only this report was written. File references use basenames. The five excluded implementation files were outside the review. Static traces were sufficient, so no Jest, TypeScript, build or app runs were performed.

## Integration and open problems

The findings above remain open. No implementation changes were requested.

## Coordinator response

1. **Stale plan card:** confirmed, fixed in `pi-composition.ts`. The card uses the mode signal, and the signal is checked again before the mode changes. A test switches the mode away and back while the card is open.
2. **Key in the rejection text:** confirmed, fixed. The host redacts every refusal reason, not only successful output. Test added.
3. **Browser-like server names:** confirmed, fixed in `pi-gate.ts`. A name with two underscores belongs to the user's MCP server. Test added.
4. **Short deadline for some MCP tools:** confirmed, fixed in `isLongTool` with the same rule.
5. **Mode chip during a toggle:** confirmed, fixed. The refresh waits for the pending toggle. Test added.
6. **Double MCP lookup:** removed.
