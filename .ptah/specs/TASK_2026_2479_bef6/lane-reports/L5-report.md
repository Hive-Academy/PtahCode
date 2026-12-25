# L5 Codex API consumers

Implemented all six records. No Claude row or Claude runtime changes. Detection and SYSTEM_CLI_TYPES determine membership. Row metadata supplies the label, API provider, shared model and effort keys. The pair is grouped before saved order and installation groups apply. The lanes can be disabled independently. The API lane uses the Codex CLI catalog, falling back to its own detected CLI catalog if only that lane reports models. No credential lookup was added.

The install guide requires Codex CLI 0.177.3 or newer and a saved OpenAI API key in Settings > Providers > Codex (API). The Codex mark and permission warning carry over.

## Changed TypeScript files

- `libs/backend/rpc-handlers/src/lib/services/cli-model-list.service.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-permission-notes.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-orchestration-matrix.component.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.ts`
- `libs/frontend/chat-ui/src/lib/atoms/agent-avatar/agent-marks.ts`
- `libs/frontend/tasks-ui/src/lib/services/task-agent-discovery.service.ts`
- `libs/backend/rpc-handlers/src/lib/services/cli-model-list.service.spec.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-permission-notes.spec.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-orchestration-matrix.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.spec.ts`
- `libs/frontend/chat-ui/src/lib/atoms/agent-avatar/agent-marks.spec.ts`
- `libs/frontend/tasks-ui/src/lib/services/task-agent-discovery.service.spec.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-orchestration-matrix.writes.spec.ts`

The two matrix specs also needed missing defaults and timeout fields in fixtures. The invalid host error test explicitly expects the type error for its malformed response.

## Focused verification

All 180 Jest tests passed across seven suites using each project's jest.config.ts with --runInBand --coverage=false --runTestsByPath. Includes the matrix writes suite and the rendered setup popover.

| Project | Suites | Passed | External errors from tsc --noEmit on tsconfig.spec.json |
| --- | ---: | ---: | ---: |
| rpc-handlers | 1 | 18 | 1 |
| chat | 4 | 136 | 386 |
| chat-ui | 1 | 16 | 21 |
| tasks-ui | 1 | 10 | 13 |

ESLint exited 0 on all 13 files with 12 warnings for non-null assertions and file length. Nx module boundaries skipped because the project graph was uncached. All four project type checks exited 2 with no errors in the write set. The supplemental ptah_get_diagnostics check exceeded its 1024 MB limit.

## Handoff and unverified work

- The matrix has no per-row sandbox field. It retains the shared codexSandboxMode setting outside the matrix. The edit handler accepts either Codex lane. The existing shortcut in lanes-table-detail.component.html L211 is gated to codex and emits codexSettings directly. That template is outside L5. Coordinator to review shortcut parity and verify effective sandbox behavior with L6.
- Coordinator owns the Electron visual check per D42. Live detection, saved key, sandbox execution and host integration were not tested here.
- Missing codex-api entries outside L5 include lane-model-listing.adapter.spec.ts L40, session-stats-source.ts L66 and cli-model-effort-popover.component.spec.ts L50. The first backend check also saw lane-spawn-policy.ts L133 TS2366, which cleared on rerun.
- Skills available and used were typescript-advanced-types, angular-developer, angular-frontend-patterns and ui-ux-designer. Reused the existing matrix design.

## Remaining project type errors by file, code and line

### libs/backend/rpc-handlers

- `libs/backend/rpc-handlers/src/lib/services/lane-model-listing.adapter.spec.ts` TS2741 L40

### libs/frontend/chat

- `libs/frontend/chat/src/lib/components/atoms/resize-handle.component.spec.ts` TS2352 L7
- `libs/frontend/chat/src/lib/components/molecules/agent-card/agent-card-truncation.spec.ts` TS2352 L138, 142 / TS2345 L156, 175
- `libs/frontend/chat/src/lib/components/molecules/compact-session/compact-lane-rows.spec.ts` TS2345 L118
- `libs/frontend/chat/src/lib/components/molecules/compact-session/compact-session-card.component.spec.ts` TS2322 L730, 730, 861, 1703 / TS2352 L851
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
- `libs/frontend/chat/src/lib/services/chat-store/session-loader.service.spec.ts` TS2352 L111, 3525, 3542, 3583, 3792, 3929, 4138, 4146, 4225, 4298, 4340, 4494, 4513, 5079 / TS2322 L1448, 1448, 1473, 1488, 1505, 1512, 1522, 1523, 1531, 1747, 1770, 1806, 4639, 4680, 4742, 4853, 4865, 4943, 4988 / TS2353 L2546 / TS2349 L4606, 4656, 4933, 4966 / TS2790 L5175
- `libs/frontend/chat/src/lib/services/chat-store/session-stats-aggregator.service.spec.ts` TS2322 L149, 176, 520
- `libs/frontend/chat/src/lib/services/chat-store/turn-end-handler.background.spec.ts` TS2353 L140
- `libs/frontend/chat/src/lib/services/chat-store/turn-end-handler.service.spec.ts` TS2322 L280, 291, 304, 305, 410, 411, 478, 504, 527, 559, 569, 615, 620 / TS2353 L472
- `libs/frontend/chat/src/lib/services/display-window/display-window-wire.spec.ts` TS2352 L28
- `libs/frontend/chat/src/lib/services/harness-chat-proposal.store.spec.ts` TS2741 L361, 362
- `libs/frontend/chat/src/lib/services/message-sender.session-identity.spec.ts` TS2352 L28
- `libs/frontend/chat/src/lib/services/session-git-scope/chat-git-session-scope.source.spec.ts` TS2322 L105, 131, 131, 142, 142
- `libs/frontend/chat/src/lib/services/session-inspector/session-inspector.store.spec.ts` TS2322 L39
- `libs/frontend/chat/src/lib/services/session-stats/session-stats-source.spec.ts` TS2352 L127
- `libs/frontend/chat/src/lib/services/session-stats/session-stats-source.ts` TS2741 L66
- `libs/frontend/chat/src/lib/services/stream-presentation-store.service.spec.ts` TS2352 L170
- `libs/frontend/chat/src/lib/services/vitals/recent-workspaces.store.spec.ts` TS2345 L111
- `libs/frontend/chat/src/lib/services/workspace-coordinator.service.spec.ts` TS2352 L215 / TS2345 L397, 421 / TS2322 L679, 679, 680, 680, 681, 682, 682, 701, 701, 702, 702, 703, 704, 704, 706, 706, 725, 725
- `libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access-pairing-panel.component.spec.ts` TS2322 L55
- `libs/frontend/chat/src/lib/settings/output-style/output-style-editor.component.spec.ts` TS2322 L119, 445 / TS18047 L285, 311, 320, 339, 788, 790 / TS2339 L311 / TS2531 L790
- `libs/frontend/chat/src/lib/settings/pro-features/system-prompt-drawer.component.spec.ts` TS2322 L656
- `libs/frontend/chat/src/lib/settings/providers/accounts/account-presentation.spec.ts` TS2741 L63, 73, 74, 75
- `libs/frontend/chat/src/lib/settings/providers/accounts/ambient-account-row.component.spec.ts` TS2345 L19, 105, 117 / TS2741 L32, 37
- `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.spec.ts` TS4111 L819
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/models-tiers-tab.component.spec.ts` TS2345 L117
- `libs/frontend/chat/src/lib/settings/providers/decision-model-row.component.spec.ts` TS2743 L46
- `libs/frontend/chat/src/lib/settings/providers/main-agent-reassign-popover.component.spec.ts` TS2741 L1578
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.eligibility.spec.ts` TS2345 L119
- `libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.spec.ts` TS2339 L444 / TS2352 L544
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts` TS4111 L2179 / TS2322 L2203, 2301, 2387
- `libs/frontend/chat/src/lib/settings/ptah-ai/claude-lane-account-cell.component.spec.ts` TS2741 L59, 217
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-lane-default-cell.component.spec.ts` TS2322 L112, 136
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-model-effort-popover.component.spec.ts` TS2741 L50 / TS2322 L67, 87
- `libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.spec.ts` TS2345 L170, 187, 217
- `libs/frontend/chat/src/lib/settings/ptah-ai/go-vet-consent-config.component.spec.ts` TS2352 L56
- `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.component.spec.ts` TS2353 L54, 76
- `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.visual.component.spec.ts` TS2353 L49, 71
- `libs/frontend/core/src/testing/mock-rpc-service.ts` TS2352 L54, 60, 66, 69
- `libs/shared/src/lib/types/capability-id-codec.ts` TS2737 L289, 290
- `libs/shared/src/lib/types/messages/attention-identity.ts` TS2737 L20, 22, 24, 24, 24
- `libs/worker-protocol/src/lib/pairing-code.ts` TS2737 L55, 57, 61

### libs/frontend/chat-ui

- `libs/frontend/chat-ui/src/lib/atoms/agent-avatar/agent-avatar.component.spec.ts` TS1501 L171, 174
- `libs/frontend/chat-ui/src/lib/atoms/streaming-quotes.component.spec.ts` TS2339 L23
- `libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-session-activity.component.spec.ts` TS2322 L1457, 1493
- `libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-session-metrics.spec.ts` TS2820 L60
- `libs/frontend/chat-ui/src/lib/molecules/setup-plugins/skill-sh-browser.component.spec.ts` TS2345 L117
- `libs/frontend/chat-ui/src/lib/molecules/thinking-block.component.spec.ts` TS2352 L53
- `libs/frontend/chat-ui/src/lib/molecules/tool-execution/tool-output-display.component.spec.ts` TS2352 L661
- `libs/frontend/chat-ui/src/lib/organisms/display-panel/display-file-viewer.component.spec.ts` TS2347 L427
- `libs/frontend/core/src/testing/mock-rpc-service.ts` TS2352 L54, 60, 66, 69
- `libs/shared/src/lib/types/capability-id-codec.ts` TS2737 L289, 290
- `libs/shared/src/lib/types/messages/attention-identity.ts` TS2737 L20, 22, 24, 24, 24

### libs/frontend/tasks-ui

- `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.spec.ts` TS2347 L142 / TS2345 L988
- `libs/frontend/tasks-ui/src/lib/components/board/task-list.component.spec.ts` TS2352 L43
- `libs/frontend/tasks-ui/src/lib/components/tasks-view.component.spec.ts` TS2322 L87
- `libs/frontend/tasks-ui/src/lib/services/task-views.service.spec.ts` TS2741 L84
- `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts` TS2741 L80
- `libs/shared/src/lib/types/capability-id-codec.ts` TS2737 L289, 290
- `libs/shared/src/lib/types/messages/attention-identity.ts` TS2737 L20, 22, 24, 24, 24
