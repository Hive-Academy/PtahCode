# L5b Codex API consumers

Restored codex-api runs retain their lane ID and use the Codex product label when no display name exists. Added regression coverage. Both Codex lanes now show the same Codex settings shortcut under the existing credentialAction guard and emit codexSettings. No component TypeScript, Claude behavior or other lane behavior changed.

## Files changed

- `libs/backend/rpc-handlers/src/lib/services/lane-model-listing.adapter.spec.ts`
- `libs/frontend/chat/src/lib/services/session-stats/session-stats-source.ts`
- `libs/frontend/chat/src/lib/services/session-stats/session-stats-source.spec.ts`
- `libs/frontend/chat/src/lib/services/chat-store/session-stats-aggregator.service.spec.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-model-effort-popover.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table-detail.component.html`

No extra source files. Updated model catalogue fixtures, supplied required matrix row defaults, narrowed context source literals and preserved the intentionally malformed cache fixture. Used the local Angular frontend patterns, UI/UX designer and TypeScript advanced types skills.

## Verification and handoff

- Focused Jest passed 128 tests in four suites, 14 in rpc-handlers and 114 in chat.
- ESLint exited 0 for all five TypeScript files. Nx module boundaries skipped because the project graph was uncached.
- Ran npx tsc --noEmit --project for each tsconfig.spec.json below. rpc-handlers passed. Four frontend checks exited 2 with errors outside the write set. No remaining diagnostic names codex-api or the CLI union. Supplemental Ptah diagnostics did not complete and left five files unchecked.
- Coordinator to run typecheck-templates for lanes-table-detail.component.html and verify the shortcut in Electron. Rendered UI and live settings behavior were not tested here.

## TypeScript diagnostics by file, code and line:column

### libs/frontend/chat (378)

- libs/frontend/chat/src/lib/components/atoms/resize-handle.component.spec.ts TS2352 7:10
- libs/frontend/chat/src/lib/components/molecules/agent-card/agent-card-truncation.spec.ts TS2352 138:29, 142:29
- libs/frontend/chat/src/lib/components/molecules/agent-card/agent-card-truncation.spec.ts TS2345 156:38, 175:38
- libs/frontend/chat/src/lib/components/molecules/compact-session/compact-lane-rows.spec.ts TS2345 118:22
- libs/frontend/chat/src/lib/components/molecules/compact-session/compact-session-card.component.spec.ts TS2322 730:32, 730:45, 861:27, 1703:7
- libs/frontend/chat/src/lib/components/molecules/compact-session/compact-session-card.component.spec.ts TS2352 851:51
- libs/frontend/chat/src/lib/components/organisms/execution/execution-node.rail-chrome.spec.ts TS2352 76:10
- libs/frontend/chat/src/lib/components/organisms/execution/execution-node.send-message.spec.ts TS2352 72:10
- libs/frontend/chat/src/lib/components/organisms/execution/send-message-chip.component.spec.ts TS2352 7:10, 20:10, 116:23
- libs/frontend/chat/src/lib/components/organisms/execution/workflow-card.component.spec.ts TS2352 11:16
- libs/frontend/chat/src/lib/components/organisms/native-codex-control-reason.spec.ts TS2769 5:51
- libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts TS2345 261:9
- libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts TS2353 575:13
- libs/frontend/chat/src/lib/components/organisms/session-inspector/session-inspector.component.spec.ts TS2322 116:3
- libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts TS2531 569:29
- libs/frontend/chat/src/lib/components/organisms/subagent-lane/subagent-lane.component.spec.ts TS2345 61:7
- libs/frontend/chat/src/lib/components/organisms/transcript/chat-transcript.ptah-ui.spec.ts TS2724 8:8
- libs/frontend/chat/src/lib/components/organisms/transcript/chat-transcript.ptah-ui.spec.ts TS7006 185:8, 389:8
- libs/frontend/chat/src/lib/components/organisms/transcript/lane-thread-row.component.spec.ts TS2322 103:25, 117:25
- libs/frontend/chat/src/lib/components/organisms/transcript/lane-thread.spec.ts TS2322 6:54, 9:10, 20:16, 34:62, 51:10, 89:60
- libs/frontend/chat/src/lib/components/organisms/transcript/lane-transcript-messages.spec.ts TS2322 72:7
- libs/frontend/chat/src/lib/components/organisms/transcript/transcript-prepend-anchor.directive.spec.ts TS2339 154:15, 155:15, 156:15
- libs/frontend/chat/src/lib/components/organisms/transcript/transcript-turns.inbound-peer.spec.ts TS2322 162:22
- libs/frontend/chat/src/lib/components/templates/app-shell.previous-sessions.spec.ts TS2339 492:56
- libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts TS2554 301:53
- libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts TS2339 1682:43, 1685:43, 1784:45, 2935:61, 2944:61, 2956:61
- libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts TS7006 1685:51
- libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts TS2352 2650:43, 2924:26, 2925:26, 2930:51
- libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts TS2345 2662:60, 2663:46, 2682:37, 2683:41, 2974:46
- libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts TS2445 2935:19, 2944:19, 2956:19, 2967:24
- libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts TS2341 3430:33, 3459:33, 3481:33, 3497:33, 3513:33, 3529:33
- libs/frontend/chat/src/lib/services/agent-follow-up-queue.service.spec.ts TS2345 108:18, 123:18, 133:18
- libs/frontend/chat/src/lib/services/agent-monitor-tree-builder.cap-fold.spec.ts TS2352 182:25
- libs/frontend/chat/src/lib/services/agent-monitor-tree-builder.service.spec.ts TS2345 149:36
- libs/frontend/chat/src/lib/services/agent-monitor-tree-builder.service.spec.ts TS2352 612:9, 627:9
- libs/frontend/chat/src/lib/services/agent-session-adoption.service.spec.ts TS2345 338:47, 343:40
- libs/frontend/chat/src/lib/services/chat-attention-source.service.spec.ts TS2769 436:53, 455:53, 472:53
- libs/frontend/chat/src/lib/services/chat-message-handler.service.spec.ts TS2353 156:7
- libs/frontend/chat/src/lib/services/chat-message-handler.service.spec.ts TS2339 1008:25
- libs/frontend/chat/src/lib/services/chat-store/chat-lifecycle.service.spec.ts TS2322 111:7, 313:9, 332:19, 345:19, 361:19, 379:21, 395:27, 473:25, 480:25, 499:11
- libs/frontend/chat/src/lib/services/chat-store/compaction-lifecycle.service.spec.ts TS2322 280:19, 281:19, 294:19, 295:19, 313:19, 314:19, 318:19, 319:19, 361:19, 362:19, 378:25, 380:19, 395:25, 436:19, 437:19, 613:11, 619:11, 652:11, 657:11, 696:11, 702:11, 747:11, 752:11, 784:11, 789:11, 816:11, 821:11, 871:11, 900:11, 924:11, 957:25, 969:25, 983:19, 984:19, 1050:25, 1069:25, 1085:25, 1110:25, 1134:25, 1159:25, 1193:25, 1223:25, 1226:25, 1244:25, 1259:25, 1274:19, 1275:19, 1303:19, 1304:19, 1348:19, 1376:25, 1390:19, 1423:25, 1473:25, 1484:25, 1647:25, 1671:19, 1672:19, 1700:19, 1701:19
- libs/frontend/chat/src/lib/services/chat-store/compaction-lifecycle.service.spec.ts TS2345 1255:42, 1286:42, 1327:42, 1662:42, 1677:42, 1689:36
- libs/frontend/chat/src/lib/services/chat-store/completion-handler.service.spec.ts TS2322 108:35, 120:30, 121:30, 139:35, 154:9, 190:35, 205:9, 235:30, 236:30, 255:19, 265:19
- libs/frontend/chat/src/lib/services/chat-store/conversation.service.spec.ts TS2322 101:48, 231:19, 247:11, 248:11, 267:11, 268:11, 282:11, 283:11, 300:13, 301:13, 322:11, 323:11, 350:11, 351:11, 370:11, 371:11, 393:11, 394:11, 419:11, 445:11, 476:11, 500:11, 517:11, 537:11, 566:11, 594:11, 619:11, 620:11, 625:11, 626:11, 759:11
- libs/frontend/chat/src/lib/services/chat-store/conversation.service.spec.ts TS2353 121:7
- libs/frontend/chat/src/lib/services/chat-store/conversation.service.spec.ts TS2345 658:9, 714:11, 735:11, 767:59, 790:11, 794:11, 833:9, 837:9
- libs/frontend/chat/src/lib/services/chat-store/message-dispatch.service.spec.ts TS2322 384:27, 444:27, 485:27, 517:25, 565:25, 576:25, 590:25, 602:11, 622:11, 637:11, 667:13, 687:25, 688:35, 716:11, 808:59
- libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.admission.spec.ts TS2352 218:9, 406:9
- libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.native-recovery.spec.ts TS2322 62:5
- libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.native-recovery.spec.ts TS2345 91:17, 98:34
- libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.native-recovery.spec.ts TS2769 185:61
- libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.older-page.spec.ts TS2353 350:9
- libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.service.spec.ts TS2352 168:21, 524:33
- libs/frontend/chat/src/lib/services/chat-store/session-liveness-reconciler.service.spec.ts TS2322 370:23
- libs/frontend/chat/src/lib/services/chat-store/session-loader.service.spec.ts TS2352 111:10, 3525:25, 3542:11, 3583:9, 3792:13, 3929:11, 4138:11, 4146:11, 4225:13, 4298:11, 4340:25, 4494:13, 4513:11, 5079:11
- libs/frontend/chat/src/lib/services/chat-store/session-loader.service.spec.ts TS2322 1448:36, 1448:62, 1473:36, 1488:36, 1505:36, 1512:50, 1522:27, 1523:27, 1531:50, 1747:36, 1770:36, 1806:36, 4639:40, 4680:44, 4742:51, 4853:27, 4865:27, 4943:36, 4988:38
- libs/frontend/chat/src/lib/services/chat-store/session-loader.service.spec.ts TS2353 2546:13
- libs/frontend/chat/src/lib/services/chat-store/session-loader.service.spec.ts TS2349 4606:7, 4656:7, 4933:7, 4966:7
- libs/frontend/chat/src/lib/services/chat-store/session-loader.service.spec.ts TS2790 5175:14
- libs/frontend/chat/src/lib/services/chat-store/turn-end-handler.background.spec.ts TS2353 140:5
- libs/frontend/chat/src/lib/services/chat-store/turn-end-handler.service.spec.ts TS2322 280:19, 291:19, 304:19, 305:19, 410:19, 411:19, 478:11, 504:11, 527:25, 559:25, 569:25, 615:11, 620:11
- libs/frontend/chat/src/lib/services/chat-store/turn-end-handler.service.spec.ts TS2353 472:7
- libs/frontend/chat/src/lib/services/display-window/display-window-wire.spec.ts TS2352 28:12
- libs/frontend/chat/src/lib/services/harness-chat-proposal.store.spec.ts TS2741 361:50, 362:40
- libs/frontend/chat/src/lib/services/message-sender.session-identity.spec.ts TS2352 28:10
- libs/frontend/chat/src/lib/services/session-git-scope/chat-git-session-scope.source.spec.ts TS2322 105:28, 131:28, 131:41, 142:18, 142:31
- libs/frontend/chat/src/lib/services/session-inspector/session-inspector.store.spec.ts TS2322 39:5
- libs/frontend/chat/src/lib/services/stream-presentation-store.service.spec.ts TS2352 170:34
- libs/frontend/chat/src/lib/services/vitals/recent-workspaces.store.spec.ts TS2345 111:12
- libs/frontend/chat/src/lib/services/workspace-coordinator.service.spec.ts TS2352 215:17
- libs/frontend/chat/src/lib/services/workspace-coordinator.service.spec.ts TS2345 397:9, 421:9
- libs/frontend/chat/src/lib/services/workspace-coordinator.service.spec.ts TS2322 679:19, 679:50, 680:19, 680:47, 681:19, 682:19, 682:50, 701:19, 701:50, 702:19, 702:47, 703:19, 704:19, 704:49, 706:19, 706:47, 725:19, 725:47
- libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access-pairing-panel.component.spec.ts TS2322 55:5
- libs/frontend/chat/src/lib/settings/output-style/output-style-editor.component.spec.ts TS2322 119:11, 445:7
- libs/frontend/chat/src/lib/settings/output-style/output-style-editor.component.spec.ts TS18047 285:14, 311:14, 320:14, 339:20, 788:14, 790:9
- libs/frontend/chat/src/lib/settings/output-style/output-style-editor.component.spec.ts TS2339 311:21
- libs/frontend/chat/src/lib/settings/output-style/output-style-editor.component.spec.ts TS2531 790:9
- libs/frontend/chat/src/lib/settings/pro-features/system-prompt-drawer.component.spec.ts TS2322 656:33
- libs/frontend/chat/src/lib/settings/providers/accounts/account-presentation.spec.ts TS2741 63:82, 73:7, 74:7, 75:7
- libs/frontend/chat/src/lib/settings/providers/accounts/ambient-account-row.component.spec.ts TS2345 19:54, 105:22, 117:22
- libs/frontend/chat/src/lib/settings/providers/accounts/ambient-account-row.component.spec.ts TS2741 32:88, 37:7
- libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.spec.ts TS4111 819:52
- libs/frontend/chat/src/lib/settings/providers/connection-drawer/models-tiers-tab.component.spec.ts TS2345 117:54
- libs/frontend/chat/src/lib/settings/providers/decision-model-row.component.spec.ts TS2743 46:38
- libs/frontend/chat/src/lib/settings/providers/main-agent-reassign-popover.component.spec.ts TS2741 1578:7
- libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.eligibility.spec.ts TS2345 119:75
- libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.spec.ts TS2339 444:78
- libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.spec.ts TS2352 544:21
- libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts TS4111 2179:35
- libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts TS2322 2203:60, 2301:59, 2387:61
- libs/frontend/chat/src/lib/settings/ptah-ai/claude-lane-account-cell.component.spec.ts TS2741 59:7, 217:9
- libs/frontend/chat/src/lib/settings/ptah-ai/cli-lane-default-cell.component.spec.ts TS2322 112:7, 136:7
- libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.spec.ts TS2345 170:32, 187:32, 217:32
- libs/frontend/chat/src/lib/settings/ptah-ai/go-vet-consent-config.component.spec.ts TS2352 56:31
- libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.component.spec.ts TS2353 54:17, 76:17
- libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.visual.component.spec.ts TS2353 49:17, 71:17
- libs/frontend/core/src/testing/mock-rpc-service.ts TS2352 54:16, 60:24, 66:25, 69:25
- libs/shared/src/lib/types/capability-id-codec.ts TS2737 289:22, 290:21
- libs/shared/src/lib/types/messages/attention-identity.ts TS2737 20:14, 22:55, 24:26, 24:32, 24:39
- libs/worker-protocol/src/lib/pairing-code.ts TS2737 55:15, 57:23, 61:57

### libs/backend/rpc-handlers (0)

Passed.

### libs/frontend/chat-ui (21)

- libs/frontend/chat-ui/src/lib/atoms/agent-avatar/agent-avatar.component.spec.ts TS1501 171:77, 174:76
- libs/frontend/chat-ui/src/lib/atoms/streaming-quotes.component.spec.ts TS2339 23:61
- libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-session-activity.component.spec.ts TS2322 1457:7, 1493:7
- libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-session-metrics.spec.ts TS2820 60:5
- libs/frontend/chat-ui/src/lib/molecules/setup-plugins/skill-sh-browser.component.spec.ts TS2345 117:39
- libs/frontend/chat-ui/src/lib/molecules/thinking-block.component.spec.ts TS2352 53:43
- libs/frontend/chat-ui/src/lib/molecules/tool-execution/tool-output-display.component.spec.ts TS2352 661:43
- libs/frontend/chat-ui/src/lib/organisms/display-panel/display-file-viewer.component.spec.ts TS2347 427:5
- libs/frontend/core/src/testing/mock-rpc-service.ts TS2352 54:16, 60:24, 66:25, 69:25
- libs/shared/src/lib/types/capability-id-codec.ts TS2737 289:22, 290:21
- libs/shared/src/lib/types/messages/attention-identity.ts TS2737 20:14, 22:55, 24:26, 24:32, 24:39

### libs/frontend/tasks-ui (13)

- libs/frontend/tasks-ui/src/lib/components/board/task-card.component.spec.ts TS2347 142:5
- libs/frontend/tasks-ui/src/lib/components/board/task-card.component.spec.ts TS2345 988:36
- libs/frontend/tasks-ui/src/lib/components/board/task-list.component.spec.ts TS2352 43:10
- libs/frontend/tasks-ui/src/lib/components/tasks-view.component.spec.ts TS2322 87:3
- libs/frontend/tasks-ui/src/lib/services/task-views.service.spec.ts TS2741 84:3
- libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts TS2741 80:3
- libs/shared/src/lib/types/capability-id-codec.ts TS2737 289:22, 290:21
- libs/shared/src/lib/types/messages/attention-identity.ts TS2737 20:14, 22:55, 24:26, 24:32, 24:39

### libs/frontend/core (119)

- libs/frontend/core/src/lib/services/auth-state.service.spec.ts TS2322 225:13, 596:13, 1870:13, 1889:13
- libs/frontend/core/src/lib/services/auth-state.service.spec.ts TS2345 1667:35
- libs/frontend/core/src/lib/services/autopilot-state.service.spec.ts TS2322 170:13
- libs/frontend/core/src/lib/services/codex-readiness.service.spec.ts TS2345 47:32, 80:32, 87:32, 100:36
- libs/frontend/core/src/lib/services/effort-state.service.spec.ts TS2345 63:35
- libs/frontend/core/src/lib/services/electron-layout.service.spec.ts TS2345 177:24, 1197:26, 1262:26, 1618:26, 1714:26, 1924:26, 1971:26, 2012:26, 2106:26, 2162:26, 2866:26, 2923:26, 2952:26, 2984:26
- libs/frontend/core/src/lib/services/electron-layout.service.spec.ts TS2339 184:45, 185:49, 967:45, 970:49, 1006:45, 1009:49, 1089:45, 1130:45, 1200:45, 1204:49, 1525:47, 1535:47, 1536:51, 1544:47, 1550:47, 1564:47, 1583:47, 1644:45, 1648:49, 1857:45, 1860:49, 1935:45, 1973:45, 1977:49, 2014:45, 2017:49, 2056:45, 2059:49, 2074:45, 2078:49, 2108:45, 2133:45, 2164:45, 2198:47, 2201:51, 2489:45, 2517:45, 2573:45
- libs/frontend/core/src/lib/services/electron-layout.service.spec.ts TS2322 998:5, 1809:5, 1873:5, 2479:5
- libs/frontend/core/src/lib/services/electron-layout.service.spec.ts TS2349 2498:10, 2524:10, 2553:10, 2577:10, 2600:10, 2623:10, 2654:10, 2655:10, 2691:10, 2874:5, 2883:7, 2895:7, 2925:5, 2955:7, 2988:7
- libs/frontend/core/src/lib/services/llm-provider-state.service.spec.ts TS2322 164:13, 226:13
- libs/frontend/core/src/lib/services/message-router.service.spec.ts TS2339 946:12, 947:12, 959:12, 960:12, 963:19, 971:14, 980:12, 987:12, 988:19, 989:19
- libs/frontend/core/src/lib/services/model-state.service.spec.ts TS2322 191:13, 353:41
- libs/frontend/core/src/lib/services/model-state.service.spec.ts TS2345 731:9
- libs/frontend/core/src/lib/services/plan-limits.store.spec.ts TS2554 470:13
- libs/frontend/core/src/lib/services/plan-limits.store.spec.ts TS2542 600:11
- libs/frontend/core/src/lib/services/providers-commit.service.spec.ts TS2345 179:82
- libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts TS2739 31:3, 59:3
- libs/frontend/core/src/lib/services/ptah-cli-state.service.spec.ts TS2322 259:13
- libs/frontend/core/src/testing/mock-message-router.spec.ts TS2339 23:12, 38:12, 41:12, 51:12, 52:12
- libs/frontend/core/src/testing/mock-rpc-service.ts TS2352 54:16, 60:24, 66:25, 69:25
- libs/shared/src/lib/types/capability-id-codec.ts TS2737 289:22, 290:21
- libs/shared/src/lib/types/messages/attention-identity.ts TS2737 20:14, 22:55, 24:26, 24:32, 24:39
