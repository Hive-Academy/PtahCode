VERDICT: REVISE
Reviewed-Run: subagent:ab421290e4864ac9a

| Round 0 | Status | Criteria checked in task-description.md (R) |
| --- | --- | --- |
| 1 | Partly resolved | 3.4, 3.12–19 enforce a durable operator limit. Confirmation and migration gaps below. |
| 2 | Partly resolved | 9.1–2, 9.4 block legacy chat sends. 10.4 retains legacy driving without a separate Gate 1 choice. |
| 3 | Resolved | 3.4, 3.8–11, 3.18 cover concurrent grants, live and cold turns, failed application and lowering. |
| 4 | Resolved | 11.1–6 cover the catalog, effective model, rejection, isolation and resume. Effort deferred in D2. |
| 5 | Resolved | 2.8–9, 4.2 cover collisions, restore, background reads and both close paths. |
| 6 | Resolved | 1.10–11 clear stale selections and isolate drafts and late replies. |
| 7 | Partly resolved | 9.3 excludes mixed subscribers. The promised mismatch display exceeds the tagged client's behavior. |
| 8 | Partly resolved | 1.6, 8.3 provide manual reconciliation. The late-success test conflates two transport states. |
| 9 | Resolved | 5.2, 5.6–9 use recorded outcomes and cover expiry, disconnect and competing answers. |
| 10 | Resolved | 2.6, 5.3–6, 5.9 define attention, deadline, recovery, source and cancellation. |
| 11 | Resolved | 5.3, 10.3 and parity-inventory.md (P):43–44,69–70,81,99–103 cover the missing actions. |
| 12 | Resolved | 7.1, 7.4–5 combine eligibility checks and protect cached requests. |
| 13 | Partly resolved | 3.5 and R:72–73,127–128 qualify the modes. R:21–22,372 still overstate local close. |

## Blocking
None. R:141–156,166–168 forbid above-limit, omitted and unknown modes and missing, invalid or unreadable grants on updated workers. Only operator access can change the ceiling. An app's failure to confirm a valid worker value is a separate case.

## Serious
1. **Reconnection can re-enable driving too soon.** R:161–168,239–241,284,294–295. 9.5 promises controls on reconnect even for an existing pairing with no ceiling. 3.19 disables only Send. The retained composer cites only 3.13 and can submit Ask while confirmation is pending. 3.4 does not require evidence of reconfirmation from a direct caller.
   Require fresh confirmation for this pairing before any start or continue on either surface. Recheck the current grant on every worker call, including after reconnect. Make 9.5 re-evaluate eligibility. Test zero submissions from both screens until confirmed and refusal of stale or unconfirmed requests directly.

2. **The old app can show the wrong update instruction.** R:251,274,281–285,319,367–368. At electron-v2.1.4, machine-connection.ts:285–292,312–317,409–446,467–472 handles 4409 or VERSION_MISMATCH without retry, before reattach if refused at hello or auth. Only successful hello stores the remote version. Today's worker rejects incompatible hello (worker-runtime/src/lib/connection.ts:272–289).
   Tagged machine-banners.ts:70–79 and machine-copy.ts:125–146 then say the worker has no worker mode. Even after a protocol-1 hello, the copy directs the user to update the worker. Require the mismatch state only, disclose the misleading fallback in Q2, and test actual copy plus zero session calls with a saved attachment. Update **all** controllers first, finish pending work, update the worker, then set each grant. App-first alone does not preserve driving after removal.

3. **Gate 1 omits changes that occur even if the screens stay.** R:133–135,143,161–162,273–275,294–295,363–371 and P:30,47,61,108–118. On update, existing pairings lose start/continue until configured. Afterwards Machines always sends Ask instead of the saved mode (worker-host/docs/worker.md:63), potentially above Plan. Keeping both screens cannot preserve that behavior. A 2.1.4 controller loses even viewing. Conversely 10.4 still permits uncapped legacy driving.
   Add explicit remove-proposed rows for these losses and for old-worker start/continue/answers after removal. Ask separately about temporary legacy driving and the Ask change. Recommend retaining only with informed approval. Keep Q3's three location decisions separate. Condition run A (R:312–313) on the screens still existing and test the post-removal case too.

## Moderate
4. **SSH pairing needs a version condition and a verifiable grant.** R:158–165,273,283,294,380–381. In remote-machines/src/lib, machines-service.ts:439–449,1568–1582 separates the operator alias from the forwarding key. machine-enrollment.ts:225–249,314–321 passes only workspaces and TTL and checks identity and workspace equality. ssh-worker-commands.ts:60–80 has no ceiling argument.
   Limit 3.14 to capable workers, preserve legacy pairing unchanged, and verify the issued SSH ceiling against the confirmed effective profile. Test the operator alias with a daily tunnel key and worker-local code pairing with explicit workspaces when the alias is unavailable. “All” still needs operator inventory (worker-host/docs/worker.md:128, machine-enrollment.ts:285–291).

5. **The one-time command needs to identify the correct pairing.** R:157–165,363–366. machine-connection.ts:530–533 uses the same client name for every desktop. machine-security-store.ts:126–134 keeps only the committed slot. Previous grants remain valid until revoked (worker-host/docs/worker.md:53).
   Match the authenticated nonsecret grant ID to the operator listing (worker-protocol/src/lib/methods.ts:147–153, worker-host/src/lib/commands/admin-handlers.ts:98–105). Test two existing pairings and re-pair. Explain how to retire the old grant. Q1 should ask about exceeding the saved level, since decisions.md:10 already requires the ceiling. Remote/VPS suggests Auto-edit, while the worker grant determines the actual limit. List, view and Stop survive.

6. **Late success is untestable under the stated trigger.** R:256–259 requires a dropped connection and a later reply on that connection. worker-protocol/src/lib/client/worker-client.ts:460–466 also discards timed-out replies. Split disconnect/manual reconciliation from delayed success while a call is still pending on a live connection.

## Minor
7. **Q4 gives an incomplete comparison.** R:21–22,107–108,214–215,372–373. closed-tab-session-ender.service.ts:53–68 attempts abort for eligible orphaned sessions. Retain the leave-running recommendation and tell the user that closed tabs give no alerts, permissions expire denied and questions can auto-select answers (ask-user-question.service.ts:196–226,255–263).

Source review only. No app or real pair was run. All proposed removals remain with the user.
