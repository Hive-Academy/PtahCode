# Decisions

| # | Decision | Evidence | Reversible |
|---|----------|----------|-----------|
| 1 | Type FEATURE, Partial depth, lanes enabled (codex room confirmed) | pre-flight | yes |
| 2 | Spoken block = one HTML comment at the start of the reply: `<!-- spoken: ... -->`. | The webview renders replies with ngx-markdown (marked + Angular sanitizer); HTML comments are dropped by marked output/sanitizer, so the block is invisible, needs no renderer change, and an unterminated comment during streaming is also invisible. A fenced block would show as a code block unless the renderer is changed. | yes |
| 3 | Voice parser lives in `spoken-text.ts` (frontend). A shared `stripSpokenBlock` helper (libs/shared, lane C) removes the comment from the recap BEFORE the 280 slice and from other raw-text surfaces. The cap is unchanged. | Parent instruction: in scope for this PR. | yes |
| 4 | Persona speech paragraph is a separate const appended to the base persona, and the old "Start each reply with 1-2 plain spoken sentences" sentence is removed from the base string. | Merge safety with sibling branch. | yes |
| 5 | Audit step 4 hardening: include only zero-byte audio rejection. Prefetch bound is skipped. | User: only if small. | yes |
| 6 | The pulse carries a local message ID; the controller reads the text from the tab. Recap is the fallback. | Audit fix plan 1-2. | yes |

## Raw-text surfaces audit

Paths are relative to `libs/`. Raw means the surface takes plain text before the changes, including internal excerpts. Line numbers refer to this lane’s review.

| Place | File and line | Shows raw text? | Action |
| --- | --- | --- | --- |
| SDK Stop recap | backend/agent-sdk/src/lib/helpers/stop-hook-handler.ts:100 | yes | Stripped before the 280-character slice. |
| SDK StopFailure recap | backend/agent-sdk/src/lib/helpers/stop-failure-hook-handler.ts:84 | yes | Stripped before the same slice. |
| Full SDK callbacks and event bus | backend/agent-sdk/src/lib/helpers/stop-hook-handler.ts:83,118 | no | Preserve full input for subscribers. Filter at each presentation boundary. |
| Next-turn scope check | backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts:519 | no | Internal routing prompt, outside the plain-text display task. |
| Session list and last-message snippet | frontend/chat/src/lib/components/molecules/session-list-row/session-list-row.component.ts:219 | no | Displays session name, no raw last reply. |
| Imported session title and summary | backend/agent-sdk/src/lib/session-importer.service.ts:636 | no | Uses provider metadata or first prompt. |
| Tab title | frontend/chat-state/src/lib/tab-manager.service.ts:2419 | no | Derived from first user message. Lane B owns file. |
| Collapsed title and description | frontend/chat/src/lib/utils/message-summary.utils.ts:88 | yes | Stripped before selecting and truncating prose. |
| Settled chat text | frontend/chat/src/lib/components/organisms/message-bubble.component.html:143 | no | Rendered as Markdown. |
| Open streaming tail | frontend/chat/src/lib/components/organisms/execution/execution-node.component.ts:267,740 | yes | Stripped at the plain-text signal only. Incremental mode defaults on in scroll-dirty.service.ts:6. |
| Compact live and completed assistant recaps | frontend/chat-ui/src/lib/molecules/compact-session/compact-session-summary.ts:263,427 | no | Both use Markdown for assistant prose. |
| Message clipboard | frontend/chat-ui/src/lib/atoms/copy-button.component.ts:69 | yes | Stripped assistant tree and raw fallback in message-text.ts:17. User text preserved. |
| Response report excerpt | frontend/chat-ui/src/lib/atoms/report-response-button.component.ts:62 | yes | Same extractor before excerpt limit. |
| Markdown chat export | frontend/chat/src/lib/components/organisms/transcript/chat-transcript.component.ts:279 | no | No chat Markdown download action found. Copy covered above. |
| JSON export | backend/agent-sdk/src/lib/settings-export.service.ts:1 | no | Settings export only. No assistant JSON export found. |
| Transcript export or fork | backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.ts:1858 | no | Session fork copies source history, outside display. No transcript download found. |
| Telegram mirror | backend/messaging-gateway/src/lib/stream-coalescer.ts:192 | yes | Stripped cumulative output before first send and updates. |
| Slack mirror | backend/messaging-gateway/src/lib/stream-coalescer.ts:192 | yes | Same gateway dispatch. |
| Discord and other gateway routes | backend/messaging-gateway/src/lib/stream-coalescer.ts:192 | yes | Same dispatch. Empty speech-only flush does not consume first send. |
| Remote Machines transcript | frontend/machines-ui/src/lib/utils/remote-transcript.ts:97 | yes | Stripped assistant text before remote HTML escaping could expose comments. |
| Electron notification body | backend/platform-electron/src/implementations/electron-host-attention-notifications.ts:79 | no | Uses request label or count and session title. |
| Explicit ptah_agent_report | backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/agent-tool.dispatcher.ts:968 | yes | Caller supplies explicit report arguments. Outside automatic Command Center reply projection. |
| Session child completion | backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:2876 | yes | Stripped before saving lastRecap for parent status and completion. |
| Completion push | backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts:333 | yes | Stripped upstream in child settlement. |
| Agent monitor | frontend/chat/src/lib/components/molecules/agent-card/cli-agent-output.component.ts:154,161 | no | Lane execution tree for messages. Raw stderr is CLI output, outside Command Center replies. |
| ptah_agent_read | backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-read.view.ts:5 | yes | Paged CLI streams, outside Command Center replies. Preserve line numbers and spooled source. |
| Subagent review capture | backend/lane-outcomes/src/lib/lane-outcome-recorder.service.ts:268 | no | Internal deliverable evidence for subagents. |
| History replay | frontend/chat-streaming/src/lib/history-message-builder.service.ts:106 | no | Preserve original history for replay and speech. Display projections above handle assistant text. |
| Session search | frontend/chat/src/lib/services/session-list/session-list-view.store.ts:89 | no | Filters names. No assistant body index found. |
| Memory observations and episodes | backend/memory-curator/src/lib/triggers/memory-trigger.service.ts:724 | yes | Stripped once before queue and episode truncation. |
| Silent replyExcerpt caption | frontend/command-center/src/lib/components/command-center-page.controller.ts:570 | yes | Stripped recap upstream. Voice excerpt logic belongs to lane A, controller to B. |
| PTT and spoken captions | frontend/command-center/src/lib/voice/command-voice-loop.ts:183,195 | no | Uses processed sentence text or user dictation. Lane A extracts authored speech in spoken-text.ts:235. |

## Review round 1 (grok, code-logic-review.md)

| # | Finding | Decision |
|---|---------|----------|
| 1 | Serious: unclosed multi-line spoken comment leaked into speech | Fixed (lane A): unclosed `<!--` removed to end of text, same span as `stripSpokenBlock` |
| 2 | Serious: slash words (`and/or`, `نعم/لا`) deleted as paths | Fixed (lane A): path shape required |
| 3 | Serious: muted caption used the 280 recap | Fixed (lane B): caption resolves the same message as speech |
| 4 | Moderate: hex regex ate words/numbers | Fixed (lane A): needs a digit and a letter a-f |
| 5 | Moderate: `stripSpokenBlock` not fence-aware | Not fixed: a spoken comment inside a code fence of a written reply is rare, loses no stored data (only display/recap copies). Follow-up. |
