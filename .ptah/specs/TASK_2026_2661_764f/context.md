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

| Step | State |
|---|---|
| Plan | revision 3, approved |
| Design mockup | approved |
| Independent plan review | three rounds; findings folded into revision 3 |
| G25-1 router and admission | merged (send admission, router) |
| G25-2 attachments and channel | merged |
| G25-3 bot tab (tab model, composer rules, banner, launcher, push feed) | built, in review |
| G25-6 old panel removed, Talk opens the chat tab | built, in review |
| G25-4 start points (picker, `@bot`, voice phrase), G25-5 phone | not started |
