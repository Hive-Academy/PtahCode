# L13b renderer

## Changes and evidence

1. The CLI matrix uses the existing Needs API key status and Credentials action only for uninstalled Codex (API) with the needs-key marker. Installed lanes use the normal row. Other uninstalled cases keep the install flow. The detail popover selects the Codex key editor and focuses its input for Codex (API). Cursor retains its own editor. Jest passed 61 row tests, 33 orchestration matrix tests and 21 detail tests. New coverage includes the marker, an unrelated reason, an absent reason, installed status and opening the correct editor from Sign in.
2. The key block calls redetectClis once after the existing settings refresh on successful saves, replacements and confirmed removals. Four save scenarios and one removal test assert one call. Cancellation, stale writes and transport failure do not trigger detection.
3. Restored the HEAD field hint, label, placeholder, spacing, eye icons and accessible toggle. The draft remains in the input and clearing it resets visibility. One new visibility test covers reveal, conceal and cancellation. The existing revision and draft tests pass.
4. The removal prompt uses text-xs text-base-content-muted. The saved line disappears during confirmation and returns on cancellation. One expanded removal test checks the copy, class and cancellation.
5. The key block uses the settings service's nativeUnavailable flag for disabled storage. The service also sets this flag for an absent native slot. One new test checks the explicit secure storage message and absence of retry or input. A missing revision on an otherwise supported host still offers Retry. The optional card fields remain in use. connection-detail-drawer.component.ts passes codexHome and command to the resolver, and overview-tab.component.spec.ts passes codexHome. Trial removal produced TS2353 at lines 292 and 729 respectively. The drawer source is outside this lane. Kept the fields and original card tests unchanged.

## Focused checks

- Jest passed 129 of 129 tests in four suites. Items 2 through 5 share the 14 key-block tests. Counts above overlap.
- ESLint checked seven changed files with zero errors. Four existing non-null assertion warnings remain in cli-orchestration-matrix.component.spec.ts at lines 739, 766, 820 and 849.
- The chat spec type check exited 2 with 373 errors outside the changed files. Counts by file follow below.
- The coordinator owns template compilation and rendered visual checks. No visual captures were changed.

## TypeScript errors outside the write set

```text
66 libs/frontend/chat/src/lib/services/chat-store/compaction-lifecycle.service.spec.ts
40 libs/frontend/chat/src/lib/services/chat-store/conversation.service.spec.ts
39 libs/frontend/chat/src/lib/services/chat-store/session-loader.service.spec.ts
27 libs/frontend/chat/src/lib/components/templates/chat-view.component.spec.ts
21 libs/frontend/chat/src/lib/services/workspace-coordinator.service.spec.ts
15 libs/frontend/chat/src/lib/services/chat-store/message-dispatch.service.spec.ts
14 libs/frontend/chat/src/lib/services/chat-store/turn-end-handler.service.spec.ts
11 libs/frontend/chat/src/lib/services/chat-store/completion-handler.service.spec.ts
10 libs/frontend/chat/src/lib/services/chat-store/chat-lifecycle.service.spec.ts
10 libs/frontend/chat/src/lib/settings/output-style/output-style-editor.component.spec.ts
6 libs/frontend/chat/src/lib/components/organisms/transcript/lane-thread.spec.ts
5 libs/shared/src/lib/types/messages/attention-identity.ts
5 libs/frontend/chat/src/lib/components/molecules/compact-session/compact-session-card.component.spec.ts
5 libs/frontend/chat/src/lib/settings/providers/accounts/ambient-account-row.component.spec.ts
5 libs/frontend/chat/src/lib/services/session-git-scope/chat-git-session-scope.source.spec.ts
4 libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.native-recovery.spec.ts
4 libs/frontend/core/src/testing/mock-rpc-service.ts
4 libs/frontend/chat/src/lib/components/molecules/agent-card/agent-card-truncation.spec.ts
4 libs/frontend/chat/src/lib/settings/providers/accounts/account-presentation.spec.ts
3 libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.spec.ts
3 libs/worker-protocol/src/lib/pairing-code.ts
3 libs/frontend/chat/src/lib/services/agent-monitor-tree-builder.service.spec.ts
3 libs/frontend/chat/src/lib/services/agent-follow-up-queue.service.spec.ts
3 libs/frontend/chat/src/lib/components/organisms/execution/send-message-chip.component.spec.ts
3 libs/frontend/chat/src/lib/components/organisms/transcript/transcript-prepend-anchor.directive.spec.ts
3 libs/frontend/chat/src/lib/services/chat-attention-source.service.spec.ts
3 libs/frontend/chat/src/lib/components/organisms/transcript/chat-transcript.ptah-ui.spec.ts
2 libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.component.spec.ts
2 libs/shared/src/lib/types/capability-id-codec.ts
2 libs/frontend/chat/src/lib/services/harness-chat-proposal.store.spec.ts
2 libs/frontend/chat/src/lib/settings/ptah-ai/cli-lane-default-cell.component.spec.ts
2 libs/frontend/chat/src/lib/services/chat-message-handler.service.spec.ts
2 libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.visual.component.spec.ts
2 libs/frontend/chat/src/lib/settings/ptah-ai/claude-lane-account-cell.component.spec.ts
2 libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.spec.ts
2 libs/frontend/chat/src/lib/settings/providers/provider-setup-wizard.component.spec.ts
2 libs/frontend/chat/src/lib/components/organisms/transcript/lane-thread-row.component.spec.ts
2 libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.admission.spec.ts
2 libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.service.spec.ts
2 libs/frontend/chat/src/lib/services/agent-session-adoption.service.spec.ts
1 libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.eligibility.spec.ts
1 libs/frontend/chat/src/lib/settings/providers/decision-model-row.component.spec.ts
1 libs/frontend/chat/src/lib/components/organisms/native-codex-control-reason.spec.ts
1 libs/frontend/chat/src/lib/services/session-inspector/session-inspector.store.spec.ts
1 libs/frontend/chat/src/lib/components/organisms/transcript/transcript-turns.inbound-peer.spec.ts
1 libs/frontend/chat/src/lib/settings/ptah-ai/go-vet-consent-config.component.spec.ts
1 libs/frontend/chat/src/lib/services/stream-presentation-store.service.spec.ts
1 libs/frontend/chat/src/lib/components/organisms/execution/execution-node.rail-chrome.spec.ts
1 libs/frontend/chat/src/lib/settings/providers/connection-drawer/models-tiers-tab.component.spec.ts
1 libs/frontend/chat/src/lib/components/organisms/execution/execution-node.send-message.spec.ts
1 libs/frontend/chat/src/lib/services/agent-monitor-tree-builder.cap-fold.spec.ts
1 libs/frontend/chat/src/lib/settings/providers/main-agent-reassign-popover.component.spec.ts
1 libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts
1 libs/frontend/chat/src/lib/services/vitals/recent-workspaces.store.spec.ts
1 libs/frontend/chat/src/lib/components/organisms/transcript/lane-transcript-messages.spec.ts
1 libs/frontend/chat/src/lib/services/message-sender.session-identity.spec.ts
1 libs/frontend/chat/src/lib/components/organisms/execution/workflow-card.component.spec.ts
1 libs/frontend/chat/src/lib/services/chat-store/turn-end-handler.background.spec.ts
1 libs/frontend/chat/src/lib/settings/advanced/remote-access/remote-access-pairing-panel.component.spec.ts
1 libs/frontend/chat/src/lib/components/templates/app-shell.previous-sessions.spec.ts
1 libs/frontend/chat/src/lib/components/organisms/session-inspector/session-inspector.component.spec.ts
1 libs/frontend/chat/src/lib/services/chat-store/session-history-replayer.older-page.spec.ts
1 libs/frontend/chat/src/lib/components/atoms/resize-handle.component.spec.ts
1 libs/frontend/chat/src/lib/services/display-window/display-window-wire.spec.ts
1 libs/frontend/chat/src/lib/components/molecules/compact-session/compact-lane-rows.spec.ts
1 libs/frontend/chat/src/lib/services/chat-store/session-liveness-reconciler.service.spec.ts
1 libs/frontend/chat/src/lib/components/organisms/subagent-lane/subagent-lane.component.spec.ts
1 libs/frontend/chat/src/lib/settings/pro-features/system-prompt-drawer.component.spec.ts
```
