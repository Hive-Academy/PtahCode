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

- Images stay inline (base64) in the turn frame; nothing is written to disk. The outbound frame limit
  is the composer's bound for the base64 text of one turn (20 MiB) plus 4 MiB for the prompt and the
  turn fields. The write queue holds one such frame plus 4 MiB of small frames, so an interrupt or an
  approval reply behind a large turn is still written.
- A turn that does not fit in one frame is refused before any write with a typed error. The chat shows
  the reason ("Remove an image and send again") and keeps the session open; it no longer shows the
  generic runtime error and closes the session.
- The compaction start callback goes to the native Codex adapter. Provider sessions have no such event.
- Ptah CLI chats: images are sent only where every model of the provider reads them (the rule that
  lane turn input already uses). For any other provider the send is refused with a visible message,
  before a proxy lease is taken. Nothing is dropped silently. A vision catalog per model could relax
  this later.
- The Codex API history identity adds only the `env-key` transport marker. A spec shows that a failing
  read neither puts a key or transport detail in the error nor in a log.
