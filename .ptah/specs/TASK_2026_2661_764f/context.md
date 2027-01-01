# TASK_2026_2661_764f - Bots in the main chat (G25)

Program: Bots (`TASK_2026_2261_63e3`). Sister task: `TASK_2026_2662_9528` (G26, bots as lane
targets and the sub-agent migration). Builds on phase 2b (`TASK_2026_2642_0d0c`, merged).

## User decisions (2026-12-29)

1. The user talks to bots only in the main chat, by text and by voice (voice commands too). The
   separate "Talk to bot" panel in the Bots tab goes away when the main chat replaces it.
2. The main agent can call a bot like a CLI lane. Bots replace the old sub-agent system (G26).
3. Each UI phase needs a design that the user approves before it is built. The existing bot panel
   was never approved.

## Stage

Design only. This task holds the plan (`implementation-plan.md`). The mockup for approval is
kept outside the repository (local working folder) and is shown to the user by the coordinator.
No product code changes until the user approves the plan and the design.

## State of the code at start (`main` 027fab21f7)

- The bot panel (`libs/frontend/bots-ui/src/lib/bot-conversation-panel.component.ts`,
  `bot-conversation.store.ts`) has a text box, steer, stop and rollover. No voice, files, images or
  tool cards. It polls `bots:status`, `bots:runs` and `bots:transcript`.
- Ordinary chat methods refuse bot sessions with `BOT_SESSION_OWNED`
  (`libs/backend/rpc-handlers/src/lib/bots/bot-session-ownership.guard.ts:143-147`).
- Bot turns already stream through the normal chat broadcaster, keyed by the bot link's tab id
  (`libs/backend/rpc-handlers/src/lib/chat/streaming/chat-stream-broadcaster.service.ts:397`).

## Progress

| Phase | PR | State | Batches |
| --- | --- | --- | --- |
| Plan and design | - | approved (plan revision 3, mockup approved, three plan reviews) | - |
| G25-1 router and admission | merged | merged (send admission, router) | - |
| G25-2 attachments and channel | merged | merged | - |
| G25-3 bot tab (tab model, composer rules, banner, launcher, push feed) | this branch | in review; five fix rounds done | tab model, composer, banner, launcher, push feed, fix rounds 1-4 |
| G25-6 old panel removed, Talk opens the chat tab | this branch | in review | panel removal, Talk button |
| G25-4 start points (picker group "Bots", `@bot`, voice phrase with confirm chip, voice commands "stop" and "send now") | - | not started; owner: the coordinator of this task, after the merge | - |
| G25-5 phone and second host (remote registry, "another window" state) | - | not started; owner: the coordinator of this task, after the merge | - |

## Follow-ups (owner: the coordinator of this task, after the merge)

- m1: the replacement tab's transcript can miss the moved message when it arrives before the history
  reply; the loaded history carries the host run id, so a merge must match by run id.
- m2: Command Center owner entries after a move are unreachable today; a warning is logged.
- m3: a direct send whose reply arrives after the old tab is gone can lose its user bubble (use
  `findBotTabByConversation`).
- m4: a late rollover reply can leave a stale phase, active run or queue in the banner until the
  next push (display only; the snapshot has no order field).
- m5: the small items: attach button uses `inert` (a11y), image paste into an unavailable bot's
  tray, a fast delivery reported as unconfirmed, the tab chip title does not follow a rename,
  typed text sent while live voice holds the draft is recorded as voice, a deliberate repeat of the
  same text after a lost reply can be absorbed once, a queued send resent idle gets a new id, the
  submission fingerprint keeps attachment data, and the narration draft keeps its voice source
  after a full edit.
