# Plan review remediation · TASK_2026_2589_2d61

Checked against worktree 9230758ad2 and decisions 35–37. References are inclusive lines in the revised implementation-plan.md. The source groups at 305–325 identify the inspected files. This is a planning revision. No experiments, product changes, builds, visual runs or real-machine checks were performed here.

| Finding | Change | Plan line |
|---|---|---|
| B1 | Both new RPCs explicitly HOST_ONLY. T1 and Q0 own the exhaustive policy registry, registry test, CLI partition and secrets fixture. Check browser gate. CLI excludes machines:chat and serves local config through the existing config group. | 320–324, 694–707, 798–812 |
| B2 | Prevent last primary window close on Linux and Windows before renderer destruction. Single-flight quit covers tray, menu and relaunch. Back up drafts, use native fallback and restore visible window on cancel. Forced session end stops nothing. | 295–303, 401–436, 959–972, 1055 |
| S1 | Four allowlisted file keys, defaults, generic versus typed writes and main-process read. Use setMany for the wait pair. Q1 depends on merged Q0. | 401–436, 798–812, 929–942 |
| S2 | Complete cancellable engine contract with answer, policy, late ID, terminal, background and wake. R4 owns runtime type, S1 exports SDK equivalent before S2. H adapter validates the seam. | 331–363, 637–649, 724–737, 768–796 |
| S3 | An admitted wake always runs and counts, including over capacity. Cycle keys suppress duplicates. Limit-one A sleeping, B running, A wakes. | 282, 361, 564–577, 843–855, 1042 |
| S4 | Authorized unknown lookup syncs a NOT_FOUND refusal under the admission mutex. Late call respects tombstone across restart. Reverse race returns prior claim. Restore draft only after proof. | 171–174, 280, 564–577, 594–607, 1049 |
| S5 | P1 tracks release sources, log, saved cursor, pinned checksums and test reader. R1, H2, V1 and Z use that corpus without ignored scratch or git access in CI. Verified tag electron-v2.1.4 resolves to 640c96bb0f. | 11, 506–519, 550–562, 679–692, 843–855, 1019–1031 |
| S6 | A4 follows A3 and A5. Typed bindings for the four hosts. Remote transcript omits the local inline tool-call permission host. | 365–399, 871–898, 944–957 |
| S7 | Assign M barrel to M1, B to D1, S to S1/S2/Q0. Plain factories avoid new DI tokens. M2 owns Electron composition, H1 endpoint reader, Q1 dialog service, A6 compact rail. | 361–363, 609–621, 665–677, 709–737, 753–781, 798–812, 900–912, 929–942 |
| S8 | A9 owns state banner, ordered blockers, reconnect, re-pair, watch-only, old worker text and FULL link. I3 owns limit control and proof. | 974–1002, 1042, 1048–1052 |
| S9 | Mode change accepts Ref or Session and Live.revision. Distinguish admission, live query, connection and owner generations. Test pre-ID Ask to Full Auto with pending card. | 168–173, 202, 637–649, 944–957, 1043 |
| S10 | Add remote attention identity and source, route before workspace switching and cover cross-project bell actions. | 395–399, 914–927 |
| S11 | A1 audits every caller with fake remote tab. A1b owns remaining root effects before integration. Confirmed artifact reload by tab ID and Git visibility on absent session ID. | 323–324, 814–827, 857–869, 1058–1066 |
| M1 | Distributive omission preserves request variants. Main supplies controller identity. Reject caller ID and bind attempts. | 251–253, 262, 694–707, 753–766 |
| M2 | Project actor mine and safe display name per recipient, including replay. Peer controller UUID remains private. | 115–140, 204, 594–607, 853 |
| M3 | V1 scans journal, receipts, endpoint and logs with unique prompt, token and admin-proof sentinels. | 843–855 |
| M4 | Assign fixed message, pre-ID, socket/request, engine, hook and v1 deadlines to A4, H2/A5, R3, S2 and V1. | 283, 1060 |
| M5 | LAST owns named v2.1.5 PR notes section and worker guide, with both upgrade orders and read/Stop limitation. | 1197, 1224–1235 |
| M6 | E0.4 gates P1, E0.5 gates R2, E0.1 and 3 gate S1 and E0.2 gates S2. Only Z waits for all evidence. | 21–40, 444–469 |
| M7 | A8 writes the seeded Electron Playwright scenario with a fake worker. Coordinator verifies real rendering in both themes. | 1004–1017, 1062 |
| M8 | Separate worktrees, same-lane queues, wave edit freezes and serial checks. Expanded all 37 implementation write sets, including LAST. 268 paths, 43 repeated across waves, zero same-wave overlaps. | 438–504 |
| Minor 1 | Point to literal in transcribe-approved.ts:26–27 and retain wrapper as caller. | 1066, 1143 |
| Minor 2 | TabState.target optional for existing literals. Validate restored owners and quarantine malformed new records. | 709–722 |
| Minor 3 | Split after C1 into dormant engine/host PR and full candidate PR. Four PRs total. | 1190–1197 |
| Minor 4 | S1 replaces premature permission assignment at session-control.service:798 for remote work. | 289, 724–737 |
| Review §3 | M tests may use R. Only H hosts full-stack tests. Repeat source anchoring after the three incoming merges. | 325, 843–855 |
| Review §5 | Each batch gets typed excerpt, exact writes, ranged reads, ownership, dependency, checks and pass conditions. Admin address, leases, exit messages and component bindings have shared TypeScript definitions. Move tests divided among A4–A7 and A9, aggregated in A8. | 327–442, 506–1031, 1224–1235 |
| S-A | Decision 36 supersedes pending alternatives. No updated Machines session driver or two-view tests. Open in chat for updated workers. Preserve legacy screens for run A1, then remove after real gates and before release. Correct 3.13, 5.2, 5.5, 10.4. | 3, 113, 267, 974–987, 1044–1047, 1053, 1213–1235 |
| S-B | Pre-barrier C0, M0 and I2. Defer registry and T root export because incoming branch diff also touches libs/shared/src/index.ts. | 325, 454–460, 579–592, 623–635, 651–663, 694–707 |
| S-C | Page by default. Only measured real items above 1 MiB justify Part. Retain visible size failure and cursor safety. | 21–40, 200 |
| S-D | Single Q0 owns waits, settings and both former registration and UI tasks. | 446, 798–812 |
| S-E | Probe-dependent handoff table gives exact failure changes. Interim evidence applied for 1, 3 and 5. Probes 2 and 4 remain external. | 21–40, 1237–1242 |
| Decision 37 | Codex and Gemini implement, Claude reviews. | 3, 438–450 |
| E0 evidence | Require edit fencing, pinned subagent Ask, applied effort checks, synced launch intent, named process containment, recovery and merged-stack repeats before activation. | 23–31, 334–361, 564–577, 637–649, 679–692, 724–737, 768–796, 843–855, 1019–1031, 1239–1241 |
