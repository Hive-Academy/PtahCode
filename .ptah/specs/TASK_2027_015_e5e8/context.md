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

- Images stay inline (base64) in the turn frame; nothing is written to disk. The composer limits each
  image to 5 MB but not their number, so the outbound frame fits four such images (base64) plus 4 MiB for
  the prompt and the turn fields. The write queue holds one such frame plus 4 MiB of small frames, so an
  interrupt or an approval reply behind a large turn is still written.
- A turn that does not fit in one frame is refused before any write with a typed error. The chat shows
  the reason ("Send fewer or smaller images") and keeps the session open; it no longer shows the
  generic runtime error and closes the session.
- A queued follow-up that is too large to steer stays queued; it is refused with the reason when it
  becomes the next turn.
- The compaction start callback goes to the native Codex adapter. Provider sessions have no such event.
- Ptah CLI chats: images are sent only where every model of the provider reads them (the rule that
  lane turn input already uses). For any other provider the send is refused with a visible message,
  before a proxy lease is taken. Nothing is dropped silently. A vision catalog per model could relax
  this later.
- The Codex API history identity adds only the `env-key` transport marker. A spec shows that a failing
  read neither puts a key or transport detail in the error nor in a log.
- A handoff starts the timers of the successor as soon as the successor runs. It no longer waits for
  the turns of the replayed messages.
- A peer message whose turn is refused as too large is reported to its sender as lost, like a queued
  follow-up. The notice of a lost held message quotes a short preview, so the parent knows which one
  to send again; the log does not hold the preview.
- A child completion that reports a file found only outside the task folder is never quiet until the
  parent has seen it. An absolute deliverable is the declared place, not a fallback, so it gets no
  such warning (the published `taskFolder` text limits the rule to relative paths).
- The sender check of reloaded lane cards stays with TASK_2027_020_012d: the transcript holds no
  origin, so the check needs a stored one.

## Known limit

Each chat context owns its own Codex process, so two chats cannot end each other. Inside one chat the
write queue holds one largest frame plus 4 MiB, and a refused write ends that chat's process. A very
large turn still in the pipe plus a very large queued follow-up sent at the same moment could exceed
it. A follow-up is planned: a turn that does not fit in the queue at that moment waits or is refused
with a typed error, and the process stays alive.
