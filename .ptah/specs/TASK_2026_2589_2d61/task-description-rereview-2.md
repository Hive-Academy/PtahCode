VERDICT: REVISE
Reviewed-Run: subagent:abaa326cafef5179c

| # | Status | Evidence in task-description.md (R) and parity-inventory.md (P) |
| --- | --- | --- |
| 1 | Partly resolved | 3.13–19 and 7.5 require fresh authority on both screens. 9.5 still conflicts with 10.4. |
| 2 | Partly resolved | 9.3, Q2 and run D correctly describe the tagged mismatch state, misleading advice and zero session calls. 9.6 can strand approvals. |
| 3 | Partly resolved | P:112–115,123–138 cover all four behavior losses and three locations. Q3 clearly discloses temporary uncapped driving. Q5 gives an incorrect alternative. |
| 4 | Partly resolved | 3.14, 3.21 preserve legacy pairing and cover the operator alias, tunnel key, manual selection and issued limit. Revocation can fail. |
| 5 | Resolved | 3.13, 3.16, 3.20 and Q1 identify the authenticated grant, distinguish two desktops and explain replacement and revocation. |
| 6 | Resolved | 8.3 and 8.7 separate a pending success from a dropped or expired call. |
| 7 | Resolved | R:21–22,107–108,395–397 qualify local close and explain lost alerts and automatic answers. |

P1–3 map to Q3a–c, P4–5 to Q5, P6 to Q2 and P7 to Q3. No removal is approved here.

## Serious
1. R:301–303 makes every control depend on 7.5, which requires an idle turn, confirmed ceiling and two new versions (R:250–252). That disables Stop during a turn, blocks answers and defeats 10.4 after reconnect (R:106,156–157,293–294,314–316,333–335).
   Replace the first two sentences of 9.5 with “After reconnect or update, recheck each action without reopening the tab. Apply 7.5 to chat Send and to Start and Send in Machines on updated workers. Only Machines on a worker confirmed as 2.1.4 on this connection follows 10.4 instead. Check Stop and answers separately under 2.5, 3.13, 5, 7, 9.2 and 10.4.”

2. R:304–305 tells users to update every controller before finishing work. After removal the last update eliminates the only way to answer pending requests (R:287,333–335). Replace the order in 9.6 with “Finish running remote work while a controller can still answer requests, then update every controller, update the worker and set each pairing’s ceiling.”

3. R:398–401 implies declining Ask authorizes uncapped driving, contrary to R:156–162,381 and decisions.md:10. Q1 also permits a saved-level cap that excludes Ask on Plan (R:386–388). Replace Q5 with “May we (a) block start and continue on existing pairings until an operator sets each ceiling and (b) use Ask in retained Machines screens on updated workers, subject to Q1? We recommend both. List, view and Stop remain available. With autopilot enabled, Ask can prompt more than Auto-edit or Full Auto and allows more than Plan. If you decline (a), defer the worker update. If you decline (b), revise the retained screens’ mode rule within the ceiling.”

## Moderate
4. R:177–179 assumes guaranteed revocation. machine-enrollment.ts:126–143,385–400 reports cleanup failure on timeout. Replace the second sentence of 3.21 with “If the ceiling differs or is missing, reject pairing and attempt to revoke the new grant. If revocation is unconfirmed, show the grant ID and operator revocation command. Test both outcomes.”

5. R:314,394 describe legacy behavior as always using the saved level. config-rpc.handlers.ts:162–173 applies Ask when autopilot is off. In both places replace the saved-level claim with “The worker uses its saved level when autopilot is enabled and Ask otherwise, with no ceiling.”
