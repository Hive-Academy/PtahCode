# L10 · Settings > Providers

## Result

Codex (API) uses the native Ptah key row for setup, picker eligibility and writes. A saved key is selectable before a check. Only a successful check claims Connected. The renderer filters check results by key revision. A subscription home change leaves the API result intact. The API CLI has its own usage entry when enabled, detected and backed by a saved key. The usage row reads token spend only.

The password field keeps the draft in the input. Save and replace send only provider, trimmed apiKey and expectedKeyRevision. Confirmed removal sends only providerId and expectedKeyRevision. The editor refreshes after a write or stale refusal and never retries a write automatically. A missing revision triggers a status refresh and prevents writes. An unreadable key with a revision offers retry, replacement and confirmed removal. The subscription prompt keeps confirmation B and the home revision. No activation, consent or logout RPC is called.

## Files changed

- `libs/frontend/core/src/lib/services/providers-settings-state.service.ts`
- `libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-usage.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-usage.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts`
- `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.spec.ts`
- `libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.ts`
- `libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.spec.ts`
- `.ptah/specs/TASK_2026_2479_bef6/lane-reports/L10-report.md`

The three inline templates for coordinator compilation and visual review are
- `libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts`
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.ts`

No edits to connection-kind, Accounts, provider-account RPC handlers, Gemini key block or Claude files. The untouched drawer still supplies legacy command and home inputs. The API resolver ignores them. The joint Providers test fixtures also received small type fixes for missing background roles, dataset access, optional hints and the section error literal.

## Copy and screenshot states

Open the Codex (API) Credentials tab. All four upgrade cases show the two paragraphs below.

- “Ptah stores this key. Only Codex (API) uses it. Your ChatGPT sign-in stays the same.”
- “OpenAI bills this key for token use. Ptah shows token spend only. There are no plan limits.”

Only a legacy API login shows this note, with no logout button.

- “The shared Codex home still has an old Codex CLI API login. Codex (API) now uses the key saved in Ptah.”
- “Sign in with ChatGPT on Codex (subscription) or run `codex logout` in your own terminal. Ptah does not sign you out.”

| Home | Ptah key | Expected display |
| --- | --- | --- |
| Legacy API login | Saved | Note, “Key saved in Ptah.”, Replace key, Remove key |
| Legacy API login | Missing | Note, “No key saved. Paste your OpenAI API key to use Codex (API).”, Save key |
| Signed out | Missing | Same empty editor, no migration note |
| ChatGPT | Missing | Same empty editor, no migration note. Saving leaves ChatGPT signed in |

Other strings to check

- “OpenAI API key”, “Paste the API key”, “Cancel”, “Retry”, “Checking for a saved key...”, “Could not read the key status.”, “Could not read the saved key.”
- “Remove this key from Ptah? Codex (API) needs a key to run.” The group label is “Remove the OpenAI API key”.
- “Key saved.”, “Key removed.”, “Could not save the key.”, “Could not remove the key.”, “The saved key changed. Check its status and try again.”
- API key usage shows “Token spend only. No plan limits. Totals include all keys.” Used by shows “Codex (API) CLI”.
- The card uses “Needs key”, “Add key”, “Not checked”, “Check connection”, “Connected” and the existing shared states. Check details include “OpenAI rejected the key.”, “Codex not found”, “Install Codex”, “Timed out” and “The check did not complete.”
- Subscription prompt “Sign in with ChatGPT?” with “Signing in with ChatGPT replaces the old Codex CLI API login. This does not affect Codex (API) in Ptah.” Unknown home uses “Ptah could not identify the current account. Signing in replaces the current Codex login. This does not affect Codex (API) in Ptah.” Buttons “Continue to ChatGPT sign-in” and “Cancel”.
- The shared sign-in block displays “Codex sign-in command” for a path-based command and still copies the original command. Launch failure says “Ptah could not start Codex. You are still not signed in.”

## Focused verification

- Core Jest passed 167/167 in one suite. Chat Jest passed 390/390 in seven suites. Both used the project jest.config.ts and --runInBand --coverage=false --runTestsByPath with the listed specs and the unchanged Gemini key block spec. Total 557/557. Includes Claude cases in the focused suites. No separate full Claude suite was run.
- ESLint on the 14 changed TypeScript files exited 0. Three max-lines warnings remain in the settings service, Providers component and card state. The Nx module boundary rule skipped because no cached project graph was available.
- Both requested npx tsc --noEmit --project libs/frontend/<project>/tsconfig.spec.json runs exited 2. Zero diagnostics in the write set. Outside diagnostics are listed below, grouped by file, code and line.
- Loaded ui-ux-designer and angular-frontend-patterns. No angular-developer skill was listed.
- Coordinator owns Angular template compilation and rendered Electron visual review under D42. Neither was run in this lane. No live account or credential tests.

## Outside type errors

### core (117 errors)

- `libs/frontend/core/src/lib/services/auth-state.service.spec.ts` TS2322 at 225, 596, 1870, 1889 · TS2345 at 1667
- `libs/frontend/core/src/lib/services/autopilot-state.service.spec.ts` TS2322 at 170
- `libs/frontend/core/src/lib/services/codex-readiness.service.spec.ts` TS2345 at 47, 80, 87, 100
- `libs/frontend/core/src/lib/services/effort-state.service.spec.ts` TS2345 at 63
- `libs/frontend/core/src/lib/services/electron-layout.service.spec.ts` TS2345 at 177, 1197, 1262, 1618, 1714, 1924, 1971, 2012, 2106, 2162, 2866, 2923, 2952, 2984 · TS2339 at 184, 185, 967, 970, 1006, 1009, 1089, 1130, 1200, 1204, 1525, 1535, 1536, 1544, 1550, 1564, 1583, 1644, 1648, 1857, 1860, 1935, 1973, 1977, 2014, 2017, 2056, 2059, 2074, 2078, 2108, 2133, 2164, 2198, 2201, 2489, 2517, 2573 · TS2322 at 998, 1809, 1873, 2479 · TS2349 at 2498, 2524, 2553, 2577, 2600, 2623, 2654, 2655, 2691, 2874, 2883, 2895, 2925, 2955, 2988
- `libs/frontend/core/src/lib/services/llm-provider-state.service.spec.ts` TS2322 at 164, 226
- `libs/frontend/core/src/lib/services/message-router.service.spec.ts` TS2339 at 946, 947, 959, 960, 963, 971, 980, 987, 988, 989
- `libs/frontend/core/src/lib/services/model-state.service.spec.ts` TS2322 at 191, 353 · TS2345 at 731
- `libs/frontend/core/src/lib/services/plan-limits.store.spec.ts` TS2554 at 470 · TS2542 at 600
- `libs/frontend/core/src/lib/services/providers-commit.service.spec.ts` TS2345 at 179
- `libs/frontend/core/src/lib/services/ptah-cli-state.service.spec.ts` TS2322 at 259
- `libs/frontend/core/src/testing/mock-message-router.spec.ts` TS2339 at 23, 38, 41, 51, 52
- `libs/frontend/core/src/testing/mock-rpc-service.ts` TS2352 at 54, 60, 66, 69
- `libs/shared/src/lib/types/capability-id-codec.ts` TS2737 at 289, 290
- `libs/shared/src/lib/types/messages/attention-identity.ts` TS2737 at 20, 22, 24

### chat (374 errors)

- `libs/frontend/chat/src/lib/components/atoms/resize-handle.component.spec.ts` TS2352 at 7
- `libs/frontend/chat/src/lib/components/molecules/agent-card/agent-card-truncation.spec.ts` TS2352 at 138, 142 · TS2345 at 156, 175
- `libs/frontend/chat/src/lib/components/molecules/compact-session/compact-lane-rows.spec.ts` TS2345 at 118
- `libs/frontend/chat/src/lib/components/molecules/compact-session/compact-session-card.component.spec.ts` TS2322 at 730, 861, 1703 · TS2352 at 851
- `libs/frontend/chat/src/lib/components/organisms/execution/execution-node.rail-chrome.spec.ts` TS2352 at 76
- `libs/frontend/chat/src/lib/components/organisms/execution/execution-node.send-message.spec.ts` TS2352 at 72
- `libs/frontend/chat/src/lib/components/organisms/execution/send-message-chip.component.spec.ts` TS2352 at 7, 20, 116
- `libs/frontend/chat/src/lib/components/organisms/execution/workflow-card.component.spec.ts` TS2352 at 11
- `libs/frontend/chat/src/lib/components/organisms/native-codex-control-reason.spec.ts` TS2769 at 5
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts` TS2345 at 261 · TS2353 at 575
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-inspector.component.spec.ts` TS2322 at 116
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts` TS2531 at 569
- `libs/frontend/chat/src/lib/components/organisms/subagent-lane/subagent-lane.component.spec.ts` TS2345 at 61
- `libs/frontend/chat/src/lib/components/organisms/transcript/chat-transcript.ptah-ui.spec.ts` TS2724 at 8 · TS7006 at 185, 389
- `libs/frontend/chat/src/lib/components/organisms/transcript/lane-thread-row.component.spec.ts` TS2322 at 103, 117
- `libs/frontend/chat/src/lib/components/organisms/transcript/lane-thread.spec.ts` TS2322 at 6, 9, 20, 34, 51, 89
- `libs/frontend/chat/src/lib/components/organisms/transcript/lane-transcript-messages.spec.ts` TS2322 at 72
- `libs/frontend/chat/src/lib/components/organisms/transcript/transcript-prepend-anchor.directive.spec.ts` TS2339 at 154, 155, 156
- `libs/frontend/chat/src/lib/components/organisms/transcript/transcript-turns.inbound-peer.spec.ts` TS2322 at 162
- `libs/frontend/chat/src/lib/components/templates/app-shell.previous-sessions.spec.ts` TS2339 at 492
- `libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts` TS2554 at 301 · TS2339 at 1682, 1685, 1784, 2935, 2944, 2956 · TS7006 at 1685 · TS2352 at 2650, 2924, 2925, 2930 · TS2345 at 2662, 2663, 2682, 2683, 2974 · TS2445 at 2935, 2944, 2956, 2967 · TS2341 at 3430, 3459, 3481, 3497, 3513, 3529
- `libs/frontend/chat/src/lib/services/agent-follow-up-queue.service.spec.ts` TS2345 at 108, 123, 133
- `libs/frontend/chat/src/lib/services/agent-monitor-tree-builder.cap-fold.spec.ts` TS2352 at 182
- `libs/frontend/chat/src/lib/services/agent-monitor-tree-builder.service.spec.ts` TS2345 at 149 · TS2352 at 612, 627
- `libs/frontend/chat/src/lib/services/agent-session-adoption.service.spec.ts` TS2345 at 338, 343
- `libs/frontend/chat/src/lib/services/chat-attention-source.service.spec.ts` TS2769 at 436, 455, 472
- `libs/frontend/chat/src/lib/services/chat-message-handler.service.spec.ts` TS2353 at 156 · TS2339 at 1008
- `libs/frontend/chat/src/lib/services/chat-store/chat-lifecycle.service.spec.ts` TS2322 at 111, 313, 332, 345, 361, 379, 395, 473, 480, 499
- `libs/frontend/chat/src/lib/services/chat-store/compaction-lifecycle.service.spec.ts` TS2322 at 280, 281, 294, 295, 313, 314, 318, 319, 361, 362, 378, 380, 395, 436, 437, 613, 619, 652, 657, 696, 702, 747, 752, 784, 789, 816, 821, 871, 900, 924, 957, 969, 983, 984, 1050, 1069, 1085, 1110, 1134, 1159, 1193, 1223, 1226, 1244, 1259, 1274, 1275, 1303, 1304, 1348, 1376, 1390, 1423, 1473, 1484, 1647, 1671, 1672, 1700, 1701 · TS2345 at 1255, 1286, 1327, 1662, 1677, 1689
- `libs/frontend/chat/src/lib/services/chat-store/completion-handler.service.spec.ts` TS2322 at 108, 120, 121, 139, 154, 190, 205, 235, 236, 255, 265
- `libs/frontend/chat/src/lib/services/chat-store/conversation.service.spec.ts` TS2322 at 101, 231, 247, 248, 267, 268, 282, 283, 300, 301, 322, 323, 350, 351, 370, 371, 393, 394, 419, 445, 476, 500, 517, 537, 566, 594, 619, 620, 625, 626, 759 · TS2353 at 121 · TS2345 at 658, 714, 735, 767, 790, 794, 833, 837
- `libs/frontend/chat/src/lib/services/chat-store/message-dispatch.service.spec.ts` TS2322 at 384, 444, 485, 517, 565, 576, 590, 602, 622, 637, 667, 687, 688, 716, 808
- `libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.admission.spec.ts` TS2352 at 218, 406
- `libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.native-recovery.spec.ts` TS2322 at 62 · TS2345 at 91, 98 · TS2769 at 185
- `libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.older-page.spec.ts` TS2353 at 350
- `libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.service.spec.ts` TS2352 at 168, 524
- `libs/frontend/chat/src/lib/services/chat-store/session-liveness-reconciler.service.spec.ts` TS2322 at 370
- `libs/frontend/chat/src/lib/services/chat-store/session-loader.service.spec.ts` TS2352 at 111, 3525, 3542, 3583, 3792, 3929, 4138, 4146, 4225, 4298, 4340, 4494, 4513, 5079 · TS2322 at 1448, 1473, 1488, 1505, 1512, 1522, 1523, 1531, 1747, 1770, 1806, 4639, 4680, 4742, 4853, 4865, 4943, 4988 · TS2353 at 2546 · TS2349 at 4606, 4656, 4933, 4966 · TS2790 at 5175
- `libs/frontend/chat/src/lib/services/chat-store/turn-end-handler.background.spec.ts` TS2353 at 140
- `libs/frontend/chat/src/lib/services/chat-store/turn-end-handler.service.spec.ts` TS2322 at 280, 291, 304, 305, 410, 411, 478, 504, 527, 559, 569, 615, 620 · TS2353 at 472
- `libs/frontend/chat/src/lib/services/display-window/display-window-wire.spec.ts` TS2352 at 28
- `libs/frontend/chat/src/lib/services/harness-chat-proposal.store.spec.ts` TS2741 at 361, 362
- `libs/frontend/chat/src/lib/services/message-sender.session-identity.spec.ts` TS2352 at 28
- `libs/frontend/chat/src/lib/services/session-git-scope/chat-git-session-scope.source.spec.ts` TS2322 at 105, 131, 142
- `libs/frontend/chat/src/lib/services/session-inspector/session-inspector.store.spec.ts` TS2322 at 39
- `libs/frontend/chat/src/lib/services/stream-presentation-store.service.spec.ts` TS2352 at 170
- `libs/frontend/chat/src/lib/services/vitals/recent-workspaces.store.spec.ts` TS2345 at 111
- `libs/frontend/chat/src/lib/services/workspace-coordinator.service.spec.ts` TS2352 at 215 · TS2345 at 397, 421 · TS2322 at 679, 680, 681, 682, 701, 702, 703, 704, 706, 725
- `libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access-pairing-panel.component.spec.ts` TS2322 at 55
- `libs/frontend/chat/src/lib/settings/output-style/output-style-editor.component.spec.ts` TS2322 at 119, 445 · TS18047 at 285, 311, 320, 339, 788, 790 · TS2339 at 311 · TS2531 at 790
- `libs/frontend/chat/src/lib/settings/pro-features/system-prompt-drawer.component.spec.ts` TS2322 at 656
- `libs/frontend/chat/src/lib/settings/providers/accounts/account-presentation.spec.ts` TS2741 at 63, 73, 74, 75
- `libs/frontend/chat/src/lib/settings/providers/accounts/ambient-account-row.component.spec.ts` TS2345 at 19, 105, 117 · TS2741 at 32, 37
- `libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.spec.ts` TS4111 at 819
- `libs/frontend/chat/src/lib/settings/providers/connection-drawer/models-tiers-tab.component.spec.ts` TS2345 at 117
- `libs/frontend/chat/src/lib/settings/providers/decision-model-row.component.spec.ts` TS2743 at 46
- `libs/frontend/chat/src/lib/settings/providers/main-agent-reassign-popover.component.spec.ts` TS2741 at 1578
- `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.eligibility.spec.ts` TS2345 at 119
- `libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.spec.ts` TS2339 at 444 · TS2352 at 544
- `libs/frontend/chat/src/lib/settings/ptah-ai/claude-lane-account-cell.component.spec.ts` TS2741 at 59, 217
- `libs/frontend/chat/src/lib/settings/ptah-ai/cli-lane-default-cell.component.spec.ts` TS2322 at 112, 136
- `libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.spec.ts` TS2345 at 170, 187, 217
- `libs/frontend/chat/src/lib/settings/ptah-ai/go-vet-consent-config.component.spec.ts` TS2352 at 56
- `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.component.spec.ts` TS2353 at 54, 76
- `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.visual.component.spec.ts` TS2353 at 49, 71
- `libs/frontend/core/src/testing/mock-rpc-service.ts` TS2352 at 54, 60, 66, 69
- `libs/shared/src/lib/types/capability-id-codec.ts` TS2737 at 289, 290
- `libs/shared/src/lib/types/messages/attention-identity.ts` TS2737 at 20, 22, 24
- `libs/worker-protocol/src/lib/pairing-code.ts` TS2737 at 55, 57, 61
