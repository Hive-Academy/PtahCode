# L12b · Codex API regression specs

All four groups are category (a), intentional contract changes under D35, D39 and D40. No category (b) production defect surfaced. Only the four assigned specs and this report changed in this lane. No cases removed.

| Spec | Category | Failure group and correction | Final Jest |
| --- | --- | --- | --- |
| register-providers.spec.ts | a | Preserved the legacy storage transition and slot lookup as a regression fixture. Even after confirmation the home owner refuses API admission without another slot read. An API login also fails subscription admission. | 12/12 |
| provider-connection-card.component.spec.ts | a | 10 failures. Saved keys show Not checked and Check connection across home and activation states. Missing keys show Needs key and Add key even with prior consent. Checked exact accessible names, exclusive outputs and absence of legacy events. | 101/101 |
| connection-detail-drawer.component.spec.ts | a | 17 failures. The parent filters checks by key revision. Generic evidence alone leaves Not checked, a passed API check gives Connected, and home changes preserve it. Supplied revisioned settings rows for the editor and unreadable cases. Verified subtitles, migration notice, billing, save, replace, removal and unavailable copy. Used bracket access for the existing dataset assertion. | 101/101 |
| overview-tab.component.spec.ts | a | 2 failures. Signed-out and missing-executable home snapshots cannot override a missing Ptah key. Asserted Needs key once with no duplicate credential row. | 78/78 |

## Verification

- Focused Jest with project configs, runInBand, coverage disabled and runTestsByPath passed 292/292 across four suites. The initial chat run reproduced 29 failing cases in 280 tests. The final chat run passed 280/280, including unchanged subscription and other provider cases.
- ESLint passed on the four specs. The auth-providers spec type-check passed. The chat spec type-check reported 373 diagnostics outside the write set and zero in the changed files.
- No production or template edits. Visual review remains with the coordinator under D42.

## Chat spec type-check diagnostics outside L12b

| File | Errors |
| --- | ---: |
| `libs/frontend/chat/src/lib/components/atoms/resize-handle.component.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/components/molecules/agent-card/agent-card-truncation.spec.ts` | 4 |
| `libs/frontend/chat/src/lib/components/molecules/compact-session/compact-lane-rows.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/components/molecules/compact-session/compact-session-card.component.spec.ts` | 5 |
| `libs/frontend/chat/src/lib/components/organisms/execution/execution-node.rail-chrome.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/components/organisms/execution/execution-node.send-message.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/components/organisms/execution/send-message-chip.component.spec.ts` | 3 |
| `libs/frontend/chat/src/lib/components/organisms/execution/workflow-card.component.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/components/organisms/native-codex-control-reason.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts` | 2 |
| `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-inspector.component.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/components/organisms/subagent-lane/subagent-lane.component.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/components/organisms/transcript/chat-transcript.ptah-ui.spec.ts` | 3 |
| `libs/frontend/chat/src/lib/components/organisms/transcript/lane-thread-row.component.spec.ts` | 2 |
| `libs/frontend/chat/src/lib/components/organisms/transcript/lane-thread.spec.ts` | 6 |
| `libs/frontend/chat/src/lib/components/organisms/transcript/lane-transcript-messages.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/components/organisms/transcript/transcript-prepend-anchor.directive.spec.ts` | 3 |
| `libs/frontend/chat/src/lib/components/organisms/transcript/transcript-turns.inbound-peer.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/components/templates/app-shell.previous-sessions.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts` | 27 |
| `libs/frontend/chat/src/lib/services/agent-follow-up-queue.service.spec.ts` | 3 |
| `libs/frontend/chat/src/lib/services/agent-monitor-tree-builder.cap-fold.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/services/agent-monitor-tree-builder.service.spec.ts` | 3 |
| `libs/frontend/chat/src/lib/services/agent-session-adoption.service.spec.ts` | 2 |
| `libs/frontend/chat/src/lib/services/chat-attention-source.service.spec.ts` | 3 |
| `libs/frontend/chat/src/lib/services/chat-message-handler.service.spec.ts` | 2 |
| `libs/frontend/chat/src/lib/services/chat-store/chat-lifecycle.service.spec.ts` | 10 |
| `libs/frontend/chat/src/lib/services/chat-store/compaction-lifecycle.service.spec.ts` | 66 |
| `libs/frontend/chat/src/lib/services/chat-store/completion-handler.service.spec.ts` | 11 |
| `libs/frontend/chat/src/lib/services/chat-store/conversation.service.spec.ts` | 40 |
| `libs/frontend/chat/src/lib/services/chat-store/message-dispatch.service.spec.ts` | 15 |
| `libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.admission.spec.ts` | 2 |
| `libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.native-recovery.spec.ts` | 4 |
| `libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.older-page.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.service.spec.ts` | 2 |
| `libs/frontend/chat/src/lib/services/chat-store/session-liveness-reconciler.service.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/services/chat-store/session-loader.service.spec.ts` | 39 |
| `libs/frontend/chat/src/lib/services/chat-store/turn-end-handler.background.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/services/chat-store/turn-end-handler.service.spec.ts` | 14 |
| `libs/frontend/chat/src/lib/services/display-window/display-window-wire.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/services/harness-chat-proposal.store.spec.ts` | 2 |
| `libs/frontend/chat/src/lib/services/message-sender.session-identity.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/services/session-git-scope/chat-git-session-scope.source.spec.ts` | 5 |
| `libs/frontend/chat/src/lib/services/session-inspector/session-inspector.store.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/services/stream-presentation-store.service.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/services/vitals/recent-workspaces.store.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/services/workspace-coordinator.service.spec.ts` | 21 |
| `libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access-pairing-panel.component.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/settings/output-style/output-style-editor.component.spec.ts` | 10 |
| `libs/frontend/chat/src/lib/settings/pro-features/system-prompt-drawer.component.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/settings/providers/accounts/account-presentation.spec.ts` | 4 |
| `libs/frontend/chat/src/lib/settings/providers/accounts/ambient-account-row.component.spec.ts` | 5 |
| `libs/frontend/chat/src/lib/settings/providers/connection-drawer/models-tiers-tab.component.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/settings/providers/decision-model-row.component.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/settings/providers/main-agent-reassign-popover.component.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.eligibility.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.spec.ts` | 2 |
| `libs/frontend/chat/src/lib/settings/ptah-ai/claude-lane-account-cell.component.spec.ts` | 2 |
| `libs/frontend/chat/src/lib/settings/ptah-ai/cli-lane-default-cell.component.spec.ts` | 2 |
| `libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.spec.ts` | 3 |
| `libs/frontend/chat/src/lib/settings/ptah-ai/go-vet-consent-config.component.spec.ts` | 1 |
| `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.component.spec.ts` | 2 |
| `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.visual.component.spec.ts` | 2 |
| `libs/frontend/core/src/testing/mock-rpc-service.ts` | 4 |
| `libs/shared/src/lib/types/capability-id-codec.ts` | 2 |
| `libs/shared/src/lib/types/messages/attention-identity.ts` | 5 |
| `libs/worker-protocol/src/lib/pairing-code.ts` | 3 |
