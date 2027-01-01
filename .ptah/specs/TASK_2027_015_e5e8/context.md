# Context

Four defects in provider chats are still on main. Each one has a spec that fails without the fix.

| Defect | Where | What the user sees |
|---|---|---|
| Codex API history read | `codex-runtime-composition.ts` builds the resume identity without `apiTransport` | A saved Codex API chat fails to load its history |
| Compaction start event | `RoutingAgentAdapter.setCompactionStartCallback` reaches the legacy adapter only | No compaction start notice in native Codex chats |
| Image size | Outbound frame limit of 1 MiB, images go inline as base64, composer allows 5 MB | A turn with an image over about 750 KB fails |
| Ptah CLI images | `ChatPtahCliService` passes files but no images | Pasted images are dropped in Ptah CLI chats |

Not in this task: MCP connector approval for provider-session chats and the Codex skill menu before a
live context exists. They go to a second task.

## Decisions

- The outbound frame limit matches the inbound one (16 MiB). A frame on an empty queue is bounded by
  the frame limit only; the 4 MiB queue limit applies to frames that pile up behind a blocked pipe.
- The compaction start callback goes to the native Codex adapter. Provider sessions have no such event.
