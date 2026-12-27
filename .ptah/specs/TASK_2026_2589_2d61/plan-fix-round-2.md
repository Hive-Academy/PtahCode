# Plan fixes · round 2

| Finding | Change | Revised implementation-plan.md lines | Deviation and reason |
|---|---|---|---|
| N1 · Stop and recovery | One ownership rule for Stop and recovery. Prove the systemd scope or Windows job empty. Without a container return `unknown` unless the user accepts the recorded-tree rule at Gate 2. Persist ownership and process identities, disclose the detached-program risk, test both paths and keep unrelated capacity available. | 17, 29, 138, 281, 297, 338–340, 355–360, 368–370, 586–588, 592, 664, 707, 745–754, 811, 870, 957, 1047, 1060, 1068, 1073, 1238, 1259–1260 | S1 records before interrupt and refreshes before abort. The suggested interrupt-first order conflicts with the before-signal contract. Re-review lines 62, 66 and 120 explain how reparenting loses descendants in 3g. Added the ownership form to recovery so it can select the correct proof after a crash. |
| N1 · operator release | Only authenticated local admin.work.stop accepts force. Journal an interrupted result and release once for the exact unknown generation. Reject stale and paired requests. | 184, 303, 370, 532, 592, 622, 664, 684–692, 870, 1047, 1074 | None. The existing applied receipt carries interrupted Work. |
| N2 and remaining B2 | Q2 owns the message constant, preload and spec, app handler registration and sender checks. Typed request, reply and durable draft acknowledgement cover last-window quit. Added focused bridge checks. | 301, 430–439, 451, 978–990, 1073 | None. The two preload calls have explicit IPC channel names. |
| N3 | S1 commits local and remote permission changes only after SDK acknowledgement under the edit fence. Test rejected local changes. | 752, 1061 | None. |
| N4 | Sync submission only after input acceptance. An intervening crash leaves the result unknown and preserves the draft. | 31, 279, 592, 1067 | None. |
| N5 | P1 validates the positive safe integer bound. S2 and Q0 own probe 2 choices and must revise the literal, default and tests if 3570000 fails. | 28, 418, 451, 532, 796, 817, 1065 | None. |

## Overlap check

Passed on the saved plan. Expanded the 36 Write lists and LAST’s 12 deletions and 20 edits, normalized roots and extensions, then compared paths by wave and checked dependency order. **37 implementation batches, 16 waves, 274 distinct paths, 43 repeated across waves, zero same-wave overlaps and zero dependency-order violations** (plan lines 461–486, 1251–1252). E0 scratch and PR text are excluded.

Waves 1–5 stay in worker-protocol, worker-runtime, worker-host, remote-machines and machines-ui except the agreed C0 contracts, tests and chat-types barrel. S1 adds two paths in wave 6 and Q2 adds four in wave 12. No wave changes.
