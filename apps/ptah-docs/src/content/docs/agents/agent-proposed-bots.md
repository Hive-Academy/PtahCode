---
title: Let an agent propose a bot
description: Ask your agent for a bot, review its draft in chat, and create the bot yourself.
---

# Let an agent propose a bot

In the Ptah desktop app, you can ask the agent in a chat for a bot, for example "create a bot that reviews my PRs".
The agent does not create the bot. It writes a **draft**, and a review card opens in the
chat. You read the draft, change it if you want, and create the bot yourself.

No agent can create, turn on, start or delete a bot without your approval. This is also
true when the session runs in full auto. Opening the card, waiting, or a new version of the
draft never creates or starts anything.

## Skill, subagent or bot

The agent picks the smallest thing that does the job:

- A **skill** knows how. It tells any agent how to do one kind of work, for example "how we
  write release notes". It has no name of its own and no memory.
- A **subagent** helps in your session. Your agent gives it one job, for example "review this
  diff", and gets the result back. When the session ends, the subagent keeps nothing.
- A **bot** is a teammate that you talk to again and again. It has a name, its own
  conversation and its own memory, so it remembers last week.

The agent proposes a bot only when one of these is true:

- You ask for a bot, an assistant or a teammate.
- You will come back to it on different days, and it works better because it remembers
  earlier conversations.
- It should later run without your session, on a schedule or from a message. Schedules and
  message triggers are not available yet. The agent can only add them as an inactive note.

Before it proposes a bot, the agent checks your existing bots. If a bot with the same purpose
exists, it proposes a change to that bot instead.

## Review the draft

The card always shows these parts:

| Part         | What it shows                                                                                       |
| ------------ | --------------------------------------------------------------------------------------------------- |
| Why a bot    | The agent's reason for a bot instead of a skill or a subagent.                                      |
| Purpose      | What the bot is for.                                                                                |
| Instructions | The text that the bot follows. The agent wrote it, so read it. **Show full text** shows every line. |
| Tools        | All allowed and all denied tools.                                                                   |
| Memory       | **Private to this bot** by default.                                                                 |
| Approvals    | **Ask before each change** by default.                                                              |
| Where        | **This workspace** by default, or **Your user-wide bots**.                                          |

Select **Details** for the rest:

| Part           | What it shows                                                                             |
| -------------- | ----------------------------------------------------------------------------------------- |
| Model          | The model that the bot uses.                                                              |
| Skills         | The skills that the bot uses. The card marks each missing skill as required.              |
| Draft notes    | Notes about a schedule or trigger stay in this draft. Ptah does not save them to the bot. |
| Technical data | The draft id and its version.                                                             |

**Edit** changes the name, the reason, the purpose, the instructions and the tools on the card.

The create buttons stay off until you have opened the full instructions and **Details** once.
If the agent sends a new version of the draft, you read it again.

### Hidden characters

Some characters do not show in normal text, for example a zero-width space. They can hide
text from a reader. Ptah removes them from the text that an agent proposes, and the card says
**Hidden characters removed**.

A saved bot can already contain hidden characters. Then the card lists each one with its field,
its code and its count, and shows it in the text as a marker such as `⟦U+200B⟧`. The marker is
only for you to see. Ptah saves the original text, not the marker.

### When the agent asks for more

The safe choice stays selected. If the agent suggests wider settings, the card says so, for
example "The agent suggests: Allow automatically." or "The agent suggests: Workspace memory."
If you pick the wider setting, the card asks you to confirm it.

Ptah also marks lines in the instructions that mention secrets, passwords or API keys, that
ask to ignore earlier instructions, or that send or upload data. Read the marked lines before you create the bot.

### Problems that block Create

The card lists them under **Required**:

- **Name in use.** Another bot in the same place has this name. Pick another name.
- **Name missing.**
- **Model not available.** Select **Use default model**.
- **Skill not installed.** Select **Open Skills & Plugins** to find and install the skill.
  Return to the draft and select **Check again**, or select **Remove from this bot**.

A wider setting that you have not confirmed also blocks the buttons.

## Create the bot

The card has two separate buttons. Neither one is selected for you:

- **Create bot** saves the bot and leaves it off. The card then shows **Turn on and talk**, or **Open in Bots** if you later change or archive the bot.
- **Create and turn on** saves the bot and turns it on. The card then shows **Talk to bot**.

A bot that is on waits until you talk to it. **Turn on and talk** and **Talk to bot** open the
bot's own conversation.

**Open in Bots** opens the bot on the Bots page.

The agent learns the result only if you ask it to check. It does not say that the bot exists
before you create it.

## Changes to an existing bot

The agent can propose a change to one of your bots. The card shows **Before** and **After** for
each changed field and the agent's reason under **Why this change**. Select **Save changes** to
apply them. A proposed change never turns a bot on or off.

## Draft states

| State                     | Meaning                                                                                                                                            |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Draft · not created       | The draft waits for you.                                                                                                                           |
| Rejected                  | You rejected the draft.                                                                                                                            |
| Expired                   | Drafts expire after 72 hours. Select **Review again** when available. After 7 days or 20 revisions, or if the bot is gone, ask for a new proposal. |
| Replaced by a newer draft | The agent sent a newer version. Open the newer card.                                                                                               |
| Bot draft failed.         | The agent's proposal was refused, so there is no draft. Ask the agent again.                                                                       |

## Limits

- At most 5 drafts wait for review per conversation (with its child sessions), and 20 in all.
- At most 10 bot proposals per conversation in 10 minutes.
- Instructions can have up to 16,000 characters. A draft can name up to 12 skills and up to 3
  inactive notes.

## Where you can create a bot

- **Desktop app:** yes.
- **Remote clients:** no. Open the desktop app to review, create or reject a draft.
- **While an agent controls this desktop:** Ptah refuses to create a bot or turn it on. Stop desktop
  control first, then try again.

Bots, CLI lanes and messaging gateway sessions cannot propose bots. A bot cannot create or
change other bots.
