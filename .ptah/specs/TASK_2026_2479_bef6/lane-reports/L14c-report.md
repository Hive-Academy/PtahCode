# L14c review fixes

All six findings confirmed against the worktree. None disputed. Changes are confined to the named files and their specs. No changes to Claude behavior, provider routing or plan windows. Used local TypeScript advanced types and Angular frontend patterns guidance. The UI/UX skill is available. No visual surface changed.

## Findings and focused Jest evidence

| Finding | Confirmed behavior and fix | Regression evidence |
| --- | --- | --- |
| F2 | The expected registry ended at Claude and the refusal loop skipped API. Assert the exact ordered suffix Claude then Codex API, and exercise named account refusal before spawn on both transports. | agent-spawn-accounts 61 passed, including two API cases |
| F4 | The effort fallback refused API requests. Share the Codex switch branch. | assemble-gate 13 passed, including allowlist for high and mapping for max |
| F5 | Restoring malformed API policy omitted network denial. Restore plan with deny for both Codex CLIs. | session-metadata-store 214 passed, including API and existing Claude behavior |
| F7 | API cost estimation returned null, resume skipped the rollout and binding lost the replaced thread. Share the existing cost calculation, last-request rollout lookup and fallback replacement logic. | lane-stats.adapters 14 passed. Two API runtime cases check rollout at 150k and replacement plus budget merge. |
| F10 | The spawn alias lost API identity in refusals. Pass the original CLI and saved rows directly. Apply the Codex parent ceiling, resume network denial and legacy fallback inside the resolver. | Three direct resolver cases for API spawn, resume and legacy fallback. The environment spec checks the refusal CLI alongside independent saved defaults. |
| F11 | Missing usage reasons skipped API. Empty API rows survived merge and read-back. Count API reasons, delete only the cleared CLI row and expect absence in the renderer. | One runtime case checks missing usage, provider identity and no subscription account reference. cli-lane-defaults-config 4 passed, providers-lane-default-operations 1 passed. |

Runtime total for F7, F10 and F11 together was 198 passed across lane-resume-gate, lane-session-binding, cli-lane-policy-resolver, agent-spawn-environment.service and lane-completion-outcome. Overall 505 passed in 11 suites across seven projects, run serially by path with coverage off. The initial RPC test fixture used a pair unsupported by its Ptah capabilities stub. The rerun passed with the existing supported auto-edit and allow pair, preserving the stale legacy value independently.

## Repository audit

Searched for strict equality, inequality and case labels with the Codex literal, including both quote styles. Narrowed capped results by folder and excluded specs for a second production pass. Outside the write set, follow up on these matches.

- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-response-formatter.ts:1998` omits the native sandbox and approvals description for API lanes.
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-lane-default-cell.component.ts:590` gives API users the generic full-auto warning instead of the Codex full-access sandbox warning. Line 368 describes the linked subscription sandbox setting and should stay specific to that row.
- Development harnesses `scripts/dev/check-past-outcomes-live.mjs:52` and `scripts/dev/seed-lane-outcomes.mjs:116` map only codex to the openai family when passed lane IDs.

Intentional distinctions include subscription token refresh in boot-heavy-services.ts:423, adapter selection and positioning in cli-detection.service.ts and cli-matrix-rows.ts, legacy provider migration in agent-process-manager.service.ts, and separate ownership in lane-owner.resolver.ts. Kept lane-completion-outcome.ts accountRef subscription-only because it reads a ChatGPT account admission. API spend attribution stays with the existing manager. Native subagent types, provider IDs, harness targets, usage sources and plan buckets are separate discriminators.

## Verification

- Corrected total from the individual suite counts is 61 + 214 + 14 + 198 + 13 + 4 + 1 = 505. Reruns counted once.
- ESLint on all 21 files exited 0 with five warnings on existing code. Two max-lines warnings, two non-null assertions and one preserve-caught-error. Rechecked both adjusted specs with no errors.
- Ptah diagnostics were clean for lane-routing and agent-sdk. The 1024 MB compiler cap blocked runtime, RPC and vscode-lm-tools diagnostics. Separate serial project spec tsc checks passed for all three.
- Ptah caught an optional readBack call in the new core spec. Fixed with optional invocation and retained the assertion that the promise resolves true. Final frontend project spec tsc reported no errors in changed files. Core reported 117 and chat 373 errors in other files. These projects overlap. No template edits, live services or credential access.

### Other TypeScript errors

Grouped by file, code and line across both frontend checks, with repeated locations collapsed.

- `libs/frontend/chat/src/lib/components/atoms/resize-handle.component.spec.ts` TS2352 L7
- `libs/frontend/chat/src/lib/components/molecules/agent-card/agent-card-truncation.spec.ts` TS2352 L138, 142 / TS2345 L156, 175
- `libs/frontend/chat/src/lib/components/molecules/compact-session/compact-lane-rows.spec.ts` TS2345 L118
- `libs/frontend/chat/src/lib/components/molecules/compact-session/compact-session-card.component.spec.ts` TS2322 L730, 861, 1703 / TS2352 L851
- `libs/frontend/chat/src/lib/components/organisms/execution/execution-node.rail-chrome.spec.ts` TS2352 L76
- `libs/frontend/chat/src/lib/components/organisms/execution/execution-node.send-message.spec.ts` TS2352 L72
- `libs/frontend/chat/src/lib/components/organisms/execution/send-message-chip.component.spec.ts` TS2352 L7, 20, 116
- `libs/frontend/chat/src/lib/components/organisms/execution/workflow-card.component.spec.ts` TS2352 L11
- `libs/frontend/chat/src/lib/components/organisms/native-codex-control-reason.spec.ts` TS2769 L5
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts` TS2345 L261 / TS2353 L575
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-inspector.component.spec.ts` TS2322 L116
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts` TS2531 L569
- `libs/frontend/chat/src/lib/components/organisms/subagent-lane/subagent-lane.component.spec.ts` TS2345 L61
- `libs/frontend/chat/src/lib/components/organisms/transcript/chat-transcript.ptah-ui.spec.ts` TS2724 L8 / TS7006 L185, 389
- `libs/frontend/chat/src/lib/components/organisms/transcript/lane-thread-row.component.spec.ts` TS2322 L103, 117
- `libs/frontend/chat/src/lib/components/organisms/transcript/lane-thread.spec.ts` TS2322 L6, 9, 20, 34, 51, 89
- `libs/frontend/chat/src/lib/components/organisms/transcript/lane-transcript-messages.spec.ts` TS2322 L72
- `libs/frontend/chat/src/lib/components/organisms/transcript/transcript-prepend-anchor.directive.spec.ts` TS2339 L154, 155, 156
- `libs/frontend/chat/src/lib/components/organisms/transcript/transcript-turns.inbound-peer.spec.ts` TS2322 L162
- `libs/frontend/chat/src/lib/components/templates/app-shell.previous-sessions.spec.ts` TS2339 L492
- `libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts` TS2554 L301 / TS2339 L1682, 1685, 1784, 2935, 2944, 2956 / TS7006 L1685 / TS2352 L2650, 2924, 2925, 2930 / TS2345 L2662, 2663, 2682, 2683, 2974 / TS2445 L2935, 2944, 2956, 2967 / TS2341 L3430, 3459, 3481, 3497, 3513, 3529
- `libs/frontend/chat/src/lib/services/agent-follow-up-queue.service.spec.ts` TS2345 L108, 123, 133
- `libs/frontend/chat/src/lib/services/agent-monitor-tree-builder.cap-fold.spec.ts` TS2352 L182
- `libs/frontend/chat/src/lib/services/agent-monitor-tree-builder.service.spec.ts` TS2345 L149 / TS2352 L612, 627
- `libs/frontend/chat/src/lib/services/agent-session-adoption.service.spec.ts` TS2345 L338, 343
- `libs/frontend/chat/src/lib/services/chat-attention-source.service.spec.ts` TS2769 L436, 455, 472
- `libs/frontend/chat/src/lib/services/chat-message-handler.service.spec.ts` TS2353 L156 / TS2339 L1008
- `libs/frontend/chat/src/lib/services/chat-store/chat-lifecycle.service.spec.ts` TS2322 L111, 313, 332, 345, 361, 379, 395, 473, 480, 499
- `libs/frontend/chat/src/lib/services/chat-store/compaction-lifecycle.service.spec.ts` TS2322 L280, 281, 294, 295, 313, 314, 318, 319, 361, 362, 378, 380, 395, 436, 437, 613, 619, 652, 657, 696, 702, 747, 752, 784, 789, 816, 821, 871, 900, 924, 957, 969, 983, 984, 1050, 1069, 1085, 1110, 1134, 1159, 1193, 1223, 1226, 1244, 1259, 1274, 1275, 1303, 1304, 1348, 1376, 1390, 1423, 1473, 1484, 1647, 1671, 1672, 1700, 1701 / TS2345 L1255, 1286, 1327, 1662, 1677, 1689
- `libs/frontend/chat/src/lib/services/chat-store/completion-handler.service.spec.ts` TS2322 L108, 120, 121, 139, 154, 190, 205, 235, 236, 255, 265
- `libs/frontend/chat/src/lib/services/chat-store/conversation.service.spec.ts` TS2322 L101, 231, 247, 248, 267, 268, 282, 283, 300, 301, 322, 323, 350, 351, 370, 371, 393, 394, 419, 445, 476, 500, 517, 537, 566, 594, 619, 620, 625, 626, 759 / TS2353 L121 / TS2345 L658, 714, 735, 767, 790, 794, 833, 837
- `libs/frontend/chat/src/lib/services/chat-store/message-dispatch.service.spec.ts` TS2322 L384, 444, 485, 517, 565, 576, 590, 602, 622, 637, 667, 687, 688, 716, 808
- `libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.admission.spec.ts` TS2352 L218, 406
- `libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.native-recovery.spec.ts` TS2322 L62 / TS2345 L91, 98 / TS2769 L185
- `libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.older-page.spec.ts` TS2353 L350
- `libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.service.spec.ts` TS2352 L168, 524
- `libs/frontend/chat/src/lib/services/chat-store/session-liveness-reconciler.service.spec.ts` TS2322 L370
- `libs/frontend/chat/src/lib/services/chat-store/session-loader.service.spec.ts` TS2352 L111, 3525, 3542, 3583, 3792, 3929, 4138, 4146, 4225, 4298, 4340, 4494, 4513, 5079 / TS2322 L1448, 1473, 1488, 1505, 1512, 1522, 1523, 1531, 1747, 1770, 1806, 4639, 4680, 4742, 4853, 4865, 4943, 4988 / TS2353 L2546 / TS2349 L4606, 4656, 4933, 4966 / TS2790 L5175
- `libs/frontend/chat/src/lib/services/chat-store/turn-end-handler.background.spec.ts` TS2353 L140
- `libs/frontend/chat/src/lib/services/chat-store/turn-end-handler.service.spec.ts` TS2322 L280, 291, 304, 305, 410, 411, 478, 504, 527, 559, 569, 615, 620 / TS2353 L472
- `libs/frontend/chat/src/lib/services/display-window/display-window-wire.spec.ts` TS2352 L28
- `libs/frontend/chat/src/lib/services/harness-chat-proposal.store.spec.ts` TS2741 L361, 362
- `libs/frontend/chat/src/lib/services/message-sender.session-identity.spec.ts` TS2352 L28
- `libs/frontend/chat/src/lib/services/session-git-scope/chat-git-session-scope.source.spec.ts` TS2322 L105, 131, 142
- `libs/frontend/chat/src/lib/services/session-inspector/session-inspector.store.spec.ts` TS2322 L39
- `libs/frontend/chat/src/lib/services/stream-presentation-store.service.spec.ts` TS2352 L170
- `libs/frontend/chat/src/lib/services/vitals/recent-workspaces.store.spec.ts` TS2345 L111
- `libs/frontend/chat/src/lib/services/workspace-coordinator.service.spec.ts` TS2352 L215 / TS2345 L397, 421 / TS2322 L679, 680, 681, 682, 701, 702, 703, 704, 706, 725
- `libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access-pairing-panel.component.spec.ts` TS2322 L55
- `libs/frontend/chat/src/lib/settings/output-style/output-style-editor.component.spec.ts` TS2322 L119, 445 / TS18047 L285, 311, 320, 339, 788, 790 / TS2339 L311 / TS2531 L790
- `libs/frontend/chat/src/lib/settings/pro-features/system-prompt-drawer.component.spec.ts` TS2322 L656
- `libs/frontend/chat/src/lib/settings/providers/accounts/account-presentation.spec.ts` TS2741 L63, 73, 74, 75
- `libs/frontend/chat/src/lib/settings/providers/accounts/ambient-account-row.component.spec.ts` TS2345 L19, 105, 117 / TS2741 L32, 37
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/models-tiers-tab.component.spec.ts` TS2345 L117
- `libs/frontend/chat/src/lib/settings/providers/decision-model-row.component.spec.ts` TS2743 L46
- `libs/frontend/chat/src/lib/settings/providers/main-agent-reassign-popover.component.spec.ts` TS2741 L1578
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.eligibility.spec.ts` TS2345 L119
- `libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.spec.ts` TS2339 L444 / TS2352 L544
- `libs/frontend/chat/src/lib/settings/ptah-ai/claude-lane-account-cell.component.spec.ts` TS2741 L59, 217
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-lane-default-cell.component.spec.ts` TS2322 L112, 136
- `libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.spec.ts` TS2345 L170, 187, 217
- `libs/frontend/chat/src/lib/settings/ptah-ai/go-vet-consent-config.component.spec.ts` TS2352 L56
- `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.component.spec.ts` TS2353 L54, 76
- `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.visual.component.spec.ts` TS2353 L49, 71
- `libs/frontend/core/src/lib/services/auth-state.service.spec.ts` TS2322 L225, 596, 1870, 1889 / TS2345 L1667
- `libs/frontend/core/src/lib/services/autopilot-state.service.spec.ts` TS2322 L170
- `libs/frontend/core/src/lib/services/codex-readiness.service.spec.ts` TS2345 L47, 80, 87, 100
- `libs/frontend/core/src/lib/services/effort-state.service.spec.ts` TS2345 L63
- `libs/frontend/core/src/lib/services/electron-layout.service.spec.ts` TS2345 L177, 1197, 1262, 1618, 1714, 1924, 1971, 2012, 2106, 2162, 2866, 2923, 2952, 2984 / TS2339 L184, 185, 967, 970, 1006, 1009, 1089, 1130, 1200, 1204, 1525, 1535, 1536, 1544, 1550, 1564, 1583, 1644, 1648, 1857, 1860, 1935, 1973, 1977, 2014, 2017, 2056, 2059, 2074, 2078, 2108, 2133, 2164, 2198, 2201, 2489, 2517, 2573 / TS2322 L998, 1809, 1873, 2479 / TS2349 L2498, 2524, 2553, 2577, 2600, 2623, 2654, 2655, 2691, 2874, 2883, 2895, 2925, 2955, 2988
- `libs/frontend/core/src/lib/services/llm-provider-state.service.spec.ts` TS2322 L164, 226
- `libs/frontend/core/src/lib/services/message-router.service.spec.ts` TS2339 L946, 947, 959, 960, 963, 971, 980, 987, 988, 989
- `libs/frontend/core/src/lib/services/model-state.service.spec.ts` TS2322 L191, 353 / TS2345 L731
- `libs/frontend/core/src/lib/services/plan-limits.store.spec.ts` TS2554 L470 / TS2542 L600
- `libs/frontend/core/src/lib/services/providers-commit.service.spec.ts` TS2345 L179
- `libs/frontend/core/src/lib/services/ptah-cli-state.service.spec.ts` TS2322 L259
- `libs/frontend/core/src/testing/mock-message-router.spec.ts` TS2339 L23, 38, 41, 51, 52
- `libs/frontend/core/src/testing/mock-rpc-service.ts` TS2352 L54, 60, 66, 69
- `libs/shared/src/lib/types/capability-id-codec.ts` TS2737 L289, 290
- `libs/shared/src/lib/types/messages/attention-identity.ts` TS2737 L20, 22, 24
- `libs/worker-protocol/src/lib/pairing-code.ts` TS2737 L55, 57, 61
