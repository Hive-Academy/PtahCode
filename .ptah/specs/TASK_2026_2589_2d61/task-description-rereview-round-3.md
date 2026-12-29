# Round 3 scoped re-review

Reviewed-Run: subagent:aaf392237a1e01c90

**REVISE** — 8 fixed, 3 partly fixed. One Serious point remains in R12.13. Local removal cannot guarantee that the worker revoked a grant.

Reviewed the fixes in `revise-round-3.md:67-93` against `decisions.md:20` (row 16). References below use T for `task-description.md` and P for `parity-inventory.md`. This is a source review. The proposed acceptance tests were not run.

| # | Result | Evidence and judgment |
| --- | --- | --- |
| 1 | FIXED | T:288-291,299-304,472 covers accepted starts before an ID, recovery after restart, recorded failure, repeated Stop, cancellation and reuse at capacity one. |
| 2 | FIXED | T:315,333-338,379-392,397-406,412-415 and P:143. **Accept the dispute** at `revise-round-3.md:87-88`. Only work sent from this PC's normal chat tabs qualifies. Transitional Machines sends never qualify. No 2.1.4 close or quit warning is needed. Explicit Stop retains its current-turn notice. |
| 3 | PARTLY | **Moderate.** T:160-176,271-273,379-381,502 orders changes and separates events from user selections. A live session between turns is also idle. R3.3 gives it both immediate and confirmation-only persistence. |
| 4 | PARTLY | **Serious.** T:407-415,433-434,487 and P:98-99. **Accept operator Stop** at `revise-round-3.md:89-90`. A headless worker can start without login (`libs/backend/worker-host/docs/worker.md:28`). R12.13 covers unpaired and pre-ID work, and R12.14 tests slot reuse. Row 16 requires recoverability and leaves the interface open. The access promise still conflates removal with revocation. |
| 5 | PARTLY | **Moderate.** T:128-134,219-230,251-253,447-457,505-506 addresses shared capacity and lists exceptions. R5.2 contradicts the CLI and unroutable deadlines. R5.12 overstates MCP coverage. See checks below. |
| 6 | FIXED | T:307-310,326-332,339-341 defines legacy-compatible contents, contiguous history, invalid cursor recovery and mixed-client replay across restart and upgrade. |
| 7 | FIXED | T:180-182,314-325,333-343,352-354 applies version precedence, assigns waits by sender, distinguishes transitional screens and restores actions subject to R7.5. |
| 8 | FIXED | T:469,478-487 distinguishes ordinary tools, matching in-grant requests, exceptions and new authority. It no longer claims explicit risk acceptance. |
| 9 | FIXED | P:110-115,117-143 and T:386-389,397-400 separate proposed behavior changes from approved removals 1–3 and effect 7. Quit has its own preference. |
| 10 | FIXED | T:234-250 covers confirmed settings, offline changes, unchanged current deadlines, first-option fallback, completed outcomes and sibling requests. |
| 11 | FIXED | T:347-351,420-424,431-434 puts the required runs and move tests before removal, then uses a separate legacy worker and repeats B on the final UI. |

## Limit checks

Paths use T:3-4. SDK files are under `libs/backend/agent-sdk/src/lib`.

- **100** held permission requests per unresolved starting tab. Excess requests are cancelled immediately (`libs/backend/worker-host/src/lib/commands/remote-sessions.ts:57,617-631`).
- **64** simultaneous connections by default (`wr/worker-server.ts:11,34,65-72`). **64** queued plus running requests per connection (`wp/frames.ts:40`, `wr/connection.ts:107-118,215-228`).
- **200,000** is the prompt string length limit for start and continue (`wp/methods.ts:188,326-335`). It counts UTF-16 code units. Client-side refusal with draft retention is a proposed requirement.
- **10 minutes** for the CLI-agent permission route, **60 seconds** for unroutable requests, no route timer for ordinary attended UUID chat. Unattended policy can override the route (`sdk-permission-handler.ts:187,1396-1406,1459-1464`, `system-abort-permission-message.ts:7`). Today's remote layer also caps waits at 60 seconds (`wr/pending-permissions.ts:30,44-55`).
- **59.5 minutes** is the default internal denial deadline for scheduled-job mutations and gateway-routed MCP calls. Both subtract 30 seconds from a 3,600-second hook timeout (`permission/cron-approval-gate.ts:27-28,72-74,87-93`, `permission/gateway-approval-gate.ts:37-38,92-105,120-147`). The gateway predicate excludes other tools and the gate is optional (`helpers/gateway-session-wiring.ts:35-48`). These constants establish no maximum supported by the engine.

## Exact replacements

**3 — Replace T:161-162 from “For a live session” through “saved with the choice.”**

> If the worker has a live session, including one idle between turns, save this PC's default only after the worker confirms this user's selection. If there is no live session, save the explicit selection immediately and send it with the next start or resume. A refused or unconfirmed live change shall leave the default unchanged. Test a refused change on a live idle session.

**4 — Replace the first two sentences of T:409.** Standard removal only attempts revocation when eligible and connected. Local-only removal skips it (`libs/backend/remote-machines/src/lib/machines-service.ts:1661-1670,1703-1706,1782-1786`, `mui/components/machines-view/machine-overview.component.ts:247-250,271-272`). A still-valid grant retains the powers described at T:469,483-485.

> Removing a machine ends this app's use of its stored credential. Only confirmed worker revocation establishes that the grant has ended. On revocation the worker shall immediately end that token's access and report remaining work to the operator. For local-only removal, skipped revocation or an unconfirmed result, warn that the worker grant may remain active and retain the existing revocation guidance. Neither action alone stops admitted work or settles waiting requests. Test offline local-only removal, a lost revocation reply and confirmed revocation separately.

**5 — Replace T:229 “Only the kinds of 5.12 have a deadline.”**

> Ordinary attended chat permissions have no deadline. Preserve the separate CLI-agent and unroutable request deadlines in the fixed-limits table. Where multiple deadlines apply, enforce the earliest and report it to the card. A reachable start awaiting its session ID is not unroutable.

**5 — Replace T:220-221 from “Two kinds” through the gateway citation, and T:251-253 respectively.**

> Scheduled-job mutations and MCP tool calls routed through Ptah's gateway have a default hook denial deadline of 59 minutes 30 seconds when approval remains pending (`permission/cron-approval-gate.ts:72-74`, `permission/gateway-approval-gate.ts:92-105,120-147`).

> For scheduled-job mutations and gateway-routed MCP approvals, use the initiating app's configurable finite deadline for local and remote chats. Default to 59 minutes 30 seconds. Offer only durations that permit denial before the engine hook times out. Explain why unlimited waiting is unavailable. Test both hooks with the default and a shorter duration, an earlier route deadline and an MCP call outside the gateway.

**5 — Replace P:137-139, change 1.**

> 1. **Ordinary chat permission requests lose the worker's automatic 60-second denial when both sides are updated**, including sends from transitional Machines screens. Such requests hold a turn until answered or stopped. The engine exceptions in R5 and the legacy behavior in R9 remain.
