# Evidence update · TASK_2026_2589_2d61

Line numbers refer to the revised implementation-plan.md. Decisions 43–49 govern this update. The one-hour result was pending in the supplied evidence.

| Item | Change | Plan lines | Deviation or reason |
|---|---|---|---|
| D1 | Q2 owns A/../index and exports the handler before app.config registers it. | 507, 1009, 1017 | None. |
| D2 | Scope check on Linux. Windows uses successful closeJob or durable assignment and old worker death. Close error yields unknown. | 391, 899, 1102 | None. No native change. |
| D3 | A failed process sync still sends interrupt and abort, then returns unknown. Gate 2 and the warning include a child started after the last record before a worker crash, even without detachment. | 318, 391, 779, 899, 1102, 1288–1289 | None. The decision remains with the user. |
| D4 | V1 tests the outcome chosen at Gate 2. | 899 | None. |
| 44 · history | Whole-event pages for profile 2 baseline and snapshot. Bind to socket, grant, request and watermark. Require complete validation before view or cursor advancement. P1 freezes the types, P2 assembles, R3/H2 emit, M1 applies and V1 tests. | 18, 23, 30, 35–50, 172–173, 211, 550–554, 580–584, 643–647, 662, 690, 730–734, 899, 1098 | No byte fragments. Chose 1 MiB per frame, 16 MiB per history, 256 pages, two concurrent histories per socket and 30 s to bound memory and incomplete transfers. A single oversized event fails visibly. |
| 45 · rollback and defect 2 | Sync the legacy projection first for visible records, then canonical with mapping. Hidden records use canonical alone. R2 syncs durable decisions first. R4 connects both before publication. Reimport a verified legacy suffix after a crash or rollback. Exercise writes under 2.1.4 and upgrade again. | 284–289, 590–599, 616, 690, 899, 1098, 1288 | Legacy-first keeps the released file authoritative for its next sequence. An old binary’s own unsynced writes remain outside the updated worker guarantee. |
| 46 · detached cursor | M1 separates received and applied progress across automatic and explicit attaches. I2 opens offline and checks complete catch-up without Refresh. V1 repeats on both profiles. | 653–662, 696–704, 899, 1096 | None. |
| 49 · larger client receive limit | P2 and M1 accept up to 8 MiB only for authenticated v1 history. Retain 1 MiB for worker ingress, pre-authentication and ordinary messages. | 45, 280, 304, 574–584, 653–662, 799, 808, 899, 1098 | 8 MiB exceeds five times the measured 1,509,327-byte frame. M/machines-service:216–262 sends hello then closes without auth, so its socket at 227 stays at 1 MiB. |
| 49 · old app | H2 sends the newest whole renderable suffix fitting 1 MiB including one text notice. Preserve original sequence, epoch, mark and saved cursor. | 282, 599, 724–734, 899, 1098 | The notice is one text_delta inside the existing history array with message boundaries. P/frames:115–148,292–295 allow it. I/utils/remote-transcript:60–100 needs message_start. A separate log record would consume a sequence. |
| 47 · hook evidence | Check the selected CLI before startup, set onFailure to block only on supported versions, correct both timeout comments and keep Ptah’s deadline and margin. S2, C1 and V1 exercise exception and timeout paths. Q0 gates 3570000 on the long holds. | 16, 23, 28, 313, 439, 472, 814–825, 840, 856, 899, 1076, 1094 | No inferred minimum version. Only 2.1.329 and 2.1.355 were tested. The 60000 ms check passed. |
| P1 fixture | Identify annotated tag object 640c96bb0f and commit d9fb6240df. Use frozen-v1.json once when preparing tracked sanitized inputs. CI reads only committed files. | 544–554, 899 | None. |
| Dependencies and proof | Update the critical path, R3, I2, H2 and V1 dependencies, scoped tests and release evidence. | 484, 637, 696, 724, 891–899, 1076, 1094–1102 | Existing write sets cover the changes except the Q2 barrel. |

## Overlap and dependency check

Passed on the saved plan. Expanded the 36 batch write lists plus LAST’s deletion and edit lists, normalized roots, extensions and parent paths, then compared writers by wave and checked dependency order (484–507, 1280–1281). **37 implementation batches, 16 waves, 275 distinct paths, 43 shared across waves, zero same-wave collisions and zero dependency-order violations.** E0 scratch and PR text are excluded.

Waves 1–5 stay inside worker-protocol, worker-runtime, worker-host, remote-machines and machines-ui except the agreed C0 contracts, tests and chat-types barrel. Q2 adds the chat barrel in wave 12. No product checks or experiment reruns were performed.
